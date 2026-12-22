"""Risk limits, order sizing, cost model and position exits. No language model is involved here,
and the same functions serve the backtester and the paper broker."""
from dataclasses import dataclass
from math import floor

from .bars import Bar

LIMITS = {  # every limit is required; an incomplete policy counts as no policy
    "risk_pct": (0.01, 5), "max_position_pct": (1, 100), "max_exposure_pct": (1, 100), "max_open": (1, 100),
    "max_daily_loss_pct": (0.1, 50), "max_drawdown_pct": (0.5, 50), "max_data_age_min": (1, 1440),
}


def policy_error(p: dict | None) -> str | None:
    if not p:
        return "risk.no_policy"
    for k, (lo, hi) in LIMITS.items():
        if not isinstance(p.get(k), (int, float)) or not lo <= p[k] <= hi:
            return "risk.policy_incomplete"
    return None


@dataclass(frozen=True)
class Costs:
    fee_bps: float
    min_fee: float
    slippage_bps: float

    def fee(self, notional: float) -> float:
        return round(max(self.min_fee, notional * self.fee_bps / 1e4), 6)

    def buy(self, price: float) -> float:
        return price * (1 + self.slippage_bps / 1e4)

    def sell(self, price: float) -> float:
        return price * (1 - self.slippage_bps / 1e4)


@dataclass(frozen=True)
class Book:
    equity: float
    peak: float
    day_start: float
    cash: float
    exposure: float
    open_symbols: frozenset


def size_order(policy: dict | None, book: Book, symbol, price: float, stop: float, lot: float, costs: Costs, data_age_min: float = 0) -> tuple[float, str, dict]:
    """Returns (quantity, reason, parameters). Quantity 0 means the order is refused."""
    if err := policy_error(policy):
        return 0, err, {}
    if data_age_min > policy["max_data_age_min"]:
        return 0, "risk.stale_data", {"age": round(data_age_min, 1), "limit": policy["max_data_age_min"]}
    if symbol in book.open_symbols:
        return 0, "risk.already_open", {}
    if len(book.open_symbols) >= policy["max_open"]:
        return 0, "risk.max_open", {"limit": policy["max_open"]}
    dd = (1 - book.equity / book.peak) * 100 if book.peak > 0 else 0
    if dd >= policy["max_drawdown_pct"]:
        return 0, "risk.drawdown_halt", {"value": round(dd, 2), "limit": policy["max_drawdown_pct"]}
    day = (1 - book.equity / book.day_start) * 100 if book.day_start > 0 else 0
    if day >= policy["max_daily_loss_pct"]:
        return 0, "risk.daily_loss", {"value": round(day, 2), "limit": policy["max_daily_loss_pct"]}
    entry = costs.buy(price)
    per_unit = entry - costs.sell(stop) + (entry + stop) * costs.fee_bps / 1e4
    room = min(book.equity * policy["max_position_pct"] / 100, book.equity * policy["max_exposure_pct"] / 100 - book.exposure,
               book.cash / (1 + costs.fee_bps / 1e4) - costs.min_fee)
    if room <= 0:
        return 0, "risk.max_exposure", {"limit": policy["max_exposure_pct"]}
    budget = book.equity * policy["risk_pct"] / 100 - 2 * costs.min_fee
    qty = floor(max(0.0, min(budget / per_unit, room / entry)) / lot + 1e-9) * lot
    if qty <= 0:
        return 0, "risk.too_small", {}
    return round(qty, 8), "risk.ok", {"risk": round(qty * per_unit, 2)}


def exit_on(bar: Bar, stop: float, target: float, held: int, max_bars: int, last_of_session: bool, costs: Costs) -> tuple[float, str] | None:
    """Exit price for a long position on this bar. When a bar touches both levels the stop is assumed first."""
    if bar.o <= stop:
        return costs.sell(bar.o), "gap_stop"
    if bar.l <= stop:
        return costs.sell(stop), "stop"
    if bar.h >= target:
        return max(bar.o, target), "target"
    if last_of_session:
        return costs.sell(bar.c), "session_end"
    if held >= max_bars:
        return costs.sell(bar.c), "time"
    return None
