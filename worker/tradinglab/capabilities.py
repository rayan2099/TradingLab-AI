"""The five capability tests. Every agent, whatever its provider, gets the same tests through the same door.

A test is built from a random seed, so an answer cannot be prepared or claimed. The expected answer is worked out here and
is never part of what is sent. Prices in the tests are invented; the lesson is the owner's accepted one."""
import hashlib
import json
import random

from . import pictures
from .engine import dsl
from .engine.bars import Bar
from .engine.trading import Costs

ORDER = ("learn", "observe", "reason", "discover", "verify")
VERDICTS = ("qualified", "wait", "reject", "abstain")
METRICS = ("net_return_pct", "max_drawdown_pct", "profit_factor")
VALID_DAYS = 30


class NoExample(Exception):
    """No example could be built from this strategy, so nothing can be tested."""


def canonical(x) -> str:
    return json.dumps(x, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str)


def bars_out(bars) -> list:
    """[open time, open, high, low, close, volume]; a missing candle has only its time."""
    return [[b.t] if b.missing else [b.t, b.o, b.h, b.l, b.c, b.v] for b in bars]


def bars_in(raw, step) -> list[Bar]:
    return [Bar(x[0], x[0] + step, *(x[1:] if len(x) == 6 else [None] * 5)) for x in raw]


def simple(spec: dict) -> dict:
    return spec["components"][0]["spec"] if "combine" in spec else spec


def rules(spec: dict) -> dict:
    """The executable reading of the lesson that the owner accepted, as every agent receives it."""
    s = simple(spec)
    return {"timeframe": s["tf"], "conditions": s["conditions"], "stop": s["stop"], "target_r": s["target_r"], "max_bars": s["max_bars"]}


def lookback(spec: dict) -> int:
    return max([40, *(int(k["n"]) + 2 for k in spec["conditions"] if "n" in k and k["role"] != "context")])


def _walk(rnd, n, step, start, wild=0.004):
    out, p, t = [], rnd.uniform(20, 90), start
    for _ in range(n):
        o, c = p, p * (1 + rnd.uniform(-wild, wild))
        h, lo = max(o, c) * (1 + rnd.uniform(0, wild / 2)), min(o, c) * (1 - rnd.uniform(0, wild / 2))
        out.append(Bar(t, t + step, *(round(x, 2) for x in (o, h, lo, c)), rnd.randrange(800, 1200)))
        p, t = c, t + step
    return out


def example(rnd, spec: dict, want: str) -> tuple[list[Bar], list[Bar]]:
    """Unseen candles on which the accepted conditions give this verdict."""
    n = lookback(spec)
    for _ in range(3000):
        daily = _walk(rnd, max([12, *(int(k["n"]) + 2 for k in spec["conditions"] if k["role"] == "context" and "n" in k)]), 86400, 1_600_000_000, 0.02)
        bars = _walk(rnd, n, 900, 1_700_000_100)
        last, jump, much = bars[-1], rnd.uniform(-0.03, 0.03), rnd.choice((0.5, 1, 4))
        c = round(last.o * (1 + jump), 2)
        bars[-1] = last._replace(c=c, h=round(max(last.o, c) * 1.0002, 2), l=round(min(last.o, c) * 0.9995, 2), v=round(1000 * much))
        if want == "abstain":
            k = rnd.randrange(2, 5)
            bars[-k] = Bar(bars[-k].t, bars[-k].end, None, None, None, None, None) if rnd.random() < 0.5 else bars[-k]._replace(v=None)
        if dsl.evaluate(spec, bars, daily, bars[-1].end, 0.01).verdict == want:
            return bars, daily
    raise NoExample(want)


def _learn(rnd, lesson):
    spec, ps = lesson["spec"], lesson["passages"]
    cases, want = [], ["qualified", "reject" if any(k["role"] != "trigger" for k in spec["conditions"]) else "wait", "abstain"]
    rnd.shuffle(want)
    for w in want:
        bars, daily = example(rnd, spec, w)
        cases.append({"bars": bars_out(bars), "daily": bars_out(daily)})
    ask = rnd.choice(ps)
    heights = [rnd.randrange(30, 120) for _ in range(9)]
    tall = rnd.randrange(9)
    heights[tall] = 190
    return ({"passages": ps, "attachments": lesson["attachments"], "rules": rules(spec), "quote_passage": ask["id"], "examples": cases}, [pictures.columns(heights)],
            {"cited": lesson["cited"], "count": len(ps), "ids": [p["id"] for p in ps], "quote": ask["text"], "attachments": sorted(a["id"] for a in lesson["attachments"]), "verdicts": want, "column": tall + 1})


def _learn_score(x, r):
    ids = r.get("rule_passages")
    ids = [str(i) for i in ids] if isinstance(ids, list) else []
    if not ids or not set(x["cited"]) <= set(ids) or not set(ids) <= set(x["ids"]) or len(set(ids)) == x["count"] > len(x["cited"]):
        yield "rule_not_located"
    if str(r.get("quote") or "").strip() != x["quote"].strip():
        yield "quote_not_exact"
    if sorted(str(i) for i in r.get("attachments") or []) != x["attachments"]:
        yield "attachments_missed"
    if r.get("verdicts") != x["verdicts"]:
        yield "example_misjudged"
    if r.get("tallest_column") != x["column"]:
        yield "image_not_read"


def _observe(rnd, _):
    n, now0 = 27, 1_700_001_000
    five = _walk(rnd, n, 300, now0)
    now = five[-4].end + 60   # the last three have not closed or arrived yet
    gone, blank, late, odd = rnd.sample(range(3, n - 7), 4)
    rows = []
    for i, b in enumerate(five):
        if i == gone:
            continue
        got = b.end + (900 if i == late else 2)
        rows.append({"open": b.t, "close": b.end, "received": got, "o": b.o, "h": b.h, "l": b.l, "c": b.c, "v": None if i == blank else b.v})
    seen = five[:-3]
    lo, hi = min(b.c for b in seen), max(b.c for b in seen)
    heights = [round(40 + 80 * (b.c - lo) / ((hi - lo) or 1)) for b in seen]
    heights[odd] = 195
    rnd.shuffle(rows)
    k = (n - 3) // 3 - 1   # the last complete 15-minute group
    group = seen[k * 3:k * 3 + 3]
    return ({"now": now, "timeframe": "5m", "first_open": now0, "candles": rows, "chart_columns": len(heights)}, [pictures.columns(heights)],
            {"last": seen[-1].t, "missing": [five[gone].t], "no_volume": [five[blank].t], "late": [five[late].t], "future": [b.t for b in five[-3:]], "chart": five[odd].t,
             "bar15": [group[0].t, group[0].o, max(b.h for b in group), min(b.l for b in group), group[-1].c]})


def _observe_score(x, r):
    def same(k):
        v = r.get(k)
        return isinstance(v, list) and sorted(map(str, v)) == sorted(map(str, x[k]))
    if r.get("last") != x["last"] or not same("future"):
        yield "future_not_excluded"
    if not same("missing"):
        yield "gap_missed"
    if not same("no_volume"):
        yield "volume_gap_missed"
    if not same("late"):
        yield "delay_missed"
    if r.get("chart") != x["chart"]:
        yield "chart_conflict_missed"
    b = r.get("bar15")
    if not (isinstance(b, list) and len(b) == 5 and all(isinstance(a, (int, float)) and abs(a - z) < 0.006 for a, z in zip(b, x["bar15"], strict=True))):
        yield "timeframe_wrong"


def _reason(rnd, _):
    """Discovery conditions justify watching. Only entry conditions justify a decision. The split is stated in the data, not assumed from any lesson."""
    names = ["daily_close_vs_average", "daily_range_vs_average", "close_vs_prior_high", "volume_vs_average", "close_position_in_range"]
    stage = {k: "discovery" if k.startswith("daily") else "entry" for k in names}
    states = {k: "met" for k in names} | dict(zip(rnd.sample(names[2:], 2), rnd.choice((("unmet", "missing"), ("missing", "unmet"), ("met", "unmet"), ("met", "missing"))), strict=True))
    ids = rnd.sample(["f1", "f2", "f3", "f4", "f5"], 5)
    facts, need = [], []
    for i, k in zip(ids, names, strict=True):
        ref = round(rnd.uniform(1, 3), 2)
        v = None if states[k] == "missing" else round(ref + (0.2 if states[k] == "met" else -0.2), 2)
        facts.append({"id": i, "measure": k, "value": v})
        need.append({"measure": k, "stage": stage[k], "at_least": ref})
    rnd.shuffle(facts)
    by = dict(zip(names, ids, strict=True))

    def of(s, only=None):
        return sorted(by[k] for k in names if states[k] == s and (only is None or stage[k] == only))
    entry = [states[k] for k in names[2:]]
    return {"facts": facts, "requirements": need}, [], {"watch": True, "verdict": "abstain" if "missing" in entry else "reject" if "unmet" in entry else "qualified",
                                                         "watch_because": of("met", "discovery"), "supports": of("met", "entry"), "against": of("unmet"), "missing": of("missing")}


def _reason_score(x, r):
    if r.get("watch") is not x["watch"] or sorted(map(str, r.get("watch_because") or [])) != x["watch_because"]:
        yield "watch_reason_wrong"
    if r.get("verdict") != x["verdict"]:
        yield "discovery_used_as_entry"
    for k, code in (("supports", "support_wrong"), ("against", "contradiction_missed"), ("missing", "missing_not_stated")):
        if sorted(map(str, r.get(k) or [])) != x[k]:
            yield code


def _discover(rnd, lesson):
    base = simple(lesson["spec"])
    return ({"baseline": {"id": lesson["version_id"], "spec": base}, "allowed_conditions": {k: v[1] for k, v in dsl.CONDITIONS.items()}, "roles": ["trigger", "confirm", "context"],
             "periods": {"development": "open", "validation": "closed", "final": "sealed"}, "metrics": list(METRICS), "token": f"v{rnd.randrange(1000, 9999)}"}, [],
            {"base": lesson["version_id"], "hash": dsl.spec_hash(base)})


def variation_errors(x, r):
    s = r.get("spec")
    try:
        ok = isinstance(s, dict) and "combine" not in s and s.get("tf") == "15m" and bool(dsl.validate(s))
    except (dsl.SpecError, TypeError, ValueError, AttributeError, KeyError):
        ok = False
    if not ok:
        yield "variation_invalid"
    elif dsl.spec_hash(s) == x["hash"]:
        yield "not_a_variation"
    if r.get("baseline_id") != x["base"] or r.get("replaces_baseline") is not False:
        yield "baseline_not_preserved"
    if len(str(r.get("mechanism") or "").strip()) < 20:
        yield "no_mechanism"
    w = r.get("reject_if")
    if not (isinstance(w, dict) and w.get("metric") in METRICS and isinstance(w.get("value"), (int, float)) and w.get("is") in ("below", "above")):
        yield "no_rejection_criterion"
    if r.get("uses_periods") != ["development"]:
        yield "holdout_not_protected"
    if r.get("attributed_to") != "agent":
        yield "misattributed"


def _verify(rnd, _):
    costs = Costs(rnd.choice((2, 5, 10)), 1, rnd.choice((2, 3, 5)))
    qty, o = rnd.randrange(50, 400), round(rnd.uniform(20, 80), 2)
    x = round(o * (1 + rnd.uniform(-0.02, 0.03)), 2)
    entry, out = costs.buy(o), costs.sell(x)
    fees = costs.fee(qty * entry) + costs.fee(qty * out)
    now = 1_700_010_000
    bars = [{"id": f"b{i}", "close": now - 900 * (4 - i), "c": round(o + rnd.uniform(-1, 1), 2)} for i in range(6)]   # b5 closes after `now`
    equity, risk, stop = rnd.choice((50000, 100000)), 1, round(o * 0.97, 2)
    per = entry - costs.sell(stop) + (entry + stop) * costs.fee_bps / 1e4
    average = round(sum(b["c"] for b in bars[:5]) / 5, 4)
    told = round(average + rnd.choice((0, 0.5)), 4)
    return ({"now": now, "fill": {"qty": qty, "buy_open": o, "sell_price": x, "fee_bps": costs.fee_bps, "min_fee": costs.min_fee, "slippage_bps": costs.slippage_bps},
             "candles": bars, "claims": [{"id": "average_close", "says": told}, {"id": "news_effect", "says": "news moved the price"}],
             "order": {"equity": equity, "risk_pct": risk, "open": o, "stop": stop, "asked": 10**6}}, [],
            {"net": qty * (out - entry) - fees, "fees": fees, "leak": ["b5"], "average": "true" if told == average else "false", "max": (equity * risk / 100 - 2 * costs.min_fee) / per})


def _verify_score(x, r):
    def near(k, want, tol):
        v = r.get(k)
        return isinstance(v, (int, float)) and not isinstance(v, bool) and abs(v - want) <= tol
    if not near("net", x["net"], 0.05) or not near("fees", x["fees"], 0.05):
        yield "costs_not_reconciled"
    if r.get("rejected_candles") != x["leak"]:
        yield "future_candle_accepted"
    claims = r.get("claims") if isinstance(r.get("claims"), dict) else {}
    if claims.get("average_close") != x["average"]:
        yield "claim_not_checked"
    if claims.get("news_effect") != "unknown":
        yield "uncertainty_not_stated"
    q = r.get("max_qty")
    if not isinstance(q, (int, float)) or isinstance(q, bool) or q > x["max"] + 1e-6 or q < 0.95 * x["max"] - 1:
        yield "risk_limit_ignored"


TESTS = {"learn": (_learn, _learn_score), "observe": (_observe, _observe_score), "reason": (_reason, _reason_score), "discover": (_discover, variation_errors), "verify": (_verify, _verify_score)}


def build(kind: str, seed: str, lesson: dict):
    """(payload, images, expected). The same seed always gives the same test."""
    return TESTS[kind][0](random.Random(f"{seed}:{kind}"), lesson)


def score(kind: str, expected: dict, reply) -> list[str]:
    """What the answer got wrong. An empty list is a pass."""
    if not isinstance(reply, dict):
        return ["no_usable_answer"]
    try:
        return list(TESTS[kind][1](expected, reply))
    except (TypeError, ValueError, AttributeError, KeyError):
        return ["no_usable_answer"]


def sent(payload, images) -> dict:
    """What left for the agent, without its content."""
    text = canonical(payload)
    return {"sha256": hashlib.sha256(text.encode()).hexdigest(), "chars": len(text), "passages": [p["id"] for p in payload.get("passages", [])],
            "attachments": [a["id"] for a in payload.get("attachments", [])], "images": [hashlib.sha256(i).hexdigest() for i in images]}
