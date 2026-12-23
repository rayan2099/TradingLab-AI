"""Provider-neutral rules for a server-verified paper adapter.

Inputs must come from the owner-scoped repository and trusted capability probes.
The caller must lock and reload them at every boundary. No I/O or order routing here.
"""
from dataclasses import dataclass
from datetime import datetime

REQUIRED = frozenset({"learn", "observe", "reason", "discover", "verify"})
BOUNDARIES = frozenset({"start", "resume", "scheduled_start", "decide", "submit", "fill"})


@dataclass(frozen=True)
class Identity:
    owner_id: str
    space: str
    market: str
    agent_key: str
    version_key: str  # immutable provider, model, prompt, tools, permission and policy fingerprint
    account_id: str


@dataclass(frozen=True)
class Permit:
    identity: Identity
    grant_ref: str
    expires: datetime
    evidence_expires: datetime
    passed: frozenset[str]
    mode: str = "paper"
    revoked: bool = False


def denial(expected: Identity, pinned_grant: str, grant: Permit | None, step: str, now: datetime) -> str | None:
    """None permits further checks only. Protective exits have their own independent risk path."""
    if step not in BOUNDARIES:
        return "agent.unknown_step"
    if grant is None or not pinned_grant or grant.revoked or pinned_grant != grant.grant_ref:
        return "agent.no_grant"
    if grant.mode != "paper" or grant.identity != expected:
        return "agent.scope_changed"
    if expected.space not in ("work", "sandbox") or not all(str(v or "").strip() for v in vars(expected).values()):
        return "agent.incomplete_identity"
    if any(t.tzinfo is None or t.utcoffset() is None for t in (now, grant.expires, grant.evidence_expires)):
        return "agent.clock_unknown"
    if now >= grant.expires or now >= grant.evidence_expires:
        return "agent.expired"
    if not REQUIRED.issubset(grant.passed):
        return "agent.missing_capability"
    return None


def checked_action(c, expected: Identity, grant_id: str, step: str, perform, *, run_id=None, cohort=None, capital=None):
    """A worker transaction for one bounded local database action. No model/network calls inside the lock.

    perform() must apply existing deterministic risk and evidence checks. For starts it must insert a new
    agent-specific session (never sessions.start, which belongs to the built-in runner) and return its id.
    Only use this entry point on an adapter with a distinct execution loop.
    """
    start = step in ("start", "scheduled_start")
    if not grant_id or (run_id is None) != start or step not in BOUNDARIES:
        raise PermissionError("agent.invalid_request")
    with c.transaction():
        # The same lock is taken by new evidence and by every permission change (triggers in the database), so what is
        # read below stays true until this transaction ends.
        c.execute("select tl.agent_lock(%s,%s,%s,%s,%s)", (expected.owner_id, expected.space, expected.account_id, expected.agent_key, expected.version_key))
        row = c.execute("""select assessment_id from agent_permissions
                           where id=%s and owner_id=%s and space=%s""", (grant_id, expected.owner_id, expected.space)).fetchone()
        if not row:
            raise PermissionError("agent.no_grant")
        aid = row["assessment_id"]
        proof = c.execute("""select a.*, w.exchange_id, p.id as grant_id, p.approved, clock_timestamp() as checked_at
            from agent_assessments a join accounts w on w.id=a.account_id and w.owner_id=a.owner_id and w.space=a.space
            join lateral (select id,approved from agent_permissions where assessment_id=a.id order by seq desc limit 1) p on true
            where a.id=%s and a.owner_id=%s and a.space=%s and not exists (
              select 1 from agent_assessments b where b.owner_id=a.owner_id and b.space=a.space and b.account_id=a.account_id
              and b.agent_key=a.agent_key and b.version_key=a.version_key and (b.created_at,b.id)>(a.created_at,a.id))
            """, (aid, expected.owner_id, expected.space)).fetchone()
        if not proof:
            raise PermissionError("agent.superseded")
        observed = Identity(str(proof["owner_id"]), proof["space"], proof["exchange_id"], proof["agent_key"], proof["version_key"], str(proof["account_id"]))
        permit = Permit(observed, str(proof["grant_id"]), proof["expires_at"], proof["expires_at"], frozenset(proof["passed"]), revoked=not proof["approved"])
        refusal = denial(expected, str(grant_id), permit, step, proof["checked_at"])
        if refusal:
            raise PermissionError(refusal)
        args = (expected.owner_id, expected.space, expected.market)
        if not start:
            bound = c.execute("""select s.id from session_runs s join agent_run_attribution a on a.run_id=s.id
              where s.owner_id=%s and s.space=%s and s.exchange_id=%s and s.id=%s and a.grant_ref=%s and a.agent_key=%s
              and a.version_key=%s and s.status=%s for update of s""",
                              (*args, run_id, grant_id, expected.agent_key, expected.version_key, "paused" if step == "resume" else "running")).fetchone()
            if not bound:
                raise PermissionError("agent.session_mismatch")
        result = perform()
        if start:
            saved = c.execute("""insert into agent_run_attribution
                (owner_id,space,run_id,agent_key,display_name,version_key,grant_ref,cohort,starting_capital)
                select owner_id,space,id,%s,%s,%s,%s,%s,%s from session_runs
                where owner_id=%s and space=%s and exchange_id=%s and id=%s and status='running' returning run_id""",
                              (expected.agent_key, proof["display_name"], expected.version_key, grant_id, cohort, capital, *args, result)).fetchone()
            if not saved:
                raise PermissionError("agent.session_mismatch")
        return result
