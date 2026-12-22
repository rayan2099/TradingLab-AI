import os
import uuid

import psycopg
import pytest
from psycopg.rows import dict_row

from tradinglab.db import connect

ADMIN = os.environ.get("TEST_ADMIN_URL", "postgres://postgres@127.0.0.1:54329/tradinglab_test")
PW = os.environ.get("TL_LOCAL_DB_PASSWORD", "local-only")


def url(role):
    return ADMIN.replace("postgres@", f"{role}:{PW}@").replace("postgres:postgres@", f"{role}:{PW}@")


@pytest.fixture
def db():
    c = connect(url("tl_worker"))
    yield c
    c.close()


@pytest.fixture
def user():
    return uuid.uuid4()


@pytest.fixture
def web(user):
    """A connection with exactly the rights the website has, signed in as `user`."""
    c = psycopg.connect(url("tl_web"), autocommit=True, row_factory=dict_row, options="-c search_path=tl -c timezone=UTC")
    c.execute("select set_config('tl.user_id', %s, false)", (str(user),))
    yield c
    c.close()


def as_user(uid):
    c = psycopg.connect(url("tl_web"), autocommit=True, row_factory=dict_row, options="-c search_path=tl -c timezone=UTC")
    c.execute("select set_config('tl.user_id', %s, false)", (str(uid),))
    return c


@pytest.fixture
def admin():
    c = psycopg.connect(ADMIN, autocommit=True, row_factory=dict_row, options="-c search_path=tl -c timezone=UTC")
    yield c
    c.close()
