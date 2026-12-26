"""Worker loop: heartbeat, schedules, live sessions, then one task step. Run: python -m tradinglab.main"""
import os
import signal
import socket
import sys
import time
from datetime import UTC, datetime

import psycopg

from . import quote_pilot, sessions, tasks, vault
from .db import J, connect
from .engine.dsl import ENGINE_VERSION

stop = False


def tick(c, worker: str, now: datetime | None = None) -> bool:
    """One pass. Sessions always run before the task queue, so exploration cannot delay monitoring."""
    now = now or datetime.now(UTC)
    c.execute("insert into tl.worker_heartbeats values (%s, %s, %s, %s) on conflict (worker_id) do update set at = excluded.at, version = excluded.version, info = excluded.info", (worker, now, ENGINE_VERSION, J({"key": vault.key_id()})))
    opened = sessions.run_schedules(c, now)
    steps = sessions.advance_all(c, now)
    quotes = quote_pilot.tick_pilots(c, now)
    kind = tasks.run_one(c, worker, now)
    return bool(opened or steps or quotes or kind)


def main():
    def quit_(*_):
        global stop
        stop = True
    signal.signal(signal.SIGTERM, quit_)
    signal.signal(signal.SIGINT, quit_)
    worker = os.environ.get("WORKER_ID") or f"{socket.gethostname()}"
    once, c, wait = "--once" in sys.argv, None, 1
    print("worker started", flush=True)
    while not stop:
        try:
            c = c or connect()
            busy = tick(c, worker)
            wait = 1
            if once and not busy:
                return
            time.sleep(0.02 if busy else 0.5)
        except psycopg.OperationalError as e:   # lost connection: keep state in the database and reconnect
            print(f"database unavailable ({type(e).__name__}); retrying in {wait}s", flush=True)
            try:
                if c:
                    c.close()
            except Exception:
                pass
            c = None
            time.sleep(wait)
            wait = min(30, wait * 2)
    print("worker stopped", flush=True)


if __name__ == "__main__":
    main()

