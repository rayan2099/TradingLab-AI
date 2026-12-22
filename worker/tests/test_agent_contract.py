from dataclasses import replace
from datetime import UTC, datetime, timedelta

from tradinglab.agent_contract import BOUNDARIES, REQUIRED, Identity, Permit, denial


def test_provider_neutral_paper_contract():
    now = datetime(2026, 12, 22, tzinfo=UTC)
    end = now + timedelta(hours=1)
    for agent in ("provider-one", "provider-two"):
        identity = Identity("owner", "work", "XSAU", agent, "a1", "account")
        permit = Permit(identity, "grant-1", end, end, REQUIRED)
        for step in BOUNDARIES:
            assert denial(identity, "grant-1", permit, step, now) is None
            for cap in REQUIRED:
                assert denial(identity, "grant-1", replace(permit, passed=REQUIRED - {cap}), step, now)
            for field in vars(identity):
                assert denial(replace(identity, **{field: "changed"}), "grant-1", permit, step, now)
            for invalid in (None, replace(permit, revoked=True), replace(permit, mode="live"), replace(permit, evidence_expires=now)):
                assert denial(identity, "grant-1", invalid, step, now)
            assert denial(identity, "grant-1", permit, step, end)
            assert denial(identity, "grant-2", permit, step, now)
            assert denial(identity, "grant-1", permit, step, now.replace(tzinfo=None))
        assert denial(identity, "grant-1", permit, "anything", now)


def test_authorization_is_reloaded_and_failures_prevent_action():
    from unittest.mock import MagicMock

    from tradinglab.agent_contract import checked_action

    now = datetime(2026, 12, 22, tzinfo=UTC)
    identity = Identity("owner", "work", "XSAU", "A", "v2", "paper1")
    valid = dict(owner_id="owner", space="work", exchange_id="XSAU", agent_key="A", version_key="v2", account_id="paper1",
                 display_name="First", passed=list(REQUIRED), approved=True, expires_at=now+timedelta(hours=1), checked_at=now, grant_id="one")
    for step in BOUNDARIES:
        start = step in ("start", "scheduled_start")
        for proof in (valid, None, dict(valid, approved=False), dict(valid, grant_id="other"), dict(valid, version_key="v3"), dict(valid, passed=[])):
            c, perform = MagicMock(), MagicMock(return_value="run-id")
            c.execute.return_value.fetchone.side_effect = [{"assessment_id": "a"}, proof, {"id": "run-id"}]
            try:
                checked_action(c, identity, "one", step, perform, run_id=None if start else "run-id")
            except PermissionError:
                assert proof is not valid
                perform.assert_not_called()
            else:
                assert proof is valid
                perform.assert_called_once()
