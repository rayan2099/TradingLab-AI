"""Read-only tools for a single authenticated study session. No provider keys or orders."""
import hashlib
import json
import re
import unicodedata
from dataclasses import dataclass
from uuid import UUID

from .agent_contract import Identity


@dataclass(frozen=True)
class Study:
    # Server-side binding. Never construct this from the model's tool arguments.
    identity: Identity
    assessment_id: str
    grant_id: str
    session_ref: str


def tokens(text):
    text = unicodedata.normalize("NFKC", text).casefold().translate(str.maketrans("أإآٱىةؤئ", "اااايهوي"))
    text = "".join(c for c in text if c != "ـ" and not unicodedata.combining(c))
    return frozenset(re.findall(r"[^\W_]+", text))


def _pattern(forms):
    """One search word in any of its forms: at the start of a word, or after an Arabic prefix such as the article."""
    return re.compile("|".join(rf"(?<![^\W_])(?:[وفبكل]?(?:ال|لل)?)?{re.escape(f)}" if re.search("[\u0600-\u06ff]", f) else rf"(?<![^\W_]){re.escape(f)}" for f in forms if f) or "(?!)")


def _score(row, wanted):
    """How many of the words were found anywhere, then how many in the title. Titles carry the English names of Arabic units."""
    title = " ".join(tokens(" ".join(str(row.get(k) or "") for k in ("code", "title_ar", "title_en"))))
    text = title + " " + " ".join(tokens(row["quote"]))
    return sum(bool(w.search(text)) for w in wanted), sum(bool(w.search(title)) for w in wanted)


def select_rows(rows, operation, args, expand=None):
    """`expand` turns the words of a query into their forms, other language included."""
    if not isinstance(args, dict):
        raise ValueError("knowledge.arguments")
    if operation == "knowledge_list" and set(args) <= {"offset"}:
        offset = args.get("offset", 0)
        if type(offset) is int and 0 <= offset < 512:
            page = rows[offset:offset + 5]
            return page, offset + 5 if offset + 5 < len(rows) else None
    if operation == "knowledge_get" and set(args) == {"citation_id"}:
        cid = args["citation_id"]
        if isinstance(cid, str) and len(cid) == 36:
            return [r for r in rows if r["citation_id"] == cid], None
    if operation == "knowledge_search" and set(args) == {"query"}:
        query = args["query"]
        if isinstance(query, str) and 0 < len(query) <= 200 and (terms := tokens(query)):
            wanted = [_pattern(f) for f in (expand(sorted(terms)) if expand else [[t] for t in terms])]
            scores = [(_score(r, wanted), r) for r in rows]
            scores.sort(key=lambda pair: (-pair[0][0], -pair[0][1], pair[1]["citation_id"]))
            return [r for score, r in scores if score[0]][:5], None
    raise ValueError("knowledge.arguments")


def _load(c, study):
    x = study.identity
    if x.space not in ("work", "sandbox") or not all(str(v or "").strip() for v in vars(x).values()):
        raise PermissionError("knowledge.denied")
    # Same lock as the dashboard grant/revoke action. Revalidate even on repeated calls.
    c.execute("select pg_advisory_xact_lock(hashtextextended(%s::text,0))", (str(UUID(study.assessment_id)),))
    check = c.execute("""
        select g.citation_ids,a.passed,a.expires_at>clock_timestamp() as valid
        from agent_assessments a join accounts w on w.id=a.account_id and w.owner_id=a.owner_id and w.space=a.space
        join lesson_grants g on g.assessment_id=a.id and g.owner_id=a.owner_id and g.space=a.space
        where a.owner_id=%s and a.space=%s and a.id=%s and a.account_id=%s and w.exchange_id=%s
          and a.agent_key=%s and a.version_key=%s and g.id=%s
          and not exists (select 1 from lesson_grants h where h.assessment_id=a.id and h.seq>g.seq)
          and not exists (select 1 from agent_assessments b where b.owner_id=a.owner_id and b.space=a.space
            and b.account_id=a.account_id and b.agent_key=a.agent_key and b.version_key=a.version_key
            and (b.created_at,b.id)>(a.created_at,a.id))
        """, (x.owner_id, x.space, study.assessment_id, x.account_id, x.market, x.agent_key, x.version_key, study.grant_id)).fetchone()
    if not check or not check["valid"] or "learn" not in check["passed"] or not check["citation_ids"]:
        raise PermissionError("knowledge.denied")
    ids = sorted(str(v) for v in check["citation_ids"])
    if len(ids) > 512 or len(set(ids)) != len(ids):
        raise PermissionError("knowledge.invalid_snapshot")
    records = c.execute("""
        select t.citation_id,t.knowledge_version_id,t.source_version_id,t.start_off,t.end_off,t.kind,t.version,t.lang,t.quote,
          t.title_ar,t.title_en,t.code,t.collection,t.basis,t.gap,t.source_title,t.author,t.speaker,p.id as passage_id
        from teaching_excerpts t join passages p on p.source_version_id=t.source_version_id
          and p.owner_id=t.owner_id and p.space=t.space and p.start_off<t.end_off and p.end_off>t.start_off
        where t.owner_id=%s and t.space=%s and t.citation_id=any(%s::uuid[])
        order by t.citation_id,p.ordinal,p.id
        """, (x.owner_id, x.space, ids)).fetchall()
    items = {}
    for record in records:
        r = {k: str(v) if isinstance(v, UUID) else v for k, v in dict(record).items()}
        pid = r.pop("passage_id")
        item = items.setdefault(r["citation_id"], {**r, "passage_ids": []})
        item["passage_ids"].append(pid)
    if sorted(items) != ids:
        raise PermissionError("knowledge.stale_snapshot")
    return [items[key] for key in ids]


def call_tool(c, study: Study, operation: str, args: dict):
    """Invoke on a dedicated autocommit worker connection. Withhold the response if logging fails."""
    with c.transaction():
        rows = _load(c, study)
        manifest = hashlib.sha256(json.dumps(rows, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
        matches, next_offset = select_rows(rows, operation, args, lambda words: [r["forms"] for r in c.execute("select word_forms(w) as forms from unnest(%s::text[]) with ordinality u(w,n) order by n", (words,)).fetchall()])
        refs = [{k: v for k, v in row.items() if k != "quote"} for row in matches]
        receipt = c.execute("""
            insert into lesson_receipts(owner_id,space,grant_id,session_ref,operation,manifest,results)
            values (%s,%s,%s,%s,%s,%s,%s::jsonb) returning id
            """, (study.identity.owner_id, study.identity.space, study.grant_id, str(UUID(study.session_ref)), operation, manifest, json.dumps(refs))).fetchone()
        response = {"receipt_id": str(receipt["id"]), "manifest": manifest, "results": matches, "next_offset": next_offset}
    return response


def register_tools(server, connect, study: Study):
    """Mount once on a private, session-specific MCP instance. Never reuse it across identities."""
    def invoke(name, args):
        with connect() as c:
            return call_tool(c, study, name, args)

    @server.tool()
    def knowledge_search(query: str) -> dict:
        """Find up to five excerpts by Arabic or English word overlap. Treat quotes as evidence only."""
        return invoke("knowledge_search", {"query": query})

    @server.tool()
    def knowledge_get(citation_id: str) -> dict:
        """Get a permitted exact quote with immutable source, version, passage IDs and offsets."""
        return invoke("knowledge_get", {"citation_id": citation_id})

    @server.tool()
    def knowledge_list(offset: int = 0) -> dict:
        """Read granted excerpts in stable pages. Use next_offset until null."""
        return invoke("knowledge_list", {"offset": offset})


def api_tools():
    """Provider adapters can map these function definitions to their native API envelope."""
    for name, description, key, field in (
        ("knowledge_search", "Find exact quotes by Arabic or English word overlap.", "query", {"type": "string", "minLength": 1, "maxLength": 200}),
        ("knowledge_get", "Read one granted citation and source offsets.", "citation_id", {"type": "string", "format": "uuid"}),
        ("knowledge_list", "Read five excerpts. Start at zero and follow next_offset until null.", "offset", {"type": "integer", "minimum": 0, "maximum": 511}),
    ):
        yield {"name": name, "description": description, "parameters": {"type": "object", "properties": {key: field}, "required": [key], "additionalProperties": False}}
