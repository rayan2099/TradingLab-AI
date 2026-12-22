"""Frozen data snapshots, comparisons, ablations and strategy discovery."""
import copy
import gzip
import hashlib
import json
from datetime import date

from .db import exchange, insert, one, own, rows
from .engine import dsl
from .engine.bars import Bar, aggregate
from .engine.simulate import criteria_error, grade, simulate
from .engine.trading import Costs, policy_error
from .providers import merge, synthetic_day, utc

SPLITS = ("dev", "validation", "final")


class Refused(Exception):
    """A rule of the lab prevents this run. The code is shown to the user."""
    def __init__(self, code):
        self.code = code


def build_snapshot(c, o, ex_id: str, start: date, end: date, name: str):
    """Freeze 15-minute and daily bars with their split boundaries and a content hash."""
    ex = exchange(c, ex_id)
    days = ex.sessions(start, end)
    if len(days) < 30:
        raise Refused("lab.too_few_sessions")
    data, holes = {}, 0
    for ins in rows(c, "select * from instruments where owner_id = %s and space = %s and exchange_id = %s order by symbol", o["owner_id"], o["space"], ex_id):
        bars, ctx = [], []
        for d in days:
            if o["space"] == "sandbox":
                five = list(synthetic_day(ex, ins["symbol"], d))
            else:
                five = stored_day(c, o, ins["id"], ex, d)
            day15 = aggregate(five, ex.grid(d, 900))
            holes += sum(b.missing for b in day15)
            bars += day15
            real = [b for b in day15 if not b.missing]
            if real:
                vols = [b.v for b in real]
                ctx.append(Bar(day15[0].t, day15[-1].end, real[0].o, max(b.h for b in real), min(b.l for b in real), real[-1].c, None if None in vols else sum(vols)))
        if any(not b.missing for b in bars):
            data[ins["symbol"]] = {"bars": bars, "ctx": ctx, "tick": float(ins["tick"]), "lot": float(ins["lot"])}
    if not data:
        raise Refused("lab.no_data")
    total = sum(len(d["bars"]) for d in data.values())
    if holes / total > 0.2:
        raise Refused("lab.low_coverage")
    last = [ex.grid(d, 900)[-1][1] for d in days]
    blob = json.dumps({"data": data, "last": last}, sort_keys=True).encode()
    a, b = days[int(len(days) * 0.5)], days[int(len(days) * 0.75)]
    edge = lambda d: int(ex.session(d)[0].timestamp())  # noqa: E731
    splits = {"dev": [edge(days[0]), edge(a)], "validation": [edge(a), edge(b)], "final": [edge(b), last[-1] + 1]}
    snap = insert(c, "snapshots", **o, exchange_id=ex_id, name=name, content_hash=hashlib.sha256(blob).hexdigest(), splits=splits,
                  manifest={"symbols": sorted(data), "from": str(days[0]), "to": str(days[-1]), "sessions": len(days), "bars": total, "holes": holes, "coverage_pct": round((1 - holes / total) * 100, 2),
                            "origin": "synthetic" if o["space"] == "sandbox" else "imported", "survivorship": "symbols_chosen_today", "adjusted": "unknown" if o["space"] == "work" else "not_applicable"})
    c.execute("insert into tl.snapshot_blobs values (%s, %s)", (snap["id"], gzip.compress(blob, mtime=0)))
    return snap


def stored_day(c, o, iid, ex, d):
    route = one(c, "select * from routes where owner_id = %s and space = %s and exchange_id = %s and mode in ('any', 'replay') order by mode = 'any' limit 1", o["owner_id"], o["space"], ex.id)
    if not route:
        raise Refused("lab.no_route")
    s = ex.session(d)
    by = {route["primary_id"]: {}, route["fallback_id"]: {}}
    for r in rows(c, "select * from candles where instrument_id = %s and tf = '5m' and open_ts >= %s and close_ts <= %s", iid, *s):
        if r["connection_id"] in by:
            t = int(r["open_ts"].timestamp())
            by[r["connection_id"]][t] = Bar(t, int(r["close_ts"].timestamp()), *(float(r[k]) if r[k] is not None else None for k in "ohlcv"))
    return merge(ex.grid(d, 300), by[route["primary_id"]], by.get(route["fallback_id"]))[0]


def load_snapshot(c, snap, split: str) -> dict:
    """Bars up to the end of the requested split. Later bars never leave this function."""
    raw = bytes(one(c, "select data from snapshot_blobs where snapshot_id = %s", snap["id"])["data"])
    blob = gzip.decompress(raw)
    if hashlib.sha256(blob).hexdigest() != snap["content_hash"]:
        raise Refused("lab.snapshot_changed")
    d = json.loads(blob)
    end = snap["splits"][split][1]
    data = {s: {**x, "bars": [Bar(*b) for b in x["bars"] if b[1] <= end], "ctx": [Bar(*b) for b in x["ctx"] if b[1] <= end]} for s, x in d["data"].items()}
    data["_last"] = set(d["last"])
    return data


def create_experiment(c, o, task_id, name, kind, snap, split, version_ids, baseline_id, trials=None):
    """Record the full configuration before anything is computed."""
    crit = one(c, "select * from criteria where owner_id = %s and space = %s and exchange_id = %s order by version desc limit 1", o["owner_id"], o["space"], snap["exchange_id"])
    pol = one(c, "select * from risk_policies where owner_id = %s and space = %s and exchange_id = %s order by version desc limit 1", o["owner_id"], o["space"], snap["exchange_id"])
    acc = one(c, "select * from accounts where owner_id = %s and space = %s and exchange_id = %s and purpose = 'main'", o["owner_id"], o["space"], snap["exchange_id"])
    if not pol or policy_error(pol["limits"]):
        raise Refused("lab.no_risk_policy")
    if not acc:
        raise Refused("lab.no_account")
    if split == "final":
        if not crit or criteria_error(crit["spec"]):
            raise Refused("criteria.pending")
        snap = one(c, "select * from snapshots where id = %s for update", snap["id"])
        if snap["final_opened_at"]:
            raise Refused("lab.final_already_opened")
        c.execute("update snapshots set final_opened_at = now() where id = %s", (snap["id"],))
    if trials is None:   # every version compared on this snapshot so far counts as an attempt
        seen = {str(v) for r in rows(c, "select version_ids from experiments where snapshot_id = %s", snap["id"]) for v in r["version_ids"]} | {str(v) for v in version_ids}
        past = one(c, "select coalesce(max(trials), 0) n from experiments where snapshot_id = %s", snap["id"])["n"]
        trials = max(len(seen), past)
    cash = one(c, "select coalesce(sum(amount) filter (where kind = 'deposit'), 0) s from ledger where account_id = %s", acc["id"])["s"]
    cfg = {"costs": acc["costs"], "limits": pol["limits"], "policy_version": pol["version"], "cash": float(cash) or 100000.0, "currency": acc["currency"], "seed": 7, "engine_version": dsl.ENGINE_VERSION, "criteria": crit["spec"] if crit else None}
    return insert(c, "experiments", **o, name=name, kind=kind, snapshot_id=snap["id"], split=split, version_ids=version_ids, baseline_id=baseline_id, config=cfg, criteria_id=crit["id"] if crit else None, task_id=task_id, trials=trials)


def run_arm(c, exp, snap, arm: str, spec: dict, version_id=None, base=None, trials=None):
    """One strategy on one split. Saved in full whether it wins or loses."""
    cfg = exp["config"]
    lo, hi = snap["splits"][exp["split"]]
    data = load_snapshot(c, snap, exp["split"])
    r = simulate(data, dsl.validate(spec), Costs(**cfg["costs"]), cfg["limits"], lo, hi - 1 if exp["split"] != "final" else hi, cfg["cash"], cfg["seed"])
    outcome, info = grade(r["metrics"], [t["r"] for t in r["trades"]], base, cfg["criteria"], trials or exp["trials"], cfg["seed"])
    eq = r["equity"]
    k = max(1, len(eq) // 400)
    res = insert(c, "experiment_results", **own(exp), experiment_id=exp["id"], version_id=version_id, arm=arm, metrics=r["metrics"] | {"spec": spec}, equity=[*eq[::k], *eq[-1:]], outcome=outcome, outcome_params=info, result_hash=r["hash"])
    for t in r["trades"]:
        insert(c, "experiment_trades", **own(exp), result_id=res["id"], **{**t, **{f: utc(t[f]) for f in ("signal_at", "entry_at", "exit_at")}})
    return res, r


def stage(c, o, version_id, name, reason, params=None, exp=None, actor="agent"):
    insert(c, "strategy_stages", **o, version_id=version_id, stage=name, reason=reason, params=params or {}, experiment_id=exp, actor=actor)


def make_strategy(c, o, kind, name_ar, name_en, spec, ex_id, explain, parents=(), observation=None, author=("agent", "TradingLab AI"), stage_name="hypothesis", reason="created"):
    dsl.validate(spec)
    s = insert(c, "strategies", **o, kind=kind, name_ar=name_ar, name_en=name_en, author_kind=author[0], author_label=author[1], observation_id=observation)
    return make_version(c, o, s, 1, spec, ex_id, explain, parents, stage_name, reason)


def _same_or_new(c, o, kind, name_ar, name_en, spec, ex_id, *rest, **kw):
    """A repeated discovery that reaches the same rules adds evidence to that strategy instead of a twin under the same name."""
    old = one(c, """select v.* from strategy_current v where v.owner_id = %s and v.space = %s and v.kind = %s and v.author_kind = 'agent' and v.spec_hash = %s
        and v.scope->'exchanges' ? %s order by v.created_at limit 1""", o["owner_id"], o["space"], kind, dsl.spec_hash(spec), ex_id)
    return old or make_strategy(c, o, kind, name_ar, name_en, spec, ex_id, *rest, **kw)


def make_version(c, o, strat, n, spec, ex_id, explain, parents=(), stage_name="hypothesis", reason="created"):
    v = insert(c, "strategy_versions", **o, strategy_id=strat["id"], version=n, spec=spec, scope={"exchanges": [ex_id], "timeframes": [spec["tf"]]}, explain=explain, spec_hash=dsl.spec_hash(spec))
    for p in parents:
        insert(c, "strategy_lineage", **o, version_id=v["id"], parent_id=p["id"], diff=dsl.diff(p["spec"], spec))
    stage(c, o, v["id"], stage_name, reason)
    return v


# ---------------------------------------------------------------- discovery: rule-based, no language model
def variants(base: dict) -> list[tuple[str, str, dict]]:
    """Bounded search space: loosen each confirming condition, and a few unrelated ideas."""
    out = []
    for cnd in base["conditions"]:
        if cnd["role"] == "confirm":
            s = copy.deepcopy(base)
            s["conditions"] = [x for x in s["conditions"] if x["id"] != cnd["id"]]
            out.append(("adapted", f"without_{cnd['id']}", s))
            if "min" in cnd:
                for f in (0.8, 1.3):
                    s = copy.deepcopy(base)
                    next(x for x in s["conditions"] if x["id"] == cnd["id"])["min"] = round(cnd["min"] * f, 2)
                    out.append(("adapted", f"{cnd['id']}_x{f}", s))
    for n, pct in ((6, 0.8), (6, 1.2), (12, 1.5)):
        out.append(("independent", f"rebound_{n}_{pct}", {"tf": base["tf"], "conditions": [{"id": "drop", "role": "trigger", "type": "drop_from_recent", "n": n, "pct": pct}, {"id": "strong", "role": "confirm", "type": "strong_close", "min": 0.6}],
                                                          "stop": {"type": "atr", "n": 10, "mult": 1.5}, "target_r": 1.5, "max_bars": 10}))
    return out


def score(m):
    """Development ranking only; it never approves anything. Too few trades rank last."""
    return (m["trades"] >= 15, m["avg_r"] if m["avg_r"] is not None else -9)


def discover(c, task, cp: dict) -> dict | None:
    """One small unit of work per call, so live monitoring always gets its turn. Returns the next checkpoint, or None when finished."""
    o, ex_id = own(task), task["input"]["exchange_id"]
    base = one(c, "select v.* from active_now a join strategy_current v on v.id = a.version_id where a.owner_id = %s and a.space = %s and a.exchange_id = %s", o["owner_id"], o["space"], ex_id) if not cp else None
    if not cp:
        if not base or "combine" in base["spec"]:
            base = one(c, "select * from strategy_current where owner_id = %s and space = %s and kind = 'baseline' and scope->'exchanges' ? %s order by created_at desc limit 1", o["owner_id"], o["space"], ex_id)
        snap = one(c, "select * from snapshots where owner_id = %s and space = %s and exchange_id = %s and final_opened_at is null order by created_at desc limit 1", o["owner_id"], o["space"], ex_id)
        if not base:
            raise Refused("lab.no_baseline")
        if not snap:
            raise Refused("lab.no_snapshot")
        vs = variants(base["spec"])
        exp = create_experiment(c, o, task["id"], f"Discovery {ex_id} (development)", "comparison", snap, "dev", [base["id"]], base["id"], trials=len(vs) + 1)
        return {"step": "arms", "i": -1, "exp": str(exp["id"]), "snap": str(snap["id"]), "base": str(base["id"]), "scores": []}
    base = one(c, "select * from strategy_current where id = %s", cp["base"])
    snap = one(c, "select * from snapshots where id = %s", cp["snap"])
    exp = one(c, "select * from experiments where id = %s", cp["exp"])
    vs = variants(base["spec"])
    if cp["step"] == "arms":
        i = cp["i"]
        if i == -1:
            res, r = run_arm(c, exp, snap, "baseline", base["spec"], base["id"])
            miss = [x for x in r["missed_rows"] if x["r"] is not None]
            top = max({x["id"] for x in miss}, key=lambda k: sum(x["id"] == k for x in miss), default=None)
            same = [x for x in miss if x["id"] == top]
            obs = insert(c, "observations", "", **o, code="near_miss_study", params={"condition": same[0]["condition"] if same else None, "count": len(same), "exchange": ex_id, "avg_r": round(sum(x["r"] for x in same) / len(same), 3) if same else None},
                         supports=[x for x in same if x["r"] > 0][:20], opposes=[x for x in same if x["r"] <= 0][:20], author_kind="agent", dedupe_key=f"study:{task['id']}")
            return cp | {"i": 0, "base_metrics": _slim(res["metrics"]), "obs": str(obs["id"])}
        kind, arm, spec = vs[i]
        res, _ = run_arm(c, exp, snap, arm, spec, base=cp["base_metrics"])
        cp = cp | {"i": i + 1, "scores": [*cp["scores"], [kind, i, _slim(res["metrics"])]]}
        if i + 1 == len(vs):
            c.execute("update experiments set status = 'done', finished_at = now(), verdict = 'development_only', summary = %s::jsonb where id = %s", (json.dumps({"arms": len(vs) + 1}), exp["id"]))
            cp["step"] = "create"
        return cp
    if cp["step"] == "create":
        # A variant that made exactly the reference's trades is the reference under another name, so it is not a candidate.
        real = [x for x in cp["scores"] if x[2] != cp["base_metrics"]] or cp["scores"]
        best = {k: max((x for x in real if x[0] == k), key=lambda x: score(x[2])) for k in ("adapted", "independent")}
        a, b = (vs[best[k][1]] for k in ("adapted", "independent"))
        v1 = _same_or_new(c, o, "adapted", "نسخة معدّلة: " + _label(a[1])[0], "Adapted: " + _label(a[1])[1], a[2], ex_id, _explain("adapted", a[1]), [base], cp["obs"], stage_name="testing", reason="selected_on_dev")
        v2 = _same_or_new(c, o, "independent", "ارتداد بعد هبوط سريع", "Rebound after a fast drop", b[2], ex_id, _explain("independent", b[1]), (), cp["obs"], stage_name="testing", reason="selected_on_dev")
        hybrid = {"tf": base["spec"]["tf"], "combine": "any", "components": [{"key": "reference", "spec": base["spec"]}, {"key": "rebound", "spec": b[2]}]}
        v3 = _same_or_new(c, o, "hybrid", "دمج المرجع مع الارتداد", "Reference combined with rebound", hybrid, ex_id, _explain("hybrid", ""), [base, v2], cp["obs"], stage_name="testing", reason="selected_on_dev")
        ab = create_experiment(c, o, task["id"], f"Ablation {ex_id} (development)", "ablation", snap, "dev", [v3["id"]], base["id"], trials=len(vs) + 6)
        return cp | {"step": "ablation", "i": 0, "exp": str(ab["id"]), "new": [str(v["id"]) for v in (v1, v2, v3)], "indep": b[1]}
    if cp["step"] == "ablation":
        rebound = next(v[2] for v in vs if v[1] == cp["indep"])
        A, B = {"key": "reference", "spec": base["spec"]}, {"key": "rebound", "spec": rebound}
        gate = {"type": "context_above_average", "n": 5}
        both = {"tf": base["spec"]["tf"], "components": [A, B]}
        arms = [("reference_only", base["spec"]), ("rebound_only", rebound), ("combined", both | {"combine": "any"}), ("combined_with_selector", both | {"combine": "regime", "regime": gate, "if_true": "reference", "if_false": "rebound"}),
                ("selector_reversed", both | {"combine": "regime", "regime": gate, "if_true": "rebound", "if_false": "reference"})]
        i = cp["i"]
        run_arm(c, exp, snap, arms[i][0], arms[i][1], base=cp["base_metrics"])
        if i + 1 < len(arms):
            return cp | {"i": i + 1}
        c.execute("update experiments set status = 'done', finished_at = now(), verdict = 'development_only' where id = %s", (exp["id"],))
        val = create_experiment(c, o, task["id"], f"Validation {ex_id}", "comparison", snap, "validation", [cp["base"], *cp["new"]], cp["base"], trials=len(vs) + 6)
        return cp | {"step": "validate", "i": 0, "exp": str(val["id"])}
    if cp["step"] == "validate":
        return compare_step(c, o, exp, snap, cp)
    raise AssertionError(cp["step"])


def compare_step(c, o, exp, snap, cp) -> dict | None:
    """Run the next arm of a comparison; after the last one, record what the evidence allows."""
    ids = [str(x) for x in exp["version_ids"]]
    order = ([str(exp["baseline_id"])] if exp["baseline_id"] else []) + [x for x in ids if x != str(exp["baseline_id"])]
    i = cp["i"]
    v = one(c, "select * from strategy_current where id = %s", order[i])
    base = cp.get("cmp_base")
    is_base = v["id"] == exp["baseline_id"]
    res, _ = run_arm(c, exp, snap, "baseline" if is_base else str(v["id"]), v["spec"], v["id"], None if is_base else base)
    if is_base:
        cp = cp | {"cmp_base": _slim(res["metrics"])}
    elif v["stage"] not in ("approved", "suspended", "rejected"):
        info = {k: x for k, x in res["outcome_params"].items() if k != "reason"} | {"split": exp["split"]}
        why = res["outcome_params"]["reason"]
        if exp["split"] == "validation":
            stage(c, o, v["id"], {"passed": "independent", "rejected": "rejected"}.get(res["outcome"], "testing"), why, info, exp["id"])
        elif exp["split"] == "final":
            stage(c, o, v["id"], {"passed": "paper", "rejected": "rejected"}.get(res["outcome"], "testing"), why, info, exp["id"])
    if i + 1 < len(order):
        return cp | {"i": i + 1}
    outs = {r["arm"]: r["outcome"] for r in rows(c, "select arm, outcome from experiment_results where experiment_id = %s", exp["id"])}
    winners = [a for a, x in outs.items() if x == "passed" and a != "baseline"]
    verdict = "development_only" if exp["split"] == "dev" else "ungraded" if "ungraded" in outs.values() else "passed" if winners else "no_candidate_passed"
    c.execute("update experiments set status = 'done', finished_at = now(), verdict = %s where id = %s", (verdict, exp["id"]))
    return None


def _slim(m):
    return {k: m[k] for k in ("trades", "net", "avg_r", "return_pct", "max_drawdown_pct")}


def _label(arm):
    if arm.startswith("without_"):
        return "بدون شرط " + {"volume": "الحجم"}.get(arm[8:], arm[8:]), f"without the {arm[8:]} condition"
    name, _, f = arm.rpartition("_x")
    ar = {"volume": "الحجم"}.get(name, name)
    return (f"شرط {ar} أخف" if float(f) < 1 else f"شرط {ar} أشد"), (f"looser {name} condition" if float(f) < 1 else f"stricter {name} condition")


def _explain(kind, arm):
    t = {
        "adapted": {"origin_ar": "درس الوكيل الحالات التي استبعدها المرجع على بيانات التطوير، ثم جرّب تعديل الشرط الذي استبعدها.", "origin_en": "The agent studied cases the reference excluded on development data, then tried changing the condition that excluded them.",
                    "works_ar": "عندما يتحرك السعر فوق قمته الأخيرة في سياق صاعد.", "works_en": "When price moves above its recent high in a rising background.",
                    "stops_ar": "تتوقف عند غياب بيانات الحجم أو السياق، أو عند هبوط السياق.", "stops_en": "It stops when volume or background data is missing, or the background turns down.",
                    "falsify_ar": "تُرفض إذا كان الصافي بعد التكاليف غير موجب في فترة لم تُستخدم في اختيارها.", "falsify_en": "It is rejected if net results after costs are not positive in a period not used to choose it."},
        "independent": {"origin_ar": "فكرة للوكيل لا تستند إلى المنهجية المرجعية: شراء إغلاق قوي بعد هبوط سريع.", "origin_en": "The agent's own idea, not taken from the reference method: buy a strong close after a fast drop.",
                        "works_ar": "بعد هبوط قصير وحاد يعقبه إغلاق قرب قمة الشمعة.", "works_en": "After a short sharp drop followed by a close near the candle's high.",
                        "stops_ar": "تتوقف عند نقص الشموع.", "stops_en": "It stops when candles are missing.",
                        "falsify_ar": "تُرفض إذا كان الصافي بعد التكاليف غير موجب في فترة مستقلة.", "falsify_en": "It is rejected if net results after costs are not positive in an independent period."},
        "hybrid": {"origin_ar": "جمع المرجع مع استراتيجية الارتداد المستقلة. عند ظهور إشارتين معًا تُنفّذ إشارة المرجع وحدها.", "origin_en": "Joins the reference with the independent rebound idea. If both signal together only the reference signal is used.",
                   "works_ar": "تغطي حالتي الاختراق والارتداد.", "works_en": "Covers both breakouts and rebounds.", "stops_ar": "تمتنع إذا نقصت بيانات أي جزء ولم يتأهل الآخر.", "stops_en": "Abstains if either part lacks data and the other does not qualify.",
                   "falsify_ar": "تُرفض إذا لم يتفوق الدمج على كل جزء منفردًا بعد التكاليف.", "falsify_en": "It is rejected if the combination does not beat each part alone after costs."},
    }[kind]
    return t | {"arm": arm}


