import json
import os
from datetime import date, datetime

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb, set_json_dumps

from .engine.calendar import Exchange


def _dump(o):
    return json.dumps(o, default=lambda x: x.isoformat() if isinstance(x, (date, datetime)) else str(x), ensure_ascii=False)


set_json_dumps(_dump)
J = Jsonb
LISTS = {("experiments", "version_ids"), ("agent_studies", "citation_ids"), ("agent_library_tests", "passed")}   # columns that hold a plain list, not JSON


def connect(url: str | None = None) -> psycopg.Connection:
    # prepare_threshold=None keeps this usable behind Supabase's transaction pooler
    return psycopg.connect(url or os.environ["WORKER_DATABASE_URL"], row_factory=dict_row, autocommit=True, prepare_threshold=None, options="-c search_path=tl -c timezone=UTC")


def one(c, sql, *a):
    return c.execute(sql, a).fetchone()


def rows(c, sql, *a):
    return c.execute(sql, a).fetchall()


def insert(c, table: str, conflict: str = "", **v):
    """Insert one row and return it, or None when the conflict clause skipped it."""
    cols = ", ".join(v)
    vals = [J(x) if isinstance(x, (dict, list)) and (table, k) not in LISTS else x for k, x in v.items()]
    return c.execute(f"insert into tl.{table} ({cols}) values ({', '.join(['%s'] * len(v))}) {conflict} returning *", vals).fetchone()


def exchange(c, ex_id: str) -> Exchange:
    e = one(c, "select * from exchanges where id = %s", ex_id)
    days = {d["day"]: (d["kind"], d["close_time"]) for d in rows(c, "select * from exchange_days where exchange_id = %s", ex_id)}
    return Exchange(e["id"], e["tz"], tuple(e["weekdays"]), e["open_time"], e["close_time"], e["continuous"], e["currency"], float(e["tick"]), float(e["lot"]), days)


def alert(c, own, severity, code, key, mode, params=None, link=None):
    return insert(c, "alerts", "on conflict (owner_id, space, dedupe_key) do nothing", **own, severity=severity, code=code, params=params or {}, dedupe_key=key, mode=mode, link=link)


def own(row) -> dict:
    return {"owner_id": row["owner_id"], "space": row["space"]}
