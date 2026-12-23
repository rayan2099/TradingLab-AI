"""The study tools over HTTP and MCP, on this machine only. Run: python -m tradinglab.knowledge_server

An agent shows the key that the owner made for it. The key says which tested agent version is asking; nothing in a
request can change that. Errors carry a code and no detail, and requests are not logged."""
import json
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import psycopg

from . import study
from .db import connect

PROTOCOLS = ("2025-11-25", "2025-06-18", "2025-03-26")
LIMIT = 64 * 1024
LOCAL = re.compile(r"^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$")
STATUS = {"knowledge.key": 401, "knowledge.denied": 403, "knowledge.exam_running": 403, "knowledge.session": 404, "knowledge.budget": 429, "knowledge.arguments": 400, "knowledge.unconfirmed": 400}


class Handler(BaseHTTPRequestHandler):
    protocol_version, server_version, sys_version = "HTTP/1.1", "TradingLab", ""
    timeout = 30

    def log_message(self, *a):
        pass

    def reply(self, status, body=None, **headers):
        data = b"" if body is None else json.dumps(body, ensure_ascii=False, default=str).encode()
        self.send_response(status)
        for k, v in ({"Content-Type": "application/json", "Content-Length": str(len(data)), "Cache-Control": "no-store"} | headers).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def handle_any(self):
        try:
            size = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            size = -1
        if not 0 <= size <= LIMIT or self.headers.get("Transfer-Encoding"):
            self.close_connection = True
            return self.reply(413, {"error": "knowledge.arguments"})
        raw = self.rfile.read(size)
        origin = self.headers.get("Origin")
        if not LOCAL.match(self.headers.get("Host", "")) or origin and not LOCAL.match(origin.partition("://")[2]):
            return self.reply(403, {"error": "knowledge.denied"})   # a web page must not reach this through the owner's browser
        try:
            kind, _, key = self.headers.get("Authorization", "").partition(" ")
            with connect() as c:
                if kind.lower() != "bearer" or not key.strip():
                    raise study.Denied("knowledge.key")
                k = study.by_key(c, key.strip())
                if self.path == "/mcp":
                    return self.mcp(c, k, raw)
                return self.api(c, k, raw)
        except study.Denied as e:
            self.reply(STATUS.get(e.code, 400), {"error": e.code}, **({"WWW-Authenticate": "Bearer"} if e.code == "knowledge.key" else {}))
        except (psycopg.Error, OSError) as e:
            print(f"request failed ({type(e).__name__})", file=sys.stderr, flush=True)   # the message could quote a lesson
            self.reply(503, {"error": "knowledge.unavailable"})

    do_GET = do_POST = do_DELETE = handle_any

    @staticmethod
    def parse(raw):
        try:
            return json.loads(raw)
        except (ValueError, RecursionError):
            raise study.Denied("knowledge.arguments") from None

    # -------------------------------------------------------------- plain HTTP
    def api(self, c, k, raw):
        where = self.command, self.path
        if where == ("POST", "/v1/sessions"):
            s = study.open_session(c, k["agent_version_id"], "api", key_id=k["id"])
            return self.reply(201, {"session_id": str(s["id"]), "expires_at": s["expires_at"].isoformat(), "note": study.RULE, "tools": study.tools()})
        s = study.session_for(c, self.headers.get("Study-Session", ""), k["id"]) if self.path.startswith("/v1/") else None
        if where == ("DELETE", "/v1/sessions"):
            study.end(c, s)
            return self.reply(204)
        if self.command == "POST" and self.path.startswith("/v1/tools/"):
            return self.reply(200, study.call(c, s, self.path[10:], self.parse(raw)))
        self.reply(404, {"error": "knowledge.arguments"})

    # -------------------------------------------------------------- MCP, streamable HTTP with JSON answers
    def mcp(self, c, k, raw):
        sid = self.headers.get("Mcp-Session-Id", "")
        if self.command == "DELETE":
            study.end(c, study.session_for(c, sid, k["id"]))
            return self.reply(204)
        if self.command != "POST":
            return self.reply(405, {"error": "knowledge.arguments"}, Allow="POST, DELETE")
        m = self.parse(raw)
        if not isinstance(m, dict) or m.get("jsonrpc") != "2.0" or not isinstance(m.get("method"), str):
            return self.reply(400, {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "invalid request"}})
        rid, method, p = m.get("id"), m["method"], m.get("params") if isinstance(m.get("params"), dict) else {}

        def fail(code, text, status=200):
            self.reply(status, {"jsonrpc": "2.0", "id": rid, "error": {"code": code, "message": text}})

        def ok(result, **h):
            self.reply(200, {"jsonrpc": "2.0", "id": rid, "result": result}, **h)
        if method == "initialize":
            s = study.open_session(c, k["agent_version_id"], "mcp", key_id=k["id"])
            asked = p.get("protocolVersion")
            return ok({"protocolVersion": asked if asked in PROTOCOLS else PROTOCOLS[0], "capabilities": {"tools": {}}, "serverInfo": {"name": "TradingLab lessons", "version": "1.0.0"}, "instructions": study.RULE}, **{"Mcp-Session-Id": str(s["id"])})
        if not sid:
            return fail(-32600, "session required", 400)
        s = study.session_for(c, sid, k["id"])
        if rid is None:
            return self.reply(202)
        if method == "ping":
            return ok({})
        if method == "tools/list":
            return ok({"tools": [{"name": x["name"], "description": x["description"], "inputSchema": x["parameters"], "annotations": {"readOnlyHint": x["name"] in study.READ, "destructiveHint": False, "openWorldHint": False}} for x in study.tools()]})
        if method != "tools/call":
            return fail(-32601, "method not found")
        try:
            out = study.call(c, s, p.get("name") if isinstance(p.get("name"), str) else "", p.get("arguments", {}))
        except study.Denied as e:
            return ok({"content": [{"type": "text", "text": json.dumps({"error": e.code})}], "isError": True})
        ok({"content": [{"type": "text", "text": json.dumps(out, ensure_ascii=False)}], "structuredContent": out, "isError": False})


def serve(port: int) -> ThreadingHTTPServer:
    """Listens on the loopback address only. Reaching it from elsewhere needs a decision of its own."""
    s = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    s.daemon_threads = True
    return s


if __name__ == "__main__":
    port = int(os.environ.get("KNOWLEDGE_PORT") or 8787)
    try:
        srv = serve(port)
    except OSError:
        sys.exit(f"port {port} is in use; set KNOWLEDGE_PORT")
    print(f"lesson tools at http://127.0.0.1:{port}/mcp and /v1", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
