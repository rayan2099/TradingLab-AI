"""Strategy rules as data, and one deterministic evaluator used by cases, sessions and experiments.

A condition has a role:
  context  higher-timeframe background, known before the session
  trigger  the event that starts an investigation
  confirm  what must also hold when the trigger fires

Verdicts: wait (no trigger), reject (trigger fired, a condition failed), abstain (needed data is
missing), qualified. The evaluator sees only completed bars that closed at or before the cutoff.
This release is long-only."""
import hashlib
import json
from dataclasses import dataclass, field

from .bars import Bar

ENGINE_VERSION = "1.0.0"


class SpecError(ValueError):
    pass


class Missing(Exception):
    def __init__(self, what: str):
        self.what = what


@dataclass
class Decision:
    verdict: str
    reason: str
    params: dict
    evidence: list[dict]
    stop: float | None = None
    target_r: float | None = None
    max_bars: int = 0
    component: str | None = None
    signal_end: int = 0
    extra: dict = field(default_factory=dict)


def _tail(bars: list[Bar], i: int, n: int) -> list[Bar]:
    """n bars before index i, all present."""
    if i < n:
        raise Missing("history")
    out = bars[i - n:i]
    if any(b.missing for b in out):
        raise Missing("bars")
    return out


def _now(bars, i):
    if i < 0 or bars[i].missing:
        raise Missing("bars")
    return bars[i]


def _sma(bars, i, n):
    return sum(b.c for b in [*_tail(bars, i, n - 1), _now(bars, i)]) / n


def _atr(bars, i, n):
    w = [*_tail(bars, i, n), _now(bars, i)]
    return sum(max(b.h, p.c) - min(b.l, p.c) for p, b in zip(w, w[1:], strict=False)) / n


def _breakout(p, bars, i, ctx):
    ref = max(b.h for b in _tail(bars, i, p["n"]))
    b = _now(bars, i)
    return b.c > ref, b.c, ref


def _volume(p, bars, i, ctx):
    b, w = _now(bars, i), _tail(bars, i, p["n"])
    if b.v is None or any(x.v is None for x in w):
        raise Missing("volume")
    avg = sum(x.v for x in w) / len(w)
    ratio = b.v / avg if avg else 0.0
    return ratio >= p["min"], ratio, p["min"]


def _ctx_sma(p, bars, i, ctx):
    if len(ctx) < p["n"]:
        raise Missing("context")
    ref = _sma(ctx, len(ctx) - 1, p["n"])
    return ctx[-1].c > ref, ctx[-1].c, ref


def _ctx_sma_below(p, bars, i, ctx):
    ok, a, b = _ctx_sma(p, bars, i, ctx)
    return not ok, a, b


def _strong_close(p, bars, i, ctx):
    b = _now(bars, i)
    pos = (b.c - b.l) / (b.h - b.l) if b.h > b.l else 0.0
    return b.c > b.o and pos >= p["min"], pos, p["min"]


def _drop(p, bars, i, ctx):
    w = _tail(bars, i, p["n"])
    b = _now(bars, i)
    change = (b.c / w[0].c - 1) * 100
    return change <= -p["pct"], change, -p["pct"]


def _above_sma(p, bars, i, ctx):
    ref = _sma(bars, i, p["n"])
    return _now(bars, i).c > ref, _now(bars, i).c, ref


def _calm(p, bars, i, ctx):
    b = _now(bars, i)
    pct = _atr(bars, i, p["n"]) / b.c * 100
    return pct <= p["max_pct"], pct, p["max_pct"]


CONDITIONS = {
    "close_above_prior_high": (_breakout, {"n": (2, 200)}),
    "volume_ratio_min": (_volume, {"n": (2, 200), "min": (0.1, 20)}),
    "context_above_average": (_ctx_sma, {"n": (2, 100)}),
    "context_below_average": (_ctx_sma_below, {"n": (2, 100)}),
    "strong_close": (_strong_close, {"min": (0, 1)}),
    "drop_from_recent": (_drop, {"n": (2, 200), "pct": (0.05, 50)}),
    "above_average": (_above_sma, {"n": (2, 200)}),
    "calm_range": (_calm, {"n": (2, 100), "max_pct": (0.01, 50)}),
}


def _check_condition(c: dict):
    if c.get("type") not in CONDITIONS:
        raise SpecError(f"unknown condition {c.get('type')}")
    for k, (lo, hi) in CONDITIONS[c["type"]][1].items():
        x = c.get(k)
        if not isinstance(x, (int, float)) or isinstance(x, bool) or not lo <= x <= hi or (k == "n" and x != int(x)):
            raise SpecError(f"{c['type']}.{k} must be between {lo} and {hi}")


def validate(spec: dict) -> dict:
    if spec.get("tf") not in ("5m", "15m", "1h"):
        raise SpecError("tf must be 5m, 15m or 1h")
    if "combine" in spec:
        if spec["combine"] not in ("any", "all", "regime") or len(spec.get("components", [])) < 2:
            raise SpecError("a hybrid needs a combine mode and at least two components")
        keys = [c["key"] for c in spec["components"]]
        if len(set(keys)) != len(keys):
            raise SpecError("component keys must differ")
        for c in spec["components"]:
            validate(c["spec"])
            if "combine" in c["spec"] or c["spec"]["tf"] != spec["tf"]:
                raise SpecError("components must be simple and share the timeframe")
        if spec["combine"] == "regime":
            _check_condition(spec.get("regime") or {})
            if spec.get("if_true") not in keys or spec.get("if_false") not in [*keys, None]:
                raise SpecError("regime must point at components")
        return spec
    roles = [c.get("role") for c in spec.get("conditions", [])]
    if "trigger" not in roles or any(r not in ("trigger", "confirm", "context") for r in roles):
        raise SpecError("conditions need roles and at least one trigger")
    if len({c.get("id") for c in spec["conditions"]}) != len(roles):
        raise SpecError("condition ids must differ")
    for c in spec["conditions"]:
        _check_condition(c)
    stop = spec.get("stop", {})
    if stop.get("type") == "signal_low":
        if not 0 <= stop.get("ticks", -1) <= 1000:
            raise SpecError("stop.ticks")
    elif stop.get("type") != "atr" or not (2 <= stop.get("n", 0) <= 100 and 0.1 <= stop.get("mult", 0) <= 20):
        raise SpecError("stop")
    if not 0.1 <= spec.get("target_r", 0) <= 50 or not 1 <= spec.get("max_bars", 0) <= 1000:
        raise SpecError("target_r or max_bars")
    return spec


def spec_hash(spec: dict) -> str:
    return hashlib.sha256(json.dumps(spec, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _measure(c, bars, i, ctx) -> dict:
    row = {"id": c.get("id", c["type"]), "role": c.get("role", "regime"), "type": c["type"], "params": {k: c[k] for k in CONDITIONS[c["type"]][1]}}
    try:
        ok, value, ref = CONDITIONS[c["type"]][0](c, bars, i, ctx)
        return row | {"state": "met" if ok else "unmet", "value": round(value, 6), "threshold": round(ref, 6)}
    except Missing as m:
        return row | {"state": "missing", "missing": m.what}


def evaluate(spec: dict, bars: list[Bar], ctx: list[Bar], cutoff: int, tick: float, i: int | None = None) -> Decision:
    """Decide using bars[..i]. Raises if any visible input closed after the cutoff."""
    i = len(bars) - 1 if i is None else i
    if (i >= 0 and bars[i].end > cutoff) or (ctx and ctx[-1].end > cutoff):
        raise AssertionError("look-ahead: input closed after the cutoff")
    if "combine" in spec:
        return _combine(spec, bars, ctx, cutoff, tick, i)
    ev = [_measure(c, bars, i, ctx) for c in spec["conditions"]]
    trig = [e for e in ev if e["role"] == "trigger"]
    rest = [e for e in ev if e["role"] != "trigger"]
    end = bars[i].end if i >= 0 else cutoff

    def out(verdict, reason, e=None, **kw):
        return Decision(verdict, reason, {"condition": e["type"], "id": e["id"]} if e else {}, ev, signal_end=end, **kw)

    for e in trig:
        if e["state"] == "missing":
            return out("abstain", "data." + e["missing"], e)
    for e in trig:
        if e["state"] == "unmet":
            return out("wait", "trigger_not_met", e)
    for e in rest:
        if e["state"] == "missing":
            return out("abstain", "data." + e["missing"], e)
    for e in rest:
        if e["state"] == "unmet":
            return out("reject", "condition_failed", e)
    s = spec["stop"]
    try:
        stop = bars[i].l - s["ticks"] * tick if s["type"] == "signal_low" else bars[i].c - s["mult"] * _atr(bars, i, s["n"])
    except Missing as m:
        return Decision("abstain", "data." + m.what, {}, ev, signal_end=end)
    if stop <= 0 or stop >= bars[i].c:
        return Decision("reject", "invalid_stop", {}, ev, signal_end=end)
    return out("qualified", "all_conditions_met", stop=round(round(stop / tick) * tick, 8), target_r=spec["target_r"], max_bars=spec["max_bars"])


def _combine(spec, bars, ctx, cutoff, tick, i) -> Decision:
    parts = {}
    end = bars[i].end if i >= 0 else cutoff
    if spec["combine"] == "regime":
        gate = _measure(spec["regime"] | {"id": "regime"}, bars, i, ctx)
        if gate["state"] == "missing":
            return Decision("abstain", "data." + gate["missing"], {"condition": gate["type"], "id": "regime"}, [gate], signal_end=end)
        key = spec["if_true"] if gate["state"] == "met" else spec["if_false"]
        if key is None:
            return Decision("wait", "regime_off", {}, [gate], signal_end=end)
        d = evaluate(next(c["spec"] for c in spec["components"] if c["key"] == key), bars, ctx, cutoff, tick, i)
        d.evidence, d.component = [gate, *({**e, "component": key} for e in d.evidence)], key
        return d
    for c in spec["components"]:
        parts[c["key"]] = evaluate(c["spec"], bars, ctx, cutoff, tick, i)
    ev = [{**e, "component": k} for k, d in parts.items() for e in d.evidence]
    ordered = list(parts.items())
    pick = lambda v: next(((k, d) for k, d in ordered if d.verdict == v), None)  # noqa: E731
    order = ("qualified", "abstain", "reject", "wait") if spec["combine"] == "any" else ("abstain", "wait", "reject", "qualified")
    key, d = next(x for x in (pick(v) for v in order) if x)
    return Decision(d.verdict, d.reason, d.params, ev, d.stop, d.target_r, d.max_bars, key, end,
                    {"agreeing": [k for k, x in ordered if x.verdict == "qualified"]})


def inputs_hash(spec: dict, bars: list[Bar], ctx: list[Bar], cutoff: int) -> str:
    return hashlib.sha256(json.dumps([ENGINE_VERSION, spec, [list(b) for b in bars], [list(b) for b in ctx], cutoff], sort_keys=True).encode()).hexdigest()


def diff(old: dict, new: dict) -> list[dict]:
    """Human-readable differences between two simple specs."""
    if "combine" in old or "combine" in new:
        return [{"op": "combined"}]
    a, b = ({c["id"]: c for c in s["conditions"]} for s in (old, new))
    out = [{"op": "removed", "condition": a[k]} for k in a if k not in b]
    out += [{"op": "added", "condition": b[k]} for k in b if k not in a]
    out += [{"op": "changed", "from": a[k], "to": b[k]} for k in a if k in b and a[k] != b[k]]
    out += [{"op": "changed", "field": f, "from": old[f], "to": new[f]} for f in ("tf", "stop", "target_r", "max_bars") if old[f] != new[f]]
    return out
