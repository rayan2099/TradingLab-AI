"""External agents on paper: tested first, permitted by the owner, and checked again at every step.

An agent answers one bounded question per bar. This module builds the question from data that had arrived, checks the
answer, and lets the same session code as the built-in rules record it, size it, fill it and exit it. The answer can only
make the accepted rules stricter: a buy that the rules' own measurements contradict is refused.

One step has three parts. The question is stored and committed; the agent is asked while no transaction is open; the
answer is applied in one transaction that starts by checking the owner's permission again."""
import hashlib
import secrets
import time
import uuid
from datetime import date, datetime, timedelta

from . import capabilities, connect, runtimes, sessions
from .agent_contract import Identity, checked_action
from .capabilities import canonical
from .db import J, alert, exchange, insert, one, own, rows
from .engine import dsl
from .engine.trading import policy_error
from .experiments import Refused
from .model import ModelUnavailable
from .providers import utc

RULES = "builtin:rules"
STUDY_TOOLS = ["knowledge_search", "knowledge_get", "knowledge_list", "knowledge_confirm", "study_finish"]   # none of them can trade
LESSON_LIMIT = 24000    # characters of lesson text in one question; cited passages always come first
ANSWER_LIMIT = 60       # seconds a live answer may take before it is too late to act on
COMPARE_SPEED = 100000
MAX_DATES = 20
MAX_MEMBERS = 6


def digest(x) -> str:
    return hashlib.sha256(canonical(x).encode()).hexdigest()


# ------------------------------------------------------------------ who the agent is right now
def base_of(c, o, ex_id) -> dict:
    """What every agent on this market shares: the active version, the lesson behind it, the limits and the costs."""
    v = one(c, "select v.* from active_now a join strategy_current v on v.id = a.version_id where a.owner_id = %s and a.space = %s and a.exchange_id = %s", o["owner_id"], o["space"], ex_id)
    if not v:
        raise Refused("agent.no_strategy")
    if "combine" in v["spec"] or v["spec"]["tf"] != "15m":
        raise Refused("agent.unsupported_strategy")
    used = rows(c, """select sr.knowledge_version_id id, coalesce((select r.verdict from reviews r where r.knowledge_version_id = sr.knowledge_version_id order by created_at desc, id limit 1), 'pending') verdict
        from strategy_rules sr where sr.strategy_version_id = %s order by 1""", v["id"])
    if not used:
        raise Refused("agent.no_lesson")
    if any(k["verdict"] != "accepted" for k in used):
        raise Refused("lab.rule_not_accepted")
    cites = rows(c, """select distinct ci.source_version_id, ci.start_off, ci.end_off, sv.checksum, sv.source_id, s.rights from citations ci join source_versions sv on sv.id = ci.source_version_id join sources s on s.id = sv.source_id
        where ci.knowledge_version_id = any(%s) order by ci.source_version_id, ci.start_off""", [k["id"] for k in used])
    if not cites:
        raise Refused("agent.no_lesson")
    if any(x["rights"] == "unknown" for x in cites):
        raise Refused("rights.unknown")
    pol = one(c, "select limits from risk_policies where owner_id = %s and space = %s and exchange_id = %s order by version desc limit 1", o["owner_id"], o["space"], ex_id)
    if err := policy_error(pol and pol["limits"]):
        raise Refused(err)
    main = one(c, "select * from accounts where owner_id = %s and space = %s and exchange_id = %s and purpose = 'main'", o["owner_id"], o["space"], ex_id)
    if not main:
        raise Refused("risk.no_account")
    return {"strategy": v, "rules": [str(k["id"]) for k in used], "cites": cites, "limits": pol["limits"], "main": main, "exchange_id": ex_id,
            "knowledge": digest([str(v["id"]), v["spec_hash"], [str(k["id"]) for k in used], sorted({x["checksum"] for x in cites})])}


def lesson_of(c, o, b: dict) -> dict:
    """The original passages behind the accepted rules, cited ones first in line when the lesson is long."""
    ids = list({x["source_version_id"] for x in b["cites"]})
    ps = rows(c, "select id, source_version_id, start_off, end_off, body from passages where owner_id = %s and source_version_id = any(%s) order by source_version_id, ordinal", o["owner_id"], ids)
    cited = {p["id"] for p in ps for x in b["cites"] if x["source_version_id"] == p["source_version_id"] and p["start_off"] < x["end_off"] and p["end_off"] > x["start_off"]}
    room, keep = LESSON_LIMIT - sum(len(p["body"]) for p in ps if p["id"] in cited), set(cited)
    for p in ps:
        if p["id"] not in keep and len(p["body"]) <= room:
            keep.add(p["id"])
            room -= len(p["body"])
    media = rows(c, "select id, kind, caption from source_media where owner_id = %s and source_id = any(%s) order by created_at, id", o["owner_id"], list({x["source_id"] for x in b["cites"]}))
    return {"version_id": str(b["strategy"]["id"]), "spec": b["strategy"]["spec"], "cited": [str(p["id"]) for p in ps if p["id"] in cited],
            "passages": [{"id": str(p["id"]), "text": p["body"], "cited": p["id"] in cited} for p in ps if p["id"] in keep], "left_out": len(ps) - len(keep),
            "attachments": [{"id": str(m["id"]), "kind": m["kind"], "caption": m["caption"]} for m in media]}


def identify(b: dict, a, runtime: str) -> dict:
    """Key, fingerprint and manifest. Anything that could change what the agent does changes the fingerprint. No secret is part of it."""
    manifest = {"runtime": runtime, "provider": a.name, "model": a.model, "prompt": runtimes.prompt_hash(), "tools": STUDY_TOOLS, "knowledge": b["knowledge"], "strategy_version_id": str(b["strategy"]["id"]),
                "risk": digest([b["limits"], b["main"]["costs"]]), "engine": dsl.ENGINE_VERSION}
    return {"agent_key": f"connection:{a.connection_id}" if a.connection_id else a.name, "display_name": a.label, "version_key": digest(manifest)[:24], "manifest": manifest}


def resolve(c, o, ex_id, runtime, connection_id=None):
    """(agent, who it is, shared base) as configured at this moment."""
    b = base_of(c, o, ex_id)
    a = runtimes.make(c, o, runtime, connection_id)
    if not a:
        raise Refused("agent.not_connected")
    return a, identify(b, a, runtime), b


def paper_account(c, o, b: dict, purpose: str, name: str):
    """A paper account of its own, with the costs of the main one and the same money put in."""
    main = b["main"]
    acc = insert(c, "accounts", "on conflict (owner_id, space, exchange_id, purpose) do nothing", **o, exchange_id=b["exchange_id"], name=name[:100], currency=main["currency"], costs=main["costs"], purpose=purpose)
    if not acc:
        return one(c, "select * from accounts where owner_id = %s and space = %s and exchange_id = %s and purpose = %s", o["owner_id"], o["space"], b["exchange_id"], purpose)
    put = one(c, "select coalesce(sum(amount), 0) s from ledger where account_id = %s and kind in ('deposit', 'withdrawal')", main["id"])["s"]
    if put > 0:
        insert(c, "ledger", **o, account_id=acc["id"], kind="deposit", amount=put, at=utc(int(time.time())), note="agent", idempotency_key=f"open:{acc['id']}")
    return acc


def register(c, o, who: dict, b: dict, runtime, connection_id=None):
    acc = paper_account(c, o, b, f"agent:{who['agent_key']}:{who['version_key']}", who["display_name"])
    insert(c, "agent_versions", "on conflict (owner_id, space, account_id, agent_key, version_key) do nothing", **o, exchange_id=b["exchange_id"], account_id=acc["id"], runtime=runtime, connection_id=connection_id,
           agent_key=who["agent_key"], version_key=who["version_key"], display_name=who["display_name"], manifest=who["manifest"])
    return one(c, "select * from agent_versions where owner_id = %s and space = %s and account_id = %s and agent_key = %s and version_key = %s", o["owner_id"], o["space"], acc["id"], who["agent_key"], who["version_key"])


# ------------------------------------------------------------------ capability tests
def h_assess(c, t, cp):
    """Ask one test per step. Every result is kept, failures included, and the set becomes evidence with an end date."""
    from . import tasks
    i, o = t["input"], own(t)
    a, who, b = resolve(c, o, i["exchange_id"], i["runtime"], i.get("connection_id"))
    if not cp:
        v = register(c, o, who, b, i["runtime"], i.get("connection_id"))
        return {"evidence": str(uuid.uuid4()), "seed": secrets.token_hex(16), "version_id": str(v["id"]), "version_key": v["version_key"], "i": 0}
    if cp["version_key"] != who["version_key"]:
        raise Refused("agent.version_changed")
    n, keep = cp["i"], {k: cp[k] for k in ("evidence", "seed", "version_id", "version_key", "i")}
    if n < len(capabilities.ORDER):
        kind = capabilities.ORDER[n]
        try:
            payload, images, expected = capabilities.build(kind, cp["seed"], lesson_of(c, o, b))
        except capabilities.NoExample:
            raise Refused("agent.no_example") from None
        if nxt := tasks.may_send(c, t, cp, a, a.estimate(payload, images)):
            return nxt
        sent = capabilities.sent(payload, images)
        reply, _, stop = tasks.send(c, t, cp, a, lambda: a.ask(kind, payload, images), {"purpose": f"agent_test:{kind}", "evidence": cp["evidence"], "chars": sent["chars"], "sha256": sent["sha256"], "images": len(images)})
        if stop == "model.call_failed":
            return cp | {"stopped": stop}   # nothing was learned about the agent; the owner can try again
        wrong = capabilities.score(kind, expected, reply)
        insert(c, "agent_checks", **o, evidence=cp["evidence"], agent_version_id=cp["version_id"], capability=kind, passed=not wrong, failures=wrong, sent=sent, reply=reply)
        c.execute("update tasks set progress = %s where id = %s", ((n + 1) / (len(capabilities.ORDER) + 1), t["id"]))
        return keep | {"i": n + 1}
    v = one(c, "select * from agent_versions where id = %s", cp["version_id"])
    passed = [r["capability"] for r in rows(c, "select capability from agent_checks where evidence = %s and passed", cp["evidence"])]
    x = c.execute("""insert into agent_assessments (owner_id, space, account_id, agent_key, version_key, display_name, evidence_ref, passed, expires_at)
        values (%s, %s, %s, %s, %s, %s, %s, %s, clock_timestamp() + make_interval(days => %s)) returning *""",
                  (o["owner_id"], o["space"], v["account_id"], v["agent_key"], v["version_key"], v["display_name"], cp["evidence"], passed, capabilities.VALID_DAYS)).fetchone()
    return "done", {"assessment_id": str(x["id"]), "passed": passed, "eligible": set(passed) == set(capabilities.ORDER)}


# ------------------------------------------------------------------ permission
def granted(c, o, grant_id):
    """(identity on the permission, its registered version). The permission itself is judged by checked_action."""
    r = one(c, """select a.*, w.exchange_id from agent_permissions p join agent_assessments a on a.id = p.assessment_id join accounts w on w.id = a.account_id
        where p.id = %s and p.owner_id = %s and p.space = %s""", grant_id, o["owner_id"], o["space"])
    if not r:
        raise PermissionError("agent.no_grant")
    v = one(c, "select * from agent_versions where owner_id = %s and space = %s and account_id = %s and agent_key = %s and version_key = %s", o["owner_id"], o["space"], r["account_id"], r["agent_key"], r["version_key"])
    if not v:
        raise PermissionError("agent.no_runtime")
    return Identity(str(o["owner_id"]), o["space"], r["exchange_id"], r["agent_key"], r["version_key"], str(r["account_id"])), v


def current(c, o, v):
    """The agent behind a registered version, only while nothing about it has changed."""
    try:
        a, who, b = resolve(c, o, v["exchange_id"], v["runtime"], v["connection_id"])
    except Refused as e:
        raise PermissionError(e.code) from None
    if (who["agent_key"], who["version_key"]) != (v["agent_key"], v["version_key"]):
        raise PermissionError("agent.version_changed")
    return a, b


def launch(c, o, grant_id, day: date, mode: str, step: str, now: datetime, key: str, task_id, speed=300, comparison=None, cohort=None, capital=None):
    """A new session for this agent on its own account. Repeating the call returns the same session."""
    old = one(c, "select s.*, a.grant_ref from session_runs s left join agent_run_attribution a on a.run_id = s.id where s.owner_id = %s and s.space = %s and s.idempotency_key = %s", o["owner_id"], o["space"], key)
    if old:
        return old
    ident, v = granted(c, o, grant_id)
    _, b = current(c, o, v)
    if one(c, "select 1 from session_runs where account_id = %s and status in ('running', 'paused')", v["account_id"]):
        raise PermissionError("agent.already_running")
    made = {}

    def perform():
        made["run"] = open_run(c, o, b, v["account_id"], day, mode, now, key, speed, comparison, capital, task_id, actor=False)
        return made["run"]["id"]
    checked_action(c, ident, str(grant_id), step, perform, cohort=cohort, capital=capital)
    return made["run"]


def open_run(c, o, b, account_id, day, mode, now, key, speed, comparison, capital, task_id=None, **kw):
    run = sessions.start(c, o, b["exchange_id"], day, mode, speed, now, key, extra={"account_id": account_id, "comparison_id": comparison}, **kw)
    cp = {"version_id": str(b["strategy"]["id"]), "capital": capital, "task_id": task_id and str(task_id)}
    c.execute("update session_runs set checkpoint = %s where id = %s", (J(cp), run["id"]))
    return run


def h_session(c, t, cp):
    i, o = t["input"], own(t)
    if not one(c, "select 1 from routes where owner_id = %s and space = %s and exchange_id = %s and mode in ('any', 'replay')", o["owner_id"], o["space"], i["exchange_id"]):
        raise Refused("session.no_route")
    try:
        ident, _ = granted(c, o, i["permission_id"])
        if ident.market != i["exchange_id"]:
            raise PermissionError("agent.scope_changed")
        r = launch(c, o, i["permission_id"], date.fromisoformat(i["date"]), "replay", "start", utc(int(time.time())), f"agent:{t['id']}", t["id"], float(i.get("speed", 300)))
    except (PermissionError, ValueError) as e:
        raise Refused(str(e)) from None
    return "done", {"session_id": str(r["id"])}


def scheduled(c, s, ex_id, day, now):
    """The owner chose an agent for this schedule. If it may not run, nobody runs in its place; the owner is told."""
    o, key = own(s), f"agent:{s['id']}:{ex_id}:{day}"
    if one(c, "select 1 from session_runs where owner_id = %s and space = %s and idempotency_key = %s", o["owner_id"], o["space"], key):
        return None
    try:
        with c.transaction():
            task = insert(c, "tasks", **o, kind="agent.session", status="done", input={"permission_id": str(s["grant_ref"]), "exchange_id": ex_id, "date": day.isoformat()}, idempotency_key=key)   # carries the model costs of the day
            return launch(c, o, s["grant_ref"], day, "monitor", "scheduled_start", now, key, task["id"])
    except (PermissionError, ValueError) as e:
        alert(c, o, "critical", "agent_not_started", key, "monitor", {"exchange": ex_id, "reason": str(e)}, "agents-performance")
        return None


def h_resume(c, t, cp):
    """Continue a paused session of an agent, if its permission still holds. Otherwise its open position is only protected and closed."""
    o = own(t)
    run = one(c, "select s.*, a.grant_ref from session_runs s join agent_run_attribution a on a.run_id = s.id where s.id = %s and s.owner_id = %s and s.space = %s and a.grant_ref is not null for update of s", t["input"]["session_id"], o["owner_id"], o["space"])
    if not run:
        raise Refused("task.record_not_found")
    if run["status"] != "paused":
        return "done", {"session_id": str(run["id"]), "resumed": run["status"] == "running"}
    now = utc(int(time.time()))
    if why := refusal(c, run, run["grant_ref"], "resume"):
        halt(c, run, why, now)
        return "done", {"session_id": str(run["id"]), "resumed": False, "stopped": why}
    c.execute("update session_runs set status = 'running', wall_at = %s where id = %s", (now, run["id"]))
    return "done", {"session_id": str(run["id"]), "resumed": True}


def refusal(c, run, grant_id, step) -> str | None:
    """Why this session may not take the step now. Read again from the database every time."""
    try:
        ident, v = granted(c, own(run), grant_id)
        current(c, own(run), v)
        checked_action(c, ident, str(grant_id), step, lambda: None, run_id=run["id"])
    except PermissionError as e:
        return str(e)
    return None


def halt(c, run, why: str, now) -> str:
    """Permission ended: waiting orders are cancelled and nothing new opens. A position keeps its stop, target and time limit."""
    for q in rows(c, "select o.id, o.opportunity_id from orders o join opportunities q on q.id = o.opportunity_id where q.run_id = %s and o.status = 'pending'", run["id"]):
        c.execute("update orders set status = 'cancelled', filled_at = %s, reason = %s where id = %s", (now, why, q["id"]))
        _close(c, run, q["opportunity_id"], why, now)
    for q in rows(c, "select id from opportunities where run_id = %s and state = 'investigating'", run["id"]):
        _close(c, run, q["id"], why, now)
    status = "running" if one(c, "select 1 from positions p join opportunities q on q.id = p.opportunity_id where q.run_id = %s and p.closed_at is null", run["id"]) else "cancelled"
    c.execute("update session_runs set status = %s, wall_at = %s, checkpoint = checkpoint || jsonb_build_object('halted', %s::text) where id = %s", (status, now, why, run["id"]))
    alert(c, own(run), "warning", "agent_stopped", f"agent-stopped:{run['id']}", run["mode"], {"exchange": run["exchange_id"], "reason": why}, f"sessions/{run['id']}")
    return status


def _close(c, run, opp, why, now):
    c.execute("update opportunities set state = 'expired', reason = %s, next_action = 'none', updated_at = %s where id = %s", (why, now, opp))
    insert(c, "opportunity_events", **own(run), opportunity_id=opp, state="expired", reason=why, at=now)


def sweep(c, now):
    """A paused session holds no permission by being paused: if it was withdrawn meanwhile, wind the session down."""
    for r in rows(c, "select s.id, a.grant_ref from session_runs s join agent_run_attribution a on a.run_id = s.id where s.status = 'paused' and a.grant_ref is not null"):
        with c.transaction():
            run = one(c, "select * from session_runs where id = %s and status = 'paused' for update skip locked", r["id"])
            if run and (why := refusal(c, run, r["grant_ref"], "resume")):
                halt(c, run, why, now)


# ------------------------------------------------------------------ the session loop of an agent
class AgentSession(sessions.Session):
    """The same session as the built-in rules run, except that the verdict on each bar is the agent's answer."""

    def __init__(self, c, run, now, grant_id, version):
        super().__init__(c, run, now)
        self.grant_id, self.version = grant_id, version
        self.halted = self.cp.get("halted")
        self.actor_version = version["version_key"]
        self.answers = {}

    def permitted(self, step):
        return self.halted or refusal(self.c, self.run, self.grant_id, step)

    def judge(self, v, iid, bars, ctx, e):
        if iid not in self.answers:
            return None   # not asked: nothing to decide on this instrument now
        verdict, reason = self.answers[iid]
        d = super().judge(v, iid, bars, ctx, e)   # the host's own measurements, for the evidence, the stop and the target
        if verdict == "qualified" and d.verdict != "qualified":
            d.params = d.params | {"answer": "qualified"}
            d.verdict, d.reason = ("abstain", d.reason) if d.verdict == "abstain" else ("reject", "agent.rule_conflict")
        elif verdict != "qualified":
            d.params = (d.params if d.verdict == verdict else {}) | {"answer": verdict}
            d.verdict, d.reason = verdict, reason
        return d

    def waited(self, v, iid, bars, ctx, d, t, e, opp):
        """Every answer of an agent is kept, waiting and abstaining included."""
        self.record(v, iid, bars, ctx, d, t, e, "active", opp and opp["id"])

    def question(self, t, e, b):
        """What the agent will see for this bar, or None when there is nothing to ask."""
        seen = self.look(t, e)
        if seen == "hold":
            return "hold"
        series, _, late = seen
        v, _ = self.versions()
        if late or not v or e >= int(self.run["closes_at"].timestamp()):
            return None
        busy = {r["instrument_id"] for r in rows(self.c, "select instrument_id from opportunities where run_id = %s and state in ('qualified', 'in_position')", self.run["id"])}
        ready = {r["instrument_id"] for r in rows(self.c, "select instrument_id from watch_items where run_id = %s and (state = 'ready' or reason = 'no_connection')", self.run["id"])}
        n, items = capabilities.lookback(v["spec"]), []
        for iid, bars in series.items():
            if iid in ready and iid not in busy:
                items.append({"symbol": self.instruments[iid]["symbol"], "bars": capabilities.bars_out(bars[-n:]), "daily": capabilities.bars_out(self.context(iid, t, e))})
        if not items:
            return None
        lesson = lesson_of(self.c, self.o, b)
        return {"rules": capabilities.rules(v["spec"]), "passages": lesson["passages"], "attachments": lesson["attachments"], "reasons": {k: list(x) for k, x in runtimes.REASONS.items()}, "now": int(t.timestamp()), "items": items}


def read_answers(q: dict, reply) -> dict:
    """symbol -> (verdict, reason). Whatever is missing, malformed or without a cited passage becomes an abstention with its reason."""
    given = reply.get("answers") if isinstance(reply, dict) else None
    given = [x for x in given if isinstance(x, dict)] if isinstance(given, list) else []
    known, out = {p["id"] for p in q["passages"]}, {}
    for item in q["items"]:
        mine = [x for x in given if x.get("symbol") == item["symbol"]]
        a = mine[0] if len(mine) == 1 else {}
        cites = a.get("passages") if isinstance(a.get("passages"), list) else []
        if a.get("verdict") not in runtimes.REASONS or a.get("reason") not in runtimes.REASONS[a["verdict"]] or a.get("candle") != item["bars"][-1][0]:
            out[item["symbol"]] = ("abstain", "agent.bad_reply")
        elif any(not isinstance(x, str) or x not in known for x in cites) or a["verdict"] == "qualified" and not cites:
            out[item["symbol"]] = ("abstain", "agent.no_evidence")
        else:
            out[item["symbol"]] = (a["verdict"], a["reason"])
    return out


def advance(c, run_id, now: datetime, max_steps: int = 4) -> int:
    """Move one agent session forward. A paid agent takes one step per pass, so the others are not kept waiting."""
    steps = 0
    while steps < max_steps:
        paid = _step(c, run_id, now)
        if paid is None:
            return steps
        steps += 1
        if paid:
            return steps
    return steps


def _open(c, run_id):
    run = one(c, "select * from session_runs where id = %s and status = 'running' for update skip locked", run_id)
    if not run:
        return None, None, None
    grant = one(c, "select grant_ref from agent_run_attribution where run_id = %s", run_id)["grant_ref"]
    return run, grant, granted(c, own(run), grant)[1]


def _step(c, run_id, now) -> bool | None:
    """One bar. Returns None when there was nothing to do, otherwise whether a paid agent was asked."""
    clock, asked = time.monotonic(), None
    with c.transaction():
        run, grant, v = _open(c, run_id)
        if not run:
            return None
        if not run["checkpoint"].get("halted"):
            if why := refusal(c, run, grant, "decide"):   # looked at on every pass, not only when a bar is due
                halt(c, run, why, now)
                return False
        S = AgentSession(c, run, now, grant, v)
        nxt = S.due()
        if nxt is None:
            return None
        if S.halted or run["phase"] != "open":
            if S.step(nxt) == "hold":
                return None
            S.tick(nxt)
            if S.halted:
                _wound_down(c, run)
            return False
        agent, b = current(c, own(run), v)
        e = S.next_bar()
        q = S.question(nxt, e, b)
        S.save()
        if q == "hold":
            return None
        req = one(c, "select * from agent_requests where run_id = %s and step = %s", run_id, e)
        if q and (not req or req["status"] == "asked"):
            if req and not agent.simulated:
                c.execute("update agent_requests set status = 'lost' where id = %s", (req["id"],))   # it may have been billed, so it is never sent again
            else:
                req = req or insert(c, "agent_requests", **own(run), run_id=run_id, step=e, input_hash=digest(q))
                asked = (agent, q, req["id"], _reserve(c, run, agent, q, now))
    reply = None
    if asked:
        reply = _ask(c, run, *asked)
    elif q and req and req["status"] == "answered":
        reply = req["reply"]
    spent = time.monotonic() - clock
    with c.transaction():
        run, grant, v = _open(c, run_id)
        if not run:
            return None   # paused or cancelled while the agent was thinking: its answer is on file and changes nothing
        S = AgentSession(c, run, now + timedelta(seconds=spent), grant, v)
        S.fetched = True   # judge exactly what the agent was shown
        if q:
            by = {i["symbol"]: iid for iid, i in S.instruments.items()}
            got = read_answers(q, reply) if reply is not None else {i["symbol"]: ("abstain", "agent.no_answer") for i in q["items"]}
            if run["mode"] == "monitor" and spent > ANSWER_LIMIT:
                got = {k: ("abstain", "agent.too_late") for k in got}
            S.answers = {by[k]: x for k, x in got.items() if k in by}

        def perform():
            if S.step(nxt) != "hold":
                S.tick(nxt)
        try:
            ident, _ = granted(c, own(run), grant)
            current(c, own(run), v)
            checked_action(c, ident, str(grant), "decide", perform, run_id=run_id)
        except PermissionError as x:   # withdrawn, replaced or expired while the answer was on its way
            halt(c, run, str(x), now)
    return bool(asked and not asked[0].simulated)


def _wound_down(c, run):
    if not one(c, "select 1 from positions p join opportunities q on q.id = p.opportunity_id where q.run_id = %s and p.closed_at is null", run["id"]):
        c.execute("update session_runs set status = 'cancelled' where id = %s and status = 'running'", (run["id"],))


def _reserve(c, run, agent, q, now) -> float | None:
    """Money for one question, or None when the budget does not allow it. A synthetic agent costs nothing."""
    from .tasks import budget, spent
    est, o, task = agent.estimate(q, ()), own(run), run["checkpoint"].get("task_id")
    if agent.simulated:
        return 0.0
    c.execute("select pg_advisory_xact_lock(hashtext(%s))", (str(o["owner_id"]),))
    if not task or spent(c, o) + est > budget(c, o):
        alert(c, o, "warning", "agent_budget", f"agent-budget:{run['id']}", run["mode"], {"exchange": run["exchange_id"]}, "agent")
        return None
    insert(c, "cost_entries", **o, task_id=task, kind="reserve", usd=est)
    return est


def _ask(c, run, agent, q, req_id, reserved):
    """Ask while no transaction is open, then store the answer and its cost before anything acts on it."""
    if reserved is None:
        c.execute("update agent_requests set status = 'failed' where id = %s", (req_id,))
        return None
    try:
        reply, use = agent.ask("decide", q)
        status, billed = "ok" if reply is not None else "error:reply", True
    except ModelUnavailable as e:
        reply, use, status, billed = None, {"in": None, "out": None, "usd": None}, f"error:{e}", e.billed
    o, task = own(run), run["checkpoint"].get("task_id")
    with c.transaction():
        c.execute("update agent_requests set status = %s, reply = %s, answered_at = clock_timestamp() where id = %s", ("answered" if reply is not None else "failed", J(reply) if reply is not None else None, req_id))
        if not agent.simulated:
            insert(c, "model_calls", **o, task_id=task, provider=agent.name, model=agent.model, simulated=False, status=status, tokens_in=use["in"], tokens_out=use["out"], usd=use["usd"],
                   request_redacted={"purpose": "agent_decision", "run_id": str(run["id"]), "sha256": digest(q), "items": len(q["items"])})
            if use["usd"] is not None or not billed:
                insert(c, "cost_entries", **o, task_id=task, kind="release", usd=reserved)
                if use["usd"] is not None:
                    insert(c, "cost_entries", **o, task_id=task, kind="actual", usd=use["usd"])
    return reply


# ------------------------------------------------------------------ comparison under the same conditions
def conditions(c, o, b, capital) -> dict:
    """Everything that must be identical for two results to be compared, apart from the dates, which are checked one by one."""
    ex_id = b["exchange_id"]
    r = one(c, "select primary_id, fallback_id from routes where owner_id = %s and space = %s and exchange_id = %s and mode in ('any', 'replay') order by mode = 'any' limit 1", o["owner_id"], o["space"], ex_id)
    if not r:
        raise Refused("session.no_route")
    feeds = [x for x in (r["primary_id"], r["fallback_id"]) if x]
    delays = {str(x["id"]): connect.delay_of(x) for x in rows(c, "select * from connections where id = any(%s)", feeds)}
    return {"market": ex_id, "mode": "replay", "strategy_version_id": str(b["strategy"]["id"]), "spec_hash": b["strategy"]["spec_hash"], "knowledge": b["knowledge"], "limits": b["limits"], "costs": b["main"]["costs"],
            "sources": [str(x) for x in feeds], "delays": delays, "engine": dsl.ENGINE_VERSION, "capital": float(capital),
            "instruments": [[x["symbol"], float(x["tick"]), float(x["lot"])] for x in rows(c, "select symbol, tick, lot from instruments where owner_id = %s and space = %s and exchange_id = %s order by symbol", o["owner_id"], o["space"], ex_id)]}


def _fund(c, o, account_id, capital, key):
    """Bring the account to the agreed capital. The difference is a cash movement and never part of a result."""
    cash = one(c, "select coalesce(sum(amount), 0) s from ledger where account_id = %s", account_id)["s"]
    if gap := round(float(capital) - float(cash), 6):
        insert(c, "ledger", "on conflict (owner_id, space, idempotency_key) do nothing", **o, account_id=account_id, kind="deposit" if gap > 0 else "withdrawal", amount=gap, at=utc(int(time.time())), note="comparison", idempotency_key=f"fund:{key}")


def h_compare(c, t, cp):
    """Replay the same dates for every chosen agent, each on its own account with the same capital, one date after another."""
    i, o, now = t["input"], own(t), utc(int(time.time()))
    b = base_of(c, o, i["exchange_id"])
    cond = conditions(c, o, b, i["capital"])
    if not cp:
        ex = exchange(c, i["exchange_id"])
        spans = {d: s for d in sorted(set(i["dates"])) if (s := ex.session(date.fromisoformat(d)))}   # days without a session are left out
        days = list(spans)
        if not 1 <= len(days) <= MAX_DATES or any(s[1] > now for s in spans.values()):
            raise Refused("compare.bad_dates")
        members = [{"agent_key": RULES, "display_name": "TradingLab Rules", "version_key": dsl.ENGINE_VERSION, "account_id": str(paper_account(c, o, b, "compare:rules", "TradingLab Rules")["id"])}] if i.get("include_rules") else []
        for g in dict.fromkeys(i["permission_ids"]):
            try:
                ident, v = granted(c, o, g)
                if ident.market != i["exchange_id"]:
                    raise PermissionError("agent.scope_changed")
                current(c, o, v)
            except PermissionError as e:
                raise Refused(str(e)) from None
            members.append({"agent_key": v["agent_key"], "display_name": v["display_name"], "version_key": v["version_key"], "account_id": str(v["account_id"]), "permission_id": str(g)})
        if not 2 <= len(members) <= MAX_MEMBERS or len({(m["agent_key"], m["version_key"]) for m in members}) != len(members):
            raise Refused("compare.members")
        x = insert(c, "agent_comparisons", **o, exchange_id=i["exchange_id"], task_id=t["id"], dates=days, capital=i["capital"], cohort=digest(cond), conditions=cond, members=members)
        return {"id": str(x["id"]), "day": 0, "runs": [], "skipped": []}
    x = one(c, "select * from agent_comparisons where id = %s", cp["id"])
    if digest(cond) != x["cohort"]:
        raise Refused("compare.conditions_changed")
    if cp["runs"] and one(c, "select 1 from session_runs where id = any(%s::uuid[]) and status in ('running', 'paused')", cp["runs"]):
        return cp | {"wait": 1}
    if cp["day"] == len(x["dates"]):
        done = one(c, "select count(*) filter (where status = 'done') n, count(*) total from session_runs where comparison_id = %s", x["id"])
        return "done", {"comparison_id": str(x["id"]), "cohort": x["cohort"], "finished": done["n"], "sessions": done["total"], "skipped": cp["skipped"]}
    day, runs, skipped = x["dates"][cp["day"]], [], []
    for m in x["members"]:
        key = f"compare:{x['id']}:{m['agent_key']}:{m['version_key']}:{day}"
        try:
            with c.transaction():
                if one(c, "select 1 from session_runs where account_id = %s and status in ('running', 'paused')", m["account_id"]) or one(c, "select 1 from positions where account_id = %s and closed_at is null", m["account_id"]):
                    raise PermissionError("agent.already_running")
                _fund(c, o, m["account_id"], x["capital"], key)
                if m["agent_key"] == RULES:
                    run = open_run(c, o, b, m["account_id"], date.fromisoformat(day), "replay", now, key, COMPARE_SPEED, x["id"], float(x["capital"]), t["id"], attribution={"cohort": x["cohort"], "starting_capital": x["capital"]})
                else:
                    run = launch(c, o, m["permission_id"], date.fromisoformat(day), "replay", "start", now, key, t["id"], COMPARE_SPEED, x["id"], x["cohort"], float(x["capital"]))
            runs.append(str(run["id"]))
        except PermissionError as e:   # one agent without permission does not stop the others, and is never replaced
            skipped.append({"agent": m["display_name"], "date": day, "why": str(e)})
    c.execute("update tasks set progress = %s where id = %s", (cp["day"] / len(x["dates"]), t["id"]))
    return cp | {"day": cp["day"] + 1, "runs": runs, "skipped": cp["skipped"] + skipped, "wait": 1}


def end_conditions(S) -> dict:
    """At the end of a comparison session: the data that was really used, and whether the agreed conditions held to the end."""
    end, seen = int(S.run["closes_at"].timestamp()), {}
    if S.route:
        for iid, ins in S.instruments.items():
            seen[ins["symbol"]] = [[list(b) for b in S.series(iid, S.run["clock"], log=False, e=end)], [list(b) for b in S.context(iid, S.run["clock"], end)]]
    faults = rows(S.c, "select kind, instrument_id, opened_at, detail from incidents where run_id = %s and kind in ('outage', 'switch', 'gap', 'conflict') order by kind, instrument_id, opened_at, detail::text", S.run["id"])
    cohort = one(S.c, "select cohort from agent_run_attribution where run_id = %s", S.run["id"])["cohort"]
    try:
        now = digest(conditions(S.c, S.o, base_of(S.c, S.o, S.ex.id), S.cp["capital"]))
    except Refused:
        now = None
    return {"data_hash": digest([seen, faults]), "conditions_held": now == cohort and not S.halted and not S.kills and not S.cp.get("missed_steps")}


__all__ = ["advance", "h_assess", "h_compare", "h_resume", "h_session", "scheduled", "sweep"]
