"""Puts the small invented library of the worker tests into one local account, with the real importer. Usage: invented_library.py <email> <space>"""
import os
import sys
import tempfile
from pathlib import Path

import psycopg
from psycopg.rows import dict_row

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / "worker" / "tests"))
from invented_library import ARCHIVE, EXPECTED, build  # noqa: E402

from tradinglab import library_import  # noqa: E402

env = os.environ | dict(x.split("=", 1) for x in (root / ".env").read_text().splitlines() if "=" in x and not x.startswith("#"))   # .env wins, as in scripts/local.sh
at = env["ADMIN_DATABASE_URL"].rpartition("@")[2].partition("/")[0]
dsn = env.get("WEB_DATABASE_URL") or f"postgres://tl_web:{env['TL_LOCAL_DB_PASSWORD']}@{at}/{env.get('TL_DB_NAME') or 'tradinglab'}"
with tempfile.TemporaryDirectory() as d, psycopg.connect(dsn, autocommit=True, row_factory=dict_row, options="-c search_path=tl") as c:
    who = c.execute("select id from tl_local.users where email = %s", (sys.argv[1],)).fetchone()["id"]
    folder = build(Path(d))
    print(library_import.run(c, {k: library_import.read(folder, k, EXPECTED[k], ARCHIVE) for k in EXPECTED}, who, sys.argv[2], EXPECTED))
