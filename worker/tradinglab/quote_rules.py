"""A quote-only, long-only plumbing experiment; no candle or learned rule is inferred."""
from datetime import datetime, timedelta
from math import isfinite

from .engine.trading import Book, Costs, policy_error, size_order


def quote_fields(data, now, opens, closes, max_age):
    """Validate provider timestamp and delayed flag; never substitute receipt time."""
    try:
        if data.get("is_delayed") is not True:
            return None
        at = datetime.fromisoformat(data["updated_at"])
        price = float(data["price"])
        volume = float(data["volume"]) if data.get("volume") is not None else None
        if at.tzinfo is None or not opens <= at <= closes:
            return None
        age = (now - at).total_seconds() / 60
        if not 0 <= age <= max_age or not isfinite(price) or price <= 0:
            return None
        if volume is not None and (not isfinite(volume) or volume < 0):
            volume = None
        return at, price, volume
    except (ValueError, TypeError, KeyError, OverflowError):
        return None


def poll_slot(now, opens, closes):
    """At most 21 batches on a normal 10–15 session; never catch up missed slots."""
    first = opens + timedelta(minutes=15)
    if now < first or now >= closes + timedelta(minutes=17):
        return None
    slot = first + timedelta(minutes=15 * ((now - first) // timedelta(minutes=15)))
    return slot if now - slot < timedelta(minutes=2) else None


def decide(state, q, now, close, capital, costs, policy, lot):
    """One illustrative round trip maximum per day. Each fill needs a later,
    newly received observation with exchange time at or after order submission.
    No fills at or after session close, even when the delayed closing quote arrives.
    """
    events = state.setdefault("events", [])
    last = state.setdefault("last", {})
    sym, price, at = q["symbol"], q["price"], q["market_at"]
    before = last.get(sym)
    if before and at <= before["market_at"]:
        return
    last[sym] = q
    if now >= close:
        return
    cs = Costs(**costs)
    cash = state.setdefault("cash", capital)
    age = (now - datetime.fromisoformat(at)).total_seconds() / 60
    if policy_error(policy):
        return

    def event(kind, **extra):
        events.append({"kind": kind, "symbol": sym, "at": now.isoformat(), "market_at": at, "observed_price": price, **extra})

    pending = state.get("pending")
    pos = state.get("position")
    if pending:
        if sym != pending["symbol"] or at < pending["at"]:
            return
        state.pop("pending")
        if pending["side"] == "buy":
            if now >= close - timedelta(minutes=60) or price <= pending["stop"]:
                event("cancel_buy", reason="late_or_gap")
                return
            qty, why, _ = size_order(policy, Book(cash, capital, capital, cash, 0, frozenset()), sym, price, pending["stop"], lot, cs, age)
            qty = min(qty, pending["qty"])
            if not qty:
                event("cancel_buy", reason=why)
                return
            entry = cs.buy(price)
            fee = cs.fee(qty * entry)
            state["cash"] = cash - qty * entry - fee
            state["position"] = {"symbol": sym, "qty": qty, "entry": entry, "fee": fee, "stop": pending["stop"],
                                 "target": entry + 2 * (entry - pending["stop"])}
            event("buy_fill", qty=qty, price=entry, fee=fee)
        elif pos:
            exit_price = cs.sell(price)
            fee = cs.fee(pos["qty"] * exit_price)
            state["cash"] = cash + pos["qty"] * exit_price - fee
            state["net"] = state["cash"] - capital
            state["closed"] = True
            state.pop("position")
            event("sell_fill", qty=pos["qty"], price=exit_price, fee=fee, net=state["net"])
        return
    if pos:
        if sym != pos["symbol"]:
            return
        equity = cash + price * pos["qty"]
        state["peak"] = max(state.get("peak", capital), equity)
        reason = None
        if price <= pos["stop"]:
            reason = "observed_stop"
        elif price >= pos["target"]:
            reason = "observed_target"
        elif 100 * (1 - equity / capital) >= policy["max_daily_loss_pct"] or 100 * (1 - equity / state["peak"]) >= policy["max_drawdown_pct"]:
            reason = "risk_limit"
        elif now >= close - timedelta(minutes=45):
            reason = "end_window"
        if reason:
            state["pending"] = {"side": "sell", "symbol": sym, "at": now.isoformat()}
            event("sell_request", reason=reason)
        return
    if state.get("closed") or not before or now >= close - timedelta(minutes=105):
        return
    # Explicit test hypothesis only. A sampled price increase of >=0.3% between
    # successive observations, with nondecreasing cumulative volume if present.
    if price < before["price"] * 1.003 or (q["volume"] is not None and before["volume"] is not None and q["volume"] < before["volume"]):
        event("wait", reason="no_probe_signal")
        return
    stop = price * .99
    qty, why, _ = size_order(policy, Book(cash, capital, capital, cash, 0, frozenset()), sym, price, stop, lot, cs, age)
    if qty:
        state["pending"] = {"side": "buy", "symbol": sym, "at": now.isoformat(), "qty": qty, "stop": stop}
        event("buy_request", qty=qty, stop=stop)
    else:
        event("wait", reason=why)
