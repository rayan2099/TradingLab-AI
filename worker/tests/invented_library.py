"""A small invented library in the shape of the owner's private one. No text here comes from a real lesson."""
import hashlib
import json
import sqlite3
import uuid

EXPECTED = {"RAY": {"lessons": 2, "units": 4, "relationships": 5, "cases": 2, "case_parts": 3, "experiments": 2, "citations": 7, "sources": 4},
            "AA": {"lessons": 1, "units": 5, "relationships": 4, "cases": 0, "case_parts": 0, "experiments": 0, "citations": 6, "sources": 3}}
ARCHIVE = {"messages": 2, "supervision": 1}
SECRET = "رسالة مُختلقة من الأرشيف لا تخص الوكلاء"   # must never leave the file
READINGS = {f"AA-R0{n}": (f"قراءة مُختلقة {w}", f"تتحقق القراءة المختلقة رقم {n} عندما يظهر المثال {w} أمام القارئ بوضوح", f"لا تكفي وحدها في المثال {w}") for n, w in enumerate(("الأول", "الثاني", "الثالث", "الرابع"), 1)}
LESSON = {"RAY-L001": ["هذا درس مُختلق عن الحجم. يرتفع الحجم مع الاختراق في هذا المثال فقط. ", "الجزء الثاني يصف مشتريًا مُختلقًا عالقًا فوق القمة."],
          "RAY-L002": ["درس مُختلق آخر عن المخاطرة ووقف الخسارة في مثال لا أصل له."]}
UNITS = {"RAY-001": ("RAY-L001", "Invented Volume Rule", "قاعدة الحجم المُختلقة", "R", ["RAY-002", "RAY-003"]), "RAY-002": ("RAY-L001", "Invented Trapped Buyer", "المشتري العالق المُختلق", "R/E", ["RAY-001"]),
         "RAY-003": ("RAY-L002", "Invented Stop", "الوقف المُختلق", "G", ["RAY-004"]), "RAY-004": ("RAY-L002", "Invented Risk Size", "حجم المخاطرة المُختلق", "H", ["RAY-003"])}
RECORDS = [("case_records", "RAY-CASE-001", "RAY-L001", "- **RAY-CASE-001 — رمز مُختلق:** مثال لا أصل له."), ("case_records", "RAY-CASE-002", "RAY-L001", "- **RAY-CASE-002 — رمز ثانٍ:** مثال آخر."),
           ("case_records", "RAY-CASE-002", "RAY-L002", "- **RAY-CASE-002 — تحديث:** تكملة المثال."), ("proposals", "RAY-EXP-001", "RAY-L001", "| **RAY-EXP-001** | أثر مُختلق للحجم. | PROPOSED / NOT RUN |"),
           ("proposals", "RAY-EXP-002", "RAY-L002", "| **RAY-EXP-002** | أثر مُختلق للوقف. | PROPOSED / NOT RUN |")]


def build(folder):
    for name, fill in (("RAY.sqlite", _ray), ("AbuAbdullah.sqlite", _aa)):
        (folder / name).unlink(missing_ok=True)
        db = sqlite3.connect(folder / name)
        fill(db)
        db.commit()
        db.close()
    seal(folder)
    return folder


def seal(folder):
    (folder / "hashes.json").write_text(json.dumps({n: hashlib.sha256((folder / n).read_bytes()).hexdigest() for n in ("RAY.sqlite", "AbuAbdullah.sqlite")}))


def _writer(db):
    db.executescript("""create table sources(id, space, title, author, origin, rights, speaker, lang, availability); create table source_versions(id, space, source_id, version, body); create table passages(id, space, source_version_id, ordinal, start_off, end_off, body, locator);
        create table knowledge_items(id, space, kind, title_ar, title_en, category); create table knowledge_versions(id, space, item_id, version, content, author_kind, author_label);
        create table citations(id, space, knowledge_version_id, source_version_id, start_off, end_off, quote);""")

    def put(t, *v):
        db.execute(f"insert into {t} values ({','.join('?' * len(v))})", v)

    def key(*x):
        return str(uuid.uuid5(uuid.NAMESPACE_URL, "/".join(map(str, x))))

    def source(name, title, parts):
        body = "".join(parts)
        put("sources", key("s", name), "work", title, "invented", "invented.md", "unknown", "third_party", "ar", "stored")
        put("source_versions", key("sv", name), "work", key("s", name), 1, body)
        at = 0
        for n, p in enumerate(parts, 1):
            put("passages", key("p", name, n), "work", key("sv", name), n, at, at + len(p), p, None)
            at += len(p)

    def item(code, kind, ar, en, name, quotes, at=0, more=None):
        put("knowledge_items", key("i", code), "work", kind, f"{code} · {ar}", f"{code} · {en}", "teaching")
        put("knowledge_versions", key("v", code), "work", key("i", code), 1, json.dumps({"explain_ar": "نص مُختلق"} | (more or {}), ensure_ascii=False), "user", "invented")
        for q in quotes:
            put("citations", key("c", code, at), "work", key("v", code), key("sv", name), at, at + len(q), q)
            at += len(q)
    return put, source, item


def _ray(db):
    db.executescript("""create table lessons(code, title, warning); create table units(code, lesson, tags); create table relations(origin, target); create table case_records(code, lesson, record); create table proposals(code, lesson, record);
        create table documents(filename, sha256, body);""")
    put, source, item = _writer(db)
    for code, parts in LESSON.items():
        put("lessons", code, f"درس مُختلق {code}", "Ending appears clipped" if code == "RAY-L002" else "")
        source(code, f"{code} · درس مُختلق", parts)
        item(code, "lesson", "درس مُختلق", "Invented lesson", code, parts)
        lines = [f"| {u} | {en} | {ar} | {tags} | وصف مُختلق طويل للوحدة {en.split()[-1]} يشرح {ar} في مثال لا أصل له أبدًا | {' '.join(links)} |\n" for u, (les, en, ar, tags, links) in UNITS.items() if les == code] + [r + "\n" for _, _, les, r in RECORDS if les == code]
        source(code + "/registry", f"{code} · سجل | registry", lines)
        for u, (les, en, ar, tags, links) in UNITS.items():
            if les == code:
                put("units", u, les, tags)
                row = next(x for x in lines if x.startswith(f"| {u} "))[:-1]
                item(u, "concept", ar, en, code + "/registry", [row], "".join(lines).index(row))
                for t in links:
                    put("relations", u, t)
    for t, code, les, r in RECORDS:
        put(t, code, les, r)
    put("documents", "main.md", "", "# A\nprivate\n# C. Map\nInvented conflict with the reference method.\n# F. Sources\nprivate")


def _aa(db):
    db.executescript("""create table segments(code, first_line, last_line, title_ar, title_en, body, sha256); create table rule_index(code); create table rule_sections(rule, section); create table relationships(rule, related);
        create table messages(id, sent, attribution, body, sha256); create table supervision(id, body);""")
    put, source, item = _writer(db)
    for code, kind, text in (("AA-L01", "lesson", "نص مُختلق لدرس أساسي عن المنطقة والتأكيد."), ("AA-D01", "concept", "نقاش مُختلق بعد الدرس الأساسي.")):
        put("segments", code, 1, 1, "", "", text, "")
        source(code, f"{code} · نص مُختلق", [text])
        item(code, kind, "نص مُختلق", "Invented transcript", code, [text])
    lines = [f"{code} · {name}\n{says}\n{limit}\n\n" for code, (name, says, limit) in READINGS.items()]
    source("AA-REG", "تفسيرات مُختلقة", lines)
    for n, (code, (name, _, limit)) in enumerate(READINGS.items()):
        put("rule_index", code)
        put("rule_sections", code, "AA-D01" if n == 3 else "AA-L01")
        put("relationships", code, [*READINGS][(n + 1) % 4])
        item(code, "concept", name, "invented.reading", "AA-REG", [lines[n].strip()], len("".join(lines[:n])), {"exceptions": limit})
    for n in (1, 2):
        put("messages", n, "", "", f"{SECRET} {n}", "")
    put("supervision", 1, SECRET)
