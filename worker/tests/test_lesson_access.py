"""Offline contract tests. SQLite substitutes for PostgreSQL roles, arrays, clock and locks."""
import json
import sqlite3
import unittest
from contextlib import nullcontext
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID

from tradinglab.agent_contract import Identity
from tradinglab.knowledge import Study, api_tools, call_tool, register_tools, select_rows


def uid(n):
    return str(UUID(int=n))


A, B, G, H, Q, R, X = map(uid, range(1, 8))
QUOTE = "تَأْكيدُ الاِخْتِرَاقِ"
ENGLISH = "Check volume before entry"


class DB:
    def __init__(self):
        self.db = sqlite3.connect(":memory:", detect_types=sqlite3.PARSE_DECLTYPES)
        self.db.row_factory = sqlite3.Row
        self.db.create_function("clock_timestamp", 0, lambda: 20)
        self.db.executescript("""
        create table accounts(id,owner_id,space,exchange_id);
        create table agent_assessments(id,owner_id,space,account_id,agent_key,version_key,created_at,expires_at,passed);
        create table lesson_grants(id,owner_id,space,assessment_id,seq,citation_ids);
        create table lesson_receipts(id integer primary key,owner_id,space,grant_id,session_ref,operation,manifest,results);
        create table approved_versions(id,owner_id,space,item_id,kind,version,title_ar,title_en,content);
        create table knowledge_items(id,owner_id,space,category,code,collection,basis,gap);
        create table source_versions(id,owner_id,space,source_id,version,body);
        create table sources(id,owner_id,space,lang,archived_at,availability,rights,speaker,title,author);
        create table passages(id,owner_id,space,source_version_id,start_off,end_off,ordinal,body);
        create table conflicts(owner_id,space,a_version_id,b_version_id,resolved_at);
        create table citations(id,owner_id,space,knowledge_version_id,source_version_id,start_off,end_off,quote);
        insert into accounts values ('acct','me','work','XSAU');
        insert into sources values ('src','me','work','ar',null,'stored','owned','original','Lesson','Teacher');
        insert into knowledge_items values ('lesson','me','work','entry',null,null,null,null);
        insert into approved_versions values ('v1','me','work','lesson','rule',1,'title','title','SECRET QUIZ ANSWER');
        """)
        migration = Path(__file__).resolve().parents[2] / "supabase/migrations/20261223000100_knowledge_access.sql"
        view = migration.read_text().split("as\nselect c.owner_id", 1)[1].split(";", 1)[0].replace("tl.", "")
        self.db.execute("create view teaching_excerpts as select c.owner_id" + view)
        for actor, name, grant, ids in [(A, "alpha", G, [Q, R]), (B, "beta", H, [Q])]:
            self.db.execute("insert into agent_assessments values (?,'me','work','acct',?,'1',1,30,?)", (actor, name, json.dumps(["learn"])))
            self.db.execute("insert into lesson_grants values (?,'me','work',?,1,?)", (grant, actor, json.dumps(ids)))
        body = QUOTE + " " + ENGLISH + " " + "SECRET PRIVATE NOTES"
        self.db.execute("insert into source_versions values ('sv','me','work','src',1,?)", (body,))
        for cid, quote in [(Q, QUOTE), (R, ENGLISH), (X, "SECRET PRIVATE NOTES")]:
            start = body.index(quote)
            self.db.execute("insert into citations values (?,'me','work','v1','sv',?,?,?)", (cid, start, start + len(quote), quote))
        for i, start, end in [(1, 0, 4), (2, 4, len(body))]:
            self.db.execute("insert into passages values (?,'me','work','sv',?,?,?,?)", (f"p{i}", start, end, i, body[start:end]))
        self.db.commit()

    def transaction(self):
        return self.db

    def execute(self, sql, params):
        if "pg_advisory_xact_lock" in sql:
            return None
        if "word_forms" in sql:   # the real function runs in the PostgreSQL tests
            return SimpleNamespace(fetchall=lambda: [{"forms": [w]} for w in params[0]])
        if "any(%s::uuid[])" in sql:
            sql = sql.replace("=any(%s::uuid[])", " in (select value from json_each(%s))")
            params = (*params[:-1], json.dumps(params[-1]))
        sql = sql.replace("%s", "?").replace("::jsonb", "")
        cur = self.db.execute(sql, params)
        if "select g.citation_ids" in sql:
            cur.row_factory = lambda _, r: {"citation_ids": json.loads(r[0]), "passed": json.loads(r[1]), "valid": r[2]}
        return cur


class AccessTest(unittest.TestCase):
    def setUp(self):
        self.c = DB()
        self.addCleanup(self.c.db.close)
        self.study = Study(Identity("me", "work", "XSAU", "alpha", "1", "acct"), A, G, uid(31))

    def ask(self, action="knowledge_list", args=None, study=None):
        return call_tool(self.c, study or self.study, action, {} if args is None else args)

    def test_arabic_offsets_and_exact_text(self):
        result = self.ask("knowledge_search", {"query": "تاكيد الاختراق"})["results"]
        self.assertEqual([r["quote"] for r in result], [QUOTE])
        self.assertEqual(result[0]["passage_ids"], ["p1", "p2"])
        self.assertEqual(result[0]["end_off"], len(QUOTE))

    def test_hidden_neighbours_and_quiz_never_returned(self):
        for output in (self.ask(), self.ask("knowledge_get", {"citation_id": X}), self.ask("knowledge_search", {"query": "SECRET"})):
            self.assertNotIn("SECRET", json.dumps(output))
        self.assertEqual(len(self.ask()["results"]), 2)

    def test_scope_cannot_be_injected(self):
        for field, value in (("space", "sandbox"), ("owner_id", "else"), ("market", "XNYS"), ("agent_key", "beta"), ("account_id", "other"), ("version_key", "2")):
            with self.subTest(field=field), self.assertRaises(PermissionError):
                self.ask(study=replace(self.study, identity=replace(self.study.identity, **{field: value})))
        with self.assertRaises(PermissionError):
            self.ask(study=replace(self.study, grant_id=H))
        for action, args in [("knowledge_list", {"owner_id": "me"}), ("trade", {}), ("knowledge_search", {"query": "!"}), ("knowledge_list", {"offset": -1}), ("knowledge_list", {"offset": True})]:
            with self.assertRaises(ValueError):
                self.ask(action, args)

    def test_two_agents_different_grants(self):
        b = Study(replace(self.study.identity, agent_key="beta"), B, H, uid(32))
        self.assertEqual(self.ask("knowledge_get", {"citation_id": R}, b)["results"], [])
        self.assertNotEqual(self.ask(study=b)["manifest"], self.ask()["manifest"])
        self.c.db.execute("insert into lesson_grants values (?,'me','work',?,2,?)", (uid(10), B, json.dumps([R, Q])))
        self.assertEqual(self.ask(study=replace(b, grant_id=uid(10)))["manifest"], self.ask()["manifest"])

    def test_revoke_and_pin(self):
        self.ask()
        self.c.db.execute("insert into lesson_grants values (?,'me','work',?,2,'[]')", (uid(9), A))
        self.c.db.commit()
        for grant in [G, uid(9)]:
            with self.assertRaises(PermissionError):
                self.ask(study=replace(self.study, grant_id=grant))

    def test_expired_superseded_and_unqualified(self):
        for sql in ["update agent_assessments set expires_at=20", "update agent_assessments set passed='[]'",
                    "insert into agent_assessments values ('new','me','work','acct','alpha','1',2,99,'[]')"]:
            with self.subTest(sql=sql):
                self.c.db.execute(sql)
                with self.assertRaises(PermissionError):
                    self.ask()
                self.assertEqual(len(self.ask()["results"]), 2)  # failed transaction rolled back the fixture change

    def test_protected_and_withdrawn_material(self):
        for sql in ["delete from approved_versions", "update knowledge_items set category='exam'", "update sources set rights='unknown'",
                    "update sources set speaker='synthetic'", "update sources set archived_at=1", "update sources set availability='missing'",
                    "update approved_versions set kind='hypothesis'", "update citations set space='sandbox' where start_off=0",
                    "insert into conflicts values ('me','work','v2','v1',null)", "delete from passages",
                    "insert into source_versions values ('new','me','work','src',2,'new')"]:
            with self.subTest(sql=sql):
                self.c.db.execute(sql)
                with self.assertRaisesRegex(PermissionError, "stale_snapshot"):
                    self.ask()
                self.assertEqual(len(self.ask()["results"]), 2)

    def test_receipt_no_text_or_query(self):
        out = self.ask("knowledge_search", {"query": "VoLuMe sensitive"})
        self.assertEqual(out["results"][0]["quote"], ENGLISH)
        log = dict(self.c.db.execute("select * from lesson_receipts").fetchone())
        self.assertEqual(str(log["id"]), out["receipt_id"])
        self.assertEqual(log["session_ref"], self.study.session_ref)
        self.assertEqual(log["manifest"], out["manifest"])
        self.assertEqual(json.loads(log["results"])[0]["citation_id"], R)
        self.assertNotIn(ENGLISH, str(log))
        self.assertNotIn("sensitive", str(log))

    def test_no_evidence_no_response(self):
        self.c.db.execute("drop table lesson_receipts")
        with self.assertRaises(sqlite3.OperationalError):
            self.ask()

    def test_api_has_no_identity_parameters(self):
        specs = list(api_tools())
        self.assertEqual({s["name"] for s in specs}, {"knowledge_search", "knowledge_get", "knowledge_list"})
        for spec in specs:
            self.assertFalse(spec["parameters"]["additionalProperties"])
            self.assertLessEqual(set(spec["parameters"]["properties"]), {"query", "offset", "citation_id"})

    def test_pages_are_stable_and_bounded(self):
        rows = [{"citation_id": uid(n)} for n in range(12)]
        first, cursor = select_rows(rows, "knowledge_list", {})
        second, cursor = select_rows(rows, "knowledge_list", {"offset": cursor})
        last, cursor = select_rows(rows, "knowledge_list", {"offset": cursor})
        self.assertIsNone(cursor)
        self.assertEqual(first + second + last, rows)
        self.assertEqual([len(first), len(second), len(last)], [5, 5, 2])

    def test_session_bound_mcp_registration(self):
        class Host:
            def __init__(self):
                self.tools = {}

            def tool(self):
                return lambda fn: self.tools.setdefault(fn.__name__, fn)

        host = Host()
        register_tools(host, lambda: nullcontext(self.c), self.study)
        self.assertEqual(set(host.tools), {"knowledge_list", "knowledge_get", "knowledge_search"})
        self.assertEqual(host.tools["knowledge_search"]("volume")["results"], self.ask("knowledge_get", {"citation_id": R})["results"])
        with self.assertRaises(TypeError):
            host.tools["knowledge_list"](owner_id="injected")


if __name__ == "__main__":
    unittest.main()
