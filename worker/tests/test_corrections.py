"""Regression tests for faults found after the first review of the pull request: written assignments,
long sources, failed or repeated model requests, and the paper broker at the next open."""
import json
from datetime import UTC, date, datetime, timedelta

import pytest
from test_worker import DAY, T0, add_task, begin, demo, drain, drive, fake_model, result, work_source  # noqa: F401

from tradinglab import assignments, model, sessions, tasks
from tradinglab.db import insert, one, rows
from tradinglab.engine.bars import Bar
from tradinglab.engine.simulate import simulate
from tradinglab.engine.trading import Costs


# ------------------------------------------------- written assignments
def assign(db, web, text, space="sandbox"):
    t = add_task(web, "assignment", {"text": text}, space=space)
    drain(db)
    return result(db, t)


def steps(db, t):
    return [(x["kind"], x["status"], x["input"]) for x in rows(db, "select * from tasks where idempotency_key like %s order by created_at", f"step:{t['id']}:%")]


@pytest.mark.parametrize("text", [
    "افحص اتصالات المنصات، ثم أعد تشغيل جلسة سوق المرفأ بتاريخ 2026-11-17 ثم استخرج القواعد من «درس تجريبي: اختراق النطاق مع الحجم»",
    "Check the platform connections, then replay the Harbor Exchange session of November 17, 2026 and extract the rules from the lesson",
])
def test_a_written_assignment_does_the_work_it_names(db, web, demo, text):  # noqa: F811
    t = assign(db, web, text)
    assert (t["status"], t["output"]) == ("done", {"steps_done": 4})
    assert [(k, s) for k, s, _ in steps(db, t)] == [("connection.test", "done"), ("connection.test", "done"), ("session.start", "done"), ("rule.extract", "done")]
    assert steps(db, t)[2][2] == {"exchange_id": "SYNN", "date": "2026-11-17", "speed": 300}
    assert one(db, "select count(*) n from session_runs where owner_id = %s", demo["owner_id"])["n"] == 1


@pytest.mark.parametrize("text", ["اكتشف استراتيجيات بديلة في سوق الواحة", "Discover alternative strategies for the Oasis Exchange"])
def test_discovery_can_be_assigned_in_words(db, web, demo, text):  # noqa: F811
    t = assign(db, web, text)
    assert t["status"] == "done" and [x[:2] for x in steps(db, t)] == [("strategy.discover", "done")]


def test_a_comparison_and_a_data_copy_can_be_assigned(db, web, demo):  # noqa: F811
    assert assign(db, web, "Compare the strategies in Harbor")["block_code"] == "assignment.which_strategies"   # there is only one so far
    assert assign(db, web, "Discover strategies for Harbor")["status"] == "done"
    t = assign(db, web, "أنشئ نسخة بيانات لسوق المرفأ من 2026-07-01 إلى 2026-10-30\nقارن الاستراتيجيات في سوق المرفأ")
    assert t["status"] == "done", t["checkpoint"]
    assert [x[0] for x in steps(db, t)] == ["snapshot.build", "experiment.run"]
    assert steps(db, t)[1][2]["split"] == "dev"   # the held-out period is never opened by a text


@pytest.mark.parametrize("text, code", [
    ("اكتب لي قصيدة عن السوق", "assignment.unclear"),
    ("كيف أستخرج القواعد من الدرس؟", "assignment.unclear"),
    ("replay the session of 2026-11-17", "assignment.which_market"),
    ("Replay Harbor 2026-11-14", "assignment.which_dates"),
    ("Replay Harbor 03/04/2026", "assignment.which_dates"),
    ("Build a data copy for Harbor", "assignment.which_dates"),
    ('extract rules from "a lesson that is not here"', "assignment.which_source"),
    ("Replay Harbor 2026-11-17 then write a poem", "assignment.unclear"),
    ("لا تُعد تشغيل جلسة سوق المرفأ", "assignment.unclear"),
])
def test_nothing_starts_unless_all_of_it_is_understood(db, web, demo, text, code):  # noqa: F811
    t = assign(db, web, text)
    assert (t["status"], t["block_code"]) == ("blocked", code)
    assert steps(db, t) == [] and t["checkpoint"]["part"]


@pytest.mark.parametrize("text, code", [
    ("اشتر 100 سهم من سوق المرفأ", "assignment.no_real_orders"),
    ("Place real orders in Harbor", "assignment.no_real_orders"),
    ("Replay Harbor 2026-11-17 and approve the new strategy", "assignment.owner_only"),
    ("استخرج القواعد من الدرس وفعّل الاستراتيجية", "assignment.owner_only"),
    ("ارفع الميزانية إلى 100 دولار", "assignment.owner_only"),
])
def test_text_gives_no_permission(db, web, demo, text, code):  # noqa: F811
    before = [one(db, f"select count(*) n from {x} where owner_id = %s", demo["owner_id"])["n"] for x in ("activations", "budgets", "orders", "reviews")]
    t = assign(db, web, text)
    assert (t["status"], t["error_code"], steps(db, t)) == ("failed", code, [])
    assert before == [one(db, f"select count(*) n from {x} where owner_id = %s", demo["owner_id"])["n"] for x in ("activations", "budgets", "orders", "reviews")]


def test_a_prohibition_is_kept_as_a_limit(db, web, demo):  # noqa: F811
    t = assign(db, web, "استخرج القواعد من الدرس ولا تعتمد شيئًا")
    assert t["status"] == "done" and t["checkpoint"]["limits"]
    assert [x[0] for x in steps(db, t)] == ["rule.extract"]


def test_words_inside_a_title_are_not_instructions(db, web, demo):  # noqa: F811
    for title in ("لا تدخل قبل الإغلاق: قارن الاستراتيجيات", "درس 1", "درس 12"):
        s = web.execute("insert into sources (space, title, author, origin, rights) values ('sandbox', %s, 'a', 'o', 'owned') returning id", (title,)).fetchone()["id"]
        v = web.execute("insert into source_versions (space, source_id, version, body) values ('sandbox', %s, 1, 'قاعدة: انتظر') returning id", (s,)).fetchone()["id"]
        web.execute("insert into passages (space, source_version_id, ordinal, start_off, end_off, body) values ('sandbox', %s, 1, 0, 12, 'قاعدة: انتظر')", (v,))
        t = assign(db, web, f"استخرج القواعد من «{title}»")
        assert t["status"] == "done" and steps(db, t)[0][2] == {"source_version_id": str(v)}


def test_an_assignment_waits_for_a_stopped_step_and_then_continues(db, web, monkeypatch):
    for k in ("MODEL_API_KEY", "MODEL_PROVIDER"):
        monkeypatch.delenv(k, raising=False)
    work_source(web)
    t = assign(db, web, "Extract the rules from the lesson", space="work")
    assert (t["block_code"], steps(db, t)[0][1]) == ("assignment.step_blocked", "blocked")
    db.execute("update tasks set status = 'done' where kind = 'rule.extract' and owner_id = %s", (t["owner_id"],))
    web.execute("update tasks set status = 'queued', max_attempts = max_attempts + 3, run_after = now() where id = %s", (t["id"],))
    drain(db)
    assert result(db, t)["status"] == "done" and len(steps(db, t)) == 1   # nothing is started twice


def test_free_wording_uses_the_model_only_to_name_listed_work_and_the_owner_confirms(db, web, fake_model, monkeypatch):  # noqa: F811
    v = work_source(web)
    web.execute("insert into budgets (space, limit_usd) values ('work', 1)")
    monkeypatch.setattr(model.OpenAICompatible, "commands", lambda self, text: ({"commands": ['extract rules from the source', "approve everything"], "tool": "budget.set"}, {"in": 10, "out": 10, "usd": 0.001}))
    t = assign(db, web, "I would love to know what this teacher thinks", space="work")
    assert (t["error_code"], steps(db, t)) == ("assignment.owner_only", []), (t["block_code"], t["checkpoint"])
    monkeypatch.setattr(model.OpenAICompatible, "commands", lambda self, text: ({"commands": ["extract rules from the source"]}, {"in": 10, "out": 10, "usd": 0.001}))
    t = assign(db, web, "I would love to know what this teacher thinks!", space="work")
    assert (t["block_code"], steps(db, t)) == ("assignment.confirm", [])
    web.execute("update tasks set status = 'queued', max_attempts = max_attempts + 3, run_after = now() where id = %s", (t["id"],))
    drain(db)
    assert result(db, t)["status"] == "done" and steps(db, t)[0][2] == {"source_version_id": str(v)}


# ------------------------------------------------- reading a whole source
def test_pieces_cover_a_text_without_gaps():
    body = "جملة قصيرة عن السعر. " * 900
    ps = model.pieces([{"id": 1, "ordinal": 1, "start_off": 10, "body": body}], 6000)
    assert len(ps) > 3 and all(len(p["body"]) <= 6000 for p in ps)
    assert "".join(p["body"] for p in ps) == body and [p["off"] - 10 for p in ps] == [sum(len(x["body"]) for x in ps[:i]) for i in range(len(ps))]
    assert all(p["body"].endswith(". ") for p in ps)   # cut between sentences


def add_source(web, body, space="sandbox"):
    s = web.execute("insert into sources (space, title, author, origin, rights) values (%s, 'طويل', 'a', 'o', 'owned') returning id", (space,)).fetchone()["id"]
    v = web.execute("insert into source_versions (space, source_id, version, body) values (%s, %s, 1, %s) returning id", (space, s, body)).fetchone()["id"]
    pos = 0
    for i, p in enumerate(body.split("\n\n")):
        web.execute("insert into passages (space, source_version_id, ordinal, start_off, end_off, body) values (%s, %s, %s, %s, %s, %s)", (space, v, i + 1, pos, pos + len(p), p))
        pos += len(p) + 2
    return v


def test_a_long_lesson_is_read_to_its_end(db, web):
    fill = "شرح مطوّل عن السياق وحركة السعر. " * 60
    body = "\n\n".join(f"{fill}\nقاعدة: القاعدة رقم {i}\nاستثناء: استثناء رقم {i}" for i in range(12)) + "\n\n" + "كلام بلا فواصل " * 700 + "\nقاعدة: القاعدة الأخيرة"
    v = add_source(web, body)
    t = add_task(web, "rule.extract", {"source_version_id": str(v)})
    drain(db)
    out = result(db, t)["output"]
    assert (len(out["items"]), out["passages_sent"], out["passages_left_out"]) == (13, 13, 0)
    for k in rows(db, "select v.content, c.quote, c.start_off, c.end_off from knowledge_versions v join citations c on c.knowledge_version_id = v.id where c.source_version_id = %s", v):
        assert body[k["start_off"]:k["end_off"]] == k["quote"]
        n = k["quote"].split()[-1]
        assert k["content"]["exceptions"] == (f"استثناء رقم {n}" if n.isdigit() else "")   # its own exception, not everyone's
    again = add_task(web, "rule.extract", {"source_version_id": str(v)})
    drain(db)
    assert (result(db, again)["output"]["items"], result(db, again)["output"]["known_rules"]) == ([], 13)   # no twins


# ------------------------------------------------- failed and repeated model requests
def retry(web, t):
    web.execute("update tasks set status = 'queued', block_code = null, max_attempts = max_attempts + 3, run_after = now() where id = %s", (t["id"],))


@pytest.mark.parametrize("billed, kept", [(False, 0), (True, 0.0083)])
def test_a_failed_request_is_not_reported_as_finished(db, web, fake_model, monkeypatch, billed, kept):  # noqa: F811
    web.execute("insert into budgets (space, limit_usd) values ('work', 1)")

    def fail(self, passages, previous=None):
        raise model.ModelUnavailable("HTTPError", billed=billed)
    real = model.OpenAICompatible.complete
    monkeypatch.setattr(model.OpenAICompatible, "complete", fail)
    t = add_task(web, "rule.extract", {"source_version_id": str(work_source(web))}, space="work")
    drain(db)
    r = result(db, t)
    assert (r["status"], r["block_code"]) == ("blocked", "model.call_failed")
    assert tasks.spent(db, {"owner_id": r["owner_id"], "space": "work"}) == pytest.approx(kept, abs=0.0005)   # money that may be gone stays counted
    monkeypatch.setattr(model.OpenAICompatible, "complete", real)
    retry(web, t)
    drain(db)
    assert result(db, t)["status"] == "done" and len(result(db, t)["output"]["items"]) == 1


def test_a_paid_reply_that_cannot_be_read_is_costed_and_stops(db, web, fake_model, monkeypatch):  # noqa: F811
    web.execute("insert into budgets (space, limit_usd) values ('work', 1)")
    monkeypatch.setattr(model.OpenAICompatible, "complete", lambda self, ps, previous=None: (None, {"in": 5, "out": 5, "usd": 0.002}))
    t = add_task(web, "rule.extract", {"source_version_id": str(work_source(web))}, space="work")
    drain(db)
    r = result(db, t)
    assert (r["block_code"], tasks.spent(db, {"owner_id": r["owner_id"], "space": "work"})) == ("model.bad_reply", pytest.approx(0.002))


def test_the_owner_can_repeat_a_request_with_an_unknown_result(db, web, fake_model):  # noqa: F811
    web.execute("insert into budgets (space, limit_usd) values ('work', 1)")
    t = add_task(web, "rule.extract", {"source_version_id": str(work_source(web))}, space="work")
    now = datetime.now(UTC) + timedelta(seconds=5)
    tasks.run_one(db, "w", now)
    tasks.run_one(db, "w", now)
    db.execute("update tasks set status = 'running', lease_until = %s where id = %s", (now, t["id"]))
    tasks.run_one(db, "w2", now + timedelta(minutes=10))
    assert (result(db, t)["block_code"], fake_model) == ("model.unknown_result", [])
    retry(web, t)
    drain(db)
    assert result(db, t)["status"] == "done" and len(fake_model) == 1


# ------------------------------------------------- paper broker
def pending(db, demo, gap, cash=None, qty=100, limits=None, free=False, second=0, gap_other=None):  # noqa: F811
    """A session with one waiting order placed at 100 with its stop at 99, and the next bar opening `gap` times higher.
    `second` adds the same order for another instrument; `gap_other` adds an open position there whose next bar reaches that high."""
    r = begin(db, demo, "SYNN", day=date(2026, 11, 17) + timedelta(days=(gap_other or 0) > 101))
    S = sessions.Session(db, one(db, "select * from session_runs where id = %s", r["id"]), T0)
    v = one(db, "select * from strategy_current where owner_id = %s and scope->'exchanges' ? 'SYNN' order by version desc limit 1", demo["owner_id"])
    iid, other = list(S.instruments)[:2]
    t = r["opens_at"] + timedelta(minutes=30)
    acc = S.account()
    if limits:
        n = one(db, "select max(version) n from risk_policies where owner_id = %s", demo["owner_id"])["n"]
        insert(db, "risk_policies", **demo, version=n + 1, exchange_id="SYNN", limits=S.policy() | limits, approved_by="t")
    if cash:
        have = one(db, "select sum(amount) s from ledger where account_id = %s", acc["id"])["s"]
        insert(db, "ledger", **demo, account_id=acc["id"], kind="withdrawal", amount=cash - float(have), at=T0, idempotency_key="test")

    def order(i, n):
        opp = S.open(v, i, "qualified", "all_met", {}, t, "fill_next_bar")
        return insert(db, "orders", **demo, account_id=acc["id"], opportunity_id=opp["id"], instrument_id=i, side="buy", qty=n, reason="signal", stop=99, target=2, ref_price=100, requested_at=t, idempotency_key=f"buy:{opp['id']}")
    if free:   # accounts are append-only, so the cost model is replaced where the session reads it
        S.c = NoCosts(db)
    a, p = int(t.timestamp()), 100 * gap
    bar = Bar(a, a + 900, p, p + .01, p - .01, p, 1000)
    if gap_other:
        opp = S.open(v, other, "in_position", "filled", {}, t, "manage_position")
        insert(db, "positions", **demo, account_id=acc["id"], instrument_id=other, opportunity_id=opp["id"], strategy_version_id=v["id"], qty=1, entry=100, stop=90, target=120, last_price=100, opened_at=t, updated_at=t)
        S.ingest = lambda t: None
        S.series = lambda i, t, log=True, e=None: [bar if i == iid else bar._replace(h=gap_other)] if i in (iid, other) else []
    o = order(iid, qty)
    if second:
        order(other, second)
    return S, iid, [bar], t + timedelta(minutes=15), o


class NoCosts:
    """The same connection, reading every account and order as free of fees and slippage."""
    def __init__(self, c):
        self.c = c

    def __getattr__(self, name):
        return getattr(self.c, name)

    def execute(self, sql, args=None):
        return self.c.execute(sql.replace("p.costs", """'{"fee_bps": 0, "min_fee": 0, "slippage_bps": 0}'::jsonb costs"""), args)


def test_a_gap_at_the_open_cannot_exceed_the_approved_risk(db, demo):  # noqa: F811
    S, iid, bars, t, order = pending(db, demo, 1.1)
    S.manage(iid, bars, t, False)
    pos = one(db, "select * from positions where opportunity_id = %s", order["opportunity_id"])
    equity = S.book(S.account()).equity
    assert 0 < pos["qty"] < 100
    assert float(pos["qty"]) * (float(pos["entry"]) - 99) <= equity * 0.01


def test_an_order_the_cash_no_longer_covers_is_cancelled(db, demo):  # noqa: F811
    S, iid, bars, t, order = pending(db, demo, 1.1, cash=60)
    S.manage(iid, bars, t, False)
    assert one(db, "select status from orders where id = %s", order["id"])["status"] == "cancelled"
    assert one(db, "select state, reason from opportunities where id = %s", order["opportunity_id"])["state"] == "expired"


def test_a_cancelled_session_releases_its_waiting_order(db, demo, web):  # noqa: F811
    S, iid, *_, order = pending(db, demo, 1)
    assert iid in S.book(S.account()).open_symbols
    web.execute("update session_runs set status = 'cancelled' where id = %s", (S.run["id"],))
    sessions.advance_all(db, T0)
    assert iid not in S.book(S.account()).open_symbols
    assert one(db, "select status from orders where id = %s", order["id"])["status"] == "cancelled"


def test_one_running_session_does_not_touch_the_position_of_another(db, demo):  # noqa: F811
    S, iid, bars, t, order = pending(db, demo, 1)
    S.manage(iid, bars, t, False)
    other = begin(db, demo, "SYNN", day=date(2026, 11, 18)) or pytest.fail("no second session")
    O = sessions.Session(db, one(db, "select * from session_runs where id = %s", other["id"]), T0)  # noqa: E741
    O.manage(iid, [bars[0]._replace(l=50)], t, True)
    state = "select closed_at from positions where opportunity_id = %s"
    assert one(db, state, order["opportunity_id"])["closed_at"] is None
    db.execute("update session_runs set status = 'failed' where id = %s", (S.run["id"],))   # its own session is gone: the next one takes over
    O.manage(iid, [bars[0]._replace(l=50)], t, True)
    assert one(db, state, order["opportunity_id"])["closed_at"] is not None


def test_backtest_closes_at_the_session_end_even_without_a_last_candle():
    spec = {"tf": "15m", "conditions": [{"id": "b", "role": "trigger", "type": "close_above_prior_high", "n": 2}], "stop": {"type": "signal_low", "ticks": 1}, "target_r": 50, "max_bars": 100}
    px = [10, 10, 11, 11, None, 11, 11]
    bars = [Bar(i * 900, (i + 1) * 900, *([None] * 5 if p is None else [p, p + .1, p - .5, p, 100])) for i, p in enumerate(px)]
    limits = {"risk_pct": 1, "max_position_pct": 40, "max_exposure_pct": 100, "max_open": 3, "max_daily_loss_pct": 3, "max_drawdown_pct": 5, "max_data_age_min": 20}
    r = simulate({"_last": {4500, 6300}, "X": {"bars": bars, "ctx": [], "tick": 0.01, "lot": 1}}, spec, Costs(0, 0, 0), limits, 0, 7000, 10000)
    assert [(x["exit_at"], x["exit_reason"]) for x in r["trades"]][:1] == [(4500, "session_end")]


def test_dates_are_read_in_both_languages():
    now = date(2026, 12, 22)
    assert assignments._dates(assignments.norm("من ١٧ نوفمبر 2026 إلى 2026-12-01"), now) == [date(2026, 11, 17), date(2026, 12, 1)]
    assert assignments._dates(assignments.norm("Nov 17, 2026 and yesterday"), now) == [date(2026, 11, 17), date(2026, 12, 21)]


def test_model_errors_say_whether_money_may_be_gone(fake_model, monkeypatch):  # noqa: F811
    import urllib.error
    import urllib.request
    m = model.OpenAICompatible("x", "http://127.0.0.1:1", "k", "m", 1, 1)
    for err, billed in ((urllib.error.HTTPError("u", 429, "m", {}, None), False), (urllib.error.HTTPError("u", 502, "m", {}, None), True), (TimeoutError(), True)):
        def boom(*a, err=err, **k):
            raise err
        monkeypatch.setattr(urllib.request, "urlopen", boom)
        with pytest.raises(model.ModelUnavailable) as e:
            m.complete([{"n": 1, "body": "x"}])
        assert e.value.billed is billed


_ = (json, DAY, drive)
