"""Portfolio backtest and evidence grading. Deterministic: same inputs, same result hash."""
import hashlib
import json
import random
from dataclasses import asdict, dataclass

from .bars import Bar
from .dsl import evaluate
from .trading import Book, Costs, exit_on, size_order


@dataclass
class Trade:
    symbol: str
    qty: float
    signal_at: int
    entry_at: int
    exit_at: int
    entry: float
    stop: float
    target: float
    exit: float
    exit_reason: str
    gross: float
    costs: float
    net: float
    r: float


def _alone(sig, bars, i, costs, last):
    """Result in R of taking one signal by itself, for judging signals that were not taken."""
    if i + 1 >= len(bars) or bars[i + 1].missing:
        return None
    entry = costs.buy(bars[i + 1].o)
    risk = entry - sig["stop"]
    if risk <= 0:
        return None
    for held, b in enumerate((b for b in bars[i + 1:] if not b.missing), 1):
        if x := exit_on(b, sig["stop"], entry + sig["r"] * risk, held, sig["max_bars"], b.end in last, costs):
            return round((x[0] - entry - (x[0] + entry) * costs.fee_bps / 1e4) / risk, 4)
    return None


def simulate(data: dict, spec: dict, costs: Costs, policy: dict, start: int, end: int, cash: float, seed: int = 7) -> dict:
    """data[symbol] = {bars, ctx, tick, lot}; data['_last'] = close times of each session's final bar.
    Bars before `start` serve as history only. Nothing after `end` is read."""
    last = data["_last"]
    books = {s: d for s, d in sorted(data.items()) if s != "_last"}
    for s, d in books.items():
        books[s] = d | {"bars": [b for b in d["bars"] if b.end <= end], "ctx": [b for b in d["ctx"] if b.end <= end]}
    steps = {}
    for s, d in books.items():
        for i, b in enumerate(d["bars"]):
            if b.t >= start:
                steps.setdefault(b.t, []).append((s, i, b))
    cash0, peak = cash, cash
    open_pos, pending, trades, curve, price = {}, {}, [], [], {}
    counts = {"qualified": 0, "reject": 0, "abstain": 0, "refused": 0}
    refused, missed = {}, []
    day_start, day_key, cptr = cash, None, dict.fromkeys(books, 0)
    equity = lambda: cash + sum(p["qty"] * price[s] for s, p in open_pos.items())  # noqa: E731
    # Each step has one order of events for the whole portfolio: every open, then what happens inside the bars, then every close.
    # A bar's high, low or close can therefore never change an order, a quantity or a fill that came before it in another symbol.
    for t0, bars in sorted(steps.items()):
        if t0 // 86400 != day_key:
            day_key, day_start = t0 // 86400, equity()
        price |= {s: b.o for s, _, b in bars if not b.missing}
        for s, _, b in bars:                       # 1. opens, in symbol order
            sig = pending.pop(s, None)
            if not sig or b.missing:
                continue
            d, exposure = books[s], sum(p["qty"] * price[k] for k, p in open_pos.items())
            peak = max(peak, equity())
            qty, why, _ = size_order(policy, Book(equity(), peak, day_start, cash, exposure, frozenset(open_pos)), s, b.o, sig["stop"], d["lot"], costs)
            entry = costs.buy(b.o)
            if qty and entry > sig["stop"]:
                fee = costs.fee(qty * entry)
                cash -= qty * entry + fee
                open_pos[s] = sig | {"qty": qty, "entry": entry, "raw": b.o, "fee": fee, "at": b.t, "held": 0, "target": entry + sig["r"] * (entry - sig["stop"])}
            else:
                counts["refused"] += 1
                why = why if not qty else "risk.gap_through_stop"
                refused[why] = refused.get(why, 0) + 1
        for s, _, b in bars:                       # 2. exits inside the bars
            if s not in open_pos:
                continue
            if b.missing:
                if b.end not in last:
                    continue
                b = b._replace(o=price[s], h=price[s], l=price[s], c=price[s])   # nothing is held overnight: close at the last known price, as the live session does
            p = open_pos[s]
            p["held"] += 1
            if x := exit_on(b, p["stop"], p["target"], p["held"], p["max_bars"], b.end in last, costs):
                fee = costs.fee(p["qty"] * x[0])
                cash += p["qty"] * x[0] - fee
                net = p["qty"] * (x[0] - p["entry"]) - p["fee"] - fee
                raw = {"target": x[0]}.get(x[1], x[0] / (1 - costs.slippage_bps / 1e4))
                gross = p["qty"] * (raw - p["raw"])
                trades.append(Trade(s, p["qty"], p["signal"], p["at"], b.end, p["entry"], p["stop"], p["target"], x[0], x[1], gross, gross - net, net, net / (p["qty"] * (p["entry"] - p["stop"]))))
                del open_pos[s]
        price |= {s: b.c for s, _, b in bars if not b.missing}
        e = equity()
        peak = max(peak, e)
        curve.append((max(b.end for _, _, b in bars), round(e, 4)))
        for s, i, b in bars:                       # 3. decisions, after every close
            d = books[s]
            while cptr[s] < len(d["ctx"]) and d["ctx"][cptr[s]].end <= b.t:
                cptr[s] += 1
            if b.end in last or s in open_pos:
                continue
            dec = evaluate(spec, d["bars"], d["ctx"][:cptr[s]], b.end, d["tick"], i)
            if dec.verdict == "wait":
                continue
            counts[dec.verdict] += 1
            if dec.verdict == "qualified":
                pending[s] = {"stop": dec.stop, "r": dec.target_r, "max_bars": dec.max_bars, "signal": b.end}
            elif dec.verdict == "reject" and dec.reason == "condition_failed":
                basis = spec if "combine" not in spec else next(c["spec"] for c in spec["components"] if c["key"] == dec.component)
                stop = d["bars"][i].l - basis["stop"].get("ticks", 1) * d["tick"]
                r = _alone({"stop": stop, "r": basis["target_r"], "max_bars": basis["max_bars"]}, d["bars"], i, costs, last)
                missed.append({"symbol": s, "at": b.end, "condition": dec.params["condition"], "id": dec.params["id"], "r": r})
    bench = _buy_hold(books, costs, start, cash0)
    m = metrics(trades, curve, cash0, bench, seed) | {"decisions": counts, "refused": refused, "missed": _missed(missed), "open_at_end": len(open_pos)}
    payload = {"metrics": m, "trades": [asdict(x) for x in trades], "equity": curve}
    return payload | {"missed_rows": missed, "hash": hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()}


def _missed(rows):
    known = [x["r"] for x in rows if x["r"] is not None]
    return {"count": len(rows), "would_win": sum(r > 0 for r in known), "would_lose": sum(r <= 0 for r in known), "avg_r": round(sum(known) / len(known), 4) if known else None}


def _buy_hold(books, costs, start, cash):
    rets = []
    for d in books.values():
        w = [b for b in d["bars"] if b.t >= start and not b.missing]
        if len(w) > 1:
            a, z = costs.buy(w[0].o), costs.sell(w[-1].c)
            rets.append((z * (1 - costs.fee_bps / 1e4)) / (a * (1 + costs.fee_bps / 1e4)) - 1)
    return round(sum(rets) / len(rets) * 100, 4) if rets else None


def bootstrap(rs: list[float], alpha: float, seed: int, n: int = 2000) -> tuple[float, float] | None:
    if len(rs) < 5:
        return None
    rng = random.Random(seed)
    means = sorted(sum(rng.choices(rs, k=len(rs))) / len(rs) for _ in range(n))
    k = max(0, int(alpha / 2 * n))
    return round(means[k], 4), round(means[n - 1 - k], 4)


def metrics(trades: list[Trade], curve, cash: float, bench, seed: int) -> dict:
    nets = [t.net for t in trades]
    wins, losses = [x for x in nets if x > 0], [x for x in nets if x <= 0]
    peak = dd = 0.0
    peak = cash
    for _, e in curve:
        peak = max(peak, e)
        dd = max(dd, (1 - e / peak) * 100)
    net = (curve[-1][1] if curve else cash) - cash
    return {
        "trades": len(trades), "net": round(net, 2), "return_pct": round(net / cash * 100, 4), "gross": round(sum(t.gross for t in trades), 2), "costs": round(sum(t.costs for t in trades), 2),
        "win_rate": round(len(wins) / len(nets), 4) if nets else None, "avg_win": round(sum(wins) / len(wins), 2) if wins else None, "avg_loss": round(sum(losses) / len(losses), 2) if losses else None,
        "profit_factor": round(sum(wins) / -sum(losses), 4) if losses and sum(losses) < 0 else None, "max_drawdown_pct": round(dd, 4),
        "avg_r": round(sum(t.r for t in trades) / len(trades), 4) if trades else None, "benchmark_return_pct": bench,
        "excess_pct": round(net / cash * 100 - bench, 4) if bench is not None else None, "start": curve[0][0] if curve else None, "end": curve[-1][0] if curve else None, "starting_cash": cash,
    }


CRITERIA = {"min_trades": (1, 100000), "max_drawdown_pct": (0.5, 100), "confidence": (0.5, 0.999), "min_net_return_pct": (0, 1000)}


def criteria_error(c: dict | None) -> str | None:
    if not c:
        return "criteria.pending"
    for k, (lo, hi) in CRITERIA.items():
        if not isinstance(c.get(k), (int, float)) or not lo <= c[k] <= hi:
            return "criteria.pending"
    return None


def grade(m: dict, rs: list[float], base: dict | None, criteria: dict | None, trials: int, seed: int = 7) -> tuple[str, dict]:
    """passed / rejected / inconclusive. Beating a losing baseline while still losing is a rejection.
    The confidence level is tightened by the number of alternatives that were tried (Bonferroni)."""
    if err := criteria_error(criteria):
        return "ungraded", {"reason": err}
    beats = None if base is None else m["net"] > base["net"]
    info = {"trades": m["trades"], "trials": trials, "beats_baseline": beats, "net": m["net"]}
    ci = bootstrap(rs, (1 - criteria["confidence"]) / max(1, trials), seed)
    info["ci_r"] = ci
    if m["trades"] < criteria["min_trades"]:
        return "inconclusive", info | {"reason": "evidence.few_trades", "needed": criteria["min_trades"]}
    if m["net"] <= 0:
        return "rejected", info | {"reason": "evidence.beats_loser_but_loses" if beats else "evidence.net_not_positive"}
    if m["max_drawdown_pct"] > criteria["max_drawdown_pct"]:
        return "rejected", info | {"reason": "evidence.drawdown", "value": m["max_drawdown_pct"], "limit": criteria["max_drawdown_pct"]}
    if m["return_pct"] < criteria["min_net_return_pct"]:
        return "rejected", info | {"reason": "evidence.return_below_target", "value": m["return_pct"], "limit": criteria["min_net_return_pct"]}
    if ci is None or ci[0] <= 0:
        return "inconclusive", info | {"reason": "evidence.uncertain"}
    return "passed", info | {"reason": "evidence.passed"}


__all__ = ["Bar", "Costs", "Trade", "simulate", "grade", "metrics", "bootstrap"]
