"""One group of tests per finding of the independent review of pull request 1 (22 December 2026)."""
import json
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import pytest
from test_corrections import add_source, pending
from test_worker import DAY, T0, add_task, begin, demo, drain, drive, result  # noqa: F401

from tradinglab import connect, model, sessions, tasks
from tradinglab.db import insert, one, rows
from tradinglab.engine.bars import Bar
from tradinglab.engine.dsl import evaluate, validate
from tradinglab.engine.simulate import simulate
from tradinglab.engine.trading import Costs
from tradinglab.providers import make, synthetic_day

LAG = 900
FREE = Costs(0, 0, 0)
LIMITS = {"risk_pct": 1, "max_position_pct": 40, "max_exposure_pct": 100, "max_open": 1, "max_daily_loss_pct": 3, "max_drawdown_pct": 5, "max_data_age_min": 20}


# ================================================= 1. delayed sessions
class DelayedFeed:
    """The demo market, released 15 minutes after each bar ends. `lost` are bar starts the provider never delivers."""
    lost: set = set()
    only_first = None

    def __init__(self, conn):
        self.inner, self.conn = make(conn), conn

    def bars(self, ex, symbol, day, tf, now):
        for b in synthetic_day(ex, symbol.split("@")[0], day) if tf == "5m" else [x for x, _ in self.inner.bars(ex, symbol, day, tf, now)]:
            if b.end + LAG <= now and b.t not in self.lost:
                yield b, b.end + LAG


@pytest.fixture
def delayed(monkeypatch):
    DelayedFeed.lost = set()
    monkeypatch.setattr(connect, "delay_of", lambda conn: LAG)
    monkeypatch.setattr(connect, "feed", lambda c, conn: DelayedFeed(conn))
    seen = []
    real = sessions.Session.trade_step

    def spy(self, t, e):
        out = real(self, t, e)
        if out != "hold":
            seen.append((int(t.timestamp()), e, [not self.series(i, t, log=False, e=e)[-1].missing for i in self.instruments]))
        return out
    monkeypatch.setattr(sessions.Session, "trade_step", spy)
    return seen


def test_1_every_bar_is_judged_once_when_a_delayed_feed_delivers_it(db, demo, delayed):  # noqa: F811
    r = drive(db, begin(db, demo, "SYNR"), steps=80)
    opened, closed = int(r["opens_at"].timestamp()), int(r["closes_at"].timestamp())
    assert r["status"] == "done"
    assert [e for _, e, _ in delayed] == list(range(opened + 900, closed + 1, 900))   # 20 of 20, in order, the last one included
    assert all(t == e + LAG for t, e, _ in delayed)   # the 10:15 bar is judged at 10:30, not before
    assert all(all(full) for *_, full in delayed)     # and it is complete then
    assert r["clock"] == r["closes_at"] + timedelta(seconds=LAG)


def test_1_a_delayed_order_never_fills_before_it_was_placed(db, demo, delayed):  # noqa: F811
    for ex in ("SYNR", "SYNN"):
        drive(db, begin(db, demo, ex), steps=80)
    got = rows(db, "select d.cutoff, d.decided_at, o.requested_at, o.filled_at, o.side, o.status from orders o join decisions d on d.opportunity_id = o.opportunity_id and d.verdict = 'qualified' where o.owner_id = %s", demo["owner_id"])
    buys = [x for x in got if x["side"] == "buy" and x["status"] == "filled"]
    assert buys, "the day must contain at least one fill"
    for x in buys:
        assert x["decided_at"] == x["cutoff"] + timedelta(seconds=LAG) == x["requested_at"]
        assert x["filled_at"] >= x["requested_at"]
    for d in rows(db, "select d.*, i.id iid from decisions d join instruments i on i.id = d.instrument_id where d.owner_id = %s and d.run_id is not null", demo["owner_id"]):
        late = one(db, "select count(*) n from candles where instrument_id = %s and tf = '5m' and close_ts <= %s and close_ts > %s - interval '15 minutes' and arrived_at > %s", d["iid"], d["cutoff"], d["cutoff"], d["decided_at"])
        assert late["n"] == 0
    assert one(db, "select count(*) n from candles where owner_id = %s and arrived_at < close_ts + interval '15 minutes' and tf = '5m' and close_ts > %s", demo["owner_id"], datetime(2026, 11, 17, tzinfo=UTC))["n"] == 0


def test_1_a_restart_in_a_delayed_session_judges_nothing_twice(db, demo, delayed):  # noqa: F811
    r = begin(db, demo, "SYNR")
    now = T0
    for _ in range(80):
        now += timedelta(seconds=5)
        n = len(delayed)
        try:
            with db.transaction():   # the worker dies after its work and before the commit
                sessions.advance(db, r["id"], now, 1)
                raise KeyboardInterrupt
        except KeyboardInterrupt:
            del delayed[n:]
        sessions.advance(db, r["id"], now, 1)
    ends = [e for _, e, _ in delayed]
    assert ends == sorted(set(ends))
    assert not rows(db, "select 1 from decisions where owner_id = %s and track = 'active' group by instrument_id, strategy_version_id, cutoff having count(*) > 1", demo["owner_id"])


def test_1_a_gap_is_passed_and_the_last_delayed_bar_still_closes_the_position(db, demo, delayed):  # noqa: F811
    r = begin(db, demo, "SYNR")
    o = int(r["opens_at"].timestamp())
    DelayedFeed.lost = {o + 1800, o + 2100}   # half of the bar that ends at 10:45
    r = drive(db, r, steps=80)
    full = {e: ok for _, e, ok in delayed}
    assert r["status"] == "done" and not any(full[o + 2700]) and all(full[o + 3600]) and all(full[int(r["closes_at"].timestamp())])
    assert one(db, "select count(*) n from positions where owner_id = %s and closed_at is null", demo["owner_id"])["n"] == 0


def test_1_a_live_session_waits_for_a_bar_instead_of_skipping_it(db, demo, monkeypatch):  # noqa: F811
    DelayedFeed.lost = set()
    monkeypatch.setattr(connect, "delay_of", lambda conn: 0)   # the provider says it is current, but delivers late
    late = {"by": 240}

    class Slow(DelayedFeed):
        def bars(self, ex, symbol, day, tf, now):
            for b in synthetic_day(ex, symbol.split("@")[0], day) if tf == "5m" else []:
                if b.end <= now and b.end + late["by"] <= clock["now"].timestamp():
                    yield b, b.end
    clock = {}
    monkeypatch.setattr(connect, "feed", lambda c, conn: Slow(conn))
    ex_day = date(2026, 11, 17)
    r0 = one(db, "select * from exchanges where id = 'SYNR'")
    assert r0
    start = datetime(2026, 11, 17, 6, 30, tzinfo=UTC)
    r = sessions.start(db, demo, "SYNR", ex_day, "monitor", now=start)
    judged = []
    now = start
    while now < start + timedelta(minutes=80):
        now += timedelta(seconds=30)
        clock["now"] = now
        sessions.advance(db, r["id"], now, 4)
        judged.append((now, one(db, "select checkpoint from session_runs where id = %s", r["id"])["checkpoint"].get("last_step")))
    first = next(n for n, x in judged if x == int(datetime(2026, 11, 17, 7, 15, tzinfo=UTC).timestamp()))
    assert datetime(2026, 11, 17, 7, 19, tzinfo=UTC) <= first <= datetime(2026, 11, 17, 7, 21, tzinfo=UTC)   # when it came, not at 10:16 without it


def test_1_the_age_limit_counts_the_delay(db, demo, delayed):  # noqa: F811
    p = one(db, "select * from risk_policies where owner_id = %s and exchange_id = 'SYNR'", demo["owner_id"])
    insert(db, "risk_policies", **demo, version=p["version"] + 1, exchange_id="SYNR", limits=p["limits"] | {"max_data_age_min": 10}, approved_by="t")
    drive(db, begin(db, demo, "SYNR"), steps=80)
    assert one(db, "select count(*) n from orders where owner_id = %s", demo["owner_id"])["n"] == 0
    assert {x["reason"] for x in rows(db, "select reason from opportunities where owner_id = %s and next_action = 'blocked_by_risk'", demo["owner_id"])} <= {"risk.stale_data", "risk.market_closed"}


# ================================================= 2. backtest order of events
STRONG = validate({"tf": "15m", "conditions": [{"id": "x", "role": "trigger", "type": "strong_close", "min": 0.75}], "stop": {"type": "signal_low", "ticks": 1}, "target_r": 2, "max_bars": 5})


def book(a_high=100.2, a_close=100, **limits):
    def symbol(h, c=100):
        return {"bars": [Bar(0, 900, 99.5, 100, 99.01, 100, 100), Bar(900, 1800, 100, h, 99.9, c, 100), Bar(1800, 2700, 100, 100.2, 99.8, 100, 100)], "ctx": [], "tick": .01, "lot": 1}
    out = simulate({"A": symbol(a_high, a_close), "B": symbol(100.2), "_last": {2700}}, STRONG, FREE, LIMITS | limits, 0, 2700, 10000)
    return sorted((t["symbol"], t["entry_at"], t["qty"], t["entry"]) for t in out["trades"]), out


@pytest.mark.parametrize("change", [{"a_high": 102.1}, {"a_high": 101, "a_close": 101}, {"a_high": 150, "a_close": 140}])
@pytest.mark.parametrize("limits", [{}, {"max_open": 2, "max_exposure_pct": 60}])
def test_2_a_later_price_in_one_symbol_never_changes_a_fill_in_another(change, limits):
    def first(fills):   # orders placed before the bar in question; a later signal of A's own may differ
        return [f for f in fills if f[1] == 900]
    assert first(book(**limits)[0]) == first(book(**change, **limits)[0]) != []


def test_2_capacity_goes_to_symbols_in_a_fixed_order():
    fills, out = book(a_high=102.1)
    assert [f[0] for f in fills] == ["A"] and out["metrics"]["refused"] == {"risk.max_open": 1}


def test_2_the_live_session_uses_the_same_order(db, demo):  # noqa: F811
    """A closes inside the bar; B's waiting order was already refused or filled at the open, whatever A did."""
    results = []
    for high in (100.2, 130):
        S, iid, bars, t, order = pending(db, demo, 1, limits={"max_open": 1}, gap_other=high)
        S.trade_step(t, int(t.timestamp()))
        results.append(one(db, "select status from orders where id = %s", order["id"])["status"])
        db.execute("update session_runs set status = 'cancelled' where id = %s", (S.run["id"],))
        db.execute("update positions set closed_at = now(), net = 0 where owner_id = %s and closed_at is null", (demo["owner_id"],))
    assert results[0] == results[1]


# ================================================= 3. the opening gap
def test_3_the_reviewed_example_fits_nine_units(db, demo):  # noqa: F811
    S, iid, bars, t, order = pending(db, demo, 1.1, cash=10000, qty=40, limits={"max_position_pct": 40}, free=True)
    S.fill(iid, bars, t)
    pos = one(db, "select * from positions where opportunity_id = %s", order["opportunity_id"])
    assert (float(pos["qty"]), float(pos["entry"])) == (9, 110) and 9 * (110 - 99) <= 100
    ev = one(db, "select * from opportunity_events where opportunity_id = %s order by created_at desc limit 1", order["opportunity_id"])
    assert (ev["reason"], ev["params"]["asked"], ev["params"]["qty"]) == ("filled_reduced", 40, 9)


def test_3_the_quantity_never_grows(db, demo):  # noqa: F811
    S, iid, bars, t, order = pending(db, demo, 0.995, cash=10000, qty=3, free=True)
    S.fill(iid, bars, t)
    assert one(db, "select qty from positions where opportunity_id = %s", order["opportunity_id"])["qty"] == 3


def test_3_nothing_affordable_cancels_with_the_reason(db, demo):  # noqa: F811
    S, iid, bars, t, order = pending(db, demo, 3, cash=10000, qty=40, free=True)   # one unit would risk 201 of a budget of 100
    S.fill(iid, bars, t)
    assert one(db, "select status, reason from orders where id = %s", order["id"]) == {"status": "cancelled", "reason": "risk.too_small"}
    assert not rows(db, "select 1 from positions where opportunity_id = %s", order["opportunity_id"])


def test_3_waiting_orders_cannot_take_the_same_money_twice(db, demo):  # noqa: F811
    S, iid, bars, t, order = pending(db, demo, 1, cash=10000, qty=40, limits={"max_exposure_pct": 50, "max_position_pct": 40, "risk_pct": 5}, free=True, second=40)
    ids = list(S.instruments)[:2]
    assert S.book(S.account()).exposure == 8000   # both are promised, before either is filled
    for i in ids:
        S.fill(i, bars, t)
    total = one(db, "select sum(qty * entry) s from positions where account_id = %s and closed_at is null", S.account()["id"])["s"]
    assert 0 < float(total) <= 5000


@pytest.mark.parametrize("stop, why", [("kill", "risk.kill_switch"), ("loss", "risk.daily_loss")])
def test_3_stop_controls_apply_again_at_the_fill(db, demo, web, stop, why):  # noqa: F811
    S, iid, bars, t, order = pending(db, demo, 1, cash=10000, qty=10, free=True)
    if stop == "kill":
        S.kills = {None}
    else:
        o = one(db, "select * from opportunities where id = %s", order["opportunity_id"])
        insert(db, "positions", **demo, account_id=S.account()["id"], instrument_id=list(S.instruments)[1], opportunity_id=o["id"], strategy_version_id=o["strategy_version_id"], qty=1, entry=500, stop=1, target=900, last_price=100, opened_at=t,
               closed_at=t, exit=100, net=-400, updated_at=t)
        insert(db, "ledger", **demo, account_id=S.account()["id"], kind="sell", amount=-400, at=t, idempotency_key="loss")
    S.fill(iid, bars, t)
    assert one(db, "select status, reason from orders where id = %s", order["id"]) == {"status": "cancelled", "reason": why}


# ================================================= 4. long lessons
def test_4_one_paragraph_over_the_limit_is_sent_with_exact_offsets(db, web):
    assert len(model.select_passages([{"body": "س" * 6001}], 6000)[0]) == 1
    v = add_source(web, "س" * 6001)
    t = add_task(web, "rule.extract", {"source_version_id": str(v)})
    drain(db)
    calls = rows(db, "select request_redacted r from model_calls where task_id = %s order by created_at", t["id"])
    assert [c["r"]["chars"] for c in calls] == [6000, 1] and result(db, t)["output"]["complete"] is True


def test_4_a_source_without_text_never_reaches_a_model(db, web):
    s = web.execute("insert into sources (space, title, author, origin, rights) values ('sandbox', 'x', 'a', 'o', 'owned') returning id").fetchone()["id"]
    v = web.execute("insert into source_versions (space, source_id, version, body) values ('sandbox', %s, 1, ' ') returning id", (s,)).fetchone()["id"]
    t = add_task(web, "rule.extract", {"source_version_id": str(v)})
    drain(db)
    assert (result(db, t)["status"], result(db, t)["error_code"]) == ("failed", "source.no_text")
    assert one(db, "select count(*) n from model_calls where task_id = %s", t["id"])["n"] == 0


@pytest.mark.parametrize("glue", ["\n", "\n\n"])
def test_4_a_rule_and_its_exception_on_two_sides_of_a_cut_stay_together(db, web, glue):
    head = "كلمة " * 1180   # the cut falls between the two lines
    rule, exc = "قاعدة: ندخل بعد إغلاق الشمعة فوق القمة", "استثناء: لا نحكم عند غياب الحجم"
    body = head + "\n" + rule + glue + exc + " " + "تتمة " * 900
    assert len(head) + len(rule) < tasks.CONTEXT_LIMIT < len(head) + len(rule) + len(exc) + 900 * 5
    v = add_source(web, body)
    t = add_task(web, "rule.extract", {"source_version_id": str(v)})
    drain(db)
    out = result(db, t)["output"]
    assert len(out["items"]) == 1 and one(db, "select count(*) n from model_calls where task_id = %s", t["id"])["n"] == 2
    k = one(db, "select * from knowledge_current where id = %s", out["items"][0])
    assert k["content"]["exceptions"].startswith("لا نحكم عند غياب الحجم")
    quotes = rows(db, "select quote, start_off, end_off from citations where knowledge_version_id = %s order by start_off", k["version_id"])
    assert len(quotes) == 2 and all(body[q["start_off"]:q["end_off"]] == q["quote"] for q in quotes)


def test_4_a_stop_half_way_is_partial_and_resumes(db, web, monkeypatch):
    v = add_source(web, "\n\n".join(f"{'نص ' * 1700}\nقاعدة: رقم {i}" for i in range(3)), space="work")
    web.execute("insert into budgets (space, limit_usd) values ('work', 0.03)")
    calls = []

    class Fake(model.OpenAICompatible):
        def complete(self, passages, previous=None):
            calls.append([p["n"] for p in passages])
            return model.SimulatedExtractor().complete(passages, previous)[0], {"in": 100, "out": 100, "usd": 0.012}
    monkeypatch.setattr(model, "for_owner", lambda c, o: Fake("fake", "http://x", "k", "m", 1, 2))
    t = add_task(web, "rule.extract", {"source_version_id": str(v)}, space="work")
    drain(db)
    r = result(db, t)
    assert (r["status"], r["block_code"]) == ("blocked", "budget.exceeded")
    assert (len(r["output"]["items"]), r["output"]["complete"], r["output"]["passages_left_out"]) == (2, False, 1)
    web.execute("insert into budgets (space, limit_usd) values ('work', 1)")
    web.execute("update tasks set status = 'queued', max_attempts = max_attempts + 3, run_after = now() where id = %s", (t["id"],))
    drain(db)
    r = result(db, t)
    assert (r["status"], len(r["output"]["items"]), r["output"]["complete"], calls) == ("done", 3, True, [[1], [2], [3]])   # nothing is paid for twice


# ================================================= the fictional Arabic lesson, from import to decision
LESSON = (Path(__file__).parent / "fixtures" / "TradingLab_QA_001_AR.txt").read_text()
QA = validate({"tf": "15m", "conditions": [{"id": "close", "role": "trigger", "type": "strong_close", "min": 0.75}, {"id": "volume", "role": "confirm", "type": "volume_ratio_min", "n": 2, "min": 1.5}],
               "stop": {"type": "signal_low", "ticks": 1}, "target_r": 2, "max_bars": 5})


def test_the_fictional_lesson_reaches_a_decision_that_points_back_to_its_words(db, web, demo):  # noqa: F811
    v = add_source(web, LESSON)
    t = add_task(web, "rule.extract", {"source_version_id": str(v)})
    drain(db)
    out = result(db, t)["output"]
    assert (len(out["items"]), out["simulated"], out["complete"]) == (1, True, True)
    k = one(db, "select * from knowledge_current where id = %s", out["items"][0])
    quotes = [q["quote"] for q in rows(db, "select quote from citations where knowledge_version_id = %s order by start_off", k["version_id"])]
    assert quotes[0].startswith("تتأهل الشمعة إذا أغلق السعر فوق الافتتاح") and quotes[1].startswith("إذا تحقّق شرط الإغلاق ولم تتوفر بيانات الحجم") and len(quotes) == 2
    # the owner accepts the rule and writes the executable form; the simulator does not translate words into conditions
    web.execute("insert into reviews (space, knowledge_version_id, verdict, reason, reviewer) values ('sandbox', %s, 'accepted', 'qa', 'owner')", (k["version_id"],))
    s = web.execute("insert into strategies (space, kind, name_ar, name_en, author_kind, author_label) values ('sandbox', 'baseline', 'اختبار 001', 'QA 001', 'user', 'owner') returning id").fetchone()["id"]
    sv = web.execute("insert into strategy_versions (space, strategy_id, version, spec, scope, explain, spec_hash) values ('sandbox', %s, 1, %s, '{\"exchanges\": [\"SYNR\"], \"timeframes\": [\"15m\"]}', '{}', 'x') returning id", (s, json.dumps(QA))).fetchone()["id"]
    web.execute("insert into strategy_rules (space, strategy_version_id, knowledge_version_id) values ('sandbox', %s, %s)", (sv, k["version_id"]))
    ins = one(db, "select id from instruments where owner_id = %s and exchange_id = 'SYNR' limit 1", demo["owner_id"])["id"]
    got = {}
    for vol in (150, 149, None):
        bars = [[0, 900, 98, 101, 97, 100, 100], [900, 1800, 98, 101, 97, 100, 100], [1800, 2700, 99, 102, 98, 101, vol]]
        case = insert(db, "cases", **demo, instrument_id=ins, title_ar="حالة", title_en="case", timeframe="15m", cutoff=datetime.fromtimestamp(2700, UTC), bars=bars, context=[], data_origin="synthetic")
        insert(db, "case_outcomes", **demo, case_id=case["id"], reference_verdict="unlabelled", reference_reason="unlabelled", reference_ar="-", reference_en="-", future_bars=[])
        t = add_task(web, "case.decide", {"case_id": str(case["id"]), "version_id": str(sv)})
        drain(db)
        got[vol] = one(db, "select * from decisions where case_id = %s", case["id"])
    assert {k: d["verdict"] for k, d in got.items()} == {150: "qualified", 149: "reject", None: "abstain"}
    for d in got.values():
        cited = [p["body"] for p in rows(db, "select body from passages where id = any(select jsonb_array_elements_text(%s::jsonb)::uuid) order by ordinal", json.dumps(d["passages"]))]
        assert len(cited) == 2 and cited[0].startswith("قاعدة:") and cited[1].startswith("استثناء:")
    assert one(db, "select count(*) n from orders where owner_id = %s", demo["owner_id"])["n"] == 0   # the lesson forbids orders


def test_a_touch_of_the_high_is_not_a_strong_close():
    bars = [Bar(0, 900, 98, 101, 97, 100, 100), Bar(900, 1800, 98, 101, 97, 100, 100)]
    assert evaluate(QA, [*bars, Bar(1800, 2700, 99, 102, 98, 99.5, 400)], [], 2700, .01).verdict == "wait"
    assert evaluate(QA, [*bars, Bar(1800, 2700, 99, 99, 99, 99, 400)], [], 2700, .01).verdict == "wait"   # high equals low


_ = (DAY,)
