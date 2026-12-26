"""Provider and clock are deterministic here; no real key or network is needed."""
from datetime import UTC, datetime, timedelta

from conftest import as_user
from test_quote_rules import COSTS, OPEN, POLICY

from tradinglab import quote_pilot
from tradinglab.db import exchange, insert, one


def test_reserved_slots_owner_visibility_and_worker_paper_isolation(db, web, user, monkeypatch):
    own = dict(owner_id=user, space="work")
    ex = exchange(db, "XSAU")
    day = ex.local_date(OPEN)
    source = insert(db, "connections", **own, provider_key="sahmk", name="Fake Sahmk", kind="market_data", channel="api", auth_kind="key", status="connected")
    wallet = insert(db, "connections", **own, provider_key="internal_paper", name="Fake wallet", kind="paper", channel="internal", status="connected")
    insert(db, "role_defaults", **own, role="paper", connection_id=wallet["id"])
    insert(db, "routes", **own, exchange_id="XSAU", primary_id=source["id"], mode="monitor")
    account = insert(db, "accounts", **own, exchange_id="XSAU", name="Paper", currency="SAR", costs=COSTS)
    insert(web, "risk_policies", space="work", exchange_id="XSAU", version=1, limits=POLICY, approved_by="owner")
    symbols = ("1120", "2010", "2222")
    for sym in symbols:
        insert(db, "instruments", **own, exchange_id="XSAU", symbol=sym, name_ar=sym, name_en=sym, currency="SAR", tick=.01, lot=1)
    p = web.execute("""insert into quote_pilots(space,session_date,connection_id,account_id,symbols,capital,costs)
        values ('work',%s,%s,%s,%s,1000,%s::jsonb) returning id""", (day, source["id"], account["id"], list(symbols), '{"fee_bps":15.5,"min_fee":0,"slippage_bps":5}')).fetchone()
    sent = []

    class Clock(datetime):
        @classmethod
        def now(cls, tz=None):
            return OPEN + timedelta(minutes=16)

    class Feed:
        def get(self, path, **kwargs):
            sent.append((path, kwargs))
            return {"symbol": path.split("/")[2], "price": 20, "volume": 100, "updated_at": OPEN.isoformat(), "is_delayed": True}

    monkeypatch.setattr(quote_pilot, "datetime", Clock)
    monkeypatch.setattr(quote_pilot.connect, "open_link", lambda *_: Feed())
    now = Clock.now(UTC)
    assert quote_pilot.tick_pilots(db, now)
    assert not quote_pilot.tick_pilots(db, now)
    assert len(sent) == 3
    assert all(q == {"data_mode": "delayed"} for _, q in sent)
    assert web.execute("select count(*) n from quote_observations").fetchone()["n"] == 3
    assert one(db, "select count(*) n from orders where owner_id=%s", user)["n"] == 0
    assert one(db, "select count(*) n from ledger where owner_id=%s", user)["n"] == 0
    with as_user("00000000-0000-4000-8000-000000000001") as stranger:
        assert stranger.execute("select count(*) n from quote_observations").fetchone()["n"] == 0
    web.execute("update quote_pilots set status='stopped' where id=%s", (p["id"],))
    assert not quote_pilot.tick_pilots(db, now + timedelta(minutes=15))
    assert len(sent) == 3
