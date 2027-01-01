from datetime import UTC, datetime, timedelta

from tradinglab.quote_rules import decide, poll_slot, quote_fields, scan

OPEN = datetime(2026, 12, 27, 7, tzinfo=UTC)
CLOSE = OPEN + timedelta(hours=5)
POLICY = {"risk_pct": .5, "max_position_pct": 25, "max_exposure_pct": 25, "max_open": 1,
          "max_daily_loss_pct": 1, "max_drawdown_pct": 5, "max_data_age_min": 20}
COSTS = {"fee_bps": 15.5, "min_fee": 0, "slippage_bps": 5}


def test_slots():
    slots = {s for n in range(320) if (s := poll_slot(OPEN + timedelta(minutes=n), OPEN, CLOSE)) is not None}
    assert len(slots) == 21
    assert max(slots) == CLOSE + timedelta(minutes=15)
    assert poll_slot(OPEN + timedelta(minutes=17), OPEN, CLOSE) is None
    assert poll_slot(CLOSE + timedelta(minutes=17), OPEN, CLOSE) is None


def test_quotes_require_good_timestamps_and_positive_prices():
    now = OPEN + timedelta(minutes=16)
    good = dict(price=20, volume=10, is_delayed=True, updated_at=OPEN.isoformat())
    assert quote_fields(good, now, OPEN, CLOSE, 20) == (OPEN, 20, 10)
    for patch in [dict(is_delayed=False), dict(price=float("nan")), dict(price=0), dict(updated_at="bad"),
                  dict(updated_at=(OPEN - timedelta(days=1)).isoformat()), dict(updated_at=(now + timedelta(minutes=1)).isoformat())]:
        assert quote_fields(good | patch, now, OPEN, CLOSE, 20) is None
    assert quote_fields(good, now + timedelta(minutes=10), OPEN, CLOSE, 20) is None


def step(state, m, price, policy=POLICY, sym="2222"):
    market = OPEN + timedelta(minutes=m)
    receipt = market + timedelta(minutes=15, seconds=10)
    q = {"symbol": sym, "price": price, "volume": 100 + m, "market_at": market.isoformat(), "received_at": receipt.isoformat()}
    decide(state, q, receipt, CLOSE, 1000, COSTS, policy, 1)


def test_later_fill_and_accounting():
    s = {}
    step(s, 0, 20)
    step(s, 15, 20.1)
    assert s["pending"]["side"] == "buy"
    step(s, 30, 20.2)
    assert "position" not in s  # market execution time predates receipt of signal
    step(s, 45, 20.2)
    assert s["position"]["qty"] > 0
    assert s["position"]["qty"] * s["position"]["entry"] <= 250
    assert s["cash"] >= 0
    step(s, 60, 21)
    assert s["pending"]["side"] == "sell"
    step(s, 75, 21)
    assert "position" in s
    step(s, 90, 21)
    assert s["closed"] and "position" not in s
    assert abs(s["cash"] - 1000 - s["net"]) < 1e-9
    fees = [e["fee"] for e in s["events"] if e["kind"].endswith("_fill")]
    assert len(fees) == 2 and all(f > 0 for f in fees)
    prior = s["cash"]
    step(s, 105, 22)
    assert s["cash"] == prior and "pending" not in s


def test_no_fill_after_close_and_duplicate_quotes():
    s = {}
    step(s, 0, 20)
    step(s, 15, 20.1)
    n = len(s["events"])
    step(s, 15, 20.1)
    assert len(s["events"]) == n
    step(s, 300, 22)
    assert "position" not in s and s["cash"] == 1000


def test_new_fill_rechecks_risk_and_price_gap():
    s = {}
    step(s, 0, 20)
    step(s, 15, 20.1)
    step(s, 45, 19)
    assert "position" not in s and s["events"][-1]["kind"] == "cancel_buy"
    s = {}
    step(s, 0, 20)
    step(s, 15, 20.1)
    step(s, 45, 20.2, POLICY | {"max_data_age_min": 5})
    assert "position" not in s and s["events"][-1]["kind"] == "cancel_buy"


def reading(state, m, prices, volume=1_000_000, policy=POLICY):
    """One scanned reading: {symbol: price}, all from the same market minute."""
    at, now = OPEN + timedelta(minutes=m), OPEN + timedelta(minutes=m + 15, seconds=10)
    quotes = {s: {"symbol": s, "price": p, "volume": volume + m, "market_at": at.isoformat(), "received_at": now.isoformat()} for s, p in prices.items()}
    scan(state, quotes, now, CLOSE, 100_000, COSTS, policy)
    return state["events"]


def test_scan_takes_the_strongest_riser_and_follows_only_that_share():
    s = {}
    reading(s, 0, {"1111": 20, "3333": 40, "4444": 10})
    assert s["events"][-1] == s["events"][0] and s["events"][0]["found"] == 0
    reading(s, 15, {"1111": 20.1, "3333": 40.8, "4444": 10})
    assert s["pending"]["symbol"] == "3333"
    assert [e for e in s["events"] if e["kind"] == "scan"][-1]["found"] == 2
    reading(s, 45, {"1111": 25, "3333": 40.8, "4444": 12})   # stronger risers elsewhere change nothing now
    assert s["position"]["symbol"] == "3333"
    assert s["position"]["qty"] * s["position"]["entry"] <= 25_000
    reading(s, 60, {"1111": 26})                              # the held share is missing: no invented price
    assert s["position"] and "pending" not in s
    reading(s, 75, {"3333": 43})
    assert s["pending"]["side"] == "sell"
    reading(s, 105, {"3333": 43})
    assert s["closed"] and s["net"] > 0
    n = len([e for e in s["events"] if e["kind"] == "buy_request"])
    reading(s, 120, {"1111": 27})
    reading(s, 135, {"1111": 29})
    assert len([e for e in s["events"] if e["kind"] == "buy_request"]) == n == 1


def test_scan_ignores_thin_shares_old_prices_and_late_signals():
    s = {}
    reading(s, 0, {"1111": 20}, volume=1000)
    reading(s, 15, {"1111": 21}, volume=1000)
    assert "pending" not in s and s["events"][-1]["found"] == 0
    s = {}
    reading(s, 0, {"1111": 20})
    reading(s, 60, {"1111": 21})      # an hour apart is not "since the last reading"
    assert "pending" not in s
    s = {}
    reading(s, 180, {"1111": 20})
    reading(s, 195, {"1111": 21})     # after 13:15 nothing new is bought
    assert "pending" not in s and s["events"][-1]["found"] == 1 and s["events"][-1]["looking"] is False
