import json
import threading
import uuid
from datetime import UTC, date, datetime, timedelta
from http.server import BaseHTTPRequestHandler, HTTPServer

import psycopg
import pytest
from conftest import as_user

from tradinglab import sessions, tasks
from tradinglab.db import insert, one, rows
from tradinglab.main import tick

DAY = date(2026, 11, 17)
T0 = datetime(2026, 12, 22, 6, tzinfo=UTC)


def add_task(web, kind, input=None, key=None, space="sandbox", exploration=False):
    return web.execute("insert into tasks (space, kind, input, idempotency_key, exploration) values (%s, %s, %s, %s, %s) returning *", (space, kind, json.dumps(input or {}), key or kind + str(datetime.now()), exploration)).fetchone()


def drain(db, limit=400):
    now = datetime.now(UTC) + timedelta(hours=1)
    for i in range(limit):
        if not tasks.run_one(db, "t", now + timedelta(minutes=i)):   # time passes, so a waiting retry comes due
            return
    raise AssertionError("queue did not drain")


def result(db, t):
    return one(db, "select * from tasks where id = %s", t["id"])


@pytest.fixture
def demo(db, web, user):
    add_task(web, "sandbox.seed")
    for key, name in (("synthetic_alpha", "Alpha"), ("synthetic_beta", "Beta")):
        c = web.execute("insert into connections (space, provider_key, name, kind) values ('sandbox', %s, %s, 'market_data') returning id", (key, name)).fetchone()
        add_task(web, "connection.test", {"connection_id": str(c["id"])})
    drain(db)
    bad = rows(db, "select kind, error_code from tasks where owner_id = %s and status <> 'done'", user)
    assert not bad, bad
    return {"owner_id": user, "space": "sandbox"}


def begin(db, o, ex, mode="replay", now=T0, day=DAY):
    r = sessions.start(db, o, ex, day, mode, speed=100000, now=now)
    db.execute("update session_runs set wall_at = %s where id = %s", (now, r["id"]))
    return r


def drive(db, r, start=T0, steps=60, hook=None):
    now = start
    for i in range(steps):
        now += timedelta(seconds=5)
        if hook:
            hook(i)
        sessions.advance(db, r["id"], now, 1)
        cur = one(db, "select * from session_runs where id = %s", r["id"])
        if cur["status"] != "running":
            return cur
    return cur


def opps(db, r):
    return {(o["symbol"], o["state"], o["reason"]) for o in rows(db, "select q.*, i.symbol from opportunities q join instruments i on i.id = q.instrument_id where run_id = %s", r["id"])}


def test_two_markets_run_together_with_all_outcomes(db, demo, user):
    a, b = begin(db, demo, "SYNR"), begin(db, demo, "SYNN")
    a, b = drive(db, a), drive(db, b)
    assert (a["status"], b["status"]) == ("done", "done"), (a, b)
    ra, rb = opps(db, a), opps(db, b)
    assert ("NOOR", "closed", "exit.target") in ra
    assert ("RIMA", "rejected", "condition_failed") in ra
    assert ("SAHL", "abstained", "data.bars") in ra
    assert ("NOOR", "closed", "exit.stop") in rb
    assert any(s == "PIKE" and st == "abstained" for s, st, _ in rb)
    kinds = {i["kind"] for i in rows(db, "select kind from incidents where owner_id = %s", user)}
    assert {"gap", "conflict", "late", "switch"} <= kinds
    assert a["report"]["currency"] == "SAR" and b["report"]["currency"] == "USD"
    assert a["report"]["net"] > 0 > b["report"]["net"]
    assert a["report"]["next_session"]["date"] == "2026-11-18" and len(a["report"]["next_session"]["items"]) == 3
    # both feeds delivered SYNN, yet each opportunity and position exists once
    assert one(db, "select count(*) n from positions where owner_id = %s", user)["n"] == 2
    # cash reconciles with positions
    for r in rows(db, "select a.id, (select sum(amount) from ledger l where l.account_id = a.id) cash, (select amount from ledger l where l.account_id = a.id and kind = 'deposit') start, (select coalesce(sum(net), 0) from positions p where p.account_id = a.id) net from accounts a where owner_id = %s", user):
        assert float(r["cash"]) == pytest.approx(float(r["start"]) + float(r["net"]), abs=1e-3)
    assert one(db, "select count(*) n from observations where owner_id = %s and code = 'condition_blocked'", user)["n"] >= 1


def test_every_decision_used_only_data_that_had_arrived(db, demo, user):
    r = drive(db, begin(db, demo, "SYNN"))
    run = one(db, "select * from session_runs where id = %s", r["id"])
    s = sessions.Session(db, run, T0)
    n = 0
    for d in rows(db, "select d.*, v.spec from decisions d join strategy_versions v on v.id = d.strategy_version_id where run_id = %s", r["id"]):
        # all candles of the day are now stored; rebuilding the view at the cutoff must give the same inputs
        again = sessions.dsl.inputs_hash(d["spec"], s.series(d["instrument_id"], d["cutoff"], False), s.context(d["instrument_id"], d["cutoff"]), int(d["cutoff"].timestamp()))
        assert again == d["inputs_hash"]
        n += 1
    assert n >= 3


def test_restart_repeats_nothing(db, demo, user):
    r = begin(db, demo, "SYNR")
    one_go = drive(db, r)
    before = opps(db, r), one_go["report"]["net"]
    add = insert(db, "session_runs", **demo, exchange_id="SYNR", session_date=DAY, mode="replay", speed=100000, clock=r["opens_at"] - timedelta(minutes=30), opens_at=r["opens_at"], closes_at=r["closes_at"], wall_at=T0, idempotency_key="again")
    # crash in the middle of a step: the transaction is lost, the next worker continues from the checkpoint
    now = T0
    for i in range(80):
        now += timedelta(seconds=5)
        if i in (6, 13, 14):
            with pytest.raises(RuntimeError), db.transaction():
                run = one(db, "select * from session_runs where id = %s for update", add["id"])
                s = sessions.Session(db, run, now)
                s.step(s.next_time())
                raise RuntimeError("power cut")
        sessions.advance(db, add["id"], now, 1)
    after = one(db, "select * from session_runs where id = %s", add["id"])
    assert after["status"] == "done"
    assert opps(db, add) == before[0]
    assert after["report"]["steps"] == one_go["report"]["steps"] == 20
    assert rows(db, "select opportunity_id from orders where owner_id = %s and side = 'buy' group by 1 having count(*) > 1", user) == []


def test_long_pause_does_not_jump_a_replay(db, demo):
    r = begin(db, demo, "SYNR")
    db.execute("update session_runs set speed = 60 where id = %s", (r["id"],))
    sessions.advance(db, r["id"], T0 + timedelta(hours=9), 50)
    assert one(db, "select phase from session_runs where id = %s", r["id"])["phase"] == "preopen"


def test_one_connector_down_affects_only_its_scope(db, demo, user, web):
    a, b = begin(db, demo, "SYNR"), begin(db, demo, "SYNN")
    alpha = one(db, "select id from connections where owner_id = %s and provider_key = 'synthetic_alpha'", user)["id"]

    def outage(i):
        if i == 6:
            web.execute("update connections set fault = true where id = %s", (alpha,))
    a, b = drive(db, a, hook=outage), drive(db, b)
    assert not {s for s, st, _ in opps(db, a) if st in ("closed", "in_position")}         # SYNR has only alpha: decisions stop
    assert ("NOOR", "closed", "exit.stop") in opps(db, b)                                   # SYNN continues on beta
    out = rows(db, "select * from incidents where owner_id = %s and kind = 'outage'", user)
    assert {o["exchange_id"] for o in out} == {"SYNR", "SYNN"}


def test_recovery_resumes_without_a_second_alert(db, demo, user, web):
    a = begin(db, demo, "SYNR")
    alpha = one(db, "select id from connections where owner_id = %s and provider_key = 'synthetic_alpha'", user)["id"]
    drive(db, a, hook=lambda i: web.execute("update connections set fault = %s where id = %s", (3 <= i < 6, alpha)))
    out = rows(db, "select * from incidents where owner_id = %s and kind = 'outage'", user)
    assert len(out) == 1 and out[0]["resolved_at"]
    assert len(rows(db, "select 1 from alerts where owner_id = %s and code = 'incident_outage'", user)) == 1
    assert ("NOOR", "closed", "exit.target") in opps(db, a)


def test_suspended_connector_is_not_read(db, demo, user, web):
    web.execute("update connections set status = 'suspended' where provider_key = 'synthetic_alpha'")
    a = drive(db, begin(db, demo, "SYNR"))
    assert a["status"] == "done" and one(db, "select count(*) n from candles where owner_id = %s", user)["n"] == 0


def test_kill_switch_blocks_orders_in_engine_and_database(db, demo, user, web):
    web.execute("insert into kill_switches (space, active, reason, actor) values ('sandbox', true, 'test', 'owner')")
    a = drive(db, begin(db, demo, "SYNR"))
    assert ("NOOR", "qualified", "risk.kill_switch") in opps(db, a)
    opp = one(db, "select * from opportunities where run_id = %s limit 1", a["id"])
    acc = one(db, "select * from accounts where owner_id = %s and exchange_id = 'SYNR'", user)
    with pytest.raises(psycopg.errors.DatabaseError, match="emergency stop"):
        insert(db, "orders", **demo, account_id=acc["id"], opportunity_id=opp["id"], instrument_id=opp["instrument_id"], side="buy", qty=1, reason="x", requested_at=T0, idempotency_key="direct")
    web.execute("insert into kill_switches (space, active, reason, actor) values ('sandbox', false, 'over', 'owner')")
    insert(db, "orders", **demo, account_id=acc["id"], opportunity_id=opp["id"], instrument_id=opp["instrument_id"], side="buy", qty=1, reason="x", requested_at=T0, idempotency_key="direct")


def test_no_real_order_can_exist(db, demo, user, web):
    acc = one(db, "select * from accounts where owner_id = %s limit 1", user)
    ins = one(db, "select * from instruments where owner_id = %s limit 1", user)
    with pytest.raises(psycopg.errors.CheckViolation):
        insert(db, "orders", **demo, account_id=acc["id"], instrument_id=ins["id"], side="buy", qty=1, mode="live", reason="x", requested_at=T0, idempotency_key="live")
    with pytest.raises(psycopg.errors.CheckViolation):
        web.execute("insert into accounts (space, exchange_id, name, currency, mode, costs) values ('sandbox', 'XNYS', 'x', 'USD', 'live', '{}')")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        web.execute("insert into orders (space, account_id, instrument_id, side, qty, reason, requested_at, idempotency_key) values ('sandbox', %s, %s, 'buy', 1, 'x', now(), 'web')", (acc["id"], ins["id"]))


def test_drawdown_halt_suspends_the_strategy(db, demo, user, web):
    acc = one(db, "select * from accounts where owner_id = %s and exchange_id = 'SYNR'", user)
    web.execute("insert into risk_policies (space, version, exchange_id, limits, approved_by) select space, 2, exchange_id, limits || '{\"max_drawdown_pct\": 0.5}', 'owner' from risk_policies where exchange_id = 'SYNN'")
    b = drive(db, begin(db, demo, "SYNN"))
    act = one(db, "select v.stage, v.stage_reason from active_now a join strategy_current v on v.id = a.version_id where a.owner_id = %s and a.exchange_id = 'SYNN'", user)
    assert (act["stage"], act["stage_reason"]) == ("suspended", "paper_drawdown"), b["report"]
    # the earlier version is still there and can be reactivated by the owner
    old = one(db, "select id from strategy_current where owner_id = %s and scope->'exchanges' ? 'SYNN' and version = 1 and kind = 'baseline'", user)
    web.execute("insert into activations (space, exchange_id, version_id, reason, actor) values ('sandbox', 'SYNN', %s, 'rollback', 'owner')", (old["id"],))
    assert one(db, "select version_id from active_now where owner_id = %s and exchange_id = 'SYNN'", user)["version_id"] == old["id"]
    assert acc


def test_schedule_runs_without_a_browser_and_only_once(db, demo, user, web):
    web.execute("update schedules set paused = false")
    now = datetime(2026, 11, 18, 6, 45, tzinfo=UTC)                 # 09:45 in Riyadh, before the open
    tick(db, "w1", now)
    tick(db, "w2", now + timedelta(seconds=1))
    r = rows(db, "select * from session_runs where owner_id = %s", user)
    assert [(x["exchange_id"], x["mode"], str(x["session_date"])) for x in r] == [("SYNR", "monitor", "2026-11-18")]
    s = one(db, "select * from schedules where owner_id = %s and exchange_id = 'SYNN'", user)
    assert s["next_run_at"] == datetime(2026, 11, 18, 14, tzinfo=UTC)
    # live steps follow the clock, and steps missed while the worker was down are recorded, not decided later
    for minute in range(0, 100, 5):
        sessions.advance_all(db, now + timedelta(minutes=minute), 10)
    sessions.advance_all(db, datetime(2026, 11, 18, 12, 10, tzinfo=UTC), 50)
    r = one(db, "select * from session_runs where owner_id = %s", user)
    assert r["status"] == "done" and r["report"]["missed_steps"] >= 10
    assert one(db, "select count(*) n from orders where owner_id = %s", user)["n"] == 0


def test_a_one_session_schedule_opens_one_session_and_switches_itself_off(db, demo, user, web):
    web.execute("update schedules set paused = false, once = (exchange_id = 'SYNR')")
    for day in (18, 19):   # both sessions' opening windows, in both markets
        for hour in (6, 14):
            sessions.run_schedules(db, datetime(2026, 11, day, hour, 45, tzinfo=UTC))
            db.commit()
    runs = db.execute("select exchange_id, count(*) n from tl.session_runs where owner_id = %s group by 1 order by 1", (user,)).fetchall()
    assert [(r["exchange_id"], r["n"]) for r in runs] == [("SYNN", 2), ("SYNR", 1)]
    paused = db.execute("select exchange_id, paused from tl.schedules where owner_id = %s order by 1", (user,)).fetchall()
    assert [(s["exchange_id"], s["paused"]) for s in paused] == [("SYNN", False), ("SYNR", True)]


def test_trade_plans_are_private_fixed_and_removed_by_a_reset(db, demo, user, web):
    version = web.execute("select id from strategy_current where stage = 'paper' limit 1").fetchone()["id"]
    web.execute("insert into trade_plans (space, exchange_id, mode, capital, currency, limits, strategy_version_id, request_id) values ('sandbox', 'SYNR', 'monitor', 1000, 'SAR', '{}', %s, gen_random_uuid())", (version,))
    for column in ("capital = 5", "limits = '{}'", "strategy_version_id = null"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            web.execute(f"update trade_plans set {column}")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        db.execute("select 1 from tl.trade_plans")   # the agent's process cannot read them
    db.rollback()
    other = as_user(uuid.uuid4())
    assert other.execute("select count(*) n from trade_plans").fetchone()["n"] == 0
    other.close()
    web.execute("select reset_sandbox()")
    assert web.execute("select count(*) n from trade_plans").fetchone()["n"] == 0


def test_exploration_does_not_delay_monitoring(db, demo, web, user):
    t = add_task(web, "strategy.discover", {"exchange_id": "SYNN"}, exploration=True)
    r = begin(db, demo, "SYNR")
    now, mixed = datetime.now(UTC), 0
    db.execute("update session_runs set wall_at = %s where id = %s", (now, r["id"]))
    for _ in range(40):
        now += timedelta(seconds=5)
        a = one(db, "select clock from session_runs where id = %s", r["id"])["clock"]
        cp = result(db, t)["checkpoint"]
        tick(db, "w", now)
        if one(db, "select clock from session_runs where id = %s", r["id"])["clock"] > a and result(db, t)["checkpoint"] != cp:
            mixed += 1
    assert one(db, "select status from session_runs where id = %s", r["id"])["status"] == "done"
    assert mixed >= 5
    assert result(db, t)["status"] in ("queued", "done")


def test_discovery_records_every_attempt_and_leaves_the_active_version_alone(db, demo, web, user):
    before = one(db, "select version_id from active_now where owner_id = %s and exchange_id = 'SYNN'", user)
    t = add_task(web, "strategy.discover", {"exchange_id": "SYNN"})
    drain(db)
    t = result(db, t)
    assert t["status"] == "done", t["error_code"]
    exps = rows(db, "select e.*, (select count(*) from experiment_results r where r.experiment_id = e.id) n from experiments e where owner_id = %s order by created_at", user)
    assert [(e["kind"], e["split"], e["n"]) for e in exps] == [("comparison", "dev", 7), ("ablation", "dev", 5), ("comparison", "validation", 4)]
    kinds = {v["kind"]: v for v in rows(db, "select * from strategy_current where owner_id = %s and author_kind = 'agent'", user)}
    assert set(kinds) == {"adapted", "independent", "hybrid"}
    assert not rows(db, "select 1 from strategy_rules where strategy_version_id = %s", kinds["independent"]["id"])
    assert kinds["independent"]["author_label"] == "TradingLab AI"
    assert all(v["stage"] in ("testing", "independent", "rejected") and v["stage_reason"].startswith("evidence.") for v in kinds.values())
    assert one(db, "select version_id from active_now where owner_id = %s and exchange_id = 'SYNN'", user) == before
    obs = one(db, "select * from observations where owner_id = %s and code = 'near_miss_study'", user)
    assert obs["supports"] and obs["opposes"]
    # the same search again reaches the same rules: more evidence, no twin strategies
    again = add_task(web, "strategy.discover", {"exchange_id": "SYNN"}, key="again")
    drain(db)
    assert result(db, again)["status"] == "done"
    assert one(db, "select count(*) n from strategy_current where owner_id = %s and author_kind = 'agent'", user)["n"] == 3
    assert one(db, "select count(*) n from experiments where owner_id = %s", user)["n"] == 6


def test_a_requested_replay_runs_through_the_queue(db, demo, web, user):
    t = add_task(web, "session.start", {"exchange_id": "SYNN", "date": DAY.isoformat(), "speed": 100000})
    closed = add_task(web, "session.start", {"exchange_id": "SYNN", "date": "2026-11-15", "speed": 300})
    drain(db)
    run = one(db, "select * from session_runs where id = %s", result(db, t)["output"]["session_id"])
    assert (run["mode"], run["exchange_id"], run["session_date"]) == ("replay", "SYNN", DAY)
    assert result(db, closed)["status"] != "done" and result(db, closed)["error_code"] == "session.market_closed"


def test_a_built_case_hides_what_came_after(db, demo, web, user):
    ins = one(db, "select * from instruments where owner_id = %s and exchange_id = 'SYNN' and symbol = 'NOOR'", user)
    cut = datetime(2026, 11, 17, 18, 0, tzinfo=UTC)
    empty = add_task(web, "case.build", {"instrument_id": str(ins["id"]), "cutoff": cut.isoformat()}, key="empty")
    drain(db)
    assert result(db, empty)["error_code"] == "lab.no_data"   # nothing was stored for that day yet
    drive(db, begin(db, demo, "SYNN"))
    ok = add_task(web, "case.build", {"instrument_id": str(ins["id"]), "cutoff": cut.isoformat()})
    off = add_task(web, "case.build", {"instrument_id": str(ins["id"]), "cutoff": (cut + timedelta(minutes=7)).isoformat()}, key="off")
    drain(db)
    assert result(db, ok)["status"] == "done", result(db, ok)["error_code"]
    case = one(db, "select * from cases where id = %s", result(db, ok)["output"]["case_id"])
    assert case["bars"] and max(b[1] for b in case["bars"]) == int(cut.timestamp())
    answer = one(db, "select * from case_outcomes where case_id = %s", case["id"])
    assert answer["reference_verdict"] == "unlabelled" and min(b[1] for b in answer["future_bars"]) > cut.timestamp()
    assert not web.execute("select 1 from case_outcomes where case_id = %s", (case["id"],)).fetchall()
    assert result(db, off)["error_code"] == "case.cutoff_not_on_bar"


def test_agent_cannot_activate_a_version_for_real_work(db, demo, user, web):
    v = one(db, "select * from strategy_current where owner_id = %s limit 1", user)
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        insert(db, "activations", owner_id=user, space="work", exchange_id="SYNN", version_id=None, reason="x", actor="agent")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        insert(db, "risk_policies", owner_id=user, space="work", exchange_id="SYNN", version=9, limits={}, approved_by="agent")
    with pytest.raises(psycopg.errors.DatabaseError, match="has not passed"):
        web.execute("insert into activations (space, exchange_id, version_id, reason, actor) values ('sandbox', 'CRYP', %s, 'x', 'owner')", (v["id"],))


def test_final_split_opens_once(db, demo, web, user):
    snap = one(db, "select * from snapshots where owner_id = %s and exchange_id = 'SYNN'", user)
    v = rows(db, "select * from strategy_current where owner_id = %s and scope->'exchanges' ? 'SYNN' order by version", user)
    inp = {"snapshot_id": str(snap["id"]), "split": "final", "version_ids": [str(x["id"]) for x in v], "baseline_id": str(v[0]["id"])}
    a, _ = add_task(web, "experiment.run", inp, "f1"), drain(db)
    b, _ = add_task(web, "experiment.run", inp, "f2"), drain(db)
    assert result(db, a)["status"] == "done"
    assert (result(db, b)["status"], result(db, b)["error_code"]) == ("failed", "lab.final_already_opened")


def test_held_out_data_and_answers_are_unreadable_from_the_website(db, demo, web, user):
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        web.execute("select * from snapshot_blobs")
    assert web.execute("select count(*) n from cases").fetchone()["n"] == 3
    assert web.execute("select count(*) n from case_outcomes").fetchone()["n"] == 0
    case = web.execute("select * from cases order by title_en limit 1").fetchone()
    assert max(b[1] for b in case["bars"]) <= case["cutoff"].timestamp()
    v = web.execute("select id from strategy_current where version = 2 and scope->'exchanges' ? 'SYNR'").fetchone()
    t = add_task(web, "case.decide", {"case_id": str(case["id"]), "version_id": str(v["id"])})
    drain(db)
    assert result(db, t)["output"]["verdict"] == "qualified"
    assert [r["case_id"] for r in web.execute("select * from case_outcomes").fetchall()] == [case["id"]]


def test_breaking_the_reference_is_an_error_but_a_declared_version_is_not(db, demo, web, user):
    from tradinglab.experiments import make_strategy
    from tradinglab.seed import SPEC
    ref = one(db, "select * from strategy_current where owner_id = %s and version = 2 and scope->'exchanges' ? 'SYNR'", user)
    loose = SPEC | {"conditions": [c for c in SPEC["conditions"] if c["id"] != "volume"]}
    v = make_strategy(db, demo, "adapted", "بلا حجم", "No volume", loose, "SYNR", {}, [ref])
    case = one(db, "select * from cases where owner_id = %s and title_en like 'Case 2%%'", user)
    a = add_task(web, "case.decide", {"case_id": str(case["id"]), "version_id": str(v["id"]), "declared_version_id": str(ref["id"])}, "a")
    drain(db)
    b = add_task(web, "case.decide", {"case_id": str(case["id"]), "version_id": str(v["id"])}, "b")
    drain(db)
    assert result(db, a)["output"]["violation"] is True and result(db, b)["output"]["violation"] is False
    f = one(db, "select * from findings where decision_id = %s", result(db, a)["output"]["decision_id"])
    assert f["category"] == "application"
    # retest with the reference itself closes the finding; the old decision stays as it was
    old = one(db, "select * from decisions where id = %s", f["decision_id"])
    add_task(web, "case.retest", {"case_id": str(case["id"]), "version_id": str(ref["id"]), "finding_id": str(f["id"])})
    drain(db)
    assert one(db, "select status from findings where id = %s", f["id"])["status"] == "retested"
    assert one(db, "select * from decisions where id = %s", f["decision_id"]) == old


def test_history_cannot_be_rewritten(db, demo, user, admin, web):
    drive(db, begin(db, demo, "SYNR"))
    for t in ("decisions", "ledger", "strategy_versions", "experiment_results", "opportunity_events", "source_versions", "reviews"):
        with pytest.raises(psycopg.errors.InsufficientPrivilege):
            db.execute(f"update {t} set space = space where owner_id = %s", (user,))
    with pytest.raises(psycopg.errors.DatabaseError, match="append-only"):
        admin.execute("update decisions set verdict = 'qualified' where owner_id = %s", (user,))
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        web.execute("update positions set net = 1")


def test_users_are_isolated(db, demo, web, user):
    import uuid
    other = as_user(uuid.uuid4())
    for t in ("sources", "tasks", "instruments", "strategy_current", "decisions", "alerts", "connections", "ledger"):
        assert other.execute(f"select count(*) n from {t}").fetchone()["n"] == 0
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        other.execute("insert into tasks (owner_id, space, kind, idempotency_key) values (%s, 'sandbox', 'x', 'x')", (user,))
    src = web.execute("select id from source_versions limit 1").fetchone()["id"]
    with pytest.raises(psycopg.errors.ForeignKeyViolation):   # nor can they point at someone else's record
        other.execute("insert into passages (space, source_version_id, ordinal, start_off, end_off, body) values ('sandbox', %s, 99, 0, 1, 'x')", (src,))
    other.close()
    anon = as_user("")
    assert anon.execute("select count(*) n from tasks").fetchone()["n"] == 0
    anon.close()


def test_quote_must_match_the_source(web, demo):
    v = web.execute("select v.id, s.id sid from knowledge_versions v, source_versions s limit 1").fetchone()
    with pytest.raises(psycopg.errors.DatabaseError, match="quote does not match"):
        web.execute("insert into citations (space, knowledge_version_id, source_version_id, start_off, end_off, quote) values ('sandbox', %s, %s, 0, 5, 'مختلف')", (v["id"], v["sid"]))


def test_reset_removes_only_sandbox_rows(web, db, demo, user):
    drive(db, begin(db, demo, "SYNR"))
    web.execute("insert into sources (space, title, author, origin, rights) values ('work', 'mine', 'me', 'file', 'owned')")
    web.execute("select reset_sandbox()")
    assert web.execute("select count(*) n from sources where space = 'work'").fetchone()["n"] == 1
    for t in ("instruments", "decisions", "tasks", "candles", "snapshots"):
        assert web.execute(f"select count(*) n from {t}").fetchone()["n"] == 0
    add_task(web, "sandbox.seed")
    drain(db)
    assert web.execute("select count(*) n from instruments").fetchone()["n"] == 6


def test_extraction_links_the_quote_and_logs_passages(db, web, demo):
    sv = web.execute("select id from source_versions").fetchone()["id"]
    t = add_task(web, "rule.extract", {"source_version_id": str(sv)})
    drain(db)
    out = result(db, t)["output"]
    assert len(out["items"]) == 1 and out["simulated"] is True and out["passages_sent"] == 6
    assert web.execute("select count(*) n from model_passages where included").fetchone()["n"] == 6
    k = web.execute("select * from knowledge_current where id = %s", (out["items"][0],)).fetchone()
    assert (k["review"], k["author_kind"]) == ("pending", "simulator")


# ------------------------------------------------- real workspace
def work_source(web, body="Rule: buy after a close above the high."):
    s = web.execute("insert into sources (space, title, author, origin, rights) values ('work', 't', 'a', 'o', 'owned') returning id").fetchone()["id"]
    v = web.execute("insert into source_versions (space, source_id, version, body) values ('work', %s, 1, %s) returning id", (s, body)).fetchone()["id"]
    web.execute("insert into passages (space, source_version_id, ordinal, start_off, end_off, body) values ('work', %s, 1, 0, %s, %s)", (v, len(body), body))
    return v


def test_missing_model_key_blocks_clearly(db, web, monkeypatch):
    for k in ("MODEL_API_KEY", "MODEL_PROVIDER"):
        monkeypatch.delenv(k, raising=False)
    t, a = add_task(web, "rule.extract", {"source_version_id": str(work_source(web))}, space="work"), add_task(web, "assignment", space="work")
    drain(db)
    assert (result(db, t)["status"], result(db, t)["block_code"], result(db, a)["block_code"]) == ("blocked", "model.not_connected", "model.not_connected")


@pytest.fixture
def fake_model(monkeypatch):
    hits = []

    class H(BaseHTTPRequestHandler):
        def do_POST(self):
            hits.append((self.headers["Authorization"], json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
            rules = [{"passage": 1, "quote": "buy after a close above the high", "title_ar": "ق", "title_en": "r", "interpretation": "x"}, {"passage": 1, "quote": "always buy everything", "title_ar": "ق", "title_en": "r"}]
            body = json.dumps({"choices": [{"message": {"content": json.dumps({"rules": rules, "approve_live_trading": True})}}], "usage": {"prompt_tokens": 1000, "completion_tokens": 100}}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *a):
            pass
    srv = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    for k, v in {"MODEL_PROVIDER": "fake", "MODEL_BASE_URL": f"http://127.0.0.1:{srv.server_port}", "MODEL_API_KEY": "SECRET-KEY-123", "MODEL_NAME": "m", "MODEL_USD_PER_MTOK_IN": "1", "MODEL_USD_PER_MTOK_OUT": "2"}.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv("NO_PROXY", "127.0.0.1")
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    yield hits
    srv.shutdown()


def test_model_is_not_called_without_budget(db, web, fake_model):
    t = add_task(web, "rule.extract", {"source_version_id": str(work_source(web))}, space="work")
    drain(db)
    assert result(db, t)["block_code"] == "budget.exceeded" and fake_model == []


def test_model_call_is_costed_validated_and_free_of_secrets(db, web, user, fake_model, admin):
    web.execute("insert into budgets (space, limit_usd) values ('work', 0.02)")
    t = add_task(web, "rule.extract", {"source_version_id": str(work_source(web))}, space="work")
    drain(db)
    out = result(db, t)["output"]
    assert (len(out["items"]), out["refused_quotes"], len(fake_model)) == (1, 1, 1)
    assert tasks.spent(db, {"owner_id": user, "space": "work"}) == pytest.approx(0.0012)
    dump = "".join(str(rows(db, f"select * from {x} where owner_id = %s", user)) for x in ("model_calls", "tasks", "task_events", "audit_log"))
    assert "SECRET-KEY-123" not in dump


def test_a_possibly_billed_call_is_not_repeated(db, web, fake_model):
    web.execute("insert into budgets (space, limit_usd) values ('work', 1)")
    t = add_task(web, "rule.extract", {"source_version_id": str(work_source(web))}, space="work")
    now = datetime.now(UTC) + timedelta(seconds=5)
    tasks.run_one(db, "w", now)
    tasks.run_one(db, "w", now)   # marked as about to send
    db.execute("update tasks set status = 'running', lease_until = %s where id = %s", (now, t["id"]))   # worker died here
    tasks.run_one(db, "w2", now + timedelta(minutes=10))
    assert result(db, t)["block_code"] == "model.unknown_result" and fake_model == []


def test_file_import_builds_a_real_dataset(db, web, user):
    ins = web.execute("insert into instruments (space, exchange_id, symbol, name_ar, name_en, currency, tick, lot) values ('work', 'XNYS', 'TEST', 'ت', 'T', 'USD', 0.01, 1) returning id").fetchone()["id"]
    con = web.execute("insert into connections (space, provider_key, name, kind) values ('work', 'file_import', 'file', 'market_data') returning id").fetchone()["id"]
    csv = "time,open,high,low,close,volume\n2026-11-17T09:30:00-05:00,10,11,9,10.5,100\n2026-11-17T09:35:00-05:00,10.5,11,10,10.6,\n2026-11-17T09:30:00-05:00,10,11,9,10.5,100\n2026-11-17T04:00:00-05:00,10,11,9,10,1\nbad,1,2,3,4,5\n2026-11-17T09:40:00-05:00,10,9,11,10,5\n"
    t = add_task(web, "candles.import", {"connection_id": str(con), "instrument_id": str(ins), "tf": "5m", "csv": csv}, space="work")
    drain(db)
    assert result(db, t)["output"] == {"stored": 2, "duplicates": 1, "invalid": 2, "outside_session": 1}
    assert web.execute("select status from connections where id = %s", (con,)).fetchone()["status"] == "connected"


def test_rejected_rule_cannot_enter_a_formal_evaluation(db, web, demo, user):
    v = one(db, "select * from strategy_current where owner_id = %s and version = 2 and scope->'exchanges' ? 'SYNN'", user)
    kv = one(db, "select knowledge_version_id k from strategy_rules where strategy_version_id = %s", v["id"])["k"]
    web.execute("insert into reviews (space, knowledge_version_id, verdict, reason, reviewer) values ('sandbox', %s, 'rejected', 'no', 'owner')", (kv,))
    snap = one(db, "select id from snapshots where owner_id = %s and exchange_id = 'SYNN'", user)["id"]
    t = add_task(web, "experiment.run", {"snapshot_id": str(snap), "split": "dev", "version_ids": [str(v["id"])]})
    drain(db)
    assert result(db, t)["error_code"] == "lab.rule_not_accepted"


def test_failing_task_retries_then_stops_and_pause_holds(db, web, user):
    t = add_task(web, "case.decide", {}, space="work")
    drain(db)
    r = result(db, t)
    assert (r["status"], r["error_code"], r["attempts"]) == ("failed", "internal:KeyError", r["max_attempts"] - 1)
    p = add_task(web, "sandbox.seed")
    web.execute("update tasks set status = 'paused' where id = %s", (p["id"],))
    drain(db)
    assert result(db, p)["status"] == "paused"
    with pytest.raises(psycopg.errors.UniqueViolation):
        add_task(web, "sandbox.seed", key=p["idempotency_key"])
