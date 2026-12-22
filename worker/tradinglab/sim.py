"""Stand-in providers for the sandbox. Quick Connect there never touches the network, and accepts only demo keys.

demo-ok · demo-delayed (15 minutes late) · demo-basic (no 5-minute candles) · demo-expired · demo-quota · demo-down"""
import base64
import hashlib
import json
from datetime import UTC, datetime, timedelta
from urllib.parse import parse_qs, urlsplit

from .providers import synthetic_day
from .safehttp import ConnectError, Resp, split

ISSUER = "https://signin.demo.test"
MCP_HOSTS = {"mcp.sahmk.sa": "sahmk", "mcp.tradingview.com": "tradingview", "mcp.demo.test": "open", "signin-mcp.demo.test": "custom"}
TOOLS = {
    "sahmk": [("get_quote", True, ["identifier"], []), ("get_historical", True, ["symbol", "from_date"], ["symbol"]), ("create_portfolio", False, ["name"], ["name"])],
    "tradingview": [("list_watchlists", True, [], []), ("get_ohlcv", True, ["symbol"], ["symbol"]), ("place_paper_order", False, ["symbol"], ["symbol"])],
    "open": [("read_price", True, ["symbol"], ["symbol"]), ("send_order", False, ["symbol", "qty"], ["symbol", "qty"])]}
TOOLS["custom"] = TOOLS["open"]


def js(d, status=200, **h):
    return Resp(status, {"content-type": "application/json"} | h, json.dumps(d).encode())


class Sim:
    def __init__(self, exchanges: dict, down: bool = False, now: datetime | None = None):
        self.ex, self.down, self.now, self.log = exchanges, down, now, []

    def clock(self):
        return self.now or datetime.now(UTC)

    def request(self, method, url, headers=None, body=None, timeout=10) -> Resp:
        host, _, path = split(url)
        h = {k.lower(): v for k, v in (headers or {}).items()}
        self.log.append((method, host, path.split("?")[0]))
        key = h.get("x-api-key") or h.get("apca-api-secret-key") or h.get("authorization", "").removeprefix("Bearer ")
        if self.down or key == "demo-down":
            raise ConnectError("net.failed")
        if host == "signin.demo.test":
            return self.signin(method, path, body)
        if host in MCP_HOSTS:
            return self.mcp(MCP_HOSTS[host], host, method, path, h, body)
        if host == "plain.demo.test":
            return Resp(200, {"content-type": "text/html"}, b"<!doctype html><title>Hello</title>")
        if not (host.endswith((".openai.com", ".sahmk.sa", ".tasilab.com", ".alpaca.markets")) or host == "api.demo.test"):
            raise ConnectError("net.unknown_host")
        if key == "demo-quota":
            return js({"error": "rate_limited"}, 429)
        if key not in ("demo-ok", "demo-delayed", "demo-basic"):
            return js({"error": "invalid_key"}, 401)
        q = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
        return self.api(host, path.split("?")[0], q, key)

    # ------------------------------------------------ prices
    def last(self, ex_id, symbol, lag):
        ex, now = self.ex[ex_id], self.clock() - timedelta(seconds=lag)
        day = ex.local_date(now)
        for d in [day, *reversed(ex.previous_sessions(day, 3))]:
            seen = [b for b in synthetic_day(ex, symbol, d) if b.end <= now.timestamp()]
            if seen:
                return seen[-1]
        raise ConnectError("api.no_data", "limited")

    def candles(self, ex_id, symbol, a, b, tf, lag, names):
        ex, end, out = self.ex[ex_id], self.clock().timestamp() - lag, []
        d = datetime.fromisoformat(a[:10]).date()
        while d <= datetime.fromisoformat(b[:10]).date():
            bars = synthetic_day(ex, symbol, d)
            if tf == "1d":
                if bars and bars[-1].end <= end:
                    out.append(dict(zip(names, (d.isoformat(), bars[0].o, max(x.h for x in bars), min(x.l for x in bars), bars[-1].c, sum(x.v for x in bars)), strict=True)))
            else:
                out += [dict(zip(names, (datetime.fromtimestamp(x.t, UTC).isoformat(), x.o, x.h, x.l, x.c, x.v), strict=True)) for x in bars if x.end <= end]
            d += timedelta(days=1)
        return out

    def api(self, host, path, q, key):
        lag = 900 if key == "demo-delayed" else 0
        long = ("date", "open", "high", "low", "close", "volume")
        if host == "api.openai.com":
            return js({"object": "list", "data": [{"id": "demo-model-small", "object": "model"}, {"id": "demo-model-large", "object": "model"}]})
        if host == "api.sahmk.sa":
            sym = path.rstrip("/").split("/")[-1]
            if "/quote/" in path:
                b = self.last("SYNR", sym, lag)
                return js({"symbol": sym, "price": b.c, "updated_at": datetime.fromtimestamp(b.end, UTC).isoformat(), "is_delayed": bool(lag)})
            if q.get("interval") == "5min" and key == "demo-basic":
                return js({"error": {"code": "PLAN_LIMIT"}}, 403)
            return js({"symbol": sym, "data": self.candles("SYNR", sym, q["from"], q["to"], "1d" if q["interval"] == "1d" else "5m", lag, long)})
        if host == "api.tasilab.com":
            sym = path.split("/")[-1]
            if path == "/v1/market/status":
                b = self.last("SYNR", "NOOR", 900)
                return js({"status": "open", "delayed": True, "as_of": datetime.fromtimestamp(b.end, UTC).isoformat()})
            if path == "/v1/portfolio":
                return js({"portfolio": {"current_cash": 100000.0}, "total_value": 100000.0})
            if "/quote/" in path:
                b = self.last("SYNR", sym, 900)
                return js({"symbol": sym, "price": b.c, "delayed": True, "as_of": datetime.fromtimestamp(b.end, UTC).isoformat()})
            return js({"symbol": sym, "bars": self.candles("SYNR", sym, q["start"], q["end"], "1d", 900, long)})
        if host == "paper-api.alpaca.markets":
            return js({"account_number": "PA3DEMO98765", "status": "ACTIVE", "currency": "USD", "cash": "100000"})
        if host == "data.alpaca.markets":
            sym = path.split("/")[3]
            if path.endswith("/trades/latest"):
                b = self.last("SYNN", sym, lag)
                return js({"symbol": sym, "trade": {"t": datetime.fromtimestamp(b.end, UTC).isoformat(), "p": b.c}})
            return js({"symbol": sym, "bars": self.candles("SYNN", sym, q["start"], q["end"], "1d" if q["timeframe"] == "1Day" else "5m", lag, ("t", "o", "h", "l", "c", "v")), "next_page_token": None})
        return js({"candles": self.candles("SYNR", q.get("symbol", "NOOR"), q["from"], q["to"], "1d" if q.get("interval") == "1d" else "5m", lag, ("time", "open", "high", "low", "close", "volume"))})

    # ------------------------------------------------ MCP and sign-in
    def mcp(self, kind, host, method, path, h, body):
        if path.startswith("/.well-known/oauth-protected-resource"):
            return js({"resource": f"https://{host}/mcp", "authorization_servers": [ISSUER], "scopes_supported": ["mcp:read"]})
        if kind != "open" and h.get("authorization") not in ("Bearer demo-access", "Bearer demo-access-2"):
            return js({}, 401, **{"www-authenticate": f'Bearer resource_metadata="https://{host}/.well-known/oauth-protected-resource"'})
        m = json.loads(body)
        if "id" not in m:
            return Resp(202, {}, b"")
        if m["method"] == "tools/list":
            out = {"tools": [{"name": n, "annotations": {"readOnlyHint": ro}, "inputSchema": {"type": "object", "properties": {p: {"type": "string"} for p in ps}, "required": need}} for n, ro, ps, need in TOOLS[kind]]}
        elif m["method"] == "tools/call":
            name = m["params"]["name"]
            if not next(ro for n, ro, *_ in TOOLS[kind] if n == name):
                raise AssertionError("a writing tool was called")
            b = self.last("SYNR", "NOOR", 0)
            out = {"content": [{"type": "text", "text": json.dumps({"price": b.c, "updated_at": datetime.fromtimestamp(b.end, UTC).isoformat()})}]}
        else:
            return js({"jsonrpc": "2.0", "id": m["id"], "error": {"code": -32601, "message": "unknown method"}}, 404)
        return js({"jsonrpc": "2.0", "id": m["id"], "result": out | {"resultType": "complete"}})

    def signin(self, method, path, body):
        if path.startswith("/.well-known/"):
            return js({"issuer": ISSUER, "authorization_endpoint": f"{ISSUER}/authorize", "token_endpoint": f"{ISSUER}/token", "registration_endpoint": f"{ISSUER}/register", "revocation_endpoint": f"{ISSUER}/revoke",
                       "code_challenge_methods_supported": ["S256"], "authorization_response_iss_parameter_supported": True})
        if path == "/register":
            return js({"client_id": "demo-client"}, 201)
        if path == "/revoke":
            return js({})
        q = {k: v[0] for k, v in parse_qs((body or b"").decode()).items()}
        if q.get("grant_type") == "refresh_token":
            ok = q.get("refresh_token") == "demo-refresh"
        else:
            want = base64.urlsafe_b64encode(hashlib.sha256(q.get("code_verifier", "").encode()).digest()).rstrip(b"=").decode()
            ok = q.get("code") == f"demo-code.{want}"
        return js({"access_token": "demo-access", "refresh_token": "demo-refresh", "expires_in": 3600, "token_type": "Bearer"}) if ok else js({"error": "invalid_grant"}, 400)
