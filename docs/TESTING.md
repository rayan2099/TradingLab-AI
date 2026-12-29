# Testing

Every pull request runs the same checks on GitHub (`.github/workflows/checks.yml`).

```bash
# worker: load your .env first (set -a; . ./.env; set +a), then TL_DB_NAME=tradinglab_test scripts/db-setup.sh
cd worker && pip install -e '.[dev]' && ruff check . && TEST_ADMIN_URL="${ADMIN_DATABASE_URL%/*}/tradinglab_test" pytest -q

# website
cd web && npm run typecheck && npm run lint && npm test && npm run build

# browser: with scripts/local.sh running in another window
cd web && npx playwright install chromium && npx playwright test
```

`E2E_CHROMIUM` uses a browser you already have. `SHOTS=/some/folder` saves screenshots.

## Results on 2026-12-23 («مختبر محليًا»)

| Check | Result |
| --- | --- |
| Worker tests | 246 of 246 passed: the earlier 204, plus 42 for the shared library |
| Website unit tests, type check, lint, format, build | 35 of 35 passed, no errors |
| Browser tests, desktop and mobile, started with `scripts/local.sh` | 76 of 76 passed: the earlier 70, plus 6 for the trading desk |
| Connection kept after stopping and starting the website and the worker | Checked by hand: the state stayed "ready" and a new session read its prices from it |

These prove how the software behaves with simulators and local data. They do not prove that a real provider answers the same way, or that any strategy makes money.

## What the brief asks for, and where it is tested

| Requirement | Test |
| --- | --- |
| Journeys 1 to 9, both languages, phone and desktop | `web/e2e/journeys.spec.ts` |
| Every page empty and filled: no sideways overflow, no raw text key, no script error | `platform.spec.ts` "every page" |
| Real execution refused by the server when called directly, and by the database | `platform.spec.ts` "live execution is refused", `test_worker.py::test_no_real_order_can_exist` |
| Two people never see each other's records | `platform.spec.ts` "two people", `test_users_are_isolated` |
| A restart repeats nothing; a pause does not jump ahead | `test_restart_repeats_nothing`, `test_long_pause_does_not_jump_a_replay` |
| One provider down affects only its markets, and recovery does not repeat the alert | `test_one_connector_down_affects_only_its_scope`, `test_recovery_resumes_without_a_second_alert` |
| Same request twice does the work once | `platform.spec.ts` "repeating a request" |
| No budget or no key means no model call; a possibly billed call is not repeated | `test_model_is_not_called_without_budget`, `test_missing_model_key_blocks_clearly`, `test_a_possibly_billed_call_is_not_repeated` |
| Decisions use only what had arrived | `test_every_decision_used_only_data_that_had_arrived` |
| Hidden answers and held-out data cannot be read from the website | `test_held_out_data_and_answers_are_unreadable_from_the_website`, `test_a_built_case_hides_what_came_after` |
| Risk limits, emergency stop, drawdown halt | `test_kill_switch_blocks_orders_in_engine_and_database`, `test_drawdown_halt_suspends_the_strategy` |
| Schedules run with the browser closed; exploration does not delay monitoring | `test_schedule_runs_without_a_browser_and_only_once`, `test_exploration_does_not_delay_monitoring` |
| Every discovery attempt is recorded and the version in use does not change | `test_discovery_records_every_attempt_and_leaves_the_active_version_alone` |
| Breaking the reference is a mistake; a declared new version is not | `test_breaking_the_reference_is_an_error_but_a_declared_version_is_not` |
| History cannot be rewritten | `test_history_cannot_be_rewritten` |
| Totals across currencies need a rate, its date and its source | `platform.spec.ts` "totals across currencies" |
| Quick Connect: key path, sign-in cancelled then allowed, unsuitable provider, wrong key, used-up quota, outage, failed replacement, disconnect, no secret in replies or browser storage, private addresses and other domains refused | `web/e2e/connect.spec.ts`, `worker/tests/test_connect.py` |
| Lesson import: many files with a result each, repeats add nothing, subtitles keep their times, old encodings, pictures and recordings | `lessons.spec.ts` "many files" and "pictures", `web/tests/lesson-file.test.ts` |
| Agents: same tests for all, permission at every step, fair comparison, permanent history | [AGENT_RUNTIME.md](AGENT_RUNTIME.md#release-checks) |
| Shared library: complete and repeatable import, archive kept out, access that ends inside an open session, two agents by task, API and MCP, the library test and seven ways to fail it | `worker/tests/test_study.py`, `test_lesson_access.py`, `web/e2e/library.spec.ts`, [KNOWLEDGE.md](KNOWLEDGE.md) |
| Trading desk: balance equals the account's own, nothing is shown before it arrived, live and replayed, day totals and earlier days agree with the trades, market hours | `web/e2e/desk.spec.ts`, `web/tests/desk.test.ts` |
| The owner's day: five steps in order, one next button, a follow-up that returns, practice never counted as proof | `web/e2e/day.spec.ts`, `web/tests/day.test.ts`, `worker/tests/test_daily.py`, [DAILY_WORKFLOW.md](DAILY_WORKFLOW.md) |
| Trade Today: money, limits and strategy are the ones set, all or nothing, one press is one start, refusals, one-session schedule, the log | `web/e2e/trade.spec.ts`, `test_a_one_session_schedule_*`, `test_trade_plans_are_private_*` |
| Delayed Saudi price test: started from Trade Today, main ledger untouched, refusals, one per day, log, never evidence, scanned lists inside the free quota, live on the Trading Desk | `web/e2e/quote-pilot.spec.ts`, `web/tests/desk-test.test.ts`, `test_quote_pilot.py`, `test_quote_rules.py` |
| Written assignments: every suggested wording runs, an unclear one starts nothing and can be reworded | `lessons.spec.ts` "written assignments", `test_corrections.py` |

## Independent review of PR #1

| Finding | Before (commit 20f5a95) | After | Tests in `worker/tests/test_review.py` |
| --- | --- | --- | --- |
| 1. Delayed sessions skipped the bar just made available | 0 of 20 bars had their data | 20 of 20 | `test_1_*` |
| 2. A later event in one symbol changed an earlier fill in another | B was filled only when A's later high changed | Same fills either way | `test_2_*` |
| 3. A gap at the fill passed the risk budget | 40 units, 440 at risk of 100 allowed | 9 units, 99 at risk; none when nothing fits | `test_3_*` |
| 4. A long lesson yielded no text | 6,001 characters, 0 sent | All sent, in parts; partial, failed and complete are told apart | `test_4_*` |

`TradingLab_QA_001_AR.txt` is a fictional lesson written to test this software. It runs only in tests and in the sandbox, is attributed to no teacher and counts toward no performance. `test_the_fictional_lesson_reaches_a_decision_that_points_back_to_its_words` and `lessons.spec.ts` "the fictional lesson" follow it from its file to a decision: volume of 150 qualifies, 149 is rejected, and missing volume abstains. The sandbox extractor finds the words "قاعدة" and "استثناء" by pattern, and a person writes the testable conditions. This shows that the path can be traced. It does not show that the agent understands or has learned.
