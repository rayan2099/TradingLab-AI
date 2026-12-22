"""Connector contracts and the connectors that ship with this release.

Adding a market data connector means writing one class with the MarketDataProvider methods and adding
it to PROVIDERS. Neither the agent nor any page needs to change (docs/CONNECTORS.md)."""
import hashlib
import random
from datetime import UTC, date, datetime, timedelta
from functools import lru_cache
from math import exp
from typing import Protocol

from .engine.bars import Bar
from .engine.calendar import Exchange


class ProviderDown(Exception):
    """The provider could not be reached. Only its own scope is affected."""
    def __init__(self, code: str = "outage"):
        super().__init__(code)
        self.code = code if "." in code else "outage"




class MarketDataProvider(Protocol):
    synthetic: bool

    def capabilities(self) -> dict: ...
    def check(self) -> dict: ...
    def bars(self, ex: Exchange, symbol: str, day: date, tf: str, now: int) -> list[tuple[Bar, int]]:
        """Completed bars of that local day already delivered at `now`, each with its arrival time."""


class AlertProvider(Protocol):
    def verify(self, body: bytes, headers: dict) -> dict: ...


class BrokerReadOnly(Protocol):
    """Balances and positions only. No provider implements this yet."""
    def balances(self, account: str) -> list[dict]: ...
    def positions(self, account: str) -> list[dict]: ...


class PaperBroker(Protocol):
    """Implemented by sessions.py on top of tl.orders / tl.ledger. It never leaves the database."""
    def submit(self, order: dict) -> str: ...


# There is deliberately no order-sending interface for a real broker in this release.

BASE = {("SYNR", "NOOR"): 42.0, ("SYNR", "RIMA"): 88.0, ("SYNR", "SAHL"): 25.5, ("SYNN", "NOOR"): 131.0, ("SYNN", "PIKE"): 64.0, ("SYNN", "DUNE"): 210.0}
NAMES = {("SYNR", "NOOR"): ("نور (اصطناعي)", "Noor (synthetic)"), ("SYNR", "RIMA"): ("ريما (اصطناعي)", "Rima (synthetic)"), ("SYNR", "SAHL"): ("سهل (اصطناعي)", "Sahl (synthetic)"),
         ("SYNN", "NOOR"): ("نور هاربر (اصطناعي)", "Noor Harbor (synthetic)"), ("SYNN", "PIKE"): ("بايك (اصطناعي)", "Pike (synthetic)"), ("SYNN", "DUNE"): ("ديون (اصطناعي)", "Dune (synthetic)")}
ANCHOR = date(2025, 12, 1)
SCRIPTED_FROM = date(2026, 11, 1)  # earlier days are random history for experiments


def _rng(*parts) -> random.Random:
    return random.Random(int.from_bytes(hashlib.sha256("|".join(map(str, parts)).encode()).digest()[:8], "big"))


def _day_return(ex_id, symbol, day) -> float:
    if day >= SCRIPTED_FROM:
        return -0.004 if symbol == "DUNE" else 0.005
    r = _rng("day", ex_id, symbol, day)
    wave = 0.0035 if (day.toordinal() // 23 + len(symbol) + ord(symbol[0])) % 2 else -0.0025
    return wave + r.gauss(0, 0.009)


@lru_cache(maxsize=20000)
def _close(ex: str, symbol: str, day: date) -> float:
    """Closing price chain, so consecutive days join up."""
    if day <= ANCHOR:
        return BASE[(ex, symbol)]
    prev = day - timedelta(days=1)
    return _close(ex, symbol, prev) * exp(_day_return(ex, symbol, day) if day.isoweekday() <= 5 else 0.0)


def _warm(ex, symbol, day):  # fill the chain iteratively; avoids deep recursion
    d = ANCHOR
    while d < day:
        _close(ex, symbol, d)
        d += timedelta(days=1)


# Scripted sessions: (15-minute bar of the event, breakout %, volume multiple, follow-through %)
SCRIPT = {("SYNR", "NOOR"): (9, 0.9, 3.2, 4.0), ("SYNR", "RIMA"): (12, 0.8, 0.9, -0.9), ("SYNR", "SAHL"): (10, 0.9, 3.0, 1.4),
          ("SYNN", "NOOR"): (13, 0.9, 3.0, -1.6), ("SYNN", "PIKE"): (15, 1.0, 3.4, 1.8)}


@lru_cache(maxsize=4096)
def synthetic_day(ex: Exchange, symbol: str, day: date) -> tuple[Bar, ...]:
    grid = ex.grid(day, 300)
    if not grid:
        return ()
    _warm(ex.id, symbol, day)
    r = _rng("bars", ex.id, symbol, day)
    prev = _close(ex.id, symbol, day - timedelta(days=1))
    close = _close(ex.id, symbol, day)
    vol0 = 20000 + 400 * (ord(symbol[0]) % 40)
    n, px, path, vols = len(grid), prev, [], []
    script = SCRIPT.get((ex.id, symbol)) if day >= SCRIPTED_FROM else None
    if script and script[0] * 3 + 9 < n:
        k = script[0] * 3
        flat = prev * 0.994
        for i in range(n):
            if i < k:
                target, vm = flat * (1 + 0.0006 * r.uniform(-1, 1)), r.uniform(0.85, 1.15)
            elif i < k + 3:
                target, vm = prev * (1 + script[1] / 100 * (i - k + 1) / 3), script[2] * r.uniform(0.95, 1.05)
            else:
                part = min(1.0, (i - k - 2) / 18)
                target = prev * (1 + (script[1] + script[3] * part) / 100) * (1 + 0.0004 * r.uniform(-1, 1))
                vm = r.uniform(0.9, 1.2)
            path.append(target)
            vols.append(vm)
    else:
        push, left = 0.0, 0
        for i in range(n):
            drift = (close / px - 1) / (n - i) * 0.5
            vm = r.uniform(0.6, 1.4)
            if left:
                left -= 1
                vm *= 1.2
            elif r.random() < 0.016:   # occasional high-volume bursts that tend to continue: synthetic, not a market claim
                up = r.random() < 0.62
                push, left, vm = (0.0011 if up else -0.0009), 14, 6.0
                px *= 1.004 if up else 0.997
            else:
                push = 0.0
            px *= 1 + drift + push + r.gauss(0, 0.0011)
            path.append(px)
            vols.append(vm)
    out, last = [], prev
    for (t, end), c, vm in zip(grid, path, vols, strict=True):
        o = last
        wick = abs(o) * 0.0003
        hi, lo = max(o, c) + wick * r.random(), min(o, c) - wick * r.random()
        o2, h2, l2, c2 = (round(x, 2) for x in (o, hi, lo, c))
        out.append(Bar(t, end, o2, max(h2, o2, c2), min(l2, o2, c2), c2, float(round(vol0 * vm))))
        last = c
    return tuple(out)


class SyntheticFeed:
    """Two demo connectors, "alpha" and "beta". Both cover SYNN; only alpha covers SYNR."""
    synthetic = True

    def __init__(self, key: str, config: dict, fault: bool = False):
        self.key, self.fault = key, fault
        self.markets = ["SYNR", "SYNN"] if key == "synthetic_alpha" else ["SYNN"]

    def capabilities(self):
        return {"markets": self.markets, "timeframes": ["1d", "5m"], "historical": True, "live": True, "delayed": False, "alerts": False, "account_read": False, "paper": False, "rate_limit_per_min": 600}

    def check(self):
        if self.fault:
            raise ProviderDown("simulated outage")
        return self.capabilities()

    def bars(self, ex, symbol, day, tf, now):
        self.check()
        symbol = symbol.split("@")[0]
        if ex.id not in self.markets or (ex.id, symbol) not in BASE:
            return []
        bars = synthetic_day(ex, symbol, day)
        if tf == "1d":
            if not bars or bars[-1].end > now:
                return []
            return [(Bar(bars[0].t, bars[-1].end, bars[0].o, max(b.h for b in bars), min(b.l for b in bars), bars[-1].c, sum(b.v for b in bars)), bars[-1].end)]
        out = []
        for i, b in enumerate(bars):
            arrived = b.end
            if day >= SCRIPTED_FROM:
                k = SCRIPT.get((ex.id, symbol), (99,))[0] * 3
                if symbol == "SAHL" and i in (k - 3, k - 2):
                    continue                                   # a gap just before the event
                if symbol == "PIKE" and self.key == "synthetic_beta" and k <= i < k + 6:
                    b = b._replace(**{f: round(getattr(b, f) * 1.03, 2) for f in "ohlc"})   # the two feeds disagree
                if symbol == "DUNE" and self.key == "synthetic_alpha" and 30 <= i < 33:
                    arrived += 1500                            # late delivery
            if arrived <= now:
                out.append((b, arrived))
        return out


class FileFeed:
    """Candles the owner imported from a file. Historical only: it never claims to be live."""
    synthetic = False

    def __init__(self, key, config, fault=False):
        self.config = config

    def capabilities(self):
        return {"markets": self.config.get("markets", []), "timeframes": ["1w", "1d", "1h", "15m", "5m"], "historical": True, "live": False, "delayed": True, "alerts": False, "account_read": False, "paper": False, "rate_limit_per_min": None}

    def check(self):
        return self.capabilities()

    def bars(self, ex, symbol, day, tf, now):
        return []  # imported rows are already stored in tl.candles


PROVIDERS = {"synthetic_alpha": SyntheticFeed, "synthetic_beta": SyntheticFeed, "file_import": FileFeed}


def make(connection: dict) -> MarketDataProvider:
    return PROVIDERS[connection["provider_key"]](connection["provider_key"], connection["config"], connection["fault"])


# ---------------------------------------------------------------- data quality
CONFLICT_PCT = 0.5


def merge(slots: list[tuple[int, int]], primary: dict[int, Bar] | None, fallback: dict[int, Bar] | None) -> tuple[list[Bar], list[dict]]:
    """Choose one bar per slot. The primary wins; the approved fallback fills in and is logged as a switch.
    When both exist and disagree beyond the tolerance the slot stays empty, which makes any decision abstain."""
    out, issues = [], []
    for t, end in slots:
        a, b = (primary or {}).get(t), (fallback or {}).get(t)
        if a and b and abs(a.c / b.c - 1) * 100 > CONFLICT_PCT:
            issues.append({"kind": "conflict", "t": t, "primary": a.c, "fallback": b.c})
            out.append(Bar(t, end, None, None, None, None, None))
        elif a or b:
            if not a:
                issues.append({"kind": "switch", "t": t})
            out.append(a or b)
        else:
            issues.append({"kind": "gap", "t": t})
            out.append(Bar(t, end, None, None, None, None, None))
    return out, issues


def utc(ts: int) -> datetime:
    return datetime.fromtimestamp(ts, UTC)
