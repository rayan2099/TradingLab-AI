"""Quick Connect: test a connection without changing the account behind it, keep its key sealed, and serve candles from it.

Everything that leaves the server passes through a Link, which refuses to send a key to a host the provider's template
(or, for a custom provider, the address saved with that key) does not name."""
import json
import os
from datetime import UTC, date, datetime, timedelta
from urllib.parse import quote, urlencode, urlsplit
from zoneinfo import ZoneInfo

from . import mcp, vault
from .db import J, exchange, insert, one, own, rows
from .engine.bars import Bar
from .engine.calendar import Exchange
from .providers import PROVIDERS, make
from .safehttp import ConnectError, Net, raise_for, split
from .sim import Sim

NET = Net()
TRANSIENT = {"net.failed", "net.timeout", "net.provider_error", "net.unknown_host", "quota.used_up"}
# Reading tools a template may use. Anything a server adds later stays blocked until it is reviewed here.
MCP_TOOLS = {
    "sahmk": {"get_quote", "get_quotes", "companies_list", "get_market_summary", "get_market_movers", "get_sectors", "get_company", "get_financials", "get_ratios", "compare_symbols", "get_dividends", "get_depth", "get_trades", "get_events", "get_historical"},
    "tradingview": {"list_watchlists", "get_watchlist", "get_ohlcv", "search_symbols", "get_symbol_data", "get_symbol_data_batch", "get_technicals_rating", "get_news", "get_economic_calendar"}}
MCP_CHECK = {"sahmk": ("get_quote", {"identifier": "2222"}), "tradingview": ("list_watchlists", {})}
# market, test symbol: the real one, then the synthetic one used in the sandbox
MARKET = {"sahmk": (("XSAU", "2222"), ("SYNR", "NOOR")), "tasilab": (("XSAU", "2222"), ("SYNR", "NOOR")), "alpaca_paper": (("XNYS", "KO"), ("SYNN", "NOOR"))}


def public_url() -> str:
    return os.environ.get("PUBLIC_URL", "http://localhost:3000").rstrip("/")


def net_for(c, conn):
    if conn["space"] == "sandbox":
        return Sim({x: exchange(c, x) for x in ("SYNR", "SYNN")}, down=conn["fault"])
    return NET


class Link:
    """One connection's way out: the right network, its own key, and only its own hosts."""
    def __init__(self, c, conn, creds: dict | None, net=None):
        self.c, self.conn, self.creds, self.net = c, conn, creds or {}, net or net_for(c, conn)
        self.provider = one(c, "select * from providers where key = %s", conn["provider_key"])
        ch = self.provider["channels"].get(conn["channel"], {})
        self.base = (conn["endpoint"] or ch.get("base") or ch.get("url") or "").rstrip("/")
        self.data = ch.get("data")
        self.hosts = {split(u)[0] for u in (self.base, self.data) if u}

    def headers(self, url) -> dict:
        if split(url)[0] not in self.hosts:
            raise ConnectError("address.other_host", "needs_setup")
        k, kind = self.creds, self.conn["provider_key"]
        if not k:
            return {}
        if kind == "alpaca_paper":
            return {"APCA-API-KEY-ID": k["key_id"], "APCA-API-SECRET-KEY": k["secret"]}
        if kind in ("sahmk", "tasilab") and self.conn["channel"] == "api":
            return {"X-API-Key": k["api_key"]}
        if self.conn["auth_kind"] == "oauth":
            return {"Authorization": "Bearer " + k["access"]}
        if self.conn["auth_kind"] == "key":
            return {self.conn["auth_header"] or "X-API-Key": k["api_key"]}
        return {"Authorization": "Bearer " + k["api_key"]}

    def get(self, path, base=None, **q) -> dict:
        url = (base or self.base) + path + ("?" + urlencode(q) if q else "")
        r = self.net.request("GET", url, self.headers(url))
        raise_for(r)
        try:
            d = json.loads(r.body)
        except ValueError:
            raise ConnectError("api.not_understood", "needs_setup") from None
        return d if isinstance(d, dict) else {"items": d}

    def mcp(self) -> mcp.Mcp:
        return mcp.Mcp(self.net, self.base, self.headers(self.base))


def open_link(c, conn, purpose="live") -> Link:
    """Read the key at the moment of use, so suspending, disconnecting or rotating takes effect on the next request."""
    now = one(c, "select * from connections where id = %s", conn["id"])
    if not now or now["status"] in ("suspended", "disconnected"):
        raise ConnectError("conn.stopped", "unreachable")
    if now["auth_kind"] == "none":
        return Link(c, now, None)
    try:
        k = vault.get(c, now, purpose)
        if not k:
            raise ConnectError("auth.no_key", "reauth")
        if k.get("access") and k.get("expires_at") and k["expires_at"] < datetime.now(UTC).timestamp() + 60:
            k = mcp.refresh(net_for(c, now), k)
            vault.put(c, now, purpose, k)
    except vault.VaultError as e:
        raise ConnectError(str(e), "reauth" if str(e) == "vault.cannot_open" else "needs_setup") from None
    return Link(c, now, k)


# ---------------------------------------------------------------- candles
def _when(v, tz) -> datetime | None:
    try:
        if isinstance(v, (int, float)):
            return datetime.fromtimestamp(v / 1000 if v > 1e11 else v, UTC)
        s = str(v).strip()
        d = datetime.fromisoformat(s)
        return d if d.tzinfo else d.replace(tzinfo=ZoneInfo(tz))   # a time without an offset is read as the market's own time
    except (ValueError, OverflowError, OSError):
        return None


def dig(d, path):
    for k in filter(None, str(path or "").split(".")):
        d = d.get(k) if isinstance(d, dict) else None
    return d


class ApiFeed:
    """Candles from an HTTP provider, with the same interface as every other connector."""
    synthetic = False

    def __init__(self, c, conn, link: Link | None = None, day_of=None):
        self.c, self.conn, self.cache = c, conn, {}
        self.link = link or open_link(c, conn)
        self.caps = conn["capabilities"] or {}
        self.lag = delay_of(conn)

    def capabilities(self):
        return self.caps

    def fetch(self, symbol: str, a: date, b: date, tf: str, tz: str) -> list[tuple]:
        """Raw rows as (time, open, high, low, close, volume)."""
        k, get, sym = self.conn["provider_key"], self.link.get, quote(symbol, safe="")
        keys, src = ("date", "open", "high", "low", "close", "volume"), None
        if k == "sahmk":
            src = get(f"/historical/{sym}/", **{"from": a, "to": b, "interval": {"5m": "5min", "1d": "1d"}[tf], "limit": 2000}).get("data")
        elif k == "tasilab":
            if tf != "1d":
                raise ConnectError("api.no_5m", "limited")
            src = get(f"/v1/historical/{sym}", start=a, end=b).get("bars")
        elif k == "alpaca_paper":
            keys = ("t", "o", "h", "l", "c", "v")
            src = get(f"/v2/stocks/{sym}/bars", self.link.data, timeframe={"5m": "5Min", "1d": "1Day"}[tf], start=a, end=b, feed="iex", adjustment="split", limit=10000).get("bars")
        else:
            m = self.conn["api_map"]
            fill = {"symbol": sym, "from": a.isoformat(), "to": b.isoformat(), "interval": tf}
            path = "/" + str(m.get("path", "")).lstrip("/")
            for name, v in fill.items():
                path = path.replace("{" + name + "}", v)
            keys = tuple(m.get(x) or d for x, d in zip("tohlcv", ("time", "open", "high", "low", "close", "volume"), strict=True))
            d = get(path)
            src = dig(d, m["rows"]) if m.get("rows") else d.get("items")
        out = []
        for r in src if isinstance(src, list) else []:
            at = _when(r.get(keys[0]), tz) if isinstance(r, dict) else None
            try:
                o, h, lo, cl = (float(r[x]) for x in keys[1:5])
            except (KeyError, TypeError, ValueError):
                continue
            if at and lo > 0 and h >= max(o, cl, lo) and lo <= min(o, cl):
                v = r.get(keys[5])
                out.append((at, o, h, lo, cl, float(v) if isinstance(v, (int, float)) else None))
        if isinstance(src, list) and src and not out:
            raise ConnectError("api.fields_missing", "needs_setup")
        if not isinstance(src, list):
            raise ConnectError("api.not_understood", "needs_setup")
        return out

    def bars(self, ex: Exchange, symbol: str, day: date, tf: str, now: int):
        symbol = symbol.split("@")[0]
        if ex.id not in self.caps.get("markets", []) or tf not in self.caps.get("timeframes", []):
            return []
        got = self.cache.get((symbol, tf))
        if not got or day < got[0]:
            until = max(day, ex.local_date(datetime.fromtimestamp(now, UTC)))
            got = self.cache[(symbol, tf)] = (day, self.fetch(symbol, day, until, tf, ex.tz))
        s = ex.session(day)
        if not s:
            return []
        grid, out = dict(ex.grid(day, 300)), []
        for at, o, h, lo, cl, v in got[1]:
            if tf == "1d":
                a, b = int(s[0].timestamp()), int(s[1].timestamp())
                # a daily bar is stamped with its date, sometimes as midnight in another zone
                if day not in (at.date(), ex.local_date(at)):
                    continue
            else:
                a = int(at.timestamp())
                b = grid.get(a)
                if b is None:
                    continue
            if b + self.lag <= now:
                out.append((Bar(a, b, o, h, lo, cl, v), b + self.lag))
        return out


# ---------------------------------------------------------------- checks: reading only
def _mask(v):
    return "••••" + str(v)[-4:] if v and len(str(v)) >= 8 else "••••"


def _caps(**k):
    return {"historical": False, "live": False, "delayed": False, "alerts": False, "account_read": False, "paper": False, "markets": [], "timeframes": []} | k


def _candle_caps(c, conn, link, market, symbol, now, delayed=False) -> tuple[dict, datetime | None]:
    """Ask for recent daily and 5-minute candles, and list only what really came back."""
    ex, caps = exchange(c, market), _caps(markets=[market], delayed=delayed)
    feed = ApiFeed(c, conn, link)
    end = ex.local_date(now)
    newest, first = None, None
    for tf, back in (("1d", 14), ("5m", 6)):
        try:
            got = feed.fetch(symbol, end - timedelta(days=back), end, tf, ex.tz)
        except ConnectError as e:
            if e.code in ("auth.bad_key", "quota.used_up") or e.readiness == "unreachable":
                raise
            first = first or e
            continue
        if tf == "5m" and not any(int(at.timestamp()) in dict(ex.grid(ex.local_date(at), 300)) for at, *_ in got):
            continue   # intervals that do not match the market's 5-minute grid cannot be used
        if got:
            caps["timeframes"].append(tf)
            newest = max(got[-1][0] + timedelta(minutes=5), newest) if tf == "5m" and newest else got[-1][0]
    caps["historical"] = bool(caps["timeframes"])
    if not caps["timeframes"] and first:
        raise first
    return caps, newest


def _feed_state(caps):
    if not caps["timeframes"]:
        return "limited", "feed.no_candles"
    return ("ready", None) if "5m" in caps["timeframes"] else ("limited", "feed.no_5m")


def check(c, link: Link, now: datetime) -> dict:
    """Returns what the provider proved it can do. Raises ConnectError with a reason otherwise."""
    conn, k = link.conn, link.conn["provider_key"]
    demo = conn["space"] == "sandbox"
    out = {"readiness": "ready", "reason": None, "capabilities": _caps(), "account_mask": _mask(link.creds.get("api_key") or link.creds.get("key_id")) if link.creds and conn["auth_kind"] != "oauth" else None}
    if k == "internal_paper":
        return out | _internal(c, conn)
    if conn["channel"] == "mcp":
        return out | _mcp_check(link)
    if k == "openai":
        ids = sorted({str(x.get("id")) for x in link.get("/models").get("data") or [] if isinstance(x, dict) and x.get("id")})
        if not ids:
            raise ConnectError("api.no_data", "limited")
        m = conn["model"] or {}
        why = "model.choose" if m.get("name") not in ids else "model.no_price" if not m.get("usd_in") or not m.get("usd_out") else "model.no_budget" if not one(c, "select 1 from budgets where owner_id = %s and space = %s and limit_usd > 0", conn["owner_id"], conn["space"]) else None
        return out | {"models": ids[:200], "readiness": "identity" if why else "ready", "reason": why}
    if k == "custom":
        market, sym = conn["config"]["market"], conn["config"]["symbol"]
        caps, at = _candle_caps(c, conn, link, market, sym, now)
        st = _feed_state(caps)
        return out | {"capabilities": caps, "quote_at": at, "readiness": st[0], "reason": st[1]}
    market, sym = MARKET[k][demo]
    ex, delayed = exchange(c, market), False
    if k == "alpaca_paper":
        if str(link.creds["key_id"]).upper().startswith("AK"):
            raise ConnectError("paper.live_key", "needs_setup")
        a = link.get("/v2/account")
        if not a.get("account_number"):
            raise ConnectError("api.not_understood", "needs_setup")
        out["account_mask"] = _mask(a["account_number"])
        t = link.get(f"/v2/stocks/{sym}/trades/latest", link.data, feed="iex").get("trade") or {}
        price, at = t.get("p"), _when(t.get("t"), ex.tz)
    elif k == "tasilab":
        link.get("/v1/market/status")
        q = link.get(f"/v1/market/quote/{sym}")
        price, at, delayed = q.get("price"), _when(q.get("as_of"), ex.tz), bool(q.get("delayed") or q.get("is_delayed"))
        link.get("/v1/portfolio")
    else:
        q = link.get(f"/quote/{sym}/")
        price, at, delayed = q.get("price"), _when(q.get("updated_at"), ex.tz), bool(q.get("is_delayed"))
    if not price:
        raise ConnectError("api.no_data", "limited")
    try:
        caps, _ = _candle_caps(c, conn, link, market, sym, now, delayed)
    except ConnectError as e:
        if e.readiness != "limited" or e.code == "quota.used_up":
            raise
        caps = _caps(markets=[market], delayed=delayed)
    caps |= {"live": True, "account_read": k in ("alpaca_paper", "tasilab")}
    st = _feed_state(caps) if at else ("limited", "feed.no_time")
    s = ex.session(ex.local_date(now))
    is_open = bool(s) and s[0] <= now <= s[1]
    return out | {"capabilities": caps, "quote_at": at, "delay_seconds": max(0, int((now - at).total_seconds())) if at and is_open else 900 if delayed else None, "readiness": st[0], "reason": st[1]}


def _internal(c, conn):
    o = (conn["owner_id"], conn["space"])
    accs = rows(c, "select a.*, (select sum(amount) from ledger l where l.account_id = a.id) cash from accounts a where owner_id = %s and space = %s and purpose = 'main'", *o)
    why = None
    if not accs:
        why = "paper.no_account"
    elif any(a["cash"] is None or a["cash"] < 0 for a in accs):
        why = "paper.no_cash"
    elif any(not one(c, "select 1 from risk_policies where owner_id = %s and space = %s and exchange_id = %s", *o, a["exchange_id"]) for a in accs):
        why = "paper.no_policy"
    elif not any(one(c, "select 1 from routes where owner_id = %s and space = %s and exchange_id = %s", *o, a["exchange_id"]) for a in accs):
        why = "paper.no_feed"
    return {"readiness": "limited" if why else "ready", "reason": why, "capabilities": _caps(paper=True, account_read=True, markets=[a["exchange_id"] for a in accs])}


def _mcp_check(link: Link):
    conn, cl = link.conn, link.mcp()
    tools = cl.tools()
    if not tools:
        raise ConnectError("mcp.no_tools", "needs_setup")
    listed = MCP_TOOLS.get(conn["provider_key"])
    probe = MCP_CHECK.get(conn["provider_key"])
    mine = conn["check_tool"] or {}
    if listed is None:
        listed = {mine["name"]} if mine.get("name") else set()
    allowed = {x["name"] for x in tools if x["read_only"] and x["name"] in listed and not x["mirrored"]}
    out = {"tools": [x | {"allowed": x["name"] in allowed} for x in tools], "capabilities": _caps(tools=len(allowed)), "account_mask": "OAuth" if conn["auth_kind"] == "oauth" else None}
    if not probe and mine.get("name"):
        probe = (mine["name"], mine.get("args") or {})
    if not probe:
        return out | {"readiness": "needs_setup", "reason": "mcp.choose_tool"}
    if probe[0] not in allowed:
        return out | {"readiness": "identity", "reason": "mcp.no_safe_tool"}
    if set(next(x for x in tools if x["name"] == probe[0])["required"]) - set(probe[1]):
        return out | {"readiness": "identity" if conn["provider_key"] != "custom" else "needs_setup", "reason": "mcp.arguments"}
    d = cl.call(probe[0], probe[1], allowed)
    at = _when(d.get("updated_at") or d.get("as_of") or d.get("time"), "UTC")
    return out | {"readiness": "ready", "quote_at": at}


# ---------------------------------------------------------------- saving the outcome
def alias(c, conn, markets):
    for ins in rows(c, "select * from instruments where owner_id = %s and space = %s and exchange_id = any(%s)", conn["owner_id"], conn["space"], markets):
        insert(c, "instrument_aliases", "on conflict (connection_id, provider_symbol) do nothing", **own(conn), instrument_id=ins["id"], connection_id=conn["id"], provider_symbol=ins["symbol"] if len(markets) == 1 else f"{ins['symbol']}@{ins['exchange_id']}")


def apply(c, conn, r: dict, now):
    caps = r["capabilities"] | {"readiness": r["readiness"]}
    c.execute("""update connections set status = %s, readiness = %s, last_error = %s, last_checked_at = %s, last_ok_at = case when %s then %s else last_ok_at end, requests = requests + 1, capabilities = %s,
                 account_mask = %s, quote_at = coalesce(%s, quote_at), delay_seconds = %s, tools = %s, models = %s where id = %s""",
              ("error" if r["readiness"] == "needs_setup" else "connected", r["readiness"], r["reason"], now, r["readiness"] != "needs_setup", now, J(caps), r["account_mask"], r.get("quote_at"), r.get("delay_seconds"),
               J(r.get("tools", [])), J(r.get("models", [])), conn["id"]))
    if conn["kind"] == "market_data":
        alias(c, conn, caps["markets"])


def fail(c, conn, e: ConnectError, now):
    c.execute("update connections set status = 'error', readiness = %s, last_error = %s, last_checked_at = %s, requests = requests + 1 where id = %s", (e.readiness, e.code, now, conn["id"]))


def note(c, conn, result, reason=None, now=None):
    c.execute("update connections set last_change = %s where id = %s", (J({"result": result, "reason": reason, "at": (now or datetime.now(UTC)).isoformat()}), conn["id"]))
    insert(c, "audit_log", **own(conn), actor="agent", action="connection.result", target=str(conn["id"]), detail={"result": result, "reason": reason})


def run_check(c, conn, now) -> dict:
    """Test the new key if one is waiting, otherwise the saved one. A working key is replaced only by one that passed."""
    if conn["status"] in ("disconnected", "suspended"):
        return {"status": conn["status"]}
    new = bool(one(c, "select 1 from connection_secrets where connection_id = %s and purpose = 'candidate'", conn["id"]))
    old = bool(one(c, "select 1 from connection_secrets where connection_id = %s and purpose = 'live'", conn["id"]))
    try:
        link = open_link(c, conn, "candidate" if new else "live")
        r = check(c, link, now)
    except ConnectError as e:
        if new and old:
            vault.drop(c, conn, "candidate")
            note(c, conn, "kept_old", e.code, now)
            return {"status": "kept_old", "reason": e.code}
        if new and e.code not in TRANSIENT:
            vault.drop(c, conn, "candidate")
        fail(c, conn, e, now)
        note(c, conn, "failed", e.code, now)
        return {"status": "error", "reason": e.code}
    if new:
        vault.put(c, conn, "live", link.creds)
        vault.drop(c, conn, "candidate")
    apply(c, conn, r, now)
    note(c, conn, "replaced" if new and old else "saved" if new else "checked", r["reason"], now)
    return {"status": r["readiness"], "reason": r["reason"]}


# ---------------------------------------------------------------- sign-in with the provider
def sign_in(c, conn, now) -> dict:
    link = Link(c, conn, None)
    redirect = public_url() + "/api/connect/callback"
    try:
        try:
            mcp.Mcp(link.net, link.base).tools()
        except mcp.NeedsAuth as e:
            found = mcp.discover(link.net, link.base, e.challenge)
        else:
            c.execute("update connections set auth_kind = 'none' where id = %s", (conn["id"],))
            return run_check(c, one(c, "select * from connections where id = %s", conn["id"]), now)
        who = mcp.register(link.net, found["meta"], public_url(), redirect, os.environ.get(f"OAUTH_CLIENT_ID_{conn['provider_key'].upper()}"))
        url, flow = mcp.begin(found, who, redirect)
        if conn["space"] == "sandbox":
            url = f"{public_url()}/demo-authorize?{urlsplit(url).query}"
        vault.put(c, conn, "flow", flow)
    except (ConnectError, vault.VaultError) as x:
        e = x if isinstance(x, ConnectError) else ConnectError(str(x), "needs_setup")
        fail(c, conn, e, now)
        note(c, conn, "failed", e.code, now)
        return {"status": "error", "reason": e.code}
    c.execute("update oauth_flows set used_at = %s, authorize_url = null where connection_id = %s and used_at is null", (now, conn["id"]))
    c.execute("insert into oauth_flows (owner_id, space, connection_id, state, issuer, iss_required, authorize_url, expires_at) values (%s,%s,%s,%s,%s,%s,%s,%s)",
              (conn["owner_id"], conn["space"], conn["id"], flow["state"], found["issuer"], bool(found["meta"].get("authorization_response_iss_parameter_supported")), url, now + timedelta(minutes=10)))
    return {"status": "waiting"}


def finish_sign_in(c, conn, now) -> dict:
    try:
        flow, code = vault.get(c, conn, "flow"), vault.get(c, conn, "code")
        vault.drop(c, conn, "flow", "code")
        if not flow or not code or code["state"] != flow["state"]:
            raise ConnectError("auth.sign_in_needed", "reauth")
        if code.get("iss") and code["iss"] != flow["issuer"]:
            raise ConnectError("oauth.wrong_issuer", "reauth")
        vault.put(c, conn, "candidate", mcp.redeem(net_for(c, conn), flow, code["code"]))
    except (ConnectError, vault.VaultError) as x:
        e = x if isinstance(x, ConnectError) else ConnectError(str(x), "needs_setup")
        if one(c, "select 1 from connection_secrets where connection_id = %s and purpose = 'live'", conn["id"]):
            note(c, conn, "kept_old", e.code, now)
        else:
            fail(c, conn, e, now)
            note(c, conn, "failed", e.code, now)
        return {"status": "error", "reason": e.code}
    return run_check(c, conn, now)


def forget(c, conn, now) -> dict:
    """After disconnecting: ask the provider to cancel the permission, then erase every sealed value either way."""
    told = False
    try:
        k = vault.get(c, conn, "live")
        if k and k.get("access"):
            told = mcp.revoke(net_for(c, conn), k)
    except (ConnectError, vault.VaultError):
        pass
    vault.drop(c, conn, "live", "candidate", "flow", "code")
    note(c, conn, "revoked" if told else "erased", None, now)
    return {"status": "disconnected", "revoked": told}


def delay_of(conn) -> int:
    """Seconds between the end of a bar and the moment this provider releases it."""
    return 900 if conn.get("provider_key") not in PROVIDERS and (conn["capabilities"] or {}).get("delayed") else 0


def feed(c, conn):
    """The connector a session reads from."""
    return make(conn) if conn["provider_key"] in PROVIDERS else ApiFeed(c, conn)
