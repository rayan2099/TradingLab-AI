import copy
from datetime import date, time, timedelta

import pytest

from tradinglab.engine import dsl
from tradinglab.engine.bars import Bar, aggregate
from tradinglab.engine.calendar import Exchange
from tradinglab.engine.simulate import grade, simulate
from tradinglab.engine.trading import Book, Costs, exit_on, size_order
from tradinglab.model import select_passages
from tradinglab.providers import merge, synthetic_day
from tradinglab.seed import CRITERIA, LIMITS, SPEC

NY = Exchange("SYNN", "America/New_York", (1, 2, 3, 4, 5), time(9, 30), time(16), days={date(2026, 11, 26): ("closed", None), date(2026, 11, 27): ("early", time(13))})
RY = Exchange("SYNR", "Asia/Riyadh", (7, 1, 2, 3, 4), time(10), time(15))
FREE = Costs(0, 0, 0)


def market(ex, start, end, symbols):
    data = {"_last": set()}
    for s in symbols:
        bars, ctx = [], []
        for d in ex.sessions(start, end):
            f = synthetic_day(ex, s, d)
            g = ex.grid(d, 900)
            bars += aggregate(list(f), g)
            data["_last"].add(g[-1][1])
            ctx.append(Bar(f[0].t, f[-1].end, f[0].o, max(b.h for b in f), min(b.l for b in f), f[-1].c, sum(b.v for b in f)))
        data[s] = {"bars": bars, "ctx": ctx, "tick": 0.01, "lot": 1}
    return data


@pytest.fixture(scope="module")
def year():
    return market(NY, date(2026, 2, 2), date(2026, 8, 31), ["NOOR", "PIKE", "DUNE"])


def run(data, spec, costs=FREE, end=2**40, **limits):
    return simulate(data, spec, costs, LIMITS | {"max_drawdown_pct": 50} | limits, 0, end, 100000)


def test_daylight_saving_shifts_utc_open_but_not_local_time():
    before, after = NY.session(date(2026, 3, 6))[0], NY.session(date(2026, 3, 9))[0]
    assert (before.hour, after.hour) == (14, 13)
    assert RY.session(date(2026, 3, 8))[0].hour == RY.session(date(2026, 7, 5))[0].hour == 7


def test_holiday_early_close_and_different_weekends():
    assert NY.session(date(2026, 11, 26)) is None
    assert NY.next_session(date(2026, 11, 25)) == date(2026, 11, 27)
    assert NY.session(date(2026, 11, 27))[1].hour == 18
    assert RY.session(date(2026, 11, 20)) is None and NY.session(date(2026, 11, 20))
    assert RY.session(date(2026, 11, 22)) and NY.session(date(2026, 11, 22)) is None


def test_incomplete_higher_timeframe_bar_is_a_hole():
    five = [Bar(0, 300, 1, 2, 1, 2, 5), Bar(300, 600, 2, 3, 2, 3, 5)]
    assert aggregate(five, [(0, 900)])[0].missing
    assert aggregate([*five, Bar(600, 900, 3, 4, 3, 4, 5)], [(0, 900)])[0] == Bar(0, 900, 1, 4, 1, 4, 15)


def window(ex=RY, sym="NOOR", day=date(2026, 11, 17)):
    m = market(ex, day - timedelta(days=12), day, [sym])[sym]
    return m["bars"], m["ctx"][:-1], len(ex.grid(day, 900))


def verdicts(spec, sym, k, edit=None):
    bars, ctx, n = window(sym=sym)
    i = len(bars) - n + k
    bars = edit(bars, i) if edit else bars
    return dsl.evaluate(spec, bars, ctx, bars[i].end, 0.01, i)


def test_rule_applies_lookalike_fails_and_missing_data_abstains():
    assert verdicts(SPEC, "NOOR", 9).verdict == "qualified"
    d = verdicts(SPEC, "RIMA", 12)
    assert (d.verdict, d.params["id"]) == ("reject", "volume")
    hole = lambda bars, i: [b._replace(o=None, h=None, l=None, c=None, v=None) if j == i - 2 else b for j, b in enumerate(bars)]  # noqa: E731
    assert (verdicts(SPEC, "NOOR", 9, hole).verdict, verdicts(SPEC, "NOOR", 9, hole).reason) == ("abstain", "data.bars")
    novol = lambda bars, i: [b._replace(v=None) if j == i - 2 else b for j, b in enumerate(bars)]  # noqa: E731
    assert verdicts(SPEC, "NOOR", 9, novol).reason == "data.volume"


def test_future_candles_cannot_change_a_decision_and_lookahead_is_refused():
    bars, ctx, n = window()
    i = len(bars) - n + 9
    a = dsl.evaluate(SPEC, bars, ctx, bars[i].end, 0.01, i)
    wild = bars[:i + 1] + [b._replace(o=1, h=999, l=1, c=999) for b in bars[i + 1:]]
    b = dsl.evaluate(SPEC, wild, ctx, bars[i].end, 0.01, i)
    assert a == b
    with pytest.raises(AssertionError, match="look-ahead"):
        dsl.evaluate(SPEC, bars, ctx, bars[i].end, 0.01, i + 1)


def test_backtest_prefix_is_unchanged_by_later_data(year):
    cut = year["NOOR"]["bars"][1200].end
    full, short = run(year, SPEC), run(year, SPEC, end=cut)
    early = [t for t in full["trades"] if t["exit_at"] <= cut]
    assert len(early) > 5 and early == short["trades"][:len(early)]


def test_backtest_is_reproducible(year):
    assert run(year, SPEC)["hash"] == run(year, SPEC)["hash"]


def test_fees_change_net_by_the_expected_amount():
    bars = [Bar(i * 900, (i + 1) * 900, 100, 100.5, 99.5, 100, 100) for i in range(12)]
    bars.append(Bar(12 * 900, 13 * 900, 100, 102, 100, 102, 900))          # signal, stop 99.99
    bars.append(Bar(13 * 900, 14 * 900, 102, 110, 101.5, 109, 100))       # entry 102, target 106.02
    ctx = [Bar(-(9 - i) * 86400, -(8 - i) * 86400, 90 + i, 91 + i, 89 + i, 90 + i, 1) for i in range(6)]
    data = {"X": {"bars": bars, "ctx": ctx, "tick": 0.01, "lot": 1}, "_last": set()}
    free = run(data, SPEC)
    t = free["trades"][0]
    assert (t["entry"], t["stop"], t["target"]) == (102, 99.99, pytest.approx(106.02))
    paid = run(data, SPEC, Costs(10, 0, 0))["trades"][0]
    assert paid["qty"] <= t["qty"]
    assert paid["net"] == pytest.approx(paid["qty"] * 4.02 - paid["qty"] * (102 + 106.02) * 0.001)
    assert paid["gross"] - paid["net"] == pytest.approx(paid["costs"])


def test_equity_reconciles_with_trades(year):
    m = run(year, SPEC, Costs(5, 1, 3))
    assert m["metrics"]["net"] == pytest.approx(sum(t["net"] for t in m["trades"]), abs=0.05)
    assert m["metrics"]["net"] == pytest.approx(m["metrics"]["gross"] - m["metrics"]["costs"], abs=0.05)


def test_stop_is_assumed_first_and_gaps_fill_at_the_open():
    assert exit_on(Bar(0, 1, 100, 110, 90, 100, 1), 95, 105, 1, 9, False, FREE) == (95, "stop")
    assert exit_on(Bar(0, 1, 92, 110, 90, 100, 1), 95, 105, 1, 9, False, FREE) == (92, "gap_stop")


def test_hybrid_counts_one_position_per_symbol(year):
    twin = {"tf": "15m", "combine": "any", "components": [{"key": "a", "spec": SPEC}, {"key": "b", "spec": copy.deepcopy(SPEC)}]}
    dsl.validate(twin)
    alone, both = run(year, SPEC), run(year, twin)
    assert [t["qty"] for t in both["trades"]] == [t["qty"] for t in alone["trades"]]
    for s in ("NOOR", "PIKE", "DUNE"):
        ts = sorted((t["entry_at"], t["exit_at"]) for t in both["trades"] if t["symbol"] == s)
        assert all(a[1] <= b[0] for a, b in zip(ts, ts[1:], strict=False))


def test_regime_selector_uses_only_known_background():
    spec = {"tf": "15m", "combine": "regime", "regime": {"type": "context_above_average", "n": 5}, "if_true": "a", "if_false": None, "components": [{"key": "a", "spec": SPEC}, {"key": "b", "spec": SPEC}]}
    bars, ctx, n = window()
    i = len(bars) - n + 9
    assert dsl.evaluate(spec, bars, ctx, bars[i].end, 0.01, i).verdict == "qualified"
    falling = [c._replace(c=c.c - j * 5) for j, c in enumerate(ctx)]
    assert dsl.evaluate(spec, bars, falling, bars[i].end, 0.01, i).reason == "regime_off"
    assert dsl.evaluate(spec, bars, [], bars[i].end, 0.01, i).verdict == "abstain"


def m(net, trades=100, dd=2.0):
    return {"net": net, "trades": trades, "max_drawdown_pct": dd, "return_pct": net / 1000}


def test_grading_refuses_a_loser_that_beats_a_worse_loser():
    out, why = grade(m(-50), [-.01] * 100, m(-500), CRITERIA, 1)
    assert (out, why["reason"], why["beats_baseline"]) == ("rejected", "evidence.beats_loser_but_loses", True)


def test_grading_needs_criteria_sample_and_certainty():
    assert grade(m(50), [1] * 100, None, None, 1)[0] == "ungraded"
    assert grade(m(50, trades=3), [1] * 3, None, CRITERIA, 1)[1]["reason"] == "evidence.few_trades"
    assert grade(m(50), [1, -1] * 50, None, CRITERIA, 1)[1]["reason"] == "evidence.uncertain"
    assert grade(m(50), [1, 1, -1] * 40, None, CRITERIA, 1)[0] == "passed"
    assert grade(m(50, dd=30), [1] * 100, None, CRITERIA, 1)[1]["reason"] == "evidence.drawdown"


def test_more_trials_widen_the_interval():
    rs = [1, 1, -1] * 20
    assert grade(m(50), rs, None, CRITERIA, 50)[1]["ci_r"][0] < grade(m(50), rs, None, CRITERIA, 1)[1]["ci_r"][0]


BOOK = Book(1000, 1000, 1000, 1000, 0, frozenset())


@pytest.mark.parametrize("policy,book,age,code", [
    (None, BOOK, 0, "risk.no_policy"), ({"risk_pct": 1}, BOOK, 0, "risk.policy_incomplete"), (LIMITS, BOOK, 99, "risk.stale_data"),
    (LIMITS, Book(1000, 1000, 1000, 1000, 0, frozenset(["X"])), 0, "risk.already_open"), (LIMITS, Book(1000, 1000, 1000, 1000, 0, frozenset("abc")), 0, "risk.max_open"),
    (LIMITS, Book(940, 1000, 940, 940, 0, frozenset()), 0, "risk.drawdown_halt"), (LIMITS, Book(965, 1000, 1000, 965, 0, frozenset()), 0, "risk.daily_loss"),
    (LIMITS, Book(1000, 1000, 1000, 0, 1000, frozenset("a")), 0, "risk.max_exposure"), (LIMITS, Book(100, 100, 100, 100, 0, frozenset()), 0, "risk.too_small")])
def test_risk_engine_refuses(policy, book, age, code):
    assert size_order(policy, book, "X", 50, 48, 1, FREE, age)[:2] == (0, code)


def test_risk_size_respects_the_budget():
    qty, why, info = size_order(LIMITS, BOOK, "X", 50, 48, 1, FREE)
    assert (qty, why) == (5, "risk.ok") and info["risk"] <= 10


def test_merge_conflict_switch_and_gap():
    b = lambda t, c: Bar(t, t + 300, c, c, c, c, 1)  # noqa: E731
    out, issues = merge([(0, 300), (300, 600), (600, 900), (900, 1200)], {0: b(0, 100), 300: b(300, 100)}, {0: b(0, 100.1), 300: b(300, 103), 600: b(600, 100)})
    assert [x.missing for x in out] == [False, True, False, True] and out[0].c == 100
    assert [x["kind"] for x in issues] == ["conflict", "switch", "gap"]


def test_same_symbol_in_two_markets_is_two_instruments():
    d = date(2026, 6, 3)
    assert synthetic_day(NY, "NOOR", d)[0].o != synthetic_day(RY, "NOOR", d)[0].o


def test_context_limit_reports_what_was_left_out():
    ps = [{"body": "a" * 50}, {"body": "b" * 60}, {"body": "c" * 40}]
    sent, left = select_passages(ps, 100)
    assert [p["body"][0] for p in sent] == ["a", "c"] and [p["body"][0] for p in left] == ["b"]


@pytest.mark.parametrize("bad", [{"tf": "2m"}, {"conditions": []}, {"target_r": 0}, {"conditions": [{"id": "x", "role": "trigger", "type": "__import__"}]}, {"stop": {"type": "none"}}])
def test_invalid_rules_are_refused(bad):
    with pytest.raises(dsl.SpecError):
        dsl.validate(SPEC | bad)


def test_diff_names_the_changed_condition():
    new = copy.deepcopy(SPEC)
    new["conditions"][1]["min"] = 1.2
    assert dsl.diff(SPEC, new)[0]["to"]["min"] == 1.2


