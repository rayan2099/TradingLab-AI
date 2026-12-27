"""Poll a small, owner-armed Sahmk Free experiment without touching the main ledger."""
from datetime import UTC, datetime, timedelta

from . import connect
from .db import J, exchange, one, rows
from .engine.trading import policy_error
from .quote_rules import decide, poll_slot, quote_fields


def finish(c, pilot, reason=None):
    s = pilot["state"]
    reason = reason or ("no_usable_quotes" if not s.get("last") else None)
    status = "incomplete" if s.get("position") or s.get("pending") or reason else "done"
    c.execute("update quote_pilots set status=%s, reason=%s where id=%s and status in ('armed','running')", (status, reason, pilot["id"]))


def tick_pilots(c, now):
    ex = exchange(c, "XSAU")
    today = ex.local_date(now)
    busy = False
    for candidate in rows(c, "select id from quote_pilots where status in ('armed','running') and session_date <= %s", today):
        key = str(candidate["id"])
        if not one(c, "select pg_try_advisory_lock(hashtextextended(%s,0)) as ok", key)["ok"]:
            continue
        try:
            busy = advance(c, ex, now, candidate["id"]) or busy
        finally:
            c.execute("select pg_advisory_unlock(hashtextextended(%s,0))", (key,))
    return busy


def advance(c, ex, now, pid):
    p = one(c, "select * from quote_pilots where id=%s and status in ('armed','running')", pid)
    if not p:
        return False
    window = ex.session(p["session_date"])
    if not window or ex.local_date(now) != p["session_date"] or now >= window[1] + timedelta(minutes=17):
        finish(c, p, "position_or_order_unresolved" if p["state"].get("position") or p["state"].get("pending") else None)
        return True
    opens, closes = window
    slot = poll_slot(now, opens, closes)
    if slot is None or slot > opens + timedelta(minutes=315):
        return False
    policy_row = one(c, "select limits from risk_policies where owner_id=%s and space='work' and exchange_id='XSAU' order by version desc limit 1", p["owner_id"])
    policy = policy_row and policy_row["limits"]
    source = one(c, "select * from connections where id=%s and provider_key='sahmk' and channel='api' and status='connected'", p["connection_id"])
    route = one(c, "select primary_id from routes where owner_id=%s and space='work' and exchange_id='XSAU' and mode in ('monitor','any') order by mode='monitor' desc limit 1", p["owner_id"])
    killed = one(c, "select 1 from kill_now where owner_id=%s and space='work' and active and (connection_id is null or connection_id=%s)", p["owner_id"], p["connection_id"])
    wallet = one(c, """select c.status,c.provider_key from role_defaults r join connections c on c.id=r.connection_id
        where r.owner_id=%s and r.space='work' and r.role='paper' and (r.exchange_id='XSAU' or r.exchange_id is null)
        order by r.exchange_id is null limit 1""", p["owner_id"])
    if not source or not route or route["primary_id"] != p["connection_id"] or killed or not wallet or wallet["status"] != "connected" or wallet["provider_key"] != "internal_paper" or policy_error(policy):
        finish(c, p, "connection_or_risk_unavailable")
        return True
    c.execute("update quote_pilots set status='running' where id=%s and status='armed'", (pid,))
    busy = False
    for sym in p["symbols"]:
        current = one(c, "select status,state from quote_pilots where id=%s", pid)
        if current["status"] != "running":
            break
        if datetime.now(UTC) >= slot + timedelta(minutes=2):
            break
        # Committed before any I/O. A crashed request is never retried for this slot.
        attempted = one(c, """insert into quote_observations (owner_id,space,pilot_id,slot,symbol)
            values (%s,'work',%s,%s,%s) on conflict (pilot_id,slot,symbol) do nothing returning id""", p["owner_id"], pid, slot, sym)
        if not attempted:
            continue
        busy = True
        try:
            data = connect.open_link(c, source).get(f"/quote/{sym}/", data_mode="delayed")
            receipt = datetime.now(UTC)
            fields = quote_fields(data, receipt, opens, closes, min(20, policy["max_data_age_min"])) if str(data.get("symbol")) == sym else None
        except connect.ConnectError as err:
            c.execute("update quote_observations set result=%s,received_at=%s where id=%s", (err.code, datetime.now(UTC), attempted["id"]))
            if err.code in ("quota.used_up", "auth.bad_key", "auth.not_allowed", "conn.stopped"):
                finish(c, {**p, "state": one(c, "select state from quote_pilots where id=%s", pid)["state"]}, err.code)
                break
            continue
        if not fields:
            c.execute("update quote_observations set result='invalid_or_stale',received_at=%s where id=%s", (receipt, attempted["id"]))
            continue
        market, price, volume = fields
        # Store only the documented fields, never provider bodies or keys.
        with c.transaction():
            locked = one(c, "select status,state from quote_pilots where id=%s for update", pid)
            c.execute("update quote_observations set result='ok',market_at=%s,received_at=%s,price=%s,volume=%s where id=%s", (market, receipt, price, volume, attempted["id"]))
            if locked["status"] != "running":
                continue
            # Check emergency stop and the latest policy at each decision/fill.
            if one(c, "select 1 from kill_now where owner_id=%s and space='work' and active and (connection_id is null or connection_id=%s)", p["owner_id"], p["connection_id"]):
                continue
            latest = one(c, "select limits from risk_policies where owner_id=%s and space='work' and exchange_id='XSAU' order by version desc limit 1", p["owner_id"])
            instrument = one(c, "select lot from instruments where owner_id=%s and space='work' and exchange_id='XSAU' and symbol=%s", p["owner_id"], sym)
            if not instrument or not latest or policy_error(latest["limits"]):
                continue
            state = locked["state"]
            q = {"symbol": sym, "price": price, "volume": volume, "market_at": market.astimezone(UTC).isoformat(), "received_at": receipt.isoformat()}
            if (receipt-market).total_seconds()/60 <= latest["limits"]["max_data_age_min"]:
                decide(state, q, receipt, closes, float(p["capital"]), p["costs"], latest["limits"], float(instrument["lot"]))
                c.execute("update quote_pilots set state=%s where id=%s", (J(state), pid))
    return busy
