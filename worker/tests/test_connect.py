"""Quick Connect: keys stay sealed, a working key is replaced only by one that passed, and nothing here can trade."""
import json
import socket
from datetime import UTC, date, datetime

import psycopg
import pytest
from conftest import as_user
from test_worker import DAY, add_task, begin, drain, drive

from tradinglab import connect, mcp, sessions, tasks, vault
from tradinglab.db import exchange, one, rows
from tradinglab.safehttp import ConnectError, Net, Resp, public_ip, split
from tradinglab.sim import Sim

NOW = datetime(2026, 11, 17, 9, 0, tzinfo=UTC)
KEY = "ab" * 32


@pytest.fixture(autouse=True)
def key(monkeypatch):
    monkeypatch.setenv("CONNECTION_KEY", KEY)
    monkeypatch.setenv("PUBLIC_URL", "http://localhost:3000")


@pytest.fixture
def seeded(db, web):
    add_task(web, "sandbox.seed")
    drain(db)


@pytest.fixture
def at(monkeypatch):
    """Fix the simulator's clock inside a synthetic session."""
    real = connect.net_for

    def fixed(c, conn):
        n = real(c, conn)
        n.now = NOW
        return n
    monkeypatch.setattr(connect, "net_for", fixed)


def add(web, provider, kind="market_data", channel="api", auth="key", space="sandbox", creds=None, purpose="candidate", **more):
    cols = {"space": space, "provider_key": provider, "name": provider, "kind": kind, "channel": channel, "auth_kind": auth} | {k: json.dumps(v) if isinstance(v, dict) else v for k, v in more.items()}
    conn = web.execute(f"insert into connections ({', '.join(cols)}) values ({', '.join(['%s'] * len(cols))}) returning *", list(cols.values())).fetchone()
    if creds:
        put(web, conn, creds, purpose)
    return conn


def put(web, conn, creds, purpose="candidate"):
    # the website replaces a waiting key by erasing it first: it has no right to read or update one
    web.execute("delete from connection_secrets where connection_id = %s and purpose = %s", (conn["id"], purpose))
    web.execute("insert into connection_secrets (space, connection_id, purpose, sealed, key_id) values (%s, %s, %s, %s, %s)", (conn["space"], conn["id"], purpose, vault.seal(conn, purpose, creds), vault.key_id()))


def now_is(db, conn):
    return one(db, "select * from connections where id = %s", conn["id"])


def check(db, conn):
    return connect.run_check(db, now_is(db, conn), NOW)


class Fake:
    """A network that answers from a table and remembers what was sent where."""
    def __init__(self, reply):
        self.reply, self.sent = reply, []

    def request(self, method, url, headers=None, body=None, timeout=10):
        self.sent.append((method, url, dict(headers or {}), body))
        r = self.reply(method, url, headers or {}, body)
        return r if isinstance(r, Resp) else Resp(200, {"content-type": "application/json"}, json.dumps(r).encode())


# ------------------------------------------------ where a request may go
@pytest.mark.parametrize("ip", ["127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "64:ff9b::7f00:1", "224.0.0.1"])
def test_internal_addresses_are_refused(ip):
    assert not public_ip(ip)
    net = Net(resolver=lambda *a, **k: [(socket.AF_INET, 0, 0, "", (ip, 443))])
    with pytest.raises(ConnectError) as e:
        net.request("GET", "https://looks-public.example/")
    assert e.value.code == "address.blocked"


def test_one_internal_answer_among_public_ones_is_refused():
    net = Net(resolver=lambda *a, **k: [(socket.AF_INET, 0, 0, "", (ip, 443)) for ip in ("8.8.8.8", "127.0.0.1")])
    with pytest.raises(ConnectError):
        net.request("GET", "https://mixed.example/")


@pytest.mark.parametrize("url", ["http://api.example.com", "file:///etc/passwd", "https://user:pw@example.com", "https://example.com:22/", "https://exa mple.com", "npx some-server", "https://example.com\\@evil.test", ""])
def test_only_plain_https_addresses(url):
    with pytest.raises(ConnectError):
        split(url)


def test_a_key_never_goes_to_another_host(db, web):
    conn = add(web, "sahmk", creds={"api_key": "demo-ok"}, purpose="live")
    link = connect.open_link(db, conn)
    with pytest.raises(ConnectError) as e:
        link.get("/x", "https://api.tasilab.com")
    assert e.value.code == "address.other_host" and link.net.log == []


# ------------------------------------------------ sealed values
def test_sealed_values_open_only_where_they_belong(db, web, user, monkeypatch):
    a, b = add(web, "sahmk", creds={"api_key": "demo-ok"}), add(web, "sahmk")
    raw = one(db, "select sealed from connection_secrets where connection_id = %s", a["id"])["sealed"]
    assert b"demo-ok" not in bytes(raw)
    assert vault.unseal(a, "candidate", raw) == {"api_key": "demo-ok"}
    for other, purpose in ((b, "candidate"), (a, "live"), (a | {"endpoint": "https://evil.example"}, "candidate")):
        with pytest.raises(vault.VaultError):
            vault.unseal(other, purpose, raw)
    monkeypatch.setenv("CONNECTION_KEY", "cd" * 32)
    with pytest.raises(vault.VaultError):
        vault.unseal(a, "candidate", raw)
    monkeypatch.delenv("CONNECTION_KEY")
    assert check(db, a) == {"status": "error", "reason": "vault.not_configured"}


def test_website_cannot_read_a_key_back_and_others_see_nothing(web, user):
    conn = add(web, "sahmk", creds={"api_key": "demo-ok"})
    with pytest.raises(psycopg.errors.InsufficientPrivilege):
        web.execute("select sealed from connection_secrets")
    assert web.execute("select purpose from connection_secrets").fetchall() == [{"purpose": "candidate"}]
    import uuid
    other = as_user(uuid.uuid4())
    assert other.execute("select 1 from connection_secrets").fetchall() == [] and other.execute("select 1 from connections").fetchall() == []
    with pytest.raises(psycopg.Error):
        other.execute("insert into routes (space, exchange_id, primary_id) values ('sandbox', 'SYNR', %s)", (conn["id"],))
    with pytest.raises(psycopg.Error):
        other.execute("insert into connection_secrets (space, connection_id, purpose, sealed, key_id) values ('sandbox', %s, 'live', '\\x00', 'x')", (conn["id"],))
    other.close()


# ------------------------------------------------ what each provider proves
@pytest.mark.parametrize("provider,creds,readiness,reason,tfs,delayed", [
    ("sahmk", {"api_key": "demo-ok"}, "ready", None, ["1d", "5m"], False),
    ("sahmk", {"api_key": "demo-delayed"}, "ready", None, ["1d", "5m"], True),
    ("sahmk", {"api_key": "demo-basic"}, "limited", "feed.no_5m", ["1d"], False),
    ("tasilab", {"api_key": "demo-ok"}, "limited", "feed.no_5m", ["1d"], True),
    ("alpaca_paper", {"key_id": "demo-id", "secret": "demo-ok"}, "ready", None, ["1d", "5m"], False)])
def test_feeds_report_only_what_came_back(db, web, seeded, at, provider, creds, readiness, reason, tfs, delayed):
    conn = add(web, provider, creds=creds)
    now = NOW if provider != "alpaca_paper" else datetime(2026, 11, 17, 16, 0, tzinfo=UTC)
    if provider == "alpaca_paper":
        connect.net_for, real = (lambda c, x: Sim({k: exchange(c, k) for k in ("SYNR", "SYNN")}, now=now)), connect.net_for
    try:
        out = connect.run_check(db, now_is(db, conn), now)
    finally:
        if provider == "alpaca_paper":
            connect.net_for = real
    x = now_is(db, conn)
    assert out["status"] == readiness and x["state"] == readiness and x["last_error"] == reason
    assert x["capabilities"]["timeframes"] == tfs and x["capabilities"]["delayed"] is delayed
    assert x["quote_at"] and x["account_mask"].startswith("••••")
    if delayed:
        assert x["delay_seconds"] >= 900
    assert not rows(db, "select 1 from orders where owner_id = %s", conn["owner_id"]) and not rows(db, "select 1 from session_runs where owner_id = %s", conn["owner_id"])
    assert not rows(db, "select 1 from routes where owner_id = %s and %s in (primary_id, fallback_id)", conn["owner_id"], conn["id"]), "saving must not assign a role"


@pytest.mark.parametrize("value,state,reason", [("demo-expired", "reauth", "auth.bad_key"), ("demo-quota", "limited", "quota.used_up"), ("demo-down", "unreachable", "net.failed")])
def test_failures_are_told_apart(db, web, at, value, state, reason):
    conn = add(web, "sahmk", creds={"api_key": value})
    check(db, conn)
    x = now_is(db, conn)
    assert (x["state"], x["last_error"], x["status"]) == (state, reason, "error")


def test_live_broker_key_is_refused_before_any_request(db, web, monkeypatch):
    net = Fake(lambda *a: {})
    monkeypatch.setattr(connect, "net_for", lambda c, x: net)
    conn = add(web, "alpaca_paper", creds={"key_id": "AKLIVE12345", "secret": "s"}, space="work")
    assert check(db, conn)["reason"] == "paper.live_key" and net.sent == []


def test_openai_separates_identity_from_paid_use(db, web, monkeypatch):
    net = Fake(lambda m, url, h, b: {"data": [{"id": "model-a"}, {"id": "model-b"}]})
    monkeypatch.setattr(connect, "net_for", lambda c, x: net)
    conn = add(web, "openai", kind="model", auth="bearer", space="work", creds={"api_key": "sk-test-0000"})
    assert check(db, conn) == {"status": "identity", "reason": "model.choose"}
    assert now_is(db, conn)["models"] == ["model-a", "model-b"]
    web.execute("update connections set model = %s where id = %s", (json.dumps({"name": "model-a", "usd_in": 1, "usd_out": 2}), conn["id"]))
    assert check(db, conn)["reason"] == "model.no_budget"
    web.execute("insert into budgets (space, limit_usd) values ('work', 5)")
    assert check(db, conn)["status"] == "ready"
    assert {(m, u) for m, u, *_ in net.sent} == {("GET", "https://api.openai.com/v1/models")}, "no paid request while checking"


def test_custom_provider_that_is_not_understood_needs_setup(db, web, at):
    o = dict(kind="market_data", config={"market": "SYNR", "symbol": "NOOR"})
    m = {"path": "/candles?symbol={symbol}&from={from}&to={to}&interval={interval}", "rows": "candles", "t": "time", "o": "open", "h": "high", "l": "low", "c": "close", "v": "volume"}
    good = add(web, "custom", endpoint="https://api.demo.test", api_map=m, creds={"api_key": "demo-ok"}, **o)
    assert check(db, good)["status"] == "ready"
    page = add(web, "custom", endpoint="https://plain.demo.test", api_map=m, creds={"api_key": "demo-ok"}, **o)
    assert check(db, page) == {"status": "error", "reason": "api.not_understood"} and now_is(db, page)["state"] == "needs_setup"
    wrong = add(web, "custom", endpoint="https://api.demo.test", api_map=m | {"o": "nope"}, creds={"api_key": "demo-ok"}, **o)
    assert check(db, wrong)["reason"] == "api.fields_missing"


# ------------------------------------------------ rotation, stop, disconnect
def test_failed_rotation_keeps_the_working_key(db, web, at):
    conn = add(web, "sahmk", creds={"api_key": "demo-ok"})
    check(db, conn)
    put(web, conn, {"api_key": "demo-expired"})
    assert check(db, conn) == {"status": "kept_old", "reason": "auth.bad_key"}
    x = now_is(db, conn)
    assert x["state"] == "ready" and x["last_change"]["result"] == "kept_old"
    assert vault.get(db, conn, "live") == {"api_key": "demo-ok"} and vault.get(db, conn, "candidate") is None
    put(web, conn, {"api_key": "demo-delayed"})
    check(db, conn)
    assert vault.get(db, conn, "live") == {"api_key": "demo-delayed"} and now_is(db, conn)["last_change"]["result"] == "replaced"


def test_stop_and_disconnect_block_the_next_request(db, web, at):
    conn = add(web, "sahmk", creds={"api_key": "demo-ok"})
    check(db, conn)
    held = connect.feed(db, now_is(db, conn))
    assert held.fetch("NOOR", DAY, DAY, "1d", "Asia/Riyadh") is not None
    for status in ("suspended", "disconnected"):
        web.execute("update connections set status = %s where id = %s", (status, conn["id"]))
        with pytest.raises(ConnectError):
            connect.feed(db, conn)
        assert check(db, conn)["status"] == status
    connect.forget(db, now_is(db, conn), NOW)
    assert not rows(db, "select 1 from connection_secrets where connection_id = %s", conn["id"])


def test_disconnected_or_wrong_kind_cannot_take_a_role(web):
    alerts = add(web, "webhook_alerts", kind="alerts", channel="builtin", auth="none")
    tv = add(web, "tradingview", kind="research", channel="mcp", auth="oauth")
    for c in (alerts, tv):
        with pytest.raises(psycopg.Error) as e:
            web.execute("insert into routes (space, exchange_id, primary_id) values ('sandbox', 'SYNR', %s)", (c["id"],))
        assert e.value.sqlstate == "TL006"
    with pytest.raises(psycopg.Error):
        web.execute("insert into role_defaults (space, role, connection_id) values ('sandbox', 'model', %s)", (tv["id"],))
    gone = add(web, "sahmk", status="disconnected")
    with pytest.raises(psycopg.Error) as e:
        web.execute("insert into routes (space, exchange_id, primary_id) values ('sandbox', 'SYNR', %s)", (gone["id"],))
    assert e.value.sqlstate == "TL007"


# ------------------------------------------------ the worker reads the chosen connection
def test_a_session_reads_the_chosen_connection_and_survives_a_restart(db, web, user, seeded):
    a, b = add(web, "sahmk", creds={"api_key": "demo-ok"}), add(web, "sahmk", creds={"api_key": "demo-ok"})
    for c in (a, b):
        add_task(web, "connection.test", {"connection_id": str(c["id"])})
    drain(db)
    assert one(db, "select count(*) n from instrument_aliases where connection_id = %s", a["id"])["n"] > 0
    web.execute("insert into routes (space, exchange_id, primary_id) values ('sandbox', 'SYNR', %s)", (a["id"],))
    o = {"owner_id": user, "space": "sandbox"}
    drive(db, begin(db, o, "SYNR"))
    used = {r["connection_id"] for r in rows(db, "select distinct connection_id from candles where owner_id = %s", user)}
    assert used == {a["id"]}
    # a source chosen for replays wins over the general one, with no restart or redeploy
    web.execute("insert into routes (space, exchange_id, primary_id, mode) values ('sandbox', 'SYNR', %s, 'replay')", (b["id"],))
    before = one(db, "select count(*) n from candles where connection_id = %s", a["id"])["n"]
    drive(db, begin(db, o, "SYNR", day=date(2026, 11, 18)))
    assert one(db, "select count(*) n from candles where connection_id = %s", b["id"])["n"] > 0
    assert one(db, "select count(*) n from candles where connection_id = %s", a["id"])["n"] == before
    # cutting the connection in the middle opens an outage and stops reading
    r = begin(db, o, "SYNR", day=date(2026, 11, 19))
    drive(db, r, steps=8)
    n = one(db, "select count(*) n from candles where connection_id = %s", b["id"])["n"]
    web.execute("update connections set status = 'disconnected' where id = %s", (b["id"],))
    drive(db, r, start=datetime(2026, 12, 22, 7, tzinfo=UTC), steps=5)
    assert one(db, "select count(*) n from candles where connection_id = %s", b["id"])["n"] == n


def test_stopping_the_paper_wallet_blocks_orders(db, web, user, seeded):
    for k in ("synthetic_alpha", "synthetic_beta"):
        c = add(web, k, channel="builtin", auth="none")
        add_task(web, "connection.test", {"connection_id": str(c["id"])})
    w = add(web, "internal_paper", kind="paper", channel="internal", auth="none")
    add_task(web, "connection.test", {"connection_id": str(w["id"])})
    drain(db)
    assert now_is(db, w)["state"] == "ready"
    web.execute("insert into role_defaults (space, role, connection_id) values ('sandbox', 'paper', %s)", (w["id"],))
    web.execute("update connections set status = 'suspended' where id = %s", (w["id"],))
    r = begin(db, {"owner_id": user, "space": "sandbox"}, "SYNR")
    drive(db, r)
    assert not rows(db, "select 1 from orders where owner_id = %s", user)
    assert rows(db, "select 1 from opportunities where run_id = %s and reason = 'risk.wallet_stopped'", r["id"])
    assert sessions and tasks


# ------------------------------------------------ MCP and sign-in
def flow_of(db, conn):
    return one(db, "select * from oauth_flows where connection_id = %s and used_at is null", conn["id"])


def signed_in(db, web, conn, **bad):
    from urllib.parse import parse_qs, urlsplit
    assert connect.sign_in(db, now_is(db, conn), NOW) == {"status": "waiting"}
    f = flow_of(db, conn)
    q = {k: v[0] for k, v in parse_qs(urlsplit(f["authorize_url"]).query).items()}
    assert f["authorize_url"].startswith("http://localhost:3000/demo-authorize?") and q["code_challenge_method"] == "S256" and q["state"] == f["state"] and q["resource"]
    put(web, conn, {"code": "demo-code." + q["code_challenge"], "state": f["state"], "iss": f["issuer"]} | bad, "code")
    return connect.finish_sign_in(db, now_is(db, conn), NOW)


def test_sign_in_then_one_allowed_reading_tool(db, web, at):
    conn = add(web, "tradingview", kind="research", channel="mcp", auth="oauth")
    assert signed_in(db, web, conn)["status"] == "ready"
    x = now_is(db, conn)
    assert {t["name"]: t["allowed"] for t in x["tools"]} == {"list_watchlists": True, "get_ohlcv": True, "place_paper_order": False}
    assert "demo-access" not in json.dumps({k: str(v) for k, v in x.items()})


def test_sign_in_is_refused_for_a_wrong_state_issuer_or_code(db, web, at):
    for bad in ({"state": "x"}, {"iss": "https://evil.example"}, {"code": "demo-code.other"}):
        conn = add(web, "tradingview", kind="research", channel="mcp", auth="oauth")
        assert signed_in(db, web, conn, **bad)["status"] == "error"
        assert not rows(db, "select 1 from connection_secrets where connection_id = %s and purpose = 'live'", conn["id"])


def test_custom_mcp_waits_for_a_chosen_tool_and_never_runs_a_writing_one(db, web, at):
    conn = add(web, "custom", kind="research", channel="mcp", auth="none", endpoint="https://mcp.demo.test/mcp")
    assert check(db, conn) == {"status": "error" if False else "needs_setup", "reason": "mcp.choose_tool"}
    web.execute("update connections set check_tool = %s where id = %s", (json.dumps({"name": "send_order", "args": {"symbol": "X", "qty": "1"}}), conn["id"]))
    assert check(db, conn)["reason"] == "mcp.no_safe_tool"
    web.execute("update connections set check_tool = %s where id = %s", (json.dumps({"name": "read_price", "args": {}}), conn["id"]))
    assert check(db, conn)["reason"] == "mcp.arguments"
    web.execute("update connections set check_tool = %s where id = %s", (json.dumps({"name": "read_price", "args": {"symbol": "NOOR"}}), conn["id"]))
    assert check(db, conn)["status"] == "ready"


def test_older_mcp_servers_get_the_handshake():
    seen = []

    def reply(m, url, h, body):
        d = json.loads(body)
        seen.append(d["method"])
        if d["method"] == "initialize":
            return Resp(200, {"content-type": "application/json", "mcp-session-id": "s1"}, json.dumps({"jsonrpc": "2.0", "id": d["id"], "result": {"protocolVersion": "2025-06-18", "capabilities": {}}}).encode())
        if "id" not in d:
            return Resp(202, {}, b"")
        if "Mcp-Session-Id" not in h:
            return Resp(400, {"content-type": "application/json"}, b'{"error":"no session"}')
        return Resp(200, {"content-type": "text/event-stream"}, b'event: message\ndata: ' + json.dumps({"jsonrpc": "2.0", "id": d["id"], "result": {"tools": [{"name": "a", "annotations": {"readOnlyHint": True}}, {"name": "b"}]}}).encode() + b"\n\n")
    tools = mcp.Mcp(Fake(reply), "https://x.example/mcp").tools()
    assert [(t["name"], t["read_only"]) for t in tools] == [("a", True), ("b", False)]
    assert seen == ["tools/list", "initialize", "notifications/initialized", "tools/list"]


def test_discovery_rejects_an_impostor_server():
    good = {"issuer": "https://as.example", "authorization_endpoint": "https://as.example/a", "token_endpoint": "https://as.example/t", "code_challenge_methods_supported": ["S256"]}

    def net(prm=None, meta=None):
        return Fake(lambda m, url, h, b: ({"resource": "https://x.example/mcp", "authorization_servers": ["https://as.example"]} | (prm or {})) if "protected-resource" in url else good | (meta or {}))
    assert mcp.discover(net(), "https://x.example/mcp", "")["issuer"] == "https://as.example"
    for prm, meta in (({"resource": "https://other.example/mcp"}, None), (None, {"issuer": "https://evil.example"}), (None, {"code_challenge_methods_supported": ["plain"]}), (None, {"token_endpoint": "http://as.example/t"}), ({"authorization_servers": ["http://127.0.0.1/"]}, None)):
        with pytest.raises(ConnectError):
            mcp.discover(net(prm, meta), "https://x.example/mcp", "")
