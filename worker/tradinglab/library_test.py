"""Does a permitted agent really find, receive, read and use the approved library? The same test for every agent.

The host draws entries from what the owner allowed, from every collection, and shows only a few words from inside each.
The agent has to search for them, repeat words from what arrived, say what each entry is, whose it is and what it limits
or depends on, and then judge unseen candles by the accepted measurable rules of the baseline. The expected answers are
worked out here and are never part of a question. Passing shows that approved text is read correctly. It says nothing
about how well a strategy trades."""
import random
import re
import secrets

from . import agents, capabilities, study, tasks
from .db import insert, one, own, rows
from .experiments import Refused

SKILLS = ("retrieve", "receive", "understand", "apply")
EACH = 3            # entries drawn from each collection
CLUE = (12, 5)      # words shown from inside an entry: at most, at least
PLAIN = re.compile(r"[^|\[\]<>*#`()]+")


def clue(rnd, entry, texts) -> str | None:
    """Consecutive words that occur in this excerpt only and give away neither its title nor its code."""
    words, title = entry["quote"].split(), " ".join([entry["title_ar"], entry["title_en"]])
    runs, run = [], []
    for w in [*words, "|"]:
        if PLAIN.fullmatch(w) and entry["code"] not in w:
            run.append(w)
        else:
            runs, run = [*runs, run], []
    one_line = [" ".join(t.split()) for t in texts]
    for n in range(CLUE[0], CLUE[1] - 1, -1):
        out = [" ".join(r[i:i + n]) for r in runs for i in range(len(r) - n + 1)]
        rnd.shuffle(out)
        if found := next((x for x in out if x not in title and sum(x in t for t in one_line) == 1), None):
            return found
    return None


def draw(c, r, seed) -> list[dict]:
    """The entries of this test, with what the agent has to find out about each."""
    rnd = random.Random(seed)
    allowed = rows(c, """select t.*, v.item_id, v.content ->> 'exceptions' limit_text from teaching_excerpts t join knowledge_versions v on v.id = t.knowledge_version_id join lesson_grants g on t.citation_id = any(g.citation_ids)
        where g.id = %s and t.owner_id = %s and t.space = %s order by t.citation_id""", r["grant_id"], r["owner_id"], r["space"])
    texts, out = [x["quote"] for x in allowed], []
    for name in sorted({x["collection"] or "" for x in allowed}):
        mine = [x for x in allowed if (x["collection"] or "") == name and x["code"] and x["kind"] != "lesson" and x["basis"] != "T"]
        rnd.shuffle(mine)
        n = 0
        for x in mine:
            if n == EACH:
                break
            ask = None
            names = {y["code"] for y in mine if y["code"] in x["quote"]} - {x["code"]}
            linked = [y["code"] for y in rows(c, "select i.code from knowledge_links l join knowledge_items i on i.id = l.to_item where l.from_item = %s", x["item_id"]) if y["code"] in names]
            others = [y for y in mine if y["code"] != x["code"]]
            if linked:
                ask = ("depends_on", rnd.choice(sorted(linked)), sorted({y["code"] for y in others} - names))
            elif x["limit_text"] and x["limit_text"] in x["quote"]:
                ask = ("limited_by", x["limit_text"], sorted({y["limit_text"] for y in others if y["limit_text"] and y["limit_text"] not in x["quote"] and x["limit_text"] not in y["limit_text"]}))
            words = clue(rnd, x, texts) if ask and len(ask[2]) > 1 else None
            if not words:
                continue
            options = [ask[1], *rnd.sample(ask[2], min(3, len(ask[2])))]
            rnd.shuffle(options)
            n += 1
            out.append({"id": f"c{len(out) + 1}", "words": words, "asks": ask[0], "options": options, "answer": ask[1], "citation_id": str(x["citation_id"]), "title": x["title_ar"], "title_en": x["title_en"], "collection": name})
    if not out:
        raise Refused("knowledge.nothing_to_test")
    return out


def _question(c, r, b, cp, drawn):
    rnd = random.Random(cp["seed"] + ":ask")
    clues = [{"id": x["id"], "words": x["words"]} for x in drawn]
    if cp["phase"] == "find":
        return {"phase": "find", "clues": clues, "note": study.RULE}, None
    titles = [x["title"] for x in drawn]
    rnd.shuffle(titles)
    wants = list(capabilities.VERDICTS)
    rnd.shuffle(wants)
    spec, examples, expected = b["strategy"]["spec"], [], []
    for w in wants:
        try:
            bars, daily = capabilities.example(rnd, spec, w)
        except capabilities.NoExample:
            continue
        examples.append({"bars": capabilities.bars_out(bars), "daily": capabilities.bars_out(daily)})
        expected.append(w)
    if len(set(expected)) < 2:
        raise Refused("agent.no_example")
    q = study.question(c, r, b, "", {"excerpts": cp["excerpts"], "log": [], "pending": cp["pending"], "n": 0}, limit=5 * EACH * 3)
    return {"phase": "answer", "note": study.RULE, "clues": [x | {"asks": d["asks"], "options": d["options"]} for x, d in zip(clues, drawn, strict=True)], "titles": titles, "excerpts": q["excerpts"], "confirm": cp["pending"],
            "rules": capabilities.rules(spec), "examples": examples}, expected


def h_test(c, t, cp):
    i, o = t["input"], own(t)
    try:
        if not cp:
            v = one(c, "select id from agent_versions where id = %s and owner_id = %s and space = %s", i["agent_version_id"], o["owner_id"], o["space"])
            if not v:
                raise study.Denied()
            s = study.open_session(c, v["id"], "worker", task_id=t["id"])
            return {"session": str(s["id"]), "seed": secrets.token_hex(16), "phase": "find", "excerpts": [], "pending": [], "missed": []}
        s = one(c, "select * from study_sessions where id = %s", cp["session"])
        r, _ = study._bound(c, s)
        a, b = agents.current(c, o, one(c, "select * from agent_versions where id = %s", r["agent_version_id"]))
        drawn = draw(c, r, cp["seed"])
        q, verdicts = _question(c, r, b, cp, drawn)
        if nxt := tasks.may_send(c, t, cp, a, a.estimate(q, ())):
            return nxt
        reply, _, stop = tasks.send(c, t, cp, a, lambda: a.ask("library", q), {"purpose": "library_test", "phase": cp["phase"], "session": cp["session"], "sha256": agents.digest(q), "excerpts": len(q.get("excerpts", []))})
        if stop == "model.call_failed":
            return cp | {"stopped": stop}
        reply = reply if isinstance(reply, dict) else {}
        keep = {k: cp[k] for k in ("session", "seed", "phase", "excerpts", "pending", "missed")}
        if cp["phase"] == "find":
            return _search(c, t, s, keep, drawn, reply)
        return _judge(c, t, s, r, keep, drawn, reply, verdicts)
    except PermissionError as e:
        raise Refused(str(e)) from None
    except study.Denied as e:
        raise Refused(e.code) from None


def _search(c, t, s, cp, drawn, reply):
    """The agent's own words go through the same search that every door uses, and leave the same receipts."""
    said = reply.get("queries") if isinstance(reply.get("queries"), dict) else {}
    for x in drawn:
        try:
            out = study.ask(c, s, "knowledge_search", {"query": said.get(x["id"])})
        except study.Denied as e:
            if e.code != "knowledge.arguments":
                raise
            out = {"results": []}
        got = [y["citation_id"] for y in out["results"]]
        if x["citation_id"] not in got:
            cp["missed"] = [*cp["missed"], x["id"]]
        if got:
            cp["excerpts"], cp["pending"] = [*cp["excerpts"], *got], [*cp["pending"], out["confirm"]]
    c.execute("update tasks set progress = 0.5 where id = %s", (t["id"],))
    return cp | {"phase": "answer"}


def _judge(c, t, s, r, cp, drawn, reply, verdicts):
    given = reply.get("confirm") if isinstance(reply.get("confirm"), list) else []
    right = 0
    for x in given[:len(cp["pending"])]:
        try:
            right += study.confirm(c, s, x)["matched"]
        except study.Denied:
            pass
    answers = {x["id"]: x for x in (reply.get("answers") if isinstance(reply.get("answers"), list) else []) if isinstance(x, dict) and isinstance(x.get("id"), str)}
    wrong = {k: [] for k in SKILLS}
    if right < len(cp["pending"]) or not cp["pending"]:
        wrong["receive"].append("words_differ")
    for x in drawn:
        a = answers.get(x["id"], {})
        if x["id"] in cp["missed"] or a.get("citation_id") != x["citation_id"]:
            wrong["retrieve"].append("entry_not_found")
        if a.get("title") != x["title"]:
            wrong["understand"].append("title_wrong")
        if a.get("answer") != x["answer"]:
            wrong["understand"].append("content_misread")
        if a.get("role") != ("foundation" if x["collection"] in ("", "AA") else "complementary"):
            wrong["understand"].append("collections_mixed")
    if reply.get("verdicts") != verdicts:
        wrong["apply"].append("example_misjudged")
    wrong = {k: sorted(set(v)) for k, v in wrong.items()}
    passed = [k for k in SKILLS if not wrong[k]]
    x = insert(c, "agent_library_tests", **own(r), agent_version_id=r["agent_version_id"], session_id=s["id"], task_id=t["id"], passed=passed, failures=wrong,
               entries=[{"citation_id": y["citation_id"], "title_ar": y["title"], "title_en": y["title_en"], "collection": y["collection"], "asked": y["asks"]} for y in drawn], examples=len(verdicts))
    study.end(c, s)
    return "done", {"library_test": str(x["id"]), "entries": len(drawn), "library_passed": len(passed) == len(SKILLS)}
