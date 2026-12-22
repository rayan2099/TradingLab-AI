"""Seals connection secrets with AES-256-GCM. The key comes from CONNECTION_KEY on the server, never from the database.

The owner, workspace, connection, purpose and provider are bound into every sealed value, so a row copied to another
connection, or a custom address changed after the key was saved, cannot be opened."""
import hashlib
import json
import os

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


class VaultError(Exception):
    pass


def _key() -> bytes:
    raw = os.environ.get("CONNECTION_KEY", "")
    try:
        k = bytes.fromhex(raw)
    except ValueError:
        k = b""
    if len(k) != 32:
        raise VaultError("vault.not_configured")
    return k


def key_id() -> str | None:
    """A fingerprint that lets the website confirm both processes hold the same key."""
    try:
        return hashlib.sha256(b"tradinglab-key-id" + _key()).hexdigest()[:12]
    except VaultError:
        return None


def _bind(conn: dict, purpose: str) -> bytes:
    return "|".join((str(conn["owner_id"]), conn["space"], str(conn["id"]), purpose, conn["endpoint"] or conn["provider_key"])).encode()


def seal(conn: dict, purpose: str, value: dict) -> bytes:
    nonce = os.urandom(12)
    return nonce + AESGCM(_key()).encrypt(nonce, json.dumps(value).encode(), _bind(conn, purpose))


def unseal(conn: dict, purpose: str, sealed: bytes) -> dict:
    b = bytes(sealed)
    try:
        return json.loads(AESGCM(_key()).decrypt(b[:12], b[12:], _bind(conn, purpose)))
    except InvalidTag:
        raise VaultError("vault.cannot_open") from None


def put(c, conn, purpose, value):
    c.execute("""insert into connection_secrets (owner_id, space, connection_id, purpose, sealed, key_id) values (%s, %s, %s, %s, %s, %s)
                 on conflict (connection_id, purpose) do update set sealed = excluded.sealed, key_id = excluded.key_id, created_at = clock_timestamp()""",
              (conn["owner_id"], conn["space"], conn["id"], purpose, seal(conn, purpose, value), key_id()))


def get(c, conn, purpose) -> dict | None:
    r = c.execute("select sealed from connection_secrets where connection_id = %s and purpose = %s", (conn["id"], purpose)).fetchone()
    return unseal(conn, purpose, r["sealed"]) if r else None


def drop(c, conn, *purposes):
    c.execute("delete from connection_secrets where connection_id = %s and purpose = any(%s)", (conn["id"], list(purposes)))
