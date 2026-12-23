"""Demo workspace content. Everything here is invented and marked synthetic; none of it comes from,
or is attributed to, Abu Abdullah or any other teacher."""
from datetime import date, timedelta

from .db import exchange, insert, one
from .engine.bars import Bar, aggregate
from .engine.dsl import evaluate
from .experiments import build_snapshot, make_strategy, make_version
from .providers import BASE, NAMES, synthetic_day, utc

LESSON = """درس تجريبي مُختلق: اختراق النطاق مع الحجم

هذا نص اصطناعي كُتب لتجربة المنصة فقط. لا يُنسب إلى أي معلم، ولا يصلح للتداول.

الفكرة أن السعر قد يتحرك داخل نطاق ضيق ثم يغلق فوق قمته. الإغلاق وحده لا يكفي، لأن الحركة قد تكون ضعيفة.

قاعدة: ندرس الشراء عندما تغلق شمعة 15 دقيقة فوق أعلى قمة لآخر 8 شموع، ويكون حجمها 1.5 ضعف متوسط آخر 10 شموع على الأقل، ويكون الإغلاق اليومي السابق فوق متوسط 5 أيام.

استثناء: إذا غابت بيانات الحجم أو نقصت شمعة من النطاق فلا نحكم على الحالة.

إدارة الحالة: الإيقاف تحت قاع شمعة الإشارة بخطوة سعرية واحدة، والهدف ضعفا المخاطرة، والخروج قبل نهاية الجلسة."""
RULE = "ندرس الشراء عندما تغلق شمعة 15 دقيقة فوق أعلى قمة لآخر 8 شموع، ويكون حجمها 1.5 ضعف متوسط آخر 10 شموع على الأقل، ويكون الإغلاق اليومي السابق فوق متوسط 5 أيام."

SPEC = {"tf": "15m", "conditions": [
    {"id": "breakout", "role": "trigger", "type": "close_above_prior_high", "n": 8},
    {"id": "volume", "role": "confirm", "type": "volume_ratio_min", "n": 10, "min": 1.5},
    {"id": "trend", "role": "context", "type": "context_above_average", "n": 5}],
    "stop": {"type": "signal_low", "ticks": 1}, "target_r": 2.0, "max_bars": 12}
LIMITS = {"risk_pct": 1, "max_position_pct": 40, "max_exposure_pct": 100, "max_open": 3, "max_daily_loss_pct": 3, "max_drawdown_pct": 5, "max_data_age_min": 20}
CRITERIA = {"min_trades": 20, "max_drawdown_pct": 10, "confidence": 0.8, "min_net_return_pct": 0}
SESSION_DAY = date(2026, 11, 17)
WHO = "demo-setup"


def passages_of(body: str) -> list[tuple[int, int, str]]:
    out, pos = [], 0
    for part in body.split("\n\n"):
        if part.strip():
            out.append((pos, pos + len(part), part))
        pos += len(part) + 2
    return out


def seed(c, o):
    if one(c, "select 1 from instruments where owner_id = %s and space = 'sandbox'", o["owner_id"]):
        return {"already": True}
    src = insert(c, "sources", **o, title="درس تجريبي: اختراق النطاق مع الحجم", author="TradingLab AI (نص مُختلق)", origin="synthetic://demo-lesson", rights="owned", speaker="synthetic", lang="ar")
    sv = insert(c, "source_versions", **o, source_id=src["id"], version=1, body=LESSON)
    for i, (a, b, t) in enumerate(passages_of(LESSON)):
        insert(c, "passages", **o, source_version_id=sv["id"], ordinal=i + 1, start_off=a, end_off=b, body=t)
    item = insert(c, "knowledge_items", **o, kind="rule", title_ar="قاعدة تجريبية: إغلاق فوق النطاق بحجم مرتفع", title_en="Demo rule: close above the range on high volume", category="entry")
    kv = insert(c, "knowledge_versions", **o, item_id=item["id"], version=1, author_kind="simulator", author_label=WHO, content={"interpretation": RULE, "conditions": "إغلاق فوق أعلى 8 شموع؛ حجم 1.5 ضعف؛ سياق يومي صاعد", "exceptions": "نقص الحجم أو الشموع يعني الامتناع", "needs_clarification": "", "spec": SPEC})
    at = LESSON.index(RULE)
    insert(c, "citations", **o, knowledge_version_id=kv["id"], source_version_id=sv["id"], start_off=at, end_off=at + len(RULE), quote=RULE)
    insert(c, "reviews", **o, knowledge_version_id=kv["id"], verdict="accepted", reason="قُبلت آليًا لتجهيز التجربة المعزولة", reviewer=WHO)
    lesson = insert(c, "knowledge_items", **o, kind="lesson", title_ar="متى يكون الاختراق أوضح؟", title_en="When is a breakout clearer?", category="entry")
    lv = insert(c, "knowledge_versions", **o, item_id=lesson["id"], version=1, author_kind="simulator", author_label=WHO, content={
        "explain_ar": "الإغلاق فوق قمة النطاق يخبرنا أن السعر خرج منه. الحجم المرتفع يخبرنا أن المشاركة زادت مع الخروج. نحتاج الاثنين معًا في هذا الدرس التجريبي.",
        "explain_en": "A close above the range tells us price has left it. Higher volume tells us participation rose with the move. This demo lesson needs both.",
        "good_ar": "أغلقت الشمعة عند 42.38 فوق قمة 42.10، وكان حجمها ثلاثة أضعاف المتوسط.", "good_en": "The candle closed at 42.38 above a high of 42.10, on three times average volume.",
        "bad_ar": "أغلقت الشمعة فوق القمة، لكن حجمها أقل من المتوسط. شرط الحجم لم يتحقق فتُستبعد.", "bad_en": "The candle closed above the high, but on below-average volume. The volume condition failed, so it is excluded.",
        "mistakes_ar": ["الحكم قبل إغلاق الشمعة", "إهمال الحجم لأن شكل الشمعة قوي", "الحكم مع وجود شموع ناقصة"], "mistakes_en": ["Judging before the candle closes", "Ignoring volume because the candle looks strong", "Judging with candles missing"],
        "quiz": [
            {"q_ar": "أغلقت الشمعة فوق القمة والحجم 0.9 من المتوسط. ما الحكم؟", "q_en": "The candle closed above the high on 0.9 times average volume. What is the verdict?", "options_ar": ["مؤهلة", "مستبعدة", "امتناع"], "options_en": ["Qualified", "Rejected", "Abstain"], "answer": 1, "why_ar": "ظهر الحدث لكن شرط الحجم فشل.", "why_en": "The event happened but the volume condition failed."},
            {"q_ar": "نقصت شمعة من آخر 8 شموع. ما الحكم؟", "q_en": "One of the last 8 candles is missing. What is the verdict?", "options_ar": ["مؤهلة", "مستبعدة", "امتناع"], "options_en": ["Qualified", "Rejected", "Abstain"], "answer": 2, "why_ar": "لا نعرف أعلى قمة بيقين، فنمتنع.", "why_en": "The highest high is not known for certain, so we abstain."}]})
    insert(c, "citations", **o, knowledge_version_id=lv["id"], source_version_id=sv["id"], start_off=at, end_off=at + len(RULE), quote=RULE)
    insert(c, "reviews", **o, knowledge_version_id=lv["id"], verdict="accepted", reason="محتوى تجريبي", reviewer=WHO)

    ins = {}
    for (ex_id, sym) in BASE:
        cur = {"SYNR": "SAR", "SYNN": "USD"}[ex_id]
        ins[(ex_id, sym)] = insert(c, "instruments", **o, exchange_id=ex_id, symbol=sym, name_ar=NAMES[(ex_id, sym)][0], name_en=NAMES[(ex_id, sym)][1], currency=cur, tick=0.01, lot=1)
    explain = {"origin_ar": "تفسير مباشر للقاعدة في الدرس التجريبي.", "origin_en": "A direct reading of the rule in the demo lesson.", "works_ar": "سياق يومي صاعد مع اختراق بحجم مرتفع.", "works_en": "A rising daily background with a high-volume breakout.",
               "stops_ar": "تمتنع عند نقص الشموع أو الحجم.", "stops_en": "Abstains when candles or volume are missing.", "falsify_ar": "صافٍ غير موجب بعد التكاليف خارج فترة التطوير.", "falsify_en": "Net results after costs that are not positive outside the development period."}
    for ex_id, cur, cash, costs in (("SYNR", "SAR", 100000, {"fee_bps": 5, "min_fee": 1, "slippage_bps": 3}), ("SYNN", "USD", 50000, {"fee_bps": 2, "min_fee": 1, "slippage_bps": 3})):
        acc = insert(c, "accounts", **o, exchange_id=ex_id, name=f"Demo {cur}", currency=cur, costs=costs)
        insert(c, "ledger", **o, account_id=acc["id"], kind="deposit", amount=cash, at=utc(1767225600), note="demo", idempotency_key=f"open:{acc['id']}")
        insert(c, "risk_policies", **o, version=1, exchange_id=ex_id, limits=LIMITS, approved_by=WHO)
        insert(c, "criteria", **o, version=1, exchange_id=ex_id, spec=CRITERIA, approved_by=WHO)
        old = SPEC | {"max_bars": 8}
        v1 = make_strategy(c, o, "baseline", "المرجع التجريبي", "Demo reference", old, ex_id, explain, author=("user", WHO), stage_name="paper", reason="demo_seed")
        strat = one(c, "select * from strategies where id = %s", v1["strategy_id"])
        v2 = make_version(c, o, strat, 2, SPEC, ex_id, explain | {"change_ar": "زيادة مدة الاحتفاظ من 8 إلى 12 شمعة.", "change_en": "Holding time raised from 8 to 12 candles."}, [v1], "paper", "demo_seed")
        for v in (v1, v2):
            insert(c, "strategy_rules", **o, strategy_version_id=v["id"], knowledge_version_id=kv["id"])
            insert(c, "activations", **o, exchange_id=ex_id, version_id=v["id"], reason="demo_seed", actor=WHO)
        build_snapshot(c, o, ex_id, date(2026, 1, 4), date(2026, 10, 30), f"Synthetic {ex_id} 2026")
        insert(c, "schedules", **o, exchange_id=ex_id, paused=True)
    cases(c, o, ins)
    return {"instruments": len(ins)}


def cases(c, o, ins):
    """Three hidden-answer cases: the rule applies, a look-alike fails, and one lacks data."""
    day = SESSION_DAY - timedelta(days=5)
    for ex_id, sym, k, ref, why, ar, en, note in (
        ("SYNR", "NOOR", 9, "qualified", "all_conditions_met", "حالة 1: حركة فوق النطاق", "Case 1: move above the range", ("تحقق الاختراق والحجم والسياق.", "Breakout, volume and background all hold.")),
        ("SYNR", "RIMA", 12, "reject", "condition_failed", "حالة 2: حركة مشابهة", "Case 2: a similar move", ("الاختراق موجود لكن الحجم أقل من المطلوب.", "The breakout is there but volume is below the requirement.")),
        ("SYNR", "SAHL", 10, "abstain", "data.bars", "حالة 3: سجل ناقص", "Case 3: an incomplete record", ("شموع ناقصة قبل الحدث، فلا يمكن معرفة القمة بيقين.", "Candles are missing before the event, so the high is not certain."))):
        ex = exchange(c, ex_id)
        days = [*ex.previous_sessions(day, 2), day]
        bars = []
        for d in days:
            five = list(synthetic_day(ex, sym, d))
            if ref == "abstain" and d == day:
                five = [b for i, b in enumerate(five) if i not in (k * 3 - 3, k * 3 - 2)]
            bars += aggregate(five, ex.grid(d, 900))
        cut = ex.grid(day, 900)[k][1]
        ctx = []
        for d in ex.previous_sessions(day, 10):
            f = synthetic_day(ex, sym, d)
            ctx.append([f[0].t, f[-1].end, f[0].o, max(b.h for b in f), min(b.l for b in f), f[-1].c, sum(b.v for b in f)])
        seen = [b for b in bars if b.end <= cut]
        assert evaluate(SPEC, seen, [Bar(*x) for x in ctx], cut, 0.01).verdict == ref
        case = insert(c, "cases", **o, instrument_id=ins[(ex_id, sym)]["id"], title_ar=ar, title_en=en, timeframe="15m", cutoff=utc(cut), bars=[list(b) for b in seen], context=ctx, data_origin="synthetic")
        insert(c, "case_outcomes", **o, case_id=case["id"], reference_verdict=ref, reference_reason=why, reference_ar=note[0], reference_en=note[1], future_bars=[list(b) for b in bars if b.end > cut])


