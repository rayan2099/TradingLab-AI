# TradingLab AI

**مركز عمليات التداول بالذكاء الاصطناعي · AI Trading Operations**

منصة بالعربية والإنجليزية يعمل فيها وكيل واحد على عدة أسواق ومنصات: يحفظ المعرفة مع مصدرها، ويراقب الجلسات، ويقترح الاستراتيجيات ويختبرها بعد التكاليف، ويتداول ورقيًا ضمن حدود مخاطر تعتمدها أنت. التنفيذ بأموال حقيقية غير موجود في هذا الإصدار.

One agent works across several markets and platforms. It keeps knowledge with its source, watches sessions, proposes strategies and tests them after costs, and trades on paper inside risk limits you approve. This release has no way to place a real order.

> **What is proven so far:** the software works with synthetic markets and simulated providers. No real provider or real market data has been used, and the private lessons were read only by synthetic agents, so nothing here shows that the method is profitable or that the agent has mastered it. See [the capability matrix](docs/CAPABILITIES.md).

| Trading desk | Overview | Opportunity |
| --- | --- | --- |
| ![Trading desk in English](docs/screenshots/desk-en.png) | ![Overview in Arabic](docs/screenshots/overview-ar.png) | ![Opportunity in English](docs/screenshots/opportunity-en.png) |

## Run it

You need Node 20.9+, Python 3.12+, `psql`, and either Docker or your own PostgreSQL 16.

```bash
scripts/local.sh
```

Open <http://localhost:3000>, create an account (it exists only in your local database) and press **جرّب جلسة معزولة / Try an isolated session**. The first run writes a private `.env` with random values. To use your own PostgreSQL, set `ADMIN_DATABASE_URL` before the first run.

A guided tour of a whole session: [docs/SESSION_GUIDE_AR.md](docs/SESSION_GUIDE_AR.md).

## How it is built

| Part | Where | Job |
| --- | --- | --- |
| Website | `web/` (Next.js, TypeScript) | Pages, permissions, saving decisions. Never contacts a provider. |
| Worker | `worker/` (Python) | Sessions, schedules, checks, experiments and paper orders. Keeps running when the browser is closed. |
| Database | `supabase/migrations/` (PostgreSQL) | All state, row-level isolation per user, append-only history. Runs locally and is written for Supabase. |

The work in one line: source → rule → strategy version → test after costs → paper trading → review. **Net profit after costs, within approved risk limits, comes before win rate or number of trades.** The agent may explore freely in development data, but every attempt is counted, the final period opens once, and only you can put a version into use for real work.

## Rules that do not bend

- No real orders, no broker balances changed, no paid request without an approved budget.
- Real work and the isolated sandbox never mix. Synthetic results never count in real numbers.
- Missing data shows as missing. The agent abstains instead of guessing.
- Provider keys are encrypted with a key that is not in the database, and are never sent back to a browser.
- Source files, licensed data, keys and private logs stay out of this repository. It starts fresh: no code, data or results from earlier TradingLab projects.
- No rule is attributed to a teacher without an exact quote from a source you are allowed to use.

## Documents

| Read this | For |
| --- | --- |
| [HANDOVER_AR.md](docs/HANDOVER_AR.md) | تقرير التسليم: ما أُنجز وما تبقى |
| [SESSION_GUIDE_AR.md](docs/SESSION_GUIDE_AR.md) | دليل تشغيل جلسة كاملة |
| [PRODUCT_SPEC.md](docs/PRODUCT_SPEC.md) | What the product does and why |
| [KNOWLEDGE.md](docs/KNOWLEDGE.md) | Importing the private lessons, and how allowed agents read them by API or MCP |
| [CAPABILITIES.md](docs/CAPABILITIES.md) | Each platform and market: what is simulated, what is verified, what is missing |
| [CONNECTORS.md](docs/CONNECTORS.md) | Quick Connect setup for the deployer, adding a platform |
| [OPERATIONS.md](docs/OPERATIONS.md) | Hosting, migrations, backup, restore, rollback |
| [TESTING.md](docs/TESTING.md) | How to run each check and what it proves |
| [DECISIONS.md](docs/DECISIONS.md) | Design decisions and their reasons |
| [EXECUTION_PLAN.md](docs/EXECUTION_PLAN.md) | Plan, status and next steps |
