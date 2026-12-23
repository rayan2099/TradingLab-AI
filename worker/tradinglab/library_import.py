"""Bring the owner's private lesson library from its portable copy into the local database.

The copy stays outside the repository and nothing in it is printed. The import runs with the website's own rights, so row
level security applies. It is one transaction: either every record arrives and is checked, or nothing changes.

    scripts/import-library.sh <folder> [--both] [--space work|sandbox] [--check]

The folder holds AbuAbdullah.sqlite, the foundation, and RAY.sqlite, a complementary collection, with their checksums.
Archived messages and supervisory decisions in the first file are counted but never written: they are neither lessons nor
rules, so they stay in the owner's file and no agent can reach them."""
import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
from pathlib import Path
from uuid import UUID, uuid5

import psycopg
from psycopg.conninfo import conninfo_to_dict
from psycopg.rows import dict_row

TABLES = ("sources", "source_versions", "passages", "knowledge_items", "knowledge_versions", "citations")
# Never changes after it was written. Titles, rights and archiving belong to the owner and are left as they are.
FIXED = {"sources": ("speaker",), "source_versions": ("source_id", "version", "body"), "passages": ("source_version_id", "ordinal", "start_off", "end_off", "body"), "knowledge_items": ("kind",),
         "knowledge_versions": ("item_id", "version", "content"), "citations": ("knowledge_version_id", "source_version_id", "start_off", "end_off", "quote")}
FILES = {"AA": "AbuAbdullah.sqlite", "RAY": "RAY.sqlite"}
EXPECTED = {"AA": {"lessons": 5, "units": 49, "relationships": 141, "cases": 0, "case_parts": 0, "experiments": 0, "citations": 125, "sources": 8},
            "RAY": {"lessons": 23, "units": 252, "relationships": 990, "cases": 40, "case_parts": 42, "experiments": 168, "citations": 369, "sources": 46}}
ARCHIVE = {"messages": 883, "supervision": 8}   # stays in the file
MAP = ("# C.", "# F.")   # sections of the main document about all lessons together, conflicts with the reference method included


class ImportProblem(Exception):
    pass


def _checksum(folder: Path, name: str) -> str:
    if (folder / "hashes.json").exists():
        return json.loads((folder / "hashes.json").read_text())[name]
    return (folder / "SHA256").read_text().split()[0]


def read(folder: Path, label: str, expected=None, archive=None) -> dict:
    """Everything in one collection's file, as plain records. Refuses a changed or incomplete file."""
    path = folder / FILES[label]
    if hashlib.sha256(path.read_bytes()).hexdigest() != _checksum(folder, path.name):
        raise ImportProblem(f"{path.name} does not match its checksum.")
    db = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    db.execute("pragma trusted_schema = off")
    db.execute("pragma query_only = on")
    try:
        def all_(sql):
            return [dict(r) for r in db.execute(sql)]
        data = {t: all_(f"select * from {t}") for t in TABLES} | {"cases": [], "experiments": [], "documents": []}
        if label == "RAY":
            data |= {"lessons": all_("select code, warning gap from lessons"), "units": all_("select code, lesson, tags basis from units"), "relations": all_("select origin, target from relations"),
                     "cases": all_("select code, lesson, record from case_records order by lesson, rowid"), "experiments": all_("select code, lesson, record from proposals order by rowid"), "documents": all_("select filename, body from documents")}
        else:   # T: the teacher's words as transcribed. I: a preliminary reading of them by TradingLab
            data |= {"lessons": all_("select code, '' gap from segments where code like 'AA-L%'"), "relations": all_("select rule origin, related target from relationships"),
                     "units": all_("select code, 'AA-L' || substr(code, 5) lesson, 'T' basis from segments where code not like 'AA-L%' union all select r.code, (select min('AA-L' || substr(s.section, 5)) from rule_sections s where s.rule = r.code), 'I' from rule_index r")}
            kept = {t: db.execute(f"select count(*) from {t}").fetchone()[0] for t in ARCHIVE}
            if kept != (archive or ARCHIVE):
                raise ImportProblem(f"The archive in {path.name} is incomplete: {kept}")
    finally:
        db.close()
    if counts(data) != (expected or EXPECTED[label]):
        raise ImportProblem(f"{path.name} is incomplete: {counts(data)}")
    return data


def counts(data) -> dict:
    return {"lessons": len(data["lessons"]), "units": len(data["units"]), "relationships": len({(r["origin"], r["target"]) for r in data["relations"]}), "cases": len({r["code"] for r in data["cases"]}),
            "case_parts": len(data["cases"]), "experiments": len({r["code"] for r in data["experiments"]}), "citations": len(data["citations"]), "sources": len(data["sources"])}


def plain(text: str) -> str:
    """Reading form of a table row or list entry. The exact text stays beside it."""
    text = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", re.sub(r"<[^>]+>|\*\*|`", "", text))
    return " · ".join(x.strip() for x in text.strip().strip("-| \n").split("|") if x.strip())


def prepare(data, label: str, owner, space: str) -> list[tuple[str, dict]]:
    """Rows for our tables. An id depends on the owner and the workspace, so a second import finds the first one."""
    def new(old):
        return str(uuid5(UUID(str(owner)), f"{space}/{label}/{old}"))
    out, code_of = [], {}
    lessons, units = {r["code"]: r for r in data["lessons"]}, {r["code"]: r for r in data["units"]}
    for t in TABLES:
        for row in data[t]:
            r = {k: new(v) if k == "id" or k.endswith("_id") else v for k, v in row.items()} | {"space": space}
            if t == "knowledge_items":
                code = row["title_ar"].split(" · ")[0]
                code_of[code] = r["id"]
                u = units.get(code)
                r |= {"collection": label, "code": code, "basis": u["basis"] if u else "T" if label == "AA" else None, "lesson": u["lesson"] if u else code, "gap": (not u and lessons[code]["gap"]) or None}
            out.append((t, r))
    if set(code_of) != set(lessons) | set(units):
        raise ImportProblem("A lesson or unit has no library entry.")
    registry = {}   # lesson code -> its technical record
    title = {r["id"]: r["title"] for r in data["sources"]}
    bodies = {r["id"]: r for r in data["source_versions"]}
    for c in data["citations"]:
        v = bodies[c["source_version_id"]]
        kv = next((x for x in data["knowledge_versions"] if x["id"] == c["knowledge_version_id"]), None)
        item = kv and next(x for x in data["knowledge_items"] if x["id"] == kv["item_id"])
        if item and item["kind"] == "concept":
            registry[title[v["source_id"]].split(" · ")[0]] = v
    for r in data["relations"]:
        out.append(("knowledge_links", {"id": new(f"link/{r['origin']}/{r['target']}"), "space": space, "from_item": code_of[r["origin"]], "to_item": code_of[r["target"]]}))
    seen = {}
    for kind, key in (("case", "cases"), ("experiment", "experiments")):
        for r in data[key]:
            v = registry[r["lesson"]]
            at = v["body"].find(r["record"])
            if at < 0:
                raise ImportProblem(f"{r['code']} is not in the text of its lesson.")
            part = seen[r["code"]] = seen.get(r["code"], 0) + 1
            out.append(("library_records", {"id": new(f"{kind}/{r['code']}/{part}"), "space": space, "collection": label, "kind": kind, "code": r["code"], "part": part, "item_id": code_of[r["lesson"]],
                                            "source_version_id": new(v["id"]), "start_off": at, "end_off": at + len(r["record"]), "quote": r["record"], "body": plain(r["record"])}))
    for d in data["documents"]:
        lines = d["body"].split("\n")
        a, b = (next((i for i, x in enumerate(lines) if x.startswith(m)), None) for m in MAP)
        if a is None or b is None:
            continue
        s, v = new("map"), new("map/1")
        body = "\n".join(lines[a:b])
        out.append(("sources", {"id": s, "space": space, "title": "RAY · خريطة الدروس والتعارضات المحتملة | Map of all lessons and possible conflicts", "author": "TradingLab · RAY registry", "origin": f"{d['filename']} L{a + 1}–{b}", "rights": "unknown", "speaker": "third_party", "lang": "en"}))
        out.append(("source_versions", {"id": v, "space": space, "source_id": s, "version": 1, "body": body}))
        out.append(("passages", {"id": new("map/1/1"), "space": space, "source_version_id": v, "ordinal": 1, "start_off": 0, "end_off": len(body), "body": body}))
    return out


def _json(v):
    return json.loads(v) if isinstance(v, str) else v


def store(c, records) -> int:
    """Write what is missing and compare all of it. Returns how many rows were new."""
    added = 0
    for t in dict.fromkeys(t for t, _ in records):
        want = {r["id"]: r for x, r in records if x == t}
        fixed = FIXED.get(t) or tuple(k for k in next(iter(want.values())) if k not in ("id", "space"))
        have = {str(r["id"]) for r in c.execute(f"select id from {t} where id = any(%s::uuid[])", (list(want),)).fetchall()}
        cur = c.cursor()
        missing = [r for i, r in want.items() if i not in have]
        for cols in {tuple(r) for r in missing}:
            cur.executemany(f"insert into {t} ({', '.join(cols)}) values ({', '.join('%s::jsonb' if k == 'content' else '%s' for k in cols)})", [tuple(r.values()) for r in missing if tuple(r) == cols])
        added += len(missing)
        for got in c.execute(f"select id, space, {', '.join(fixed)} from {t} where id = any(%s::uuid[])", (list(want),)).fetchall():
            r = want.pop(str(got["id"]))
            for k in ("space", *fixed):
                a, b = (_json(got[k]), _json(r[k])) if k == "content" else (str(got[k]), str(r[k]))
                if a != b:
                    raise ImportProblem(f"A stored record in {t} differs from the file ({k}). Nothing was changed.")
        if want:
            raise ImportProblem(f"Records are missing in {t}. Nothing was changed.")
        if t == "knowledge_items":   # an earlier import without these columns is completed, not repeated
            cur.executemany("update knowledge_items set collection = %s, code = %s, basis = %s, lesson = %s, gap = %s where id = %s and code is null", [(r["collection"], r["code"], r["basis"], r["lesson"], r["gap"], r["id"]) for x, r in records if x == t])
    return added


def stored(c, label: str, space: str) -> dict:
    """What the database holds now, counted there. A citation counts only if its text is found at its exact place."""
    return c.execute("""select (select count(*)::int from knowledge_items where space = %(s)s and collection = %(c)s and kind = 'lesson') lessons, (select count(*)::int from knowledge_items where space = %(s)s and collection = %(c)s and kind <> 'lesson') units,
        (select count(*)::int from knowledge_links l join knowledge_items i on i.id = l.from_item where l.space = %(s)s and i.collection = %(c)s) relationships,
        (select count(distinct code)::int from library_records where space = %(s)s and collection = %(c)s and kind = 'case') cases, (select count(*)::int from library_records where space = %(s)s and collection = %(c)s and kind = 'case') case_parts,
        (select count(distinct code)::int from library_records where space = %(s)s and collection = %(c)s and kind = 'experiment') experiments,
        (select count(*)::int from citations x join knowledge_versions v on v.id = x.knowledge_version_id join knowledge_items i on i.id = v.item_id join source_versions b on b.id = x.source_version_id
          where x.space = %(s)s and i.collection = %(c)s and substr(b.body, x.start_off + 1, x.end_off - x.start_off) = x.quote) citations,
        (select count(distinct b.source_id)::int from citations x join knowledge_versions v on v.id = x.knowledge_version_id join knowledge_items i on i.id = v.item_id join source_versions b on b.id = x.source_version_id where x.space = %(s)s and i.collection = %(c)s) sources""", {"s": space, "c": label}).fetchone()


def run(c, found: dict, owner, space="work", expected=None) -> tuple[int, dict]:
    """All collections in one transaction. Returns how many rows were new and what is stored per collection."""
    added, now = 0, {}
    with c.transaction():
        c.execute("select set_config('tl.user_id', %s, true)", (str(owner),))
        c.execute("select pg_advisory_xact_lock(hashtextextended(%s, 0))", (f"library-import:{space}:{owner}",))
        for label, data in found.items():
            new = store(c, prepare(data, label, owner, space))
            now[label] = stored(c, label, space)
            if now[label] != (expected or EXPECTED)[label]:
                raise ImportProblem(f"{label} does not add up after the import: {now[label]}. Nothing was changed.")
            if new:
                c.execute("insert into audit_log (space, actor, action, target, detail) values (%s, 'owner', 'library.import', %s, %s::jsonb)", (space, label, json.dumps(now[label])))
            added += new
        if added:
            c.execute("select library_arrived()")
    return added, now


def total(now: dict) -> str:
    return f"{sum(x['lessons'] + x['units'] for x in now.values())} entries, {sum(x['citations'] for x in now.values())} exact citations, {sum(x['sources'] for x in now.values())} cited sources"


def main():
    p = argparse.ArgumentParser(prog="import-library")
    p.add_argument("folder", type=Path)
    p.add_argument("--space", choices=("work", "sandbox"), default="work")
    p.add_argument("--both", action="store_true", help="Abu Abdullah and RAY together; without it, the first one the folder holds")
    p.add_argument("--check", action="store_true", help="only check the file")
    a = p.parse_args()
    labels = list(FILES) if a.both else [x for x in FILES if (a.folder / FILES[x]).exists()][:1]
    found = {x: read(a.folder, x) for x in labels}
    if not found:
        raise ImportProblem("The folder holds neither AbuAbdullah.sqlite nor RAY.sqlite.")
    if a.check:
        print("files checked:", total({k: counts(v) for k, v in found.items()}))
        return
    dsn = os.environ["WEB_DATABASE_URL"]
    if os.environ.get("AUTH_MODE") != "local" or conninfo_to_dict(dsn).get("host") not in ("127.0.0.1", "localhost", "::1"):
        raise ImportProblem("Only the local installation is supported.")
    with psycopg.connect(dsn, autocommit=True, row_factory=dict_row, connect_timeout=5, options="-c search_path=tl") as c:
        email = os.environ.get("LIBRARY_OWNER_EMAIL", "").strip().lower()
        who = c.execute("select id from tl_local.users where %s in ('', email) limit 2", (email,)).fetchall()
        if len(who) != 1:
            raise ImportProblem("Create your account on the site first. With several accounts, set LIBRARY_OWNER_EMAIL to the one to use.")
        added, now = run(c, found, who[0]["id"], a.space)
    print("Imported" if added else "Already complete", f"in {a.space}:", total(now))
    for k, v in now.items():
        print(" ", k, ", ".join(f"{n} {name.replace('_', ' ')}" for name, n in v.items()))
    if "AA" in found:
        print("  Archived messages and supervisory decisions were left in your file.")
    print("Agents see nothing until you approve it on the library page.")


if __name__ == "__main__":
    try:
        main()
    except (ImportProblem, OSError, sqlite3.Error, psycopg.Error) as e:
        # A database message can quote the row, so only its kind is shown.
        sys.exit(str(e) if isinstance(e, ImportProblem) else f"The import stopped ({type(e).__name__}). Nothing was changed.")
