# Execution plan

Status words: مقترح · منفّذ · مختبر محليًا · متحقق فعليًا · متعذر. They are explained in [CAPABILITIES.md](CAPABILITIES.md), and the evidence is in [TESTING.md](TESTING.md).

## Status on 2026-12-22

| Work | Status | Evidence or reason |
| --- | --- | --- |
| Database, isolation per user, append-only history | مختبر محليًا | `supabase/migrations`, `worker/tests/test_worker.py` |
| Bilingual website, nine sections, phone and desktop | مختبر محليًا | `web/e2e` |
| Daily sessions in two markets at once, schedules, recovery | مختبر محليًا | `test_worker.py` |
| Library: source, exact quote, rule, review, conflicts | مختبر محليًا | `journeys.spec.ts` 1–3 |
| Strategies: versions, discovery, comparison, going back | مختبر محليًا | `test_worker.py`, `journeys.spec.ts` 9 |
| Paper trading and risk engine | مختبر محليًا | `test_engine.py`, `test_worker.py` |
| Quick Connect and its settings page | مختبر محليًا | `test_connect.py`, `connect.spec.ts` |
| Checks on GitHub | منفّذ | `.github/workflows/checks.yml` |
| Running on Supabase | منفّذ | Migrations are ready. The owner chose local for now. |
| Any real provider | متعذر | Needs the owner's keys or sign-in |
| Learning from original lessons | منفّذ | Imported and read in full by synthetic agents. No real model yet: [KNOWLEDGE.md](KNOWLEDGE.md) |
| Evidence of profit | متعذر | Needs real market data, then independent and paper periods |
| Real orders | مقترح | Separate project and separate permission |

## Next steps

| # | Step | Owner |
| --- | --- | --- |
| 1 | Review the pull request | Owner |
| 2 | Add the first original source with its rights | Owner |
| 3 | Enter one market data key in settings and run the check | Owner |
| 4 | Record the result in the capability matrix and fix what differs from the documentation | Developer |
| 5 | Load official holidays for the chosen market | Developer |
| 6 | Approve risk limits, success criteria and a budget | Owner |
| 7 | Choose where the website, worker and database run | Owner |
| 8 | Freeze real data and run the first independent test | Agent, then owner |

## Decision history

- 2026-12-22: Brief v2.1 replaced the Saudi-only research scope with a multi-market operations platform. Fresh start confirmed.
- 2026-12-22: Database stays local; migrations stay ready for Supabase.
- 2026-12-22: Quick Connect addendum v2.3 added to the same branch. Connecting moved from Markets to Settings.
- Reasons for technical choices are in [DECISIONS.md](DECISIONS.md).

## Earlier plan (v0.1, kept for history)

**Owner:** TradingLab AI project team. All tasks start as proposed or pending until independently evidenced.

### Stage 0 — Foundation
- [x] Repository exists, clean start.
- [x] Mission and roadmap documented in README.
- [ ] Add Next.js application scaffold, styling, routes and tests.
- [ ] Verify that dashboard builds and renders on desktop/mobile, including RTL Arabic.
- [ ] Connect deployment preview to Vercel.

### Stage 1 — Learning
- [ ] Define versioned lesson/source/knowledge unit models.
- [ ] Upload fresh original Abu Abdullah methodology materials.
- [ ] Extract candidate rules with source offsets and exceptions.
- [ ] Human-review source/rule alignment and flag discrepancies.
- [ ] Render readable lesson pages and dependency graph.

### Stage 2 — Research
- [ ] Select licensed market feed and assess intraday availability.
- [ ] Validate price adjustments, session calendars and timezones.
- [ ] Implement reproducible backtest harness and leakage tests.
- [ ] Measure costs and net OOS outcomes against naive baselines.

### Stage 3 — Single agent
- [ ] Connect one model provider through server-side secrets.
- [ ] Constrain tools and track budgets, approvals, execution and errors.
- [ ] Log decisions with supporting evidence and reproducible experiment IDs.
- [ ] Add paper-trading loop only after backtest and data verification.

### Verification report template

Problem:
Solution:
Execution / owner:
Evidence (commit, test, data snapshot, experiment ID):
Status (proposed / implemented / tested / verified):
Open blockers:
Documentation updated:
