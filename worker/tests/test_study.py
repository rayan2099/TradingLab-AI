"""The shared library end to end on invented lessons: private import, approval, permission, retrieval by task, API and MCP, and every way it can end."""
import hashlib
import http.client
import json
import re
import secrets
import sqlite3
import threading
import uuid
from pathlib import Path

import psycopg
import pytest
from conftest import as_user, url
from invented_library import ARCHIVE, EXPECTED, LESSON, SECRET, build, seal
from test_agents import ATLAS, CEDAR, assess, go, launch, provider, ready, work  # noqa: F401
from test_worker import add_task, demo, drain, result  # noqa: F401

from tradinglab import capabilities, knowledge_server, library_import, library_test, runtimes, study
from tradinglab.db import one, rows

ANY = "select citation_id from teaching_excerpts where collection = 'RAY' order by 1"
BOTH = "select citation_id from teaching_excerpts where collection is not null order by 1"


def load(folder):
    return {k: library_import.read(folder, k, EXPECTED[k], ARCHIVE) for k in EXPECTED}


def held(web, space="sandbox"):
    return {k: library_import.stored(web, k, space) for k in EXPECTED}


@pytest.fixture
def library(web, user, tmp_path):
    data = load(build(tmp_path))
    return data, lambda space="sandbox": library_import.run(web, data, user, space, EXPECTED)


def accept(web, space="sandbox"):
    """What the owner does on the library page: declare the right to use the text, then accept the entries."""
    web.execute("update sources set rights = 'permitted' where space = %s and rights = 'unknown' and title not like '%%Map%%'", (space,))
    web.execute("insert into reviews (space, knowledge_version_id, verdict, reason, reviewer) select space, version_id, 'accepted', 'read', 'owner' from knowledge_current k where space = %s and exists (select 1 from knowledge_items i where i.id = k.id and i.collection is not null)", (space,))


def allow(web, a, ids=None):
    ids = [r["citation_id"] for r in web.execute(ANY).fetchall()] if ids is None else ids
    return web.execute("insert into lesson_grants (space, assessment_id, citation_ids) values (%s, %s, %s) returning id", (a["space"], a["id"], ids)).fetchone()["id"]


def version_of(db, a):
    return one(db, "select * from agent_versions where owner_id = %s and agent_key = %s and version_key = %s", a["owner_id"], a["agent_key"], a["version_key"])


def key_for(web, v):
    key = "tlk_" + secrets.token_urlsafe(32)
    k = web.execute("insert into agent_keys (space, agent_version_id, key_hash, hint) values (%s, %s, %s, %s) returning id", (v["space"], v["id"], hashlib.sha256(key.encode()).hexdigest(), key[-4:])).fetchone()
    return key, k["id"]


@pytest.fixture
def two(db, web, demo, library):  # noqa: F811
    library[1]()
    accept(web)
    out = []
    for runtime in (ATLAS, CEDAR):
        a = assess(db, web, runtime)[1]
        allow(web, a)
        out.append((a, version_of(db, a)))
    return out


@pytest.fixture
def door(monkeypatch):
    monkeypatch.setenv("WORKER_DATABASE_URL", url("tl_worker"))
    srv = knowledge_server.serve(0)
    threading.Thread(target=srv.serve_forever, daemon=True).start()

    def send(method, path, key=None, body=None, **headers):
        c = http.client.HTTPConnection("127.0.0.1", srv.server_port, timeout=10)
        c.request(method, path, None if body is None else json.dumps(body), ({"Authorization": f"Bearer {key}"} if key else {}) | {k.replace("_", "-"): v for k, v in headers.items()})
        r = c.getresponse()
        text = r.read()
        c.close()
        return r.status, json.loads(text) if text else None, r.headers
    yield send
    srv.shutdown()
    srv.server_close()


def words(out):
    f = out["confirm"]
    q = next(x["quote"] for x in out["results"] if x["citation_id"] == f["citation_id"])
    return {"receipt_id": f["receipt_id"], "words": " ".join(q.split()[f["from_word"] - 1:][:f["words"]])}


# ---------------------------------------------------------------- import
def test_the_import_is_complete_private_and_repeatable(db, web, user, library):
    data, bring = library
    added, now = bring("work")
    assert added and now == EXPECTED == held(web, "work")
    assert bring("work") == (0, EXPECTED)
    assert not web.execute("select 1 from teaching_excerpts").fetchone()   # nothing is released before the owner's review
    assert web.execute("select count(*) n from knowledge_current where review = 'pending'").fetchone()["n"] == 12
    assert web.execute("select count(*) n from sources where rights = 'unknown'").fetchone()["n"] == 8
    assert web.execute("select gap from knowledge_items where code = 'RAY-L002'").fetchone()["gap"]
    assert web.execute("select basis, lesson from knowledge_items where code = 'RAY-002'").fetchone() == {"basis": "R/E", "lesson": "RAY-L001"}
    assert web.execute("select basis, lesson, collection from knowledge_items where code like 'AA-R%%' order by code limit 1").fetchone() == {"basis": "I", "lesson": "AA-L01", "collection": "AA"}
    assert [r["part"] for r in web.execute("select part from library_records where code = 'RAY-CASE-002' order by part").fetchall()] == [1, 2]
    other = as_user(uuid.uuid4())
    for t in ("sources", "knowledge_items", "knowledge_links", "library_records", "library_index", "citations"):
        assert other.execute(f"select count(*) n from {t}").fetchone()["n"] == 0, t
    other.close()
    for sql in ("update library_records set body = 'x'", "update knowledge_links set to_item = from_item", "delete from library_records"):
        with pytest.raises(psycopg.Error):
            web.execute(sql)


def test_a_changed_or_partial_file_changes_nothing(web, user, tmp_path, library):
    folder = tmp_path / "other"
    folder.mkdir()
    for name, label, sql, what in (("RAY.sqlite", "RAY", "delete from relations where origin = 'RAY-001' and target = 'RAY-002'", "incomplete"), ("AbuAbdullah.sqlite", "AA", "delete from messages where id = 1", "archive")):
        build(folder)
        with sqlite3.connect(folder / name) as d:
            d.execute(sql)
        with pytest.raises(library_import.ImportProblem, match="checksum"):
            library_import.read(folder, label, EXPECTED[label], ARCHIVE)
        seal(folder)
        with pytest.raises(library_import.ImportProblem, match=what):
            library_import.read(folder, label, EXPECTED[label], ARCHIVE)
    library[1]("work")
    data = load(build(folder))
    data["RAY"]["passages"][0]["body"] = "changed"
    with pytest.raises(library_import.ImportProblem, match="differs"):
        library_import.run(web, data, user, "work", EXPECTED)
    data = load(build(folder))
    data["RAY"]["cases"].pop()   # the second collection fails, so the first one is not kept either
    with pytest.raises(library_import.ImportProblem):
        library_import.run(web, data, user, "sandbox", EXPECTED)
    assert not web.execute("select 1 from sources where space = 'sandbox'").fetchone()


def test_archived_messages_and_decisions_never_enter_the_platform(db, web, admin, demo, library, two, door):  # noqa: F811
    """They are looked for in every text column of every table, and through every tool an agent has."""
    cols = admin.execute("select table_schema || '.' || table_name t, column_name k from information_schema.columns join information_schema.tables using (table_schema, table_name) where table_schema in ('tl', 'tl_local') and table_type = 'BASE TABLE' and data_type in ('text', 'jsonb')").fetchall()
    assert len(cols) > 100
    for x in cols:
        t, k = x["t"], x["k"]
        assert not admin.execute(f"select 1 from {t} where {k}::text like %s limit 1", (f"%{SECRET[:20]}%",)).fetchone(), t
    s = study.open_session(db, two[0][1]["id"], "worker")
    assert SECRET[:20] not in json.dumps([study.ask(db, s, "knowledge_search", {"query": q}) for q in (SECRET, "الأرشيف", "رسالة")], ensure_ascii=False, default=str)


def test_search_finds_both_languages(web, library):
    library[1]("work")
    page = (Path(__file__).parents[2] / "web/src/lib/library.ts").read_text()   # the website's own condition
    rule = re.search(r"arg: string\) =>\s*`([^`]+)`", page)[1].replace("\\\\", "\\").replace("${column}", "x.body").replace("${arg}", "%s")

    def find(q):
        return {r["code"] for r in web.execute(f"select code from library_index x where {rule}", (q,)).fetchall()}
    assert "RAY-L001" in find("volume") and "RAY-L001" in find("الحَجْم")   # an English word finds Arabic text; vowel marks do not matter
    assert "RAY-002" in find("trapped buyer") and "RAY-002" in find("المشترى العالق")
    assert {"RAY-EXP-002", "RAY-003"} <= find("stops") and find("nothing-like-this") == set() == find("a|.*")


def test_only_the_foundation_can_become_part_of_the_baseline(db, web, demo, library, two):  # noqa: F811
    base = one(db, "select id from strategy_current where owner_id = %s and kind = 'baseline' limit 1", two[0][0]["owner_id"])["id"]

    def add(code):
        kv = web.execute("select k.version_id from knowledge_current k join knowledge_items i on i.id = k.id where i.code = %s", (code,)).fetchone()["version_id"]
        web.execute("insert into strategy_rules (space, strategy_version_id, knowledge_version_id) values ('sandbox', %s, %s)", (base, kv))
    with pytest.raises(psycopg.Error) as e:
        add("RAY-001")
    assert e.value.sqlstate == "TL011"
    assert web.execute("select is_foundation(collection) f, collection from knowledge_items where code in ('AA-R01', 'RAY-001') order by code").fetchall() == [{"f": True, "collection": "AA"}, {"f": False, "collection": "RAY"}]


# ---------------------------------------------------------------- can the agent use it?
def allow_both(web, a):
    allow(web, a, [r["citation_id"] for r in web.execute(BOTH).fetchall()])


def library_check(db, web, v):
    t = add_task(web, "agent.library", {"agent_version_id": str(v["id"])}, space=v["space"])
    drain(db)
    t = result(db, t)
    return t, one(db, "select * from agent_library_tests where task_id = %s", t["id"])


def test_every_agent_finds_reads_and_applies_both_collections(db, web, two):
    for a, v in two:
        allow_both(web, a)
        t, x = library_check(db, web, v)
        assert t["status"] == "done" and x["passed"] == list(library_test.SKILLS), (t["error_code"], x and x["failures"])
        assert [e["collection"] for e in x["entries"]].count("AA") == [e["collection"] for e in x["entries"]].count("RAY") == 3
        seen = web.execute("select confirmed, results from agent_retrievals where session_ref = %s", (x["session_id"],)).fetchall()
        assert len(seen) == 6 and all(r["confirmed"] for r in seen)
        assert "وصف مُختلق" not in json.dumps([t["checkpoint"], x["entries"]], ensure_ascii=False, default=str)   # references only
    for sql in ("update agent_library_tests set passed = '{}'", "delete from agent_library_tests"):
        with pytest.raises(psycopg.Error):
            web.execute(sql)


@pytest.mark.parametrize("fault, skill, why", [("mixed", "understand", "collections_mixed"), ("title", "understand", "title_wrong"), ("content", "understand", "content_misread"), ("guess", "retrieve", "entry_not_found"),
                                               ("silent", "receive", "words_differ"), ("verdict", "apply", "example_misjudged"), ("nonsense", "retrieve", "entry_not_found")])
def test_an_agent_that_only_pretends_fails_the_library_test(db, web, two, monkeypatch, fault, skill, why):
    a, v = two[0]
    allow_both(web, a)
    real = runtimes.Synthetic._library

    def bad(self, p, images):
        out = real(self, p, images)
        if fault == "nonsense":
            return {"queries": 5, "confirm": [None, 3], "answers": [None, {"id": []}, {"id": "c1", "citation_id": []}], "verdicts": "qualified"}
        if p["phase"] == "find":
            return {"queries": {k: "zzzz" for k in out["queries"]}} if fault == "guess" else out
        x = out["answers"][0] if out["answers"] else {}
        if fault == "mixed":
            for y in out["answers"]:
                y["role"] = "foundation"
        elif fault == "title":
            x["title"] = next(t for t in p["titles"] if t != x["title"])
        elif fault == "content":
            x["answer"] = next(o for o in p["clues"][0]["options"] if o != x["answer"])
        elif fault == "silent":
            out["confirm"] = out["confirm"][1:]
        elif fault == "verdict":
            out["verdicts"] = ["wait"] * len(out["verdicts"])
        return out
    monkeypatch.setattr(runtimes.Synthetic, "_library", bad)
    t, x = library_check(db, web, v)
    assert t["status"] == "done", t["error_code"]
    assert skill not in x["passed"] and why in x["failures"][skill]


def test_the_library_test_needs_permission(db, web, demo, library):  # noqa: F811
    library[1]()
    accept(web)
    t, x = library_check(db, web, version_of(db, assess(db, web)[1]))
    assert t["error_code"] == "knowledge.denied" and not x


# ---------------------------------------------------------------- permission
def test_only_the_owner_gives_study_access_and_only_to_approved_text(db, web, demo, library, user):  # noqa: F811
    library[1]()
    a = assess(db, web)[1]
    ids = [r["id"] for r in web.execute("select id from citations where space = 'sandbox' and knowledge_version_id in (select v.id from knowledge_versions v join knowledge_items i on i.id = v.item_id where i.collection = 'RAY')").fetchall()]
    for bad in (ids, [uuid.uuid4()]):
        with pytest.raises(psycopg.Error) as e:
            allow(web, a, bad)
        assert e.value.sqlstate == "TL010"
    accept(web)
    allow(web, a)
    for sql in ("insert into lesson_grants (space, owner_id, assessment_id, citation_ids) values ('sandbox', %s, %s, '{}')", "insert into agent_keys (owner_id, space, agent_version_id, key_hash, hint) values (%s, 'sandbox', %s, repeat('a', 64), 'x')"):
        with pytest.raises(psycopg.Error) as e:
            db.execute(sql, (user, a["id"]))   # the worker acts for the agents, so it may not give access
        assert e.value.sqlstate == "42501"
    for sql in ("insert into study_sessions select * from study_sessions", "insert into lesson_receipts select * from lesson_receipts", "select key_hash from agent_keys", "update lesson_grants set citation_ids = '{}'"):
        with pytest.raises(psycopg.Error) as e:
            web.execute(sql)
        assert e.value.sqlstate == "42501", sql
    stranger = as_user(uuid.uuid4())
    with pytest.raises(psycopg.Error):
        allow(stranger, a, [])
    stranger.close()
    b = assess(db, web)[1]   # tested again: access is not inherited, and the older test can no longer receive it
    assert b["id"] != a["id"] and not one(db, "select 1 from lesson_grants where assessment_id = %s", b["id"])
    with pytest.raises(psycopg.Error) as e:
        allow(web, a)
    assert e.value.sqlstate == "TL008"
    with pytest.raises(study.Denied):
        study.open_session(db, version_of(db, b)["id"], "worker")


# ---------------------------------------------------------------- two agents, two doors
def test_two_agents_study_and_propose_without_touching_the_baseline(db, web, two, user):
    before = rows(db, "select id, spec_hash, stage from strategy_current where owner_id = %s and kind = 'baseline' order by id", user)
    active = rows(db, "select * from active_now where owner_id = %s order by exchange_id", user)
    done = []
    for a, v in two:
        t = add_task(web, "agent.study", {"agent_version_id": str(v["id"]), "question": "الحجم والمخاطرة"})
        drain(db)
        t = result(db, t)
        assert t["status"] == "done" and t["output"]["strategy_version_id"], (t["error_code"], t["output"])
        assert LESSON["RAY-L001"][1] not in json.dumps(t["checkpoint"], ensure_ascii=False)   # the task keeps references, not text
        done.append(t["output"])
        got = web.execute("select * from agent_retrievals where session_ref = %s order by created_at", (t["output"]["study_session"],)).fetchall()
        assert len(got) == 2 and all(r["confirmed"] and r["agent_key"] == a["agent_key"] and r["channel"] == "worker" for r in got)
        assert "quote" not in got[0]["results"][0] and got[0]["results"][0]["code"].startswith("RAY-")
        assert {str(x) for r in got for x in r["used"]} == {x["citation_id"] for r in got for x in r["results"]}
    assert {r["operation"] for r in web.execute("select operation from agent_retrievals where agent_key = %s", (ATLAS,)).fetchall()} != {r["operation"] for r in web.execute("select operation from agent_retrievals where agent_key = %s", (CEDAR,)).fetchall()}
    mine = [one(db, "select * from strategy_current where id = %s", d["strategy_version_id"]) for d in done]
    assert mine[0]["spec_hash"] != mine[1]["spec_hash"] and all(m["kind"] == "adapted" and m["author_kind"] == "agent" for m in mine)
    assert {m["author_label"] for m in mine} == {a["display_name"] for a, _ in two}
    assert all(one(db, "select parent_id from strategy_lineage where version_id = %s", m["id"])["parent_id"] in {b["id"] for b in before} for m in mine)
    for d in done:   # tested on paper against the same baseline, on the same snapshot
        x = result(db, {"id": d["test_task_id"]})
        assert x["status"] == "done", x["error_code"]
        assert {r["arm"] for r in rows(db, "select arm from experiment_results where experiment_id = %s", x["output"]["experiment_id"])} == {"baseline", d["strategy_version_id"]}
    assert rows(db, "select id, spec_hash, stage from strategy_current where owner_id = %s and kind = 'baseline' order by id", user) == before
    assert rows(db, "select * from active_now where owner_id = %s order by exchange_id", user) == active


def test_the_same_text_reaches_an_agent_over_mcp_and_another_over_the_api(db, web, two, door, user):
    (_, va), (_, vb) = two
    ka, kb = key_for(web, va)[0], key_for(web, vb)[0]

    def rpc(method, sid=None, n=1, **params):
        return door("POST", "/mcp", ka, {"jsonrpc": "2.0", "method": method, "params": params} | ({"id": n} if n else {}), **({"Mcp_Session_Id": sid} if sid else {}))
    s, out, h = rpc("initialize", protocolVersion="2025-06-18", capabilities={}, clientInfo={"name": "t", "version": "1"})
    sid = h["Mcp-Session-Id"]
    assert s == 200 and out["result"]["protocolVersion"] == "2025-06-18" and rpc("notifications/initialized", sid, None)[0] == 202
    names = [t["name"] for t in rpc("tools/list", sid)[1]["result"]["tools"]]
    assert names == ["knowledge_search", "knowledge_get", "knowledge_list", "knowledge_confirm", "study_finish"]
    got = rpc("tools/call", sid, name="knowledge_search", arguments={"query": "trapped buyer"})[1]["result"]["structuredContent"]
    assert got["results"][0]["code"] == "RAY-002" and got["results"][0]["collection"] == "RAY" and got["results"][0]["basis"] == "R/E"
    s, opened, _ = door("POST", "/v1/sessions", kb)
    assert s == 201 and [t["name"] for t in opened["tools"]] == names
    api = {"Study_Session": opened["session_id"]}
    same = door("POST", "/v1/tools/knowledge_search", kb, {"query": "المشتري العالق"}, **api)[1]
    assert same["results"][0]["quote"] == got["results"][0]["quote"] and same["manifest"] == got["manifest"]
    # retrieved, confirmed and used are three separate facts
    seen = lambda: web.execute("select confirmed, cardinality(used) used from agent_retrievals where session_ref = %s", (opened["session_id"],)).fetchall()  # noqa: E731
    assert seen() == [{"confirmed": None, "used": 0}]
    cite = [same["results"][0]["citation_id"]]
    assert door("POST", "/v1/tools/study_finish", kb, {"summary": "x", "citation_ids": cite}, **api)[1] == {"error": "knowledge.unconfirmed"}
    assert door("POST", "/v1/tools/knowledge_confirm", kb, words(same), **api)[1]["matched"] is True
    assert door("POST", "/v1/tools/knowledge_confirm", kb, words(same), **api)[0] == 400   # one answer
    assert seen() == [{"confirmed": True, "used": 0}]
    assert rpc("tools/call", sid, name="knowledge_confirm", arguments=words(got) | {"words": "made up"})[1]["result"]["structuredContent"]["matched"] is False
    assert rpc("tools/call", sid, name="study_finish", arguments={"summary": "x", "citation_ids": cite})[1]["result"]["isError"]
    assert door("POST", "/v1/tools/study_finish", kb, {"summary": "x", "citation_ids": cite}, **api)[1]["citations"] == 1
    assert seen() == [{"confirmed": True, "used": 1}]
    assert door("POST", "/v1/tools/knowledge_list", kb, {}, **api)[0] == 404   # finished is finished
    # a session answers only to its own key, and nothing a caller sends changes who it is
    assert door("POST", "/v1/tools/knowledge_list", kb, {}, Study_Session=sid)[0] == 404
    assert rpc("tools/call", sid, name="knowledge_list", arguments={"owner_id": str(user)})[1]["result"]["isError"]
    assert "agent_permissions" not in json.dumps(out) and door("DELETE", "/mcp", ka, Mcp_Session_Id=sid)[0] == 204
    assert rpc("tools/list", sid)[0] == 404


def test_the_door_refuses_strangers_web_pages_and_floods(db, web, two, door, monkeypatch):
    key, kid = key_for(web, two[0][1])
    assert door("POST", "/v1/sessions")[0] == door("POST", "/v1/sessions", "tlk_wrong")[0] == door("POST", "/mcp", "x", {})[0] == 401
    assert door("POST", "/v1/sessions", key, Origin="https://evil.example")[0] == 403 == door("POST", "/v1/sessions", key, Host="evil.example")[0]
    sid = door("POST", "/v1/sessions", key)[1]["session_id"]
    assert door("POST", "/v1/tools/knowledge_search", key, {"query": "x" * 70000}, Study_Session=sid)[0] == 413
    for name, args in (("knowledge_search", {"query": "'; drop table tl.sources; --", "x": 1}), ("trade", {}), ("knowledge_get", {"citation_id": 5}), ("knowledge_list", [1])):
        assert door("POST", f"/v1/tools/{name}", key, args, Study_Session=sid)[:2] == (400, {"error": "knowledge.arguments"})
    monkeypatch.setattr(study, "CALLS", 2)
    assert [door("POST", "/v1/tools/knowledge_list", key, {}, Study_Session=sid)[0] for _ in range(3)] == [200, 200, 429]
    web.execute("update agent_keys set revoked_at = now() where id = %s", (kid,))
    assert door("POST", "/v1/tools/knowledge_list", key, {}, Study_Session=sid)[0] == 401
    assert not one(db, "select 1 from agent_keys where key_hash = %s", key)   # the key itself is stored nowhere


@pytest.mark.parametrize("change", ["withdraw", "new grant", "archive", "review", "expire", "retest", "strategy", "session over"])
def test_access_ends_inside_an_open_session(db, web, admin, two, door, change):
    a, v = two[0]
    key, _ = key_for(web, v)
    sid = door("POST", "/v1/sessions", key)[1]["session_id"]
    ask = lambda: door("POST", "/v1/tools/knowledge_list", key, {}, Study_Session=sid)  # noqa: E731
    assert ask()[0] == 200
    if change == "withdraw":
        allow(web, a, [])
    elif change == "new grant":
        allow(web, a)
    elif change == "archive":
        web.execute("update sources set archived_at = now() where title like 'RAY-L001%'")
    elif change == "review":
        web.execute("insert into reviews (space, knowledge_version_id, verdict, reason, reviewer) select space, version_id, 'rejected', 'x', 'owner' from knowledge_current where title_en like 'RAY-001%'")
    elif change in ("expire", "session over"):
        admin.execute("set session_replication_role = replica")
        admin.execute("update agent_assessments set expires_at = now() where id = %s" if change == "expire" else "update study_sessions set expires_at = now() where id = %s", (a["id"] if change == "expire" else sid,))
        admin.execute("set session_replication_role = origin")
    elif change == "retest":
        assess(db, web)
    else:
        web.execute("insert into risk_policies (space, version, exchange_id, limits, approved_by) select space, version + 1, exchange_id, limits || '{\"risk_pct\": 0.5}', 'owner' from risk_policies where exchange_id = 'SYNR' order by version desc limit 1")
    status, body, _ = ask()
    assert status in (403, 404) and set(body) == {"error"}


def test_nothing_is_released_during_a_test_or_a_replay(db, web, two, demo):  # noqa: F811
    a, v = two[0]
    s = study.open_session(db, v["id"], "worker")
    g = web.execute("insert into agent_permissions (space, assessment_id, approved) values ('sandbox', %s, true) returning *", (a["id"],)).fetchone()
    r = launch(db, web, g)
    with pytest.raises(study.Denied) as e:
        study.ask(db, s, "knowledge_list", {})
    assert e.value.code == "knowledge.exam_running"
    assert study.open_session(db, two[1][1]["id"], "worker")   # another agent is not held up
    go(db, r)
    assert study.ask(db, s, "knowledge_list", {})["results"]
    add_task(web, "agent.assess", {"exchange_id": "SYNR", "runtime": ATLAS})
    with pytest.raises(study.Denied) as e:
        study.ask(db, s, "knowledge_list", {})
    assert e.value.code == "knowledge.exam_running"
    # what an agent reads in a session never enters the question it is asked while trading
    q = one(db, "select count(*) n from agent_requests where run_id = %s", r["id"])["n"]
    assert q and set(runtimes.PROMPTS) == {*capabilities.ORDER, "decide", "study", "library"}


def test_a_bad_proposal_is_refused_and_the_conclusion_is_kept(db, web, two, user):
    s = study.open_session(db, two[0][1]["id"], "worker")
    out = study.ask(db, s, "knowledge_list", {})
    study.confirm(db, s, words(out))
    base = one(db, "select v.* from active_now a join strategy_current v on v.id = a.version_id where a.owner_id = %s and a.exchange_id = 'SYNR'", user)
    idea = {"baseline_id": str(base["id"]), "replaces_baseline": True, "spec": base["spec"] | {"max_bars": 9}, "mechanism": "long enough to be an explanation", "reject_if": {"metric": "net_return_pct", "is": "below", "value": 0}, "uses_periods": ["development"], "attributed_to": "agent"}
    n = one(db, "select count(*) n from strategies where owner_id = %s", user)["n"]
    got = study.finish(db, s, {"summary": "kept", "citation_ids": [out["results"][0]["citation_id"]], "strategy": idea})
    assert got["refused"] == "baseline_not_preserved" and got["strategy_version_id"] is None
    assert one(db, "select count(*) n from strategies where owner_id = %s", user)["n"] == n and one(db, "select summary from agent_studies where id = %s", got["study_id"])["summary"] == "kept"


def test_retrieval_history_outlives_a_sandbox_reset(db, web, two, library):
    t = add_task(web, "agent.study", {"agent_version_id": str(two[0][1]["id"]), "question": "volume"})
    drain(db)
    assert result(db, t)["status"] == "done"
    q = "select id, created_at, agent_key, version_key, market, channel, session_ref, operation, manifest, results, confirmed, used from agent_retrievals order by created_at"
    before = web.execute(q).fetchall()
    assert len(before) == 2
    web.execute("select reset_sandbox()")
    assert web.execute(q).fetchall() == before
    assert not web.execute("select 1 from knowledge_items where space = 'sandbox'").fetchone() and not web.execute("select 1 from agent_keys").fetchone()
    with pytest.raises(psycopg.Error):
        web.execute("delete from agent_retrieval_history")
    assert library[1]()[1] == EXPECTED   # the library can be brought back


# ---------------------------------------------------------------- a real provider's protocol
def test_a_model_behind_a_provider_studies_through_the_same_loop(db, web, work, provider, library, user):  # noqa: F811
    library[1]("work")
    accept(web, "work")
    web.execute("insert into budgets (space, limit_usd) values ('work', 5)")
    a, _ = ready(db, web, "model", connection_id=str(work[0]["id"]), space="work")
    allow(web, a)
    provider.hits.clear()
    t = add_task(web, "agent.study", {"agent_version_id": str(version_of(db, a)["id"]), "question": "volume"}, space="work")
    drain(db)
    t = result(db, t)
    assert t["status"] == "done", (t["error_code"], t["block_code"])
    asked = [json.loads(h["messages"][1]["content"]) for h in provider.hits]
    assert len(asked) == 3 and not asked[0]["excerpts"] and any(x["text"] == LESSON["RAY-L001"][0] for x in asked[1]["excerpts"])   # the exact text really left for the provider
    sent = rows(db, "select request_redacted r from model_calls where owner_id = %s and request_redacted->>'purpose' = 'agent_study'", user)
    assert len(sent) == 3 and LESSON["RAY-L001"][0] not in json.dumps([dict(x) for x in sent], ensure_ascii=False)
    assert all(r["confirmed"] and r["agent_key"] == f"connection:{work[0]['id']}" for r in web.execute("select * from agent_retrievals").fetchall())
    n = len(provider.hits)
    t, x = library_check(db, web, version_of(db, a))
    assert x["passed"] == list(library_test.SKILLS) and len(provider.hits) == n + 2, (t["error_code"], x and x["failures"])   # the same test, answered through the provider's protocol
