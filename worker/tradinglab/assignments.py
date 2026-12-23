"""Reads a written assignment as a list of ready-made jobs.

The text is data. It can only name work from the closed list below, each of which the owner can already
start with a button, and the parameters come from the owner's own records. It cannot approve, activate,
spend, delete or trade. Unless every part is understood, nothing starts."""
import re
from datetime import date, datetime, timedelta

from .db import exchange, one, own, rows
from .engine.calendar import Exchange

MONTHS = [("january", "jan", "يناير"), ("february", "feb", "فبراير"), ("march", "mar", "مارس"), ("april", "apr", "ابريل"), ("may", "مايو"), ("june", "jun", "يونيو"), ("july", "jul", "يوليو"),
          ("august", "aug", "اغسطس"), ("september", "sep", "سبتمبر"), ("october", "oct", "اكتوبر"), ("november", "nov", "نوفمبر"), ("december", "dec", "ديسمبر")]
MARKETS = {"XSAU": r"سعودي|تداول|تاسي|\bsaudi|\btadawul|\btasi\b", "XNYS": r"نيويورك|امريكي|\bnyse\b|new york|\bamerican\b", "CRYP": r"رقمي|كريبتو|\bcrypto|digital asset", "SYNR": r"الواحه|\boasis\b", "SYNN": r"المرفا|\bharbor\b"}
# The first pattern found decides the job. Patterns are matched on normalised text.
JOBS = [
    ("snapshot.build", r"(?:ابن|انشي|جهز|خذ|بناء|انشاء) نسخه (?:من )?(?:ال)?بيانات|^نسخه (?:من )?(?:ال)?بيانات|(?:^|\b(?:build|create|make|prepare|take) (?:a |an |the )?(?:new )?)(?:data (?:copy|snapshot)|copy of (?:the )?data|snapshot)"),
    ("experiment.run", r"قارن|مقارنه|\bcompare\b|\bcomparison\b"),
    ("session.start", r"اعد (?:تشغيل|عرض)|اعاده (?:تشغيل|عرض)|شغل جلسه|\breplay\b"),
    ("rule.extract", r"استخرج|استخلص|استخراج|\bextract"),
    ("connection.test", r"(?:افحص|اختبر|فحص|تحقق من).*(?:اتصال|ربط|منص|مصادر البيانات)|\b(?:check|test)\b.*\b(?:connections?|platforms?|feeds?)\b"),
    ("strategy.discover", r"(?:اكتشف|ابحث عن|جرب|طور|حسن).*(?:استراتيجي|بدائل)|اكتشاف استراتيجي|\b(?:discover|find|explore|improve|look for|search for)\b.*\b(?:strateg|alternativ)"),
]
REAL = r"(?:امر|اوامر|صفقه|صفقات|حساب|مال|اموال|تداول|تنفيذ) حقيقي|real (?:orders?|money|trades?|trading|account)|\blive (?:orders?|trad|account)|^(?:و?(?:من فضلك )?(?:اشتر|بع|نفذ صفقه)\b|(?:please )?(?:buy|sell)\b)"
OWNER = r"^(?:و?(?:من فضلك )?(?:اعتمد|فعل|اقبل|وافق|ارفض|احذف|امسح|ارفع|غير|زد|انشر|ادمج)\b|(?:please )?(?:approve|activate|accept|reject|delete|remove|raise|change|increase|set|publish|merge|deploy|spend)\b)"
NEGATION = r"(?:^|\s)(?:و|ف)?(?:لا|بدون|دون|ليس|لن|لم)\s|(?:^|\s)(?:and |but )?(?:do not|don'?t|never|without|not|no)\s"
QUESTION = r"^(?:كيف|لماذا|ماذا|ما|متي|اين|من هو|how|why|what|when|where|who)\b"


WANTS = {"rule.extract": "source", "connection.test": "connection", "experiment.run": "strategy"}


class Unclear(Exception):
    def __init__(self, code):
        self.code = code


def norm(s: str) -> str:
    """The same folding the search uses (tl.norm), plus Arabic digits and curly apostrophes."""
    s = re.sub("[\u064b-\u065f\u0670\u0640\u200e\u200f]", "", s).replace("’", "'")
    return re.sub(r"[ \t\u00a0]+", " ", s.translate(str.maketrans("أإآٱىةؤئ٠١٢٣٤٥٦٧٨٩", "اااايهوي0123456789"))).lower().strip()


def clauses(text: str) -> list[str]:
    parts = re.split(r"[\n;؛]+|(?<=[^\d])\.(?=\s|$)|[،,]?\s+و?(?:ثم|بعد ذلك|بعدها)\s+|[,،]?\s+(?:and )?then\s+", text, flags=re.I)
    return [p.strip(" \t-•*،,") for p in parts if p and p.strip(" \t-•*،,.")]


def split_jobs(s: str) -> list[str]:
    """"extract ... and replay ..." is two jobs; an "and" inside one job's wording is left alone."""
    starts = "|".join(f"(?:{p.removeprefix('^')})" for p in (*(p for _, p in JOBS), OWNER, REAL))
    cuts = [m for m in re.finditer(r"[,،]? (?:and (?:also )?|و(?:ايضا )?(?=\w))", s) if re.match(starts, s[m.end():])]
    out, a = [], 0
    for m in cuts:
        out.append(s[a:m.start()])
        a = m.end()
    return [x for x in (*out, s[a:]) if x.strip()]


def loose(name: str) -> str:
    """A pattern for a record's own name, whatever hamza, vowel marks, letter case or spacing the owner typed."""
    same = {"ا": "[اأإآٱ]", "ي": "[يىئ]", "ه": "[هة]", "و": "[وؤ]"}
    return r"(?<!\w)" + "".join(r"\s+" if ch == " " else same.get(ch, re.escape(ch)) + "[\u064b-\u065f\u0670\u0640]*" for ch in norm(name)) + r"(?!\w)"


def names(c, o) -> list[tuple[str, str]]:
    """Titles the owner may mention, longest first. Their words are never read as instructions."""
    q = """select 'source' k, title n from sources where owner_id = %(o)s and space = %(s)s and archived_at is null union select 'connection', name from connections where owner_id = %(o)s and space = %(s)s
        union select 'strategy', name_ar from strategies where owner_id = %(o)s and space = %(s)s union select 'strategy', name_en from strategies where owner_id = %(o)s and space = %(s)s"""
    xs = {(r["k"], norm(r["n"])) for r in c.execute(q, {"o": o["owner_id"], "s": o["space"]}).fetchall()}
    return sorted((x for x in xs if len(x[1]) > 2), key=lambda x: (-len(x[1]), x))


def read(c, t, text: str, now: datetime) -> dict:
    """{"steps": [...]} when everything is understood, otherwise {"stop": code, "part": the unclear words}."""
    steps, limits, said, kept = [], [], {}, []
    for kind, n in names(c, own(t)):
        def hide(m, kind=kind, n=n):
            kept.append(m.group())
            said[f"⟦{len(kept) - 1}⟧"] = (kind, n)
            return f"⟦{len(kept) - 1}⟧"
        text = re.sub(loose(n), hide, text, flags=re.I)

    def show(x):
        return re.sub(r"⟦(\d+)⟧", lambda m: kept[int(m.group(1))] if int(m.group(1)) < len(kept) else m.group(), x)[:300]
    todo = [(raw, s) for raw in clauses(text) for s in split_jobs(norm(raw))]
    for raw, s in todo:
        if re.search(QUESTION, s) or (s.endswith(("?", "؟")) and not re.match(r"هل يمكن|هل تستطيع|can you|could you", s)):
            return {"stop": "assignment.unclear", "part": show(raw)}
        if cut := re.search(NEGATION, s):   # a prohibition never starts work; it is shown back as a limit
            limits.append(show(raw))
            s = s[:cut.start()].strip(" ,،")
            if not s:
                continue
        if re.search(REAL, s):
            return {"stop": "assignment.no_real_orders", "part": show(raw)}
        if re.search(OWNER, s):
            return {"stop": "assignment.owner_only", "part": show(raw)}
        kinds = [k for k, p in JOBS if re.search(p, s)]
        if len(kinds) != 1:   # two jobs in one phrase would leave one of them out silently
            return {"stop": "assignment.unclear", "part": show(raw)}
        try:
            steps += _step(c, own(t), kinds[0], s, now, {n for k, (kind, n) in said.items() if k in s and kind == WANTS.get(kinds[0])})
        except Unclear as e:
            return {"stop": e.code, "part": show(raw)}
    if not steps:
        return {"stop": "assignment.unclear", "part": show(text)}
    if len(steps) > 12:
        return {"stop": "assignment.too_many", "part": show(text)}
    return {"steps": steps, "limits": limits}


def _step(c, o, kind, s, now, said) -> list[dict]:
    if kind == "connection.test":
        xs = rows(c, "select id, name from connections where owner_id = %s and space = %s and status not in ('disconnected', 'suspended') order by created_at", o["owner_id"], o["space"])
        named = [x for x in xs if norm(x["name"]) in said]
        if not xs:
            raise Unclear("assignment.no_connection")
        return [{"kind": kind, "input": {"connection_id": str(x["id"])}, "about": x["name"]} for x in named or xs]
    if kind == "rule.extract":
        src = _source(c, o, s, said)
        return [{"kind": kind, "input": {"source_version_id": str(src["version_id"])}, "about": src["title"]}]
    ex = exchange(c, _market(c, o, s))
    if kind == "strategy.discover":
        return [{"kind": kind, "input": {"exchange_id": ex.id}, "about": ex.id}]
    if kind == "session.start":
        today = ex.local_date(now)
        ds = _dates(s, today)
        if len(ds) > 1:
            raise Unclear("assignment.which_dates")
        d = ds[0] if ds else ex.previous_sessions(today, 1)[-1]
        if d >= today or not ex.session(d):
            raise Unclear("assignment.which_dates")
        return [{"kind": kind, "input": {"exchange_id": ex.id, "date": d.isoformat(), "speed": 300}, "about": f"{ex.id} · {d}"}]
    if kind == "snapshot.build":
        ds = _dates(s, ex.local_date(now))
        if len(ds) != 2 or ds[0] >= ds[1] or ds[1] >= ex.local_date(now):
            raise Unclear("assignment.which_dates")
        return [{"kind": kind, "input": {"exchange_id": ex.id, "from": str(ds[0]), "to": str(ds[1]), "name": f"{ex.id} {ds[0]} – {ds[1]}"}, "about": f"{ex.id} · {ds[0]} – {ds[1]}"}]
    return [_comparison(c, o, s, ex, said)]


def _comparison(c, o, s, ex: Exchange, said) -> dict:
    """Development period only: opening the held-out period stays a deliberate act of the owner."""
    vs = rows(c, "select distinct on (strategy_id) id, kind, name_ar, name_en from strategy_current where owner_id = %s and space = %s and scope->'exchanges' ? %s order by strategy_id, version desc", o["owner_id"], o["space"], ex.id)
    base = next((v for v in vs if v["kind"] == "baseline"), None)
    pick = [v for v in vs if {norm(v["name_ar"]), norm(v["name_en"])} & said]
    if not pick and re.search(r"استراتيجيات|\bstrategies\b", s):
        pick = vs
    if len({v["id"] for v in [*pick, *([base] if base else [])]}) < 2 or len(pick) > 6:
        raise Unclear("assignment.which_strategies")
    snap = one(c, "select id, name from snapshots where owner_id = %s and space = %s and exchange_id = %s order by created_at desc limit 1", o["owner_id"], o["space"], ex.id)
    if not snap:
        raise Unclear("lab.no_snapshot")
    inp = {"name": f"{ex.id}: {len(pick)}", "snapshot_id": str(snap["id"]), "split": "dev", "version_ids": [str(v["id"]) for v in pick]}
    return {"kind": "experiment.run", "input": inp | ({"baseline_id": str(base["id"])} if base else {}), "about": f"{ex.id} · {snap['name']}"}


def _market(c, o, s) -> str:
    found = []
    here = rows(c, "select id, name_ar, name_en from exchanges where synthetic = %s", o["space"] == "sandbox")
    for e in here:
        names = [norm(re.sub(r"\(.*?\)", "", e[k])) for k in ("name_ar", "name_en")]
        if re.search(rf"\b{e['id'].lower()}\b", s) or any(n in s for n in names) or re.search(MARKETS.get(e["id"], "(?!)"), s):
            found.append(e["id"])
    if not found:   # one connected market leaves nothing to guess
        found = [r["exchange_id"] for r in rows(c, "select distinct exchange_id from routes where owner_id = %s and space = %s", o["owner_id"], o["space"])]
    if len(found) != 1:
        raise Unclear("assignment.which_market")
    return found[0]


def _source(c, o, s, said) -> dict:
    xs = rows(c, """select distinct on (x.id) x.title, v.id version_id from sources x join source_versions v on v.source_id = x.id
        where x.owner_id = %s and x.space = %s and x.archived_at is null order by x.id, v.version desc""", o["owner_id"], o["space"])
    named = [x for x in xs if norm(x["title"]) in said]
    if not named and not re.search(r"[\"«“]", s):
        named = xs
    if len(named) != 1:
        raise Unclear("assignment.which_source")
    return named[0]


def _dates(s: str, today: date) -> list[date]:
    out = []
    names = {n: i + 1 for i, m in enumerate(MONTHS) for n in m}
    word = "|".join(sorted(names, key=len, reverse=True))
    pat = rf"(\d{{4}})-(\d{{1,2}})-(\d{{1,2}})|(\d{{1,2}}) ({word}),? (\d{{4}})|({word}) (\d{{1,2}}),? (\d{{4}})|\b(yesterday|امس)\b|(\d{{1,2}}[/.]\d{{1,2}}[/.]\d{{2,4}})"
    for m in re.finditer(pat, s):
        g = m.groups()
        try:
            if g[0]:
                out.append(date(int(g[0]), int(g[1]), int(g[2])))
            elif g[3]:
                out.append(date(int(g[5]), names[g[4]], int(g[3])))
            elif g[6]:
                out.append(date(int(g[8]), names[g[6]], int(g[7])))
            elif g[9]:
                out.append(today - timedelta(days=1))
            else:
                raise ValueError   # 03/04/2026 can be read two ways
        except ValueError:
            raise Unclear("assignment.which_dates") from None
    return out
