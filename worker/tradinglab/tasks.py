"""Task queue. A task advances one step per transaction and stores its checkpoint with the step's results."""
import csv
import io
import json
from datetime import UTC, date, datetime, timedelta

from . import agents, assignments, connect, experiments, library_test, model, sessions, study
from .db import alert, exchange, insert, one, own, rows
from .engine import dsl
from .engine.bars import Bar, aggregate
from .experiments import Refused
from .providers import PROVIDERS, ProviderDown, make
from .seed import seed

LEASE = timedelta(minutes=5)
CONTEXT_LIMIT = 6000   # characters of source text per model request


class Blocked(Exception):
    """The task cannot go on until the owner supplies something."""
    def __init__(self, code):
        self.code = code


def log(c, t, code, **params):
    insert(c, "task_events", **own(t), task_id=t["id"], code=code, params=params)


# Each handler: (c, task, checkpoint) -> next checkpoint (dict) or ("done", output)
def h_seed(c, t, cp):
    return "done", seed(c, own(t))


def h_connection(c, t, cp):
    x = _get(c, t, "connections", t["input"]["connection_id"])
    now = datetime.now(UTC)
    if x["kind"] == "alerts":
        got = one(c, "select max(created_at) at from webhook_events where connection_id = %s", x["id"])["at"]
        c.execute("update connections set last_checked_at = %s, last_ok_at = %s, status = %s, last_error = %s where id = %s", (now, got, "connected" if got else "not_tested", None if got else "no_alert_received", x["id"]))
        return "done", {"status": "connected" if got else "not_tested"}
    if x["provider_key"] not in PROVIDERS:
        return "done", connect.run_check(c, x, now)
    try:
        caps = make(x).check()
    except ProviderDown:
        c.execute("update connections set status = 'error', last_error = 'outage', last_checked_at = %s where id = %s", (now, x["id"]))
        return "done", {"status": "error"}
    status = "connected"
    if x["provider_key"] == "file_import" and not one(c, "select 1 from candles where connection_id = %s limit 1", x["id"]):
        status = "not_tested"   # nothing has been read through it yet
    c.execute("update connections set status = %s, capabilities = %s::jsonb, last_error = null, last_checked_at = %s, last_ok_at = case when %s = 'connected' then %s else last_ok_at end where id = %s", (status, json.dumps(caps), now, status, now, x["id"]))
    connect.alias(c, x, caps["markets"])
    if status == "connected":
        for m in caps["markets"]:
            r = one(c, "select * from routes where owner_id = %s and space = %s and exchange_id = %s and mode = 'any'", t["owner_id"], t["space"], m)
            if not r:
                insert(c, "routes", **own(t), exchange_id=m, primary_id=x["id"])
            elif not r["fallback_id"] and r["primary_id"] != x["id"]:
                c.execute("update routes set fallback_id = %s, updated_at = %s where id = %s", (x["id"], now, r["id"]))
    return "done", {"status": status, "capabilities": caps}


def h_sign_in(c, t, cp):
    return "done", connect.sign_in(c, _get(c, t, "connections", t["input"]["connection_id"]), datetime.now(UTC))


def h_signed_in(c, t, cp):
    return "done", connect.finish_sign_in(c, _get(c, t, "connections", t["input"]["connection_id"]), datetime.now(UTC))


def h_forget(c, t, cp):
    return "done", connect.forget(c, _get(c, t, "connections", t["input"]["connection_id"]), datetime.now(UTC))


def spent(c, o):
    r = one(c, "select coalesce(sum(case kind when 'release' then -usd else usd end), 0) s from cost_entries where owner_id = %s and space = %s", o["owner_id"], o["space"])
    return float(r["s"])


def budget(c, o):
    b = one(c, "select limit_usd from budgets where owner_id = %s and space = %s order by created_at desc limit 1", o["owner_id"], o["space"])
    return float(b["limit_usd"]) if b else 0.0


def may_send(c, t, cp, m, est):
    """Accounting around one paid request. Returns the next checkpoint, or None when the request may leave now.
    Each stage is committed before the next, so a request that may have been billed is never repeated by itself."""
    if m.simulated:
        return None
    asked = t["max_attempts"] != cp.get("allow", t["max_attempts"])   # the owner pressed retry since
    clean = {k: v for k, v in cp.items() if k not in ("stopped", "reserved", "sent_attempt", "allow")}
    if "stopped" in cp:
        if not asked:
            raise Blocked(cp["stopped"])
        return clean
    if "reserved" not in cp:
        c.execute("select pg_advisory_xact_lock(hashtext(%s))", (str(t["owner_id"]),))
        if spent(c, own(t)) + est > budget(c, own(t)):
            raise Blocked("budget.exceeded")
        insert(c, "cost_entries", **own(t), task_id=t["id"], kind="reserve", usd=est)
        return cp | {"reserved": est}
    if "sent_attempt" not in cp:
        return cp | {"sent_attempt": t["attempts"], "allow": t["max_attempts"]}   # committed before the request leaves
    if t["attempts"] != cp["sent_attempt"] or asked:
        if not asked:
            raise Blocked("model.unknown_result")   # an earlier try may have been billed; only the owner can repeat it
        return clean   # its reserve stays counted, because that money may be gone
    return None


def send(c, t, cp, m, ask, redacted):
    """Make the request, record it and its cost. Returns (reply or None, call row, reason to stop or None)."""
    try:
        reply, use = ask()
        status, stop, billed = ("ok", None, True) if reply is not None else ("error:reply", "model.bad_reply", True)
    except model.ModelUnavailable as e:
        reply, use, status, stop, billed = None, {"in": None, "out": None, "usd": None}, f"error:{e}", "model.call_failed", e.billed
    call = insert(c, "model_calls", **own(t), task_id=t["id"], provider=m.name, model=m.model, simulated=m.simulated, status=status, tokens_in=use["in"], tokens_out=use["out"], usd=use["usd"], request_redacted=redacted)
    if not m.simulated and (use["usd"] is not None or not billed):
        insert(c, "cost_entries", **own(t), task_id=t["id"], kind="release", usd=cp["reserved"])
        if use["usd"] is not None:
            insert(c, "cost_entries", **own(t), task_id=t["id"], kind="actual", usd=use["usd"])
    return reply, call, stop


def h_extract(c, t, cp):
    """Reads the whole source, one request per step. A stop keeps the rules found so far and resumes at the same place."""
    m = model.for_owner(c, own(t))
    if not m:
        raise Blocked("model.not_connected")
    sv = _get(c, t, "source_versions", t["input"]["source_version_id"])
    src = one(c, "select * from sources where id = %s", sv["source_id"])
    if src["rights"] == "unknown":
        raise Blocked("rights.unknown")
    ps = rows(c, "select * from passages where source_version_id = %s order by ordinal", sv["id"])
    todo = model.batches(model.pieces(ps, CONTEXT_LIMIT), CONTEXT_LIMIT)
    if not todo:
        raise Refused("source.no_text")
    cp = {"batch": 0, "items": [], "refused": 0, "known": 0, "last": None} | cp
    before = one(c, "select quote from citations where knowledge_version_id = %s order by created_at limit 1", cp["last"]) if cp["last"] else None
    part = todo[cp["batch"]]
    chars = sum(len(p["body"]) for p in part)
    if nxt := may_send(c, t, cp, m, m.estimate(chars)):
        return nxt
    ids = list(dict.fromkeys(p["id"] for p in part))
    reply, call, stop = send(c, t, cp, m, lambda: m.complete(part, before["quote"] if before else None), {"purpose": "rule_extraction", "passages": [str(x) for x in ids], "source_version_id": str(sv["id"]), "chars": chars, "part": cp["batch"] + 1, "parts": len(todo)})
    for x in ids:
        insert(c, "model_passages", **own(t), model_call_id=call["id"], passage_id=x, included=True, reason="sent")
    if stop:
        return cp | {"stopped": stop}
    made, refused, known = [], 0, 0
    by = {p["n"]: p for p in part}

    def place(x):
        """(start, end, exact words) of a quote in the source, or None when the source does not contain it there."""
        n, q = (x.get("passage"), x.get("quote")) if isinstance(x, dict) else (None, None)
        p = by.get(n) if isinstance(n, int) else None
        if not p or not isinstance(q, str) or not q.strip() or q not in p["body"]:
            return None
        at = p["off"] + p["body"].index(q)
        return at, at + len(q), q

    def cite(version, at):
        insert(c, "citations", **own(t), knowledge_version_id=version, source_version_id=sv["id"], start_off=at[0], end_off=at[1], quote=at[2])

    def listed(k, r=reply):
        return r[k] if isinstance(r, dict) and isinstance(r.get(k), list) else []
    who = {"author_kind": "simulator" if m.simulated else "agent", "author_label": f"{m.name}/{m.model}"}
    last = cp["last"]
    more = [x for x in map(place, listed("continued")) if x]
    refused += len(listed("continued")) - len(more)
    if more and last:   # an exception on the far side of a cut joins its rule as a new version; history keeps the first one
        old = one(c, "select * from knowledge_versions v where item_id = (select item_id from knowledge_versions where id = %s) order by version desc limit 1", last)
        words = " ".join(x[2] for x in more)
        if words not in (old["content"].get("exceptions") or ""):
            new = insert(c, "knowledge_versions", **own(t), item_id=old["item_id"], version=old["version"] + 1, content=old["content"] | {"exceptions": ((old["content"].get("exceptions") or "") + " " + words).strip()}, **who)
            for x in rows(c, "select start_off, end_off, quote from citations where knowledge_version_id = %s and source_version_id = %s", old["id"], sv["id"]):
                cite(new["id"], (x["start_off"], x["end_off"], x["quote"]))
            for x in more:
                cite(new["id"], x)
            last = str(new["id"])
    found = listed("rules")
    for r in found if m.simulated else found[:model.MAX_RULES]:
        at = place(r)
        if not at:
            refused += 1   # a quote that is not in the source never becomes a rule
            continue
        if old := one(c, """select v.id from citations x join knowledge_versions v on v.id = x.knowledge_version_id where x.source_version_id = %s and x.start_off = %s and x.end_off = %s
            and v.author_label = %s order by v.version desc limit 1""", sv["id"], at[0], at[1], who["author_label"]):
            known += 1   # already proposed from these words, whatever the review said
            last = str(old["id"])
            continue
        text = {k: str(r.get(k) or "")[:2000] for k in ("interpretation", "conditions", "exceptions", "needs_clarification")}
        item = insert(c, "knowledge_items", **own(t), kind="rule", title_ar=str(r.get("title_ar") or at[2])[:200], title_en=str(r.get("title_en") or at[2])[:200], category="entry")
        v = insert(c, "knowledge_versions", **own(t), item_id=item["id"], version=1, content=text, **who)
        cite(v["id"], at)
        for x in listed("exception_quotes", r):
            if y := place(x):
                cite(v["id"], y)
            else:
                refused += 1
        made.append(str(item["id"]))
        last = str(v["id"])
    b = cp["batch"] + 1
    left = len({p["id"] for x in todo[b:] for p in x})
    log(c, t, "extracted", rules=len(made), refused=refused, sent=len(ids), left_out=left)
    cp = {"batch": b, "items": cp["items"] + made, "refused": cp["refused"] + refused, "known": cp["known"] + known, "last": last}
    out = {"items": cp["items"], "refused_quotes": cp["refused"], "known_rules": cp["known"], "passages_sent": len(ps) - left, "passages_left_out": left, "simulated": m.simulated, "complete": b == len(todo)}
    if b < len(todo):   # what is done so far stays visible, marked as partial, if the work stops here
        c.execute("update tasks set progress = %s, output = %s::jsonb where id = %s", (b / len(todo), json.dumps(out), t["id"]))
        return cp
    return "done", out


def h_case(c, t, cp):
    """Decide a hidden case. Only visible bars are read; the answer table is not touched before the decision is stored."""
    case = _get(c, t, "cases", t["input"]["case_id"])
    acting = _version(c, t, t["input"]["version_id"])
    declared = _version(c, t, t["input"].get("declared_version_id") or t["input"]["version_id"])
    ins = one(c, "select * from instruments where id = %s", case["instrument_id"])
    bars, ctx = [Bar(*b) for b in case["bars"]], [Bar(*b) for b in case["context"]]
    cut = int(case["cutoff"].timestamp())
    d = dsl.evaluate(acting["spec"], bars, ctx, cut, float(ins["tick"]))
    cites = [r["id"] for r in rows(c, """select p.id from strategy_rules sr join citations ci on ci.knowledge_version_id = sr.knowledge_version_id
        join passages p on p.source_version_id = ci.source_version_id and p.start_off <= ci.start_off and p.end_off >= ci.end_off where sr.strategy_version_id = %s""", declared["id"])]
    track = "retest" if t["kind"] == "case.retest" else "case"
    dec = insert(c, "decisions", **own(t), track=track, case_id=case["id"], instrument_id=ins["id"], strategy_version_id=declared["id"], cutoff=case["cutoff"], verdict=d.verdict, reason=d.reason, params=d.params, evidence=d.evidence, passages=cites,
                 inputs_hash=dsl.inputs_hash(acting["spec"], bars, ctx, cut), engine_version=dsl.ENGINE_VERSION, task_id=t["id"])
    # Departing from the version under test is an error in that test, even when the trade would have won.
    expected = dsl.evaluate(declared["spec"], bars, ctx, cut, float(ins["tick"]))
    ref = one(c, "select * from case_outcomes where case_id = %s", case["id"])
    broke = expected.verdict != d.verdict
    wrong = ref["reference_verdict"] not in ("unlabelled", d.verdict)
    if t["kind"] == "case.retest":
        f = _get(c, t, "findings", t["input"]["finding_id"])
        c.execute("update findings set status = %s, retest_decision_id = %s where id = %s", ("open" if wrong or broke else "retested", dec["id"], f["id"]))
    elif broke or wrong:
        insert(c, "findings", "on conflict (decision_id, category) do nothing", **own(t), decision_id=dec["id"], category="application" if broke else "understanding",
               note=json.dumps({"expected": expected.verdict if broke else ref["reference_verdict"], "got": d.verdict}), author="agent")
    return "done", {"decision_id": str(dec["id"]), "verdict": d.verdict, "violation": broke, "matches_reference": None if ref["reference_verdict"] == "unlabelled" else not wrong}


def h_import(c, t, cp):
    """CSV of 5-minute or daily candles: time,open,high,low,close,volume with time in ISO 8601 including an offset."""
    i = t["input"]
    conn = _get(c, t, "connections", i["connection_id"])
    if conn["provider_key"] != "file_import":
        raise Refused("import.wrong_connection")
    ins = _get(c, t, "instruments", i["instrument_id"])
    ex, sec = exchange(c, ins["exchange_id"]), {"5m": 300, "1d": 86400}[i["tf"]]
    good, bad, outside = [], 0, 0
    now = datetime.now(UTC)
    for r in csv.DictReader(io.StringIO(i["csv"])):
        try:
            at = datetime.fromisoformat(r["time"].strip())
            if at.tzinfo is None:
                raise ValueError
            o, h, lo, cl = (float(r[k]) for k in ("open", "high", "low", "close"))
            v = float(r["volume"]) if (r.get("volume") or "").strip() else None
            if not (lo > 0 and h >= max(o, cl, lo) and lo <= min(o, cl)):
                raise ValueError
        except (KeyError, ValueError, TypeError, AttributeError):
            bad += 1
            continue
        s = ex.session(ex.local_date(at))
        if not s or not s[0] <= at < s[1] and i["tf"] != "1d":
            outside += 1
            continue
        a, b = (s[0], s[1]) if i["tf"] == "1d" else (at, at + timedelta(seconds=sec))
        if b > now:
            outside += 1
            continue
        good.append((a, b, o, h, lo, cl, v))
    dup = 0
    for a, b, o, h, lo, cl, v in good:
        dup += 1 - c.execute("""insert into candles (owner_id, space, instrument_id, connection_id, tf, open_ts, close_ts, arrived_at, o, h, l, c, v, delayed) values (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,true)
            on conflict do nothing""", (t["owner_id"], t["space"], ins["id"], conn["id"], i["tf"], a, b, b, o, h, lo, cl, v)).rowcount
    if len(good) > dup:
        markets = sorted({*conn["config"].get("markets", []), ins["exchange_id"]})
        c.execute("update connections set status = 'connected', last_ok_at = now(), last_checked_at = now(), last_error = null, config = config || %s::jsonb, capabilities = capabilities || %s::jsonb where id = %s", (json.dumps({"markets": markets}), json.dumps({"markets": markets}), conn["id"]))
        insert(c, "instrument_aliases", "on conflict (connection_id, provider_symbol) do nothing", **own(t), instrument_id=ins["id"], connection_id=conn["id"], provider_symbol=f"{ins['symbol']}@{ins['exchange_id']}")
        insert(c, "routes", "on conflict (owner_id, space, exchange_id, mode) do nothing", **own(t), exchange_id=ins["exchange_id"], primary_id=conn["id"])
    return "done", {"stored": len(good) - dup, "duplicates": dup, "invalid": bad, "outside_session": outside}


def h_session(c, t, cp):
    i = t["input"]
    if not one(c, "select 1 from routes where owner_id = %s and space = %s and exchange_id = %s and mode in ('any', 'replay')", t["owner_id"], t["space"], i["exchange_id"]):
        raise Refused("session.no_route")
    try:
        r = sessions.start(c, own(t), i["exchange_id"], date.fromisoformat(i["date"]), "replay", float(i.get("speed", 300)), key=f"replay:{t['id']}")
    except ValueError as e:
        raise Refused(str(e)) from None
    return "done", {"session_id": str(r["id"])}


def h_case_build(c, t, cp):
    """Turn stored candles into a hidden-answer case. Nobody has labelled it, so only the later prices can be revealed."""
    ins = _get(c, t, "instruments", t["input"]["instrument_id"])
    ex, cut = exchange(c, ins["exchange_id"]), datetime.fromisoformat(t["input"]["cutoff"])
    day = ex.local_date(cut)
    if cut.tzinfo is None or not any(e == int(cut.timestamp()) for _, e in ex.grid(day, 900)):
        raise Refused("case.cutoff_not_on_bar")
    days = [*ex.previous_sessions(day, 3), day]
    bars, ctx = [], []
    for d in days:
        bars += aggregate(experiments.stored_day(c, own(t), ins["id"], ex, d), ex.grid(d, 900))
    for r in rows(c, "select distinct on (open_ts) * from candles where instrument_id = %s and tf = '1d' and close_ts <= %s order by open_ts", ins["id"], cut):
        ctx.append([int(r["open_ts"].timestamp()), int(r["close_ts"].timestamp()), *(float(r[k]) if r[k] is not None else None for k in "ohlcv")])
    seen = [b for b in bars if b.end <= cut.timestamp()]
    if all(b.missing for b in seen):
        raise Refused("lab.no_data")
    title = f"{ins['symbol']} {cut.isoformat()}"
    case = insert(c, "cases", **own(t), instrument_id=ins["id"], title_ar=title, title_en=title, timeframe="15m", cutoff=cut, bars=[list(b) for b in seen], context=ctx[-12:], data_origin="synthetic" if t["space"] == "sandbox" else "imported")
    insert(c, "case_outcomes", **own(t), case_id=case["id"], reference_verdict="unlabelled", reference_reason="unlabelled", reference_ar="لا توجد إجابة مرجعية لهذه الحالة.", reference_en="This case has no reference answer.", future_bars=[list(b) for b in bars if b.end > cut.timestamp()])
    return "done", {"case_id": str(case["id"])}


def h_snapshot(c, t, cp):
    i = t["input"]
    s = experiments.build_snapshot(c, own(t), i["exchange_id"], date.fromisoformat(i["from"]), date.fromisoformat(i["to"]), i["name"])
    return "done", {"snapshot_id": str(s["id"])}


def h_experiment(c, t, cp):
    i = t["input"]
    snap = _get(c, t, "snapshots", i["snapshot_id"])
    if not cp:
        vs = [_version(c, t, v) for v in i["version_ids"]]
        if any(snap["exchange_id"] not in v["scope"]["exchanges"] for v in vs):
            raise Refused("lab.wrong_market")
        # a version built on a rule that is not accepted cannot enter a formal evaluation
        for v in vs:
            if one(c, """select 1 from strategy_rules sr where sr.strategy_version_id = %s and coalesce((select r.verdict from reviews r where r.knowledge_version_id = sr.knowledge_version_id order by created_at desc, id limit 1), 'pending') <> 'accepted'""", v["id"]):
                raise Refused("lab.rule_not_accepted")
        exp = experiments.create_experiment(c, own(t), t["id"], i.get("name") or "Comparison", "comparison", snap, i["split"], [v["id"] for v in vs], i.get("baseline_id"))
        log(c, t, "experiment_started", experiment_id=str(exp["id"]))
        return {"exp": str(exp["id"]), "i": 0}
    exp = one(c, "select * from experiments where id = %s", cp["exp"])
    nxt = experiments.compare_step(c, own(t), exp, snap, cp)
    return nxt or ("done", {"experiment_id": cp["exp"]})


def h_discover(c, t, cp):
    nxt = experiments.discover(c, t, cp)
    if nxt:
        log(c, t, "discovery_step", step=nxt["step"], i=nxt["i"])
        return nxt
    return "done", {"versions": cp["new"], "experiment_id": cp["exp"]}


def h_assignment(c, t, cp):
    """Understand the text, then run the named jobs one after another as ordinary tasks and report on them."""
    if "steps" in cp and not cp.get("ask"):
        return _follow(c, t, cp)
    asked = t["max_attempts"] != cp.get("seen", t["max_attempts"])   # the owner pressed retry since
    if "steps" in cp:   # a model read this text, so the owner confirms the reading before anything starts
        if not asked:
            raise Blocked("assignment.confirm")
        return {k: v for k, v in cp.items() if k != "ask"}
    if "stop" in cp and "reading" not in cp and not asked:
        raise (Refused if cp["stop"] in ("assignment.no_real_orders", "assignment.owner_only") else Blocked)(cp["stop"])
    text, now = str(t["input"].get("text") or ""), datetime.now(UTC)
    if "reading" not in cp:
        got = assignments.read(c, t, text, now) | {"seen": t["max_attempts"]}
        if got.get("stop") != "assignment.unclear" or t["space"] == "sandbox":
            return got   # stored first, so the page shows what was and was not understood
        return got | {"reading": True}
    m = model.for_owner(c, own(t))
    if not m:
        raise Blocked("model.not_connected")   # free wording needs a model; the listed wordings do not
    paid = cp["reading"] if isinstance(cp["reading"], dict) else {}
    if nxt := may_send(c, t, paid, m, m.estimate(len(text) + len(model.READER))):
        return cp | {"reading": nxt}
    reply, _, stop = send(c, t, paid, m, lambda: m.commands(text), {"purpose": "assignment", "chars": len(text)})
    if stop:
        return cp | {"reading": paid | {"stopped": stop}}
    lines = reply.get("commands")
    lines = "\n".join(x for x in lines if isinstance(x, str)) if isinstance(lines, list) else ""
    got = assignments.read(c, t, lines, now)
    return got | {"seen": t["max_attempts"]} | ({"ask": True} if "steps" in got else {})


def _follow(c, t, cp):
    done = 0
    for i, s in enumerate(cp["steps"]):
        key = f"step:{t['id']}:{i}"
        x = one(c, "select id, status from tasks where owner_id = %s and space = %s and idempotency_key = %s", t["owner_id"], t["space"], key)
        if not x:
            x = insert(c, "tasks", **own(t), kind=s["kind"], input=s["input"], idempotency_key=key)
            log(c, t, "step_started", kind=s["kind"], about=s["about"])
            return cp | {"steps": [y | {"task_id": str(x["id"])} if y is s else y for y in cp["steps"]], "wait": 2}
        if x["status"] == "blocked":
            raise Blocked("assignment.step_blocked")
        if x["status"] in ("failed", "cancelled"):
            raise Refused("assignment.step_failed")
        if x["status"] != "done":
            return cp | {"wait": 2}
        done += 1
        c.execute("update tasks set progress = %s where id = %s", (done / len(cp["steps"]), t["id"]))
    return "done", {"steps_done": done}


HANDLERS = {"sandbox.seed": h_seed, "connection.test": h_connection, "connection.sign_in": h_sign_in, "connection.signed_in": h_signed_in, "connection.forget": h_forget, "rule.extract": h_extract, "case.decide": h_case, "case.retest": h_case, "candles.import": h_import, "session.start": h_session, "case.build": h_case_build,
            "snapshot.build": h_snapshot, "experiment.run": h_experiment, "strategy.discover": h_discover, "assignment": h_assignment,
            "agent.assess": agents.h_assess, "agent.session": agents.h_session, "agent.resume": agents.h_resume, "agent.compare": agents.h_compare, "agent.study": study.h_study, "agent.library": library_test.h_test}


def _get(c, t, table, rid):
    r = one(c, f"select * from {table} where id = %s and owner_id = %s and space = %s", rid, t["owner_id"], t["space"])
    if not r:
        raise Refused("task.record_not_found")
    return r


def _version(c, t, vid):
    return _get(c, t, "strategy_current", vid)


def run_one(c, worker: str, now: datetime | None = None) -> str | None:
    """Claim one task and run a single step of it. User tasks go before background exploration."""
    now = now or datetime.now(UTC)
    with c.transaction():
        t = one(c, """select * from tasks where (status = 'queued' or (status = 'running' and lease_until < %s)) and run_after <= %s
                      order by exploration, run_after, created_at limit 1 for update skip locked""", now, now)
        if not t:
            return None
        fresh = t["status"] == "running"   # the lease ran out: the previous worker died mid-step
        if t["attempts"] + fresh >= t["max_attempts"]:
            _finish(c, t, "failed", error="task.too_many_attempts")
            return t["kind"]
        t = one(c, "update tasks set status = 'running', attempts = attempts + %s, lease_until = %s, lease_by = %s, started_at = coalesce(started_at, %s), updated_at = %s where id = %s returning *", int(fresh), now + LEASE, worker, now, now, t["id"])
        if fresh:
            log(c, t, "recovered_after_stop")
    try:
        with c.transaction():
            live = one(c, "select status from tasks where id = %s for update", t["id"])
            if live["status"] != "running":
                return t["kind"]
            out = HANDLERS[t["kind"]](c, t, t["checkpoint"])
            if isinstance(out, tuple):
                _finish(c, t, "done", output=out[1])
            else:
                wait = timedelta(seconds=out.pop("wait", 0))   # a task that waits for another one lets the queue move on
                c.execute("update tasks set checkpoint = %s::jsonb, status = 'queued', lease_until = null, run_after = greatest(run_after, %s), updated_at = now() where id = %s", (json.dumps(out), now + wait if wait else t["run_after"], t["id"]))
    except Blocked as e:
        with c.transaction():
            c.execute("update tasks set status = 'blocked', block_code = %s, lease_until = null, updated_at = now() where id = %s", (e.code, t["id"]))
            log(c, t, "blocked", why=e.code)
    except Refused as e:
        with c.transaction():
            _finish(c, t, "failed", error=e.code)
    except Exception as e:  # kept short on purpose: messages can contain private content
        with c.transaction():
            n = t["attempts"] + 1
            if n >= t["max_attempts"]:
                _finish(c, t, "failed", error=f"internal:{type(e).__name__}")
            else:
                c.execute("update tasks set status = 'queued', attempts = %s, lease_until = null, run_after = %s, error_code = %s, updated_at = now() where id = %s", (n, now + timedelta(seconds=5 * 2**n), f"internal:{type(e).__name__}", t["id"]))
                log(c, t, "retry_scheduled", error=type(e).__name__)
    return t["kind"]


def _finish(c, t, status, output=None, error=None):
    c.execute("update tasks set status = %s, output = %s::jsonb, error_code = %s, progress = %s, lease_until = null, finished_at = now(), updated_at = now() where id = %s",
              (status, json.dumps(output) if output is not None else None, error, 1 if status == "done" else 0, t["id"]))
    log(c, t, status, **({"error": error} if error else {}))
    if status == "failed":
        alert(c, own(t), "warning", "task_failed", f"task:{t['id']}:{t['attempts']}", "sandbox" if t["space"] == "sandbox" else "work", {"kind": t["kind"], "error": error}, f"agent/{t['id']}")
