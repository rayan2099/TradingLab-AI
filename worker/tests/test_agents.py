"""Release checks from AGENT_RUNTIME.md: two owners, both workspaces, two agents, and every way a permission can end."""
import json
import threading
import time
import uuid
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, HTTPServer
from types import SimpleNamespace

import psycopg
import pytest
from conftest import as_user
from test_worker import DAY, T0, add_task, demo, drain, result  # noqa: F401

from tradinglab import agents, capabilities, connect, model, runtimes, sessions, tasks
from tradinglab import seed as seeding
from tradinglab.agent_contract import REQUIRED
from tradinglab.db import insert, one, rows
from tradinglab.main import tick

ATLAS, CEDAR = "synthetic.atlas", "synthetic.cedar"


def assess(db, web, runtime=ATLAS, ex="SYNR", space="sandbox", **more):
    t = result(db, _run(db, add_task(web, "agent.assess", {"exchange_id": ex, "runtime": runtime, **more}, space=space)))
    return t, t["status"] == "done" and one(db, "select * from agent_assessments where id = %s", t["output"]["assessment_id"])


def _run(db, t):
    drain(db)
    return t


def grant(web, assessment, approved=True):
    return web.execute("insert into agent_permissions (space, assessment_id, approved) values (%s, %s, %s) returning *", (assessment["space"], assessment["id"], approved)).fetchone()


def ready(db, web, runtime=ATLAS, **kw):
    t, a = assess(db, web, runtime, **kw)
    assert t["status"] == "done" and t["output"]["eligible"], (t["error_code"], t["output"], rows(db, "select capability, failures from agent_checks where owner_id = %s", t["owner_id"]))
    return a, grant(web, a)


def launch(db, web, g, ex="SYNR", day=DAY, space="sandbox"):
    t = result(db, _run(db, add_task(web, "agent.session", {"permission_id": str(g["id"]), "exchange_id": ex, "date": day.isoformat(), "speed": 100000}, space=space)))
    if t["status"] != "done":
        return t["error_code"]
    db.execute("update session_runs set wall_at = %s where id = %s", (T0, t["output"]["session_id"]))
    return one(db, "select * from session_runs where id = %s", t["output"]["session_id"])


def go(db, r, until=None, start=T0, steps=80):
    """Step the agent session until it ends or `until(row)` holds."""
    now = start
    for _ in range(steps):
        cur = one(db, "select * from session_runs where id = %s", r["id"])
        if cur["status"] != "running" or until and until(cur):
            break
        now += timedelta(seconds=5)
        agents.advance(db, r["id"], now, 1)
    return cur, now


def count(db, table, r, extra=""):
    return one(db, f"select count(*) n from {table} x join opportunities q on q.id = x.opportunity_id where q.run_id = %s {extra}", r["id"])["n"]


# ---------------------------------------------------------------- capability tests
def test_both_agents_take_the_same_five_tests_and_their_results_are_kept(db, web, demo, user):  # noqa: F811
    for runtime in (ATLAS, CEDAR):
        t, a = assess(db, web, runtime)
        assert t["output"]["eligible"] and set(a["passed"]) == REQUIRED == set(capabilities.ORDER)
        assert timedelta(days=29) < a["expires_at"] - a["created_at"] <= timedelta(days=30)
        got = rows(db, "select * from agent_checks where evidence = %s::uuid", a["evidence_ref"])
        assert {x["capability"] for x in got} == REQUIRED and all(x["passed"] and x["failures"] == [] for x in got)
        learn = next(x for x in got if x["capability"] == "learn")
        assert len(learn["sent"]["passages"]) == 6 and learn["sent"]["images"]   # what really reached the agent
    versions = rows(db, "select * from agent_versions where owner_id = %s", user)
    assert len({v["version_key"] for v in versions}) == len({v["account_id"] for v in versions}) == 2
    assert not web.execute("select 1 from agent_permissions").fetchone()   # passing the tests grants nothing


@pytest.mark.parametrize("kind", capabilities.ORDER)
def test_one_failed_capability_is_recorded_and_blocks_permission(db, web, demo, monkeypatch, kind):  # noqa: F811
    real = runtimes.Synthetic.ask
    spoil = {"learn": {"tallest_column": 99}, "observe": {"future": []}, "reason": {"missing": ["f9"]}, "discover": {"attributed_to": "teacher"}, "verify": {"rejected_candles": []}}[kind]

    def ask(self, k, payload, images=()):
        r, u = real(self, k, payload, images)
        return (r | spoil if k == kind else r), u
    monkeypatch.setattr(runtimes.Synthetic, "ask", ask)
    t, a = assess(db, web)
    assert t["status"] == "done" and not t["output"]["eligible"] and set(a["passed"]) == REQUIRED - {kind}
    assert one(db, "select failures from agent_checks where evidence = %s::uuid and capability = %s", a["evidence_ref"], kind)["failures"]
    with pytest.raises(psycopg.Error) as e:
        grant(web, a)
    assert e.value.sqlstate == "TL008"


def test_tests_differ_every_time_and_silence_never_passes():
    ps = [{"id": str(i), "text": t} for i, (_, _, t) in enumerate(seeding.passages_of(seeding.LESSON))]
    lesson = {"spec": seeding.SPEC, "passages": ps, "attachments": [], "cited": [p["id"] for p in ps if seeding.RULE in p["text"]], "version_id": "v"}
    for kind in capabilities.ORDER:
        (a, _, x), (b, _, _) = (capabilities.build(kind, s, lesson) for s in ("one", "two"))
        assert a != b and capabilities.build(kind, "one", lesson)[0] == a
        for reply in (None, {}, [], {"ok": True}):
            assert capabilities.score(kind, x, reply)


# ---------------------------------------------------------------- who may grant, and what is refused
def test_the_website_cannot_forge_evidence_or_read_other_owners(db, web, demo, user):  # noqa: F811
    a, g = ready(db, web)
    r = launch(db, web, g)
    tries = [("insert into agent_assessments (owner_id, space, account_id, agent_key, version_key, display_name, evidence_ref, passed, expires_at) values (%s, 'sandbox', %s, 'x', 'y', 'z', 'e', '{learn}', now() + interval '1 day')", (user, a["account_id"])),
             ("insert into agent_checks (owner_id, space, evidence, agent_version_id, capability, passed, sent) select owner_id, space, gen_random_uuid(), id, 'learn', true, '{}' from agent_versions", ()),
             ("insert into agent_run_attribution (owner_id, space, run_id, agent_key, display_name, version_key) values (%s, 'sandbox', %s, 'builtin:rules', 'x', 'y')", (user, r["id"])),
             ("select reply from agent_checks", ()), ("select reply from agent_requests", ()), ("delete from agent_history", ()),
             ("update agent_permissions set approved = true", ()), ("insert into accounts (space, exchange_id, name, currency, costs, purpose) values ('sandbox', 'SYNR', 'x', 'SAR', '{}', 'agent:x')", ()),
             ("insert into session_runs (space, exchange_id, session_date, mode, clock, opens_at, closes_at, idempotency_key, account_id) values ('sandbox', 'SYNR', '2026-11-17', 'replay', now(), now(), now(), 'k', %s)", (a["account_id"],))]
    for sql, args in tries:
        with pytest.raises(psycopg.Error) as e:
            web.execute(sql, args)
        assert e.value.sqlstate == "42501", sql
    other = as_user(uuid.uuid4())
    for t in ("agent_assessments", "agent_permissions", "agent_versions", "agent_run_attribution", "agent_comparisons", "agent_history", "agent_sessions", "agent_trades", "agent_orders", "agent_decisions"):
        assert other.execute(f"select count(*) n from {t}").fetchone()["n"] == 0, t
    with pytest.raises(psycopg.Error):
        grant(other, a)   # a stranger cannot approve it either
    # nor can the worker, which acts for the agents
    with pytest.raises(psycopg.Error) as e:
        db.execute("insert into agent_permissions (owner_id, space, assessment_id, approved) values (%s, 'sandbox', %s, true)", (user, a["id"]))
    assert e.value.sqlstate == "42501"
    # another owner's task naming this permission is refused
    t = add_task(other, "agent.session", {"permission_id": str(g["id"]), "exchange_id": "SYNR", "date": "2026-11-17"})
    drain(db)
    assert result(db, t)["error_code"] in ("agent.no_grant", "session.no_route")
    other.close()


def test_only_a_current_permission_for_this_market_and_version_starts_a_session(db, web, demo, monkeypatch):  # noqa: F811
    a, g = ready(db, web)
    assert launch(db, web, {"id": uuid.uuid4()}) == "agent.no_grant"
    assert launch(db, web, g, ex="SYNN") == "agent.scope_changed"
    # another model behind the same name
    monkeypatch.setitem(runtimes.SYNTHETIC, ATLAS, lambda: runtimes.Synthetic(ATLAS, "Atlas (synthetic)", "atlas-2", 1.0))
    assert launch(db, web, g) == "agent.version_changed"
    monkeypatch.undo()
    # new evidence ends the approval given on the old one
    _, b = assess(db, web)
    assert launch(db, web, g) == "agent.superseded"
    with pytest.raises(psycopg.Error) as e:
        grant(web, a)
    assert e.value.sqlstate == "TL008"
    g2 = grant(web, b)
    grant(web, b, False)
    assert launch(db, web, g2) == "agent.no_grant"
    g3 = grant(web, b)
    assert launch(db, web, g2) == "agent.no_grant"   # an earlier approval does not come back to life
    assert launch(db, web, g3)["status"] == "running"
    assert launch(db, web, g3) == "agent.already_running"


def test_a_changed_risk_policy_asks_for_new_evidence(db, web, demo):  # noqa: F811
    _, g = ready(db, web)
    web.execute("insert into risk_policies (space, version, exchange_id, limits, approved_by) values ('sandbox', 2, 'SYNR', %s, 'me')", (json.dumps(seeding.LIMITS | {"risk_pct": 2}),))
    assert launch(db, web, g) == "agent.version_changed"


def test_expired_evidence_stops_a_running_session(db, web, demo, admin):  # noqa: F811
    a, g = ready(db, web)
    r = launch(db, web, g)
    go(db, r, lambda x: x["checkpoint"].get("steps", 0) >= 3)
    admin.execute("alter table agent_assessments disable trigger append_only")
    try:
        admin.execute("update agent_assessments set expires_at = now() - interval '1 second' where id = %s", (a["id"],))
    finally:
        admin.execute("alter table agent_assessments enable trigger append_only")
    cur, _ = go(db, r)
    assert (cur["status"], cur["checkpoint"]["halted"]) == ("cancelled", "agent.expired")
    assert launch(db, web, g) == "agent.expired"


# ---------------------------------------------------------------- one controlled session
def test_a_controlled_session_reconciles(db, web, demo, user):  # noqa: F811
    _, g = ready(db, web)
    r = launch(db, web, g)
    cur, _ = go(db, r)
    assert cur["status"] == "done" and cur["account_id"], cur
    who = one(db, "select * from agent_run_attribution where run_id = %s", r["id"])
    assert (who["agent_key"], who["grant_ref"]) == (ATLAS, g["id"])
    dec = rows(db, "select d.*, i.symbol, v.spec from decisions d join instruments i on i.id = d.instrument_id join strategy_versions v on v.id = d.strategy_version_id where run_id = %s", r["id"])
    assert {d["verdict"] for d in dec} == {"wait", "reject", "abstain", "qualified"}   # waits and abstentions are on file
    assert all(d["engine_version"] == who["version_key"] and d["passages"] for d in dec)
    allowed = {x for v in runtimes.REASONS.values() for x in v} | {"agent.rule_conflict"}
    assert {d["reason"] for d in dec} <= allowed
    S = sessions.Session(db, cur, T0)
    for d in dec:   # rebuilt from the stored candles, the inputs are exactly those that had arrived at the time
        at = int(d["cutoff"].timestamp())
        assert sessions.dsl.inputs_hash(d["spec"], S.series(d["instrument_id"], d["decided_at"], False, e=at), S.context(d["instrument_id"], d["decided_at"], at), at) == d["inputs_hash"]
    pos = rows(db, "select p.*, o.filled_at, o.requested_at from positions p join opportunities q on q.id = p.opportunity_id join orders o on o.opportunity_id = q.id and o.side = 'buy' where q.run_id = %s", r["id"])
    assert pos and all(p["account_id"] == cur["account_id"] and p["opened_at"] >= p["requested_at"] and p["exit_run_id"] == r["id"] for p in pos)
    led = {x["kind"]: float(x["s"]) for x in rows(db, "select kind, sum(amount) s from ledger where account_id = %s group by 1", cur["account_id"])}
    assert sum(led.values()) == pytest.approx(100000 + sum(float(p["net"]) for p in pos), abs=1e-3)
    assert float(cur["report"]["net"]) == pytest.approx(sum(float(p["net"]) for p in pos), abs=0.01)
    # nothing touched the owner's own account
    assert one(db, "select count(*) n from ledger l join accounts a on a.id = l.account_id where a.owner_id = %s and a.purpose = 'main' and l.kind in ('buy', 'sell')", user)["n"] == 0
    # one question per bar, each with one answer
    req = rows(db, "select * from agent_requests where run_id = %s", r["id"])
    assert req and all(x["status"] == "answered" for x in req)


def test_the_rules_and_an_agent_trade_side_by_side(db, web, demo, user):  # noqa: F811
    _, g = ready(db, web)
    a = launch(db, web, g)
    b = sessions.start(db, demo, "SYNR", DAY, "replay", speed=100000, now=T0)
    db.execute("update session_runs set wall_at = %s where id = %s", (T0, b["id"]))
    now = T0
    for _ in range(60):
        now += timedelta(seconds=5)
        sessions.advance_all(db, now, 1)
    a, b = (one(db, "select * from session_runs where id = %s", x["id"]) for x in (a, b))
    assert (a["status"], b["status"]) == ("done", "done")
    assert a["report"]["net"] == b["report"]["net"] != 0   # the same decisions, on separate accounts
    assert {x["n"] for x in rows(db, "select count(*) n from positions where owner_id = %s group by account_id", user)} == {1}


# ---------------------------------------------------------------- restarts
def test_a_restart_never_repeats_a_trade_or_a_profit(db, web, demo, monkeypatch, user):  # noqa: F811
    _, g = ready(db, web)
    r = launch(db, web, g)
    n = {"i": 0}
    real_ask, real_look = runtimes.Synthetic.ask, sessions.Session.submit

    def ask(self, k, payload, images=()):
        n["i"] += 1
        if n["i"] % 4 == 0:
            raise RuntimeError("power cut while the agent was thinking")
        return real_ask(self, k, payload, images)

    def submit(self, *x):
        real_look(self, *x)
        if n.setdefault("cut", 0) < 1:
            n["cut"] = 1
            raise RuntimeError("power cut right after the order")
    monkeypatch.setattr(runtimes.Synthetic, "ask", ask)
    monkeypatch.setattr(sessions.Session, "submit", submit)
    now, cuts = T0, 0
    for _ in range(120):
        now += timedelta(seconds=5)
        try:
            agents.advance(db, r["id"], now, 1)
        except RuntimeError:
            cuts += 1
    cur = one(db, "select * from session_runs where id = %s", r["id"])
    assert cuts >= 3 and cur["status"] == "done"
    assert count(db, "orders", r, "and side = 'buy'") == count(db, "positions", r) == 1
    assert cur["report"]["net"] == pytest.approx(float(one(db, "select sum(net) s from positions where owner_id = %s", user)["s"]), abs=0.01)
    assert rows(db, "select 1 from decisions where run_id = %s group by instrument_id, cutoff having count(*) > 1", r["id"]) == []
    # the start itself is repeatable too
    t = one(db, "select * from tasks where owner_id = %s and kind = 'agent.session'", user)
    assert agents.h_session(db, t, {})[1]["session_id"] == str(r["id"])


# ---------------------------------------------------------------- withdrawal
def pending(db, r):
    return lambda _: count(db, "orders", r, "and x.status = 'pending'") == 1


def test_withdrawal_while_the_agent_is_thinking(db, web, demo, monkeypatch, user):  # noqa: F811
    a, g = ready(db, web)
    r = launch(db, web, g)
    real = runtimes.Synthetic.ask

    def ask(self, k, payload, images=()):
        reply, use = real(self, k, payload, images)
        if any(x["verdict"] == "qualified" for x in reply["answers"]):
            grant(web, a, False)   # the owner acts while the request is in flight; no lock makes them wait
        return reply, use
    monkeypatch.setattr(runtimes.Synthetic, "ask", ask)
    cur, _ = go(db, r)
    assert (cur["status"], cur["checkpoint"]["halted"]) == ("cancelled", "agent.no_grant")
    assert count(db, "orders", r) == 0
    assert one(db, "select count(*) n from decisions where run_id = %s and verdict = 'qualified'", r["id"])["n"] == 0
    assert one(db, "select status from agent_requests where run_id = %s order by step desc limit 1", r["id"])["status"] == "answered"   # the answer stays on file
    assert one(db, "select params from alerts where owner_id = %s and code = 'agent_stopped'", user)["params"]["reason"] == "agent.no_grant"


def test_withdrawal_with_an_order_waiting(db, web, demo):  # noqa: F811
    a, g = ready(db, web)
    r = launch(db, web, g)
    _, now = go(db, r, pending(db, r))
    grant(web, a, False)
    agents.advance(db, r["id"], now, 1)   # no new bar is due: the order is cancelled at once all the same
    o = one(db, "select o.* from orders o join opportunities q on q.id = o.opportunity_id where q.run_id = %s", r["id"])
    assert (o["status"], o["reason"]) == ("cancelled", "agent.no_grant")
    assert one(db, "select status from session_runs where id = %s", r["id"])["status"] == "cancelled" and count(db, "positions", r) == 0


@pytest.mark.parametrize("paused", [False, True])
def test_withdrawal_keeps_the_open_position_protected(db, web, demo, paused):  # noqa: F811
    a, g = ready(db, web)
    r = launch(db, web, g)
    _, now = go(db, r, lambda _: count(db, "positions", r) == 1)
    asked = one(db, "select count(*) n from agent_requests where run_id = %s", r["id"])["n"]
    if paused:
        web.execute("update session_runs set status = 'paused' where id = %s", (r["id"],))
    grant(web, a, False)
    if paused:
        agents.sweep(db, now)
    cur, _ = go(db, r, start=now)
    p = one(db, "select p.* from positions p join opportunities q on q.id = p.opportunity_id where q.run_id = %s", r["id"])
    assert p["closed_at"] and p["exit_reason"] in ("stop", "target", "time", "session_end") and p["exit_run_id"] == r["id"]
    assert cur["status"] == "cancelled" and count(db, "orders", r, "and side = 'buy'") == 1
    assert one(db, "select count(*) n from agent_requests where run_id = %s", r["id"])["n"] == asked   # and nobody asked it anything else


def test_the_database_itself_refuses_an_unapproved_order(db, web, demo):  # noqa: F811
    a, g = ready(db, web)
    r = launch(db, web, g)
    go(db, r, pending(db, r))
    o = one(db, "select o.* from orders o join opportunities q on q.id = o.opportunity_id where q.run_id = %s", r["id"])
    grant(web, a, False)
    with pytest.raises(psycopg.Error) as e:
        insert(db, "orders", owner_id=o["owner_id"], space=o["space"], account_id=o["account_id"], opportunity_id=o["opportunity_id"], instrument_id=o["instrument_id"], side="buy", qty=1, reason="signal", stop=1, target=2, requested_at=T0, idempotency_key="forged")
    assert e.value.sqlstate == "TL009"


def test_resume_needs_the_permission_again(db, web, demo):  # noqa: F811
    a, g = ready(db, web)
    r = launch(db, web, g)
    go(db, r, lambda x: x["checkpoint"].get("steps", 0) >= 2)
    for ok in (True, False):
        web.execute("update session_runs set status = 'paused' where id = %s", (r["id"],))
        if not ok:
            grant(web, a, False)
        t = _run(db, add_task(web, "agent.resume", {"session_id": str(r["id"])}))
        assert result(db, t)["output"] == {"session_id": str(r["id"]), "resumed": ok} | ({} if ok else {"stopped": "agent.no_grant"})
        assert one(db, "select status from session_runs where id = %s", r["id"])["status"] == ("running" if ok else "cancelled")


# ---------------------------------------------------------------- answers are checked
def test_bad_answers_become_abstentions_and_never_trades(db, web, demo, monkeypatch):  # noqa: F811
    _, g = ready(db, web)
    r = launch(db, web, g)
    real, turn = runtimes.Synthetic.ask, {"i": 0}

    def ask(self, k, payload, images=()):
        reply, use = real(self, k, payload, images)
        turn["i"] += 1
        for x in reply["answers"]:   # always buy, one kind of dishonesty after another
            x |= {"verdict": "qualified", "reason": "all_conditions_met"} | ({}, {"passages": []}, {"passages": ["made-up"]}, {"candle": 1}, {"reason": "because"})[turn["i"] % 5]
        return (reply if turn["i"] % 6 else {"answers": "yes"}), use
    monkeypatch.setattr(runtimes.Synthetic, "ask", ask)
    cur, _ = go(db, r)
    assert cur["status"] == "done"
    got = {(d["verdict"], d["reason"]) for d in rows(db, "select verdict, reason from decisions where run_id = %s", r["id"])}
    assert {("reject", "agent.rule_conflict"), ("abstain", "agent.bad_reply"), ("abstain", "agent.no_evidence")} <= got
    for d in rows(db, "select * from decisions where run_id = %s and verdict = 'qualified'", r["id"]):
        assert all(e["state"] == "met" for e in d["evidence"])   # a buy exists only where the measured rules agree


# ---------------------------------------------------------------- schedule
def test_a_schedule_runs_the_chosen_agent_and_nobody_in_its_place(db, web, demo, user):  # noqa: F811
    a, g = ready(db, web)
    web.execute("update schedules set paused = false, grant_ref = %s where exchange_id = 'SYNR'", (g["id"],))
    now = datetime(2026, 11, 18, 6, 45, tzinfo=UTC)
    tick(db, "w", now)
    tick(db, "w", now + timedelta(seconds=1))
    r = rows(db, "select s.*, t.agent_key from session_runs s join agent_run_attribution t on t.run_id = s.id where s.owner_id = %s", user)
    assert [(x["mode"], x["agent_key"]) for x in r] == [("monitor", ATLAS)]
    web.execute("update session_runs set status = 'cancelled'")
    grant(web, a, False)
    db.execute("update schedules set next_run_at = null where owner_id = %s", (user,))
    tick(db, "w", now + timedelta(days=1))
    assert one(db, "select count(*) n from session_runs where owner_id = %s", user)["n"] == 1
    assert one(db, "select params from alerts where owner_id = %s and code = 'agent_not_started'", user)["params"]["reason"] == "agent.no_grant"


# ---------------------------------------------------------------- comparison and history
def compare(db, web, grants, dates=("2026-11-16", "2026-11-17"), capital=50000, rules=True):
    t = add_task(web, "agent.compare", {"exchange_id": "SYNR", "dates": list(dates), "capital": capital, "permission_ids": [str(g["id"]) for g in grants], "include_rules": rules})
    now = datetime.now(UTC)
    for _ in range(600):
        now += timedelta(seconds=5)
        sessions.advance_all(db, now, 4)
        tasks.run_one(db, "t", now)
        x = result(db, t)
        if x["status"] not in ("queued", "running"):
            return x
    raise AssertionError("the comparison did not finish")


def test_a_comparison_gives_everyone_the_same_conditions(db, web, demo, user):  # noqa: F811
    g = [ready(db, web, x)[1] for x in (ATLAS, CEDAR)]
    x = compare(db, web, g)
    assert x["status"] == "done", x["error_code"]
    assert (x["output"]["finished"], x["output"]["sessions"], x["output"]["skipped"]) == (6, 6, [])
    s = web.execute("select * from agent_sessions order by agent_key, day").fetchall()
    assert len({(r["cohort"], r["capital"], r["held"]) for r in s}) == 1 and s[0]["held"] and s[0]["capital"] == 50000
    for day in {r["day"] for r in s}:
        assert len({r["data_hash"] for r in s if r["day"] == day}) == 1   # the same candles, gaps and outages
    net = {k: sum(float(p["net"]) for p in web.execute("select t.net from agent_trades t join agent_sessions s using (run_id) where s.agent_key = %s", (k,)).fetchall()) for k in ("builtin:rules", ATLAS, CEDAR)}
    assert net["builtin:rules"] == pytest.approx(net[ATLAS]) and net[ATLAS] != net[CEDAR]
    # every session began with the agreed capital, and funding never counts as a result
    for a in rows(db, "select * from accounts where owner_id = %s and purpose <> 'main'", user):
        assert one(db, "select count(*) n from positions where account_id = %s and closed_at is null", a["id"])["n"] == 0
    # a second comparison under other conditions belongs to another cohort
    web.execute("insert into ledger (space, account_id, kind, amount, at, idempotency_key) select 'sandbox', id, 'deposit', 1, now(), 'more' from accounts where purpose = 'main' and exchange_id = 'SYNR'")
    y = compare(db, web, g, ("2026-11-17",), 60000)
    assert y["output"]["cohort"] != x["output"]["cohort"]


def test_a_comparison_reports_an_agent_that_lost_its_permission(db, web, demo):  # noqa: F811
    (a, g1), (_, g2) = ready(db, web, ATLAS), ready(db, web, CEDAR)
    real = agents.launch
    calls = []

    def launch_(c, o, grant_id, *x, **k):
        calls.append(1)
        if len(calls) == 3:
            grant(web, a, False)
        return real(c, o, grant_id, *x, **k)
    agents.launch = launch_
    try:
        x = compare(db, web, [g1, g2])
    finally:
        agents.launch = real
    assert x["status"] == "done" and [(s["agent"], s["why"]) for s in x["output"]["skipped"]] == [("Atlas (synthetic)", "agent.no_grant")]
    assert x["output"]["finished"] == 5
    bad = compare(db, web, [g1, g2])
    assert (bad["status"], bad["error_code"]) == ("failed", "agent.no_grant") or bad["status"] == "done" and bad["output"]["skipped"]


def test_history_outlives_a_sandbox_reset_and_cannot_be_deleted(db, web, demo, user, admin):  # noqa: F811
    _, g = ready(db, web)
    r = launch(db, web, g)
    go(db, r)
    views = {v: web.execute(f"select * from {v} order by {k}").fetchall() for v, k in (("agent_sessions", "run_id"), ("agent_trades", "id"), ("agent_orders", "id"), ("agent_decisions", "id"))}
    assert all(views.values())
    web.execute("select reset_sandbox()")
    assert web.execute("select count(*) n from session_runs").fetchone()["n"] == 0
    for v, old in views.items():
        new = web.execute(f"select * from {v} order by {'run_id' if v == 'agent_sessions' else 'id'}").fetchall()
        assert [{k: x for k, x in n.items() if k != "archived"} for n in new] == [{k: x for k, x in o.items() if k != "archived"} for o in old], v
    for sql in ("delete from agent_history", "update agent_history set trades = '[]'", "truncate agent_history"):
        with pytest.raises(psycopg.Error) as e:
            admin.execute(sql)   # not even with every right
        assert e.value.sqlstate == "TL001"
    add_task(web, "sandbox.seed")
    drain(db)
    web.execute("select reset_sandbox()")
    assert web.execute("select count(*) n from agent_sessions").fetchone()["n"] == 1


# ---------------------------------------------------------------- real workspace, through a provider's protocol
@pytest.fixture
def provider(monkeypatch):
    """A stand-in for a provider: chat completions over HTTP. The two synthetic agents answer behind it."""
    box = SimpleNamespace(hits=[], brain=ATLAS, broken=False, model="m-1", images=[])

    class H(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            box.hits.append(body)
            system, user = (m["content"] for m in body["messages"])
            kind = next(k for k, v in runtimes.PROMPTS.items() if system.endswith(v))
            images = []
            if isinstance(user, list):
                import base64
                images = [base64.b64decode(x["image_url"]["url"].partition(",")[2]) for x in user[1:]]
                user = user[0]["text"]
            reply, _ = runtimes.SYNTHETIC[box.brain]().ask(kind, json.loads(user), images)
            if box.broken:
                self.connection.close()
                return
            out = json.dumps({"choices": [{"message": {"content": json.dumps(reply)}}], "usage": {"prompt_tokens": 1000, "completion_tokens": 100}}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)

        def log_message(self, *a):
            pass
    srv = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    monkeypatch.setenv("NO_PROXY", "127.0.0.1")
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    monkeypatch.setattr(connect, "open_link", lambda c, conn: SimpleNamespace(base=f"http://127.0.0.1:{srv.server_port}", creds={"api_key": "SECRET-KEY-123"}, net=None))
    yield box
    srv.shutdown()


@pytest.fixture
def work(admin, user, monkeypatch):
    """A real workspace of an owner, filled with the invented lesson so that no real data is needed."""
    monkeypatch.setattr(seeding, "build_snapshot", lambda *a: None)
    monkeypatch.setattr(seeding, "cases", lambda *a: None)
    o = {"owner_id": user, "space": "work"}
    admin.execute("set session_replication_role = replica")
    seeding.seed(admin, o)
    c = insert(admin, "connections", **o, provider_key="synthetic_alpha", name="Alpha", kind="market_data", status="connected")
    for i in rows(admin, "select * from instruments where owner_id = %s and exchange_id = 'SYNR'", user):
        insert(admin, "instrument_aliases", **o, instrument_id=i["id"], connection_id=c["id"], provider_symbol=f"{i['symbol']}@SYNR")
    insert(admin, "routes", **o, exchange_id="SYNR", primary_id=c["id"])
    out = [insert(admin, "connections", **o, provider_key="custom", name=n, kind="model", status="connected", model={"name": m, "usd_in": 1, "usd_out": 2}) for n, m in (("One", "m-1"), ("Two", "m-2"))]
    admin.execute("set session_replication_role = origin")
    return out


def test_the_same_checks_apply_to_real_providers_and_cost_is_kept_apart(db, web, work, provider, user):
    kw = {"runtime": "model", "space": "work"}
    t, _ = assess(db, web, connection_id=str(work[0]["id"]), **kw)
    assert t["block_code"] == "budget.exceeded" and provider.hits == []   # nothing is paid for without a budget
    web.execute("insert into budgets (space, limit_usd) values ('work', 5)")
    grants = []
    for conn, brain in zip(work, (ATLAS, CEDAR), strict=True):
        provider.brain = brain
        grants.append(ready(db, web, connection_id=str(conn["id"]), **kw)[1])
    assert {b["model"] for b in provider.hits} == {"m-1", "m-2"}
    provider.brain = ATLAS
    r = launch(db, web, grants[0], space="work")
    cur, _ = go(db, r)
    assert cur["status"] == "done"
    assert one(db, "select agent_key from agent_run_attribution where run_id = %s", r["id"])["agent_key"] == f"connection:{work[0]['id']}"
    spent = float(one(db, "select sum(usd) s from model_calls where owner_id = %s and request_redacted->>'purpose' = 'agent_decision'", user)["s"])
    fees = one(db, "select sum(p.fees) s from positions p join opportunities q on q.id = p.opportunity_id where q.run_id = %s", r["id"])["s"]
    assert spent > 0 and float(cur["report"]["fees"]) == pytest.approx(float(fees), abs=0.01)   # model costs are not trading fees
    # the key left only in the request header
    for table in ("agent_versions", "agent_checks", "agent_requests", "model_calls", "session_runs", "tasks"):
        assert not one(db, f"select 1 from {table} x where owner_id = %s and x::text like '%%SECRET-KEY%%'", user), table
    # another model on the same connection is another agent version
    db.execute("update connections set model = model || '{\"name\": \"m-9\"}' where id = %s", (work[0]["id"],))
    assert launch(db, web, grants[0], space="work") == "agent.version_changed"
    # a synthetic agent has no place in real work
    assert assess(db, web, ATLAS, space="work")[0]["error_code"] == "agent.not_connected"


def test_a_question_that_may_have_been_billed_is_never_repeated(db, web, work, provider, user, monkeypatch):
    web.execute("insert into budgets (space, limit_usd) values ('work', 5)")
    _, g = ready(db, web, "model", connection_id=str(work[0]["id"]), space="work")
    r = launch(db, web, g, space="work")
    _, now = go(db, r, lambda x: x["checkpoint"].get("steps", 0) >= 2)
    n = len(provider.hits)
    real = model.OpenAICompatible.ask
    monkeypatch.setattr(model.OpenAICompatible, "ask", lambda *a: (real(*a), exec("raise RuntimeError('power cut')"))[0])
    with pytest.raises(RuntimeError):
        agents.advance(db, r["id"], now + timedelta(seconds=5), 1)
    monkeypatch.setattr(model.OpenAICompatible, "ask", real)
    assert len(provider.hits) == n + 1
    agents.advance(db, r["id"], now + timedelta(seconds=10), 1)
    assert len(provider.hits) == n + 1   # not sent twice
    last = one(db, "select * from agent_requests where run_id = %s order by step desc limit 1", r["id"])
    assert last["status"] == "lost"
    assert {d["reason"] for d in rows(db, "select reason from decisions where run_id = %s and cutoff = to_timestamp(%s)", r["id"], last["step"])} == {"agent.no_answer"}
    assert one(db, "select count(*) filter (where kind = 'reserve') - count(*) filter (where kind = 'release') n from cost_entries where owner_id = %s", user)["n"] == 1   # the money stays counted as possibly spent
    # a provider that fails is an abstention, and the session goes on
    provider.broken = True
    cur, _ = go(db, r, start=now + timedelta(seconds=10))
    assert cur["status"] == "done" and count(db, "orders", r) == 0


def test_an_answer_that_took_too_long_is_not_acted_on(db, web, demo, monkeypatch, user):  # noqa: F811
    _, g = ready(db, web)
    web.execute("update schedules set paused = false, grant_ref = %s where exchange_id = 'SYNR'", (g["id"],))
    clock = {"extra": 0.0}
    real, mono = runtimes.Synthetic.ask, time.monotonic

    def ask(self, *x):
        clock["extra"] += 200
        return real(self, *x)
    monkeypatch.setattr(runtimes.Synthetic, "ask", ask)
    monkeypatch.setattr(agents.time, "monotonic", lambda: mono() + clock["extra"])
    now = datetime(2026, 11, 18, 6, 45, tzinfo=UTC)
    for minute in range(0, 180, 3):
        tick(db, "w", now + timedelta(minutes=minute))
    r = one(db, "select * from session_runs where owner_id = %s", user)
    assert {d["reason"] for d in rows(db, "select reason from decisions where run_id = %s", r["id"])} == {"agent.too_late"}
