"""The only way out to a provider.

HTTPS only. The name is resolved once, every address must be public, and the connection goes to that same address, so
a name cannot change to an internal one between the check and the request. Redirects are never followed with a key."""
import http.client
import ipaddress
import socket
import ssl
import time
from typing import NamedTuple
from urllib.parse import urlsplit

from .providers import ProviderDown

MAX_BYTES = 2_000_000
TIMEOUT = 10
PORTS = {443, 8443}


class ConnectError(ProviderDown):
    """A reason the owner can act on. `readiness` is the state shown on the card."""
    def __init__(self, code: str, readiness: str = "unreachable"):
        super().__init__(code)
        self.readiness = readiness


class Resp(NamedTuple):
    status: int
    headers: dict
    body: bytes


def public_ip(ip: str) -> bool:
    a = ipaddress.ip_address(ip.split("%")[0])
    if a.version == 6:
        inner = a.ipv4_mapped or a.sixtofour or (a.teredo and a.teredo[1])
        if inner:
            return public_ip(str(inner))
        if a in ipaddress.ip_network("64:ff9b::/96"):
            return public_ip(str(ipaddress.ip_address(int(a) & 0xFFFFFFFF)))
    return a.is_global and not a.is_multicast


def split(url: str):
    """Validate an address the owner typed or a provider announced. Returns (host, port, path)."""
    if any(ord(x) <= 32 or ord(x) == 127 or x == "\\" for x in url):
        raise ConnectError("address.invalid", "needs_setup")
    try:
        u = urlsplit(url)
        port = u.port or 443
    except ValueError:
        raise ConnectError("address.invalid", "needs_setup") from None
    if u.scheme != "https" or not u.hostname or u.username or u.password or u.fragment:
        raise ConnectError("address.https_only", "needs_setup")
    if port not in PORTS:
        raise ConnectError("address.blocked", "needs_setup")
    return u.hostname.lower().rstrip("."), port, (u.path or "/") + (f"?{u.query}" if u.query else "")


class _Pinned(http.client.HTTPSConnection):
    def __init__(self, host, port, ip, timeout, context):
        super().__init__(host, port, timeout=timeout, context=context)
        self._ip, self._ctx = ip, context

    def connect(self):
        raw = socket.create_connection((self._ip, self.port), self.timeout)
        self.sock = self._ctx.wrap_socket(raw, server_hostname=self.host)


class Net:
    """Real network. `allow` exists for tests that run a local TLS server."""
    def __init__(self, resolver=socket.getaddrinfo, allow=public_ip, context=None):
        self.resolver, self.allow, self.context = resolver, allow, context or ssl.create_default_context()

    def request(self, method: str, url: str, headers: dict | None = None, body: bytes | None = None, timeout: float = TIMEOUT) -> Resp:
        host, port, path = split(url)
        end = time.monotonic() + max(timeout, TIMEOUT) * 2
        try:
            ips = {x[4][0] for x in self.resolver(host, port, type=socket.SOCK_STREAM)}
        except (OSError, UnicodeError):
            raise ConnectError("net.unknown_host") from None
        if not ips or not all(self.allow(ip) for ip in ips):
            raise ConnectError("address.blocked", "needs_setup")
        h = _Pinned(host, port, sorted(ips, key=lambda x: ":" in x)[0], timeout, self.context)
        try:
            h.request(method, path, body, {"User-Agent": "TradingLab-Connector/1.0", "Accept": "application/json", "Accept-Encoding": "identity"} | (headers or {}))
            r = h.getresponse()
            data = b""
            while chunk := r.read1(65536):
                data += chunk
                if len(data) > MAX_BYTES:
                    raise ConnectError("net.too_large", "needs_setup")
                if time.monotonic() > end:
                    raise ConnectError("net.timeout")
                if _event_done(r, data):
                    break
            return Resp(r.status, {k.lower(): v for k, v in r.getheaders()}, data)
        except TimeoutError:
            raise ConnectError("net.timeout") from None
        except ssl.SSLError:
            raise ConnectError("net.tls") from None
        except (OSError, http.client.HTTPException):
            raise ConnectError("net.failed") from None
        finally:
            h.close()


def _event_done(r, data: bytes) -> bool:
    """An event stream may stay open after the answer; stop once the JSON-RPC reply is complete."""
    if "text/event-stream" not in (r.getheader("content-type") or ""):
        return False
    t = data.replace(b"\r\n", b"\n")
    return any((b'"result"' in e or b'"error"' in e) for e in t.split(b"\n\n")[:-1])


def raise_for(r: Resp):
    """Turn a provider's status into one reason. The reply body is never shown or stored."""
    if 200 <= r.status < 300:
        return
    if r.status in (301, 302, 303, 307, 308):
        raise ConnectError("net.redirected", "needs_setup")
    if r.status == 401:
        raise ConnectError("auth.bad_key", "reauth")
    if r.status in (402, 403):
        raise ConnectError("auth.not_allowed", "limited")
    if r.status == 429:
        raise ConnectError("quota.used_up", "limited")
    if r.status in (404, 405, 406, 415):
        raise ConnectError("api.not_understood", "needs_setup")
    raise ConnectError("net.provider_error" if r.status >= 500 else "api.not_understood", "unreachable" if r.status >= 500 else "needs_setup")
