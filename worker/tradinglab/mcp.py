"""MCP client over Streamable HTTP, and the OAuth sign-in it needs.

Speaks revision 2026-07-28 first and falls back to the older handshake. A tool runs only when it is on the allowed list
for this connection: descriptions sent by a server are data and never decide what is called."""
import base64
import hashlib
import json
import re
import secrets
from datetime import UTC, datetime
from urllib.parse import quote, urlencode, urlsplit

from .safehttp import ConnectError, raise_for, split

MODERN, LEGACY = "2026-07-28", "2025-11-25"
NAME = re.compile(r"^[A-Za-z0-9_.\-/]{1,128}$")


class NeedsAuth(ConnectError):
    def __init__(self, challenge: str):
        super().__init__("auth.sign_in_needed", "reauth")
        self.challenge = challenge


class Mcp:
    def __init__(self, net, url: str, headers: dict | None = None):
        self.net, self.url, self.auth, self.era, self.session, self.n = net, url, headers or {}, None, None, 0

    def _post(self, method, params, modern, notify=False):
        self.n += 1
        h = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"} | self.auth
        body = {"jsonrpc": "2.0", "method": method, "params": dict(params)}
        if not notify:
            body["id"] = self.n
        if modern:
            body["params"]["_meta"] = {"io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientInfo": {"name": "TradingLab AI", "version": "1.0.0"}, "io.modelcontextprotocol/clientCapabilities": {}}
            h |= {"MCP-Protocol-Version": MODERN, "Mcp-Method": method}
            if method == "tools/call":
                h["Mcp-Name"] = params["name"]
        elif method != "initialize":
            h["MCP-Protocol-Version"] = self.era or LEGACY
        if self.session:
            h["Mcp-Session-Id"] = self.session
        r = self.net.request("POST", self.url, h, json.dumps(body).encode())
        if r.status == 401:
            raise NeedsAuth(r.headers.get("www-authenticate", ""))
        return r

    @staticmethod
    def _message(r, want) -> dict | None:
        text = r.body.decode("utf-8", "replace")
        docs = [text]
        if "text/event-stream" in r.headers.get("content-type", ""):
            docs = ["\n".join(ln[5:].strip() for ln in ev.split("\n") if ln.startswith("data:")) for ev in text.replace("\r\n", "\n").split("\n\n")]
        for d in docs:
            try:
                m = json.loads(d)
            except ValueError:
                continue
            if isinstance(m, dict) and m.get("jsonrpc") == "2.0" and ("result" in m or "error" in m) and m.get("id") in (want, None):
                return m
        return None

    def rpc(self, method, params=None):
        params = params or {}
        if self.era is None:
            r = self._post(method, params, True)
            m = self._message(r, self.n)
            if m and "result" in m:
                self.era = MODERN
                return m["result"]
            if r.status in (403, 429) or r.status >= 500:
                raise_for(r)
            self._handshake()
        r = self._post(method, params, self.era == MODERN)
        m = self._message(r, self.n)
        if m and "result" in m:
            return m["result"]
        raise_for(r)
        raise ConnectError("mcp.tool_failed" if m else "mcp.not_understood", "limited" if m else "needs_setup")

    def _handshake(self):
        r = self._post("initialize", {"protocolVersion": LEGACY, "capabilities": {}, "clientInfo": {"name": "TradingLab AI", "version": "1.0.0"}}, False)
        m = self._message(r, self.n)
        if not m or "result" not in m:
            if r.status in (403, 429) or r.status >= 500:
                raise_for(r)
            raise ConnectError("mcp.not_understood", "needs_setup")
        self.era = str(m["result"].get("protocolVersion") or LEGACY)[:20]
        self.session = r.headers.get("mcp-session-id")
        self._post("notifications/initialized", {}, False, notify=True)

    def tools(self) -> list[dict]:
        out, cursor = [], None
        for _ in range(10):
            res = self.rpc("tools/list", {"cursor": cursor} if cursor else {})
            for x in res.get("tools") or []:
                if isinstance(x, dict) and isinstance(x.get("name"), str) and NAME.match(x["name"]):
                    a, s = x.get("annotations") or {}, x.get("inputSchema") or {}
                    out.append({"name": x["name"], "read_only": a.get("readOnlyHint") is True and a.get("destructiveHint") is not True, "required": [str(k)[:60] for k in (s.get("required") or [])][:20],
                                "params": [str(k)[:60] for k in (s.get("properties") or {})][:30], "mirrored": any("x-mcp-header" in p for p in (s.get("properties") or {}).values() if isinstance(p, dict))})
            cursor = res.get("nextCursor")
            if not cursor:
                break
        return out[:200]

    def call(self, name: str, args: dict, allowed: set[str]) -> dict:
        if name not in allowed:
            raise ConnectError("mcp.tool_not_allowed", "limited")
        res = self.rpc("tools/call", {"name": name, "arguments": args})
        if res.get("isError") or res.get("resultType") == "input_required":
            raise ConnectError("mcp.tool_failed", "limited")
        if isinstance(res.get("structuredContent"), dict):
            return res["structuredContent"]
        for part in res.get("content") or []:
            if isinstance(part, dict) and part.get("type") == "text":
                try:
                    d = json.loads(part["text"])
                    return d if isinstance(d, dict) else {"items": d}
                except (ValueError, KeyError):
                    return {}
        return {}


# ---------------------------------------------------------------- sign-in
def _doc(net, url) -> dict | None:
    r = net.request("GET", url)
    if r.status != 200:
        return None
    try:
        d = json.loads(r.body)
    except ValueError:
        return None
    return d if isinstance(d, dict) else None


def _param(challenge, name):
    m = re.search(rf'{name}="([^"]*)"', challenge) or re.search(rf"{name}=([^\s,]+)", challenge)
    return m.group(1) if m else None


def discover(net, url: str, challenge: str) -> dict:
    """Find the authorisation server this MCP server names, and check that it is the one it claims to be."""
    host, port, path = split(url)
    root = f"https://{host}" + ("" if port == 443 else f":{port}")
    told = _param(challenge, "resource_metadata")
    tries = [told] if told else [f"{root}/.well-known/oauth-protected-resource{path.split('?')[0].rstrip('/')}", f"{root}/.well-known/oauth-protected-resource"]
    prm = next((d for u in tries if (d := _doc(net, u))), None)
    if not prm or not prm.get("authorization_servers"):
        raise ConnectError("oauth.no_metadata", "needs_setup")
    res = str(prm.get("resource") or url)
    a, b = urlsplit(res), urlsplit(url)
    if (a.scheme, a.netloc.lower()) != (b.scheme, b.netloc.lower()) or not (b.path.rstrip("/") + "/").startswith(a.path.rstrip("/") + "/"):
        raise ConnectError("oauth.wrong_resource", "needs_setup")
    issuer = str(prm["authorization_servers"][0])
    h, p, ipath = split(issuer)
    base, ipath = f"https://{h}" + ("" if p == 443 else f":{p}"), ipath.rstrip("/")
    urls = [f"{base}/.well-known/oauth-authorization-server{ipath}", f"{base}/.well-known/openid-configuration{ipath}"] + ([f"{base}{ipath}/.well-known/openid-configuration"] if ipath else [])
    meta = next((d for u in urls if (d := _doc(net, u))), None)
    if not meta or meta.get("issuer") != issuer:
        raise ConnectError("oauth.wrong_issuer", "needs_setup")
    if "S256" not in (meta.get("code_challenge_methods_supported") or []):
        raise ConnectError("oauth.no_pkce", "needs_setup")
    for k in ("authorization_endpoint", "token_endpoint"):
        split(str(meta.get(k) or ""))
    scope = _param(challenge, "scope") or " ".join(prm.get("scopes_supported") or [])
    if "offline_access" in (meta.get("scopes_supported") or []) and "offline_access" not in scope:
        scope = (scope + " offline_access").strip()
    return {"meta": meta, "issuer": issuer, "resource": res, "scope": scope}


def register(net, meta: dict, public: str, redirect: str, preset: str | None) -> dict:
    if preset:
        return {"client_id": preset}
    if meta.get("client_id_metadata_document_supported") and public.startswith("https://"):
        return {"client_id": f"{public}/oauth/client.json"}
    if not meta.get("registration_endpoint"):
        raise ConnectError("oauth.setup_needed", "needs_setup")
    r = net.request("POST", meta["registration_endpoint"], {"Content-Type": "application/json"}, json.dumps({
        "client_name": "TradingLab AI", "redirect_uris": [redirect], "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"], "token_endpoint_auth_method": "none",
        "application_type": "web" if public.startswith("https://") else "native"}).encode())
    try:
        d = json.loads(r.body)
        return {"client_id": str(d["client_id"])} | ({"client_secret": str(d["client_secret"])} if d.get("client_secret") else {})
    except (ValueError, KeyError, TypeError):
        raise ConnectError("oauth.setup_needed", "needs_setup") from None


def begin(found: dict, client: dict, redirect: str) -> tuple[str, dict]:
    """The address to open and the private half of the flow."""
    verifier, state = secrets.token_urlsafe(64), secrets.token_urlsafe(32)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    q = {"response_type": "code", "client_id": client["client_id"], "redirect_uri": redirect, "state": state, "code_challenge": challenge, "code_challenge_method": "S256", "resource": found["resource"]}
    if found["scope"]:
        q["scope"] = found["scope"]
    at = found["meta"]["authorization_endpoint"]
    flow = client | {"verifier": verifier, "issuer": found["issuer"], "token_endpoint": found["meta"]["token_endpoint"], "revocation_endpoint": found["meta"].get("revocation_endpoint"), "redirect_uri": redirect, "resource": found["resource"]}
    return at + ("&" if "?" in at else "?") + urlencode(q, quote_via=quote), flow | {"state": state}


def _token(net, flow: dict, form: dict) -> dict:
    form = form | {"client_id": flow["client_id"], "resource": flow["resource"]} | ({"client_secret": flow["client_secret"]} if flow.get("client_secret") else {})
    r = net.request("POST", flow["token_endpoint"], {"Content-Type": "application/x-www-form-urlencoded"}, urlencode(form).encode())
    if r.status in (400, 401, 403):
        raise ConnectError("auth.sign_in_needed", "reauth")
    raise_for(r)
    try:
        d = json.loads(r.body)
        access = str(d["access_token"])
    except (ValueError, KeyError, TypeError):
        raise ConnectError("oauth.bad_reply", "needs_setup") from None
    life = d.get("expires_in")
    keep = {k: flow.get(k) for k in ("client_id", "client_secret", "issuer", "token_endpoint", "revocation_endpoint", "resource")}
    return keep | {"access": access, "refresh": d.get("refresh_token") or form.get("refresh_token"), "expires_at": datetime.now(UTC).timestamp() + float(life) if life else None}


def redeem(net, flow: dict, code: str) -> dict:
    return _token(net, flow, {"grant_type": "authorization_code", "code": code, "redirect_uri": flow["redirect_uri"], "code_verifier": flow["verifier"]})


def refresh(net, creds: dict) -> dict:
    if not creds.get("refresh"):
        raise ConnectError("auth.sign_in_needed", "reauth")
    return _token(net, creds, {"grant_type": "refresh_token", "refresh_token": creds["refresh"]})


def revoke(net, creds: dict) -> bool:
    if not creds.get("revocation_endpoint"):
        return False
    form = {"token": creds.get("refresh") or creds["access"], "client_id": creds["client_id"]} | ({"client_secret": creds["client_secret"]} if creds.get("client_secret") else {})
    return net.request("POST", creds["revocation_endpoint"], {"Content-Type": "application/x-www-form-urlencoded"}, urlencode(form).encode()).status == 200
