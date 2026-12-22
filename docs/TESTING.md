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

## Results on 2026-12-22 («مختبر محليًا»)

| Check | Result |
| --- | --- |
| Worker tests | 111 of 111 passed |
| Website unit tests, type check, lint, format, build | 17 of 17 passed, no errors |
| Browser tests, desktop and mobile, on a clean clone started with `scripts/local.sh` | 44 of 44 passed |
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
