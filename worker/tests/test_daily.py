"""The owner's session reviews and follow-ups: private, only for finished sessions, and removed by a sandbox reset."""
import uuid

import psycopg
import pytest

from conftest import as_user


@pytest.fixture
def run(web, db, user):
    def make(status="done", space="sandbox"):
        rid = uuid.uuid4()
        db.execute(
            "insert into tl.session_runs (id, owner_id, space, exchange_id, session_date, mode, status, speed, clock, opens_at, closes_at, idempotency_key)"
            " values (%s, %s, %s, 'SYNR', '2026-11-17', 'replay', %s, 1, now(), now(), now(), %s)",
            (rid, user, space, status, str(rid)),
        )
        db.commit()
        return rid

    return make


def review(web, run, space="sandbox"):
    return web.execute("insert into session_reviews (space, run_id, followed) values (%s, %s, 'yes') returning id", (space, run)).fetchone()


def test_only_a_finished_session_of_the_same_space_is_reviewed_once(web, run):
    done = run()
    assert review(web, done)
    with pytest.raises(psycopg.errors.UniqueViolation):
        review(web, done)
    with pytest.raises(psycopg.Error):
        review(web, run("running"))
    with pytest.raises(psycopg.Error):
        review(web, run(), "work")


def test_another_owner_sees_and_reviews_nothing(web, run):
    done = run()
    web.execute("insert into follow_ups (space, body, due, run_id) values ('sandbox', 'check', '2026-11-18', %s)", (done,))
    review(web, done)
    other = as_user(uuid.uuid4())
    assert other.execute("select count(*) n from session_reviews").fetchone()["n"] == 0
    assert other.execute("select count(*) n from follow_ups").fetchone()["n"] == 0
    with pytest.raises(psycopg.Error):
        review(other, done)
    other.close()


def test_the_text_of_a_follow_up_cannot_be_rewritten(web):
    web.execute("insert into follow_ups (space, body, due) values ('work', 'check', '2026-11-18')")
    web.execute("update follow_ups set due = '2026-11-19', outcome = 'done', done_at = now()")
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        web.execute("update follow_ups set body = 'other'")


def test_a_sandbox_reset_removes_them_and_keeps_work(web, run):
    done = run()
    review(web, done)
    for space in ("sandbox", "work"):
        web.execute("insert into follow_ups (space, body, due) values (%s, 'check', '2026-11-18')", (space,))
    web.execute("select reset_sandbox()")
    assert web.execute("select count(*) n from session_reviews").fetchone()["n"] == 0
    assert [r["space"] for r in web.execute("select space from follow_ups").fetchall()] == ["work"]
