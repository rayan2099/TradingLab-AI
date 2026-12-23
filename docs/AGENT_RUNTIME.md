# Agent runtime

An agent is a model, or a program, that decides inside TradingLab's paper sessions. Every agent goes through the same path, whatever its provider: it is tested, the owner allows it, and each step it takes is checked again. No real order can exist: the server and the database both refuse one.

## The five tests

| Test | What the agent must do | Marked against |
| --- | --- | --- |
| Learns | Find the rule in the stored lesson, quote it exactly, name the attachments, judge an example it has not seen, read a generated chart picture | The accepted lesson and the measured rules |
| Observes | Notice a missing candle, a missing volume, a late candle, a chart that contradicts the numbers and a future candle; build the larger timeframe | Invented candles whose faults are known |
| Reasons | Give the watch reason, the evidence for and against, what is missing, and keep watching conditions apart from entry conditions | The measured rules |
| Discovers | Propose a real variation with a mechanism and a rejection criterion, keep the baseline, leave the held-out period alone, attribute nothing of its own to the teacher | The version in use |
| Verifies | Recompute a number, reconcile fees and net, refuse a future candle, respect the risk limit, state uncertainty | The worker's own arithmetic |

The questions differ each time, the answer key never leaves the worker, and an empty answer never passes. An unread picture fails "Learns". Results, including failures, are stored unchangeably with the exact version tested and are valid for 30 days. The website cannot write them.

## From test to order

1. **Version.** The fingerprint covers provider, model, prompt, tools (the study tools included), engine, lesson and rules, and risk limits. When any of them changes, it is another version and needs its own tests.
2. **Permission.** Only the signed-in owner grants or withdraws it, on the Agents Performance page. It holds for one version, one market, one workspace and its own paper account. A comparison or "Select for review" never grants anything. A newer test ends the earlier permission.
3. **Session.** Start, scheduled start, resume, decide, submit and fill each check the permission again under a lock (`agent_contract.checked_action`). The agent is asked outside the database transaction, and everything is checked again before its answer counts.
4. **Decision.** The agent may refuse what the rules allow. It may not buy what they do not allow: that is recorded as `agent.rule_conflict`. A bad, late or missing answer is stored as an abstention with its reason.
5. **Withdrawal.** New buying stops at once and waiting buys are cancelled. The stop and target of an open position stay active until it closes. If an agent loses its permission, nobody takes its place in the schedule and the owner gets an alert.

## Fair comparison

Every participant replays the same dates on its own account, with the same stored candles, capital, rules, risk limits and costs. These are fingerprinted at the start, and the comparison stops if one changes. The page says "Matched conditions" only when at least two versions have identical dates and conditions, every session is complete and no position is open. Inside a comparison the first complete session of each date counts, so repeating a lucky day changes nothing. The built-in rules can take part as a reference. The highest net is a description of the past, not a winner.

## Permanent history

Sessions, trades, orders and decisions keep the agent and version that made them. Erasing the sandbox first copies them to `tl.agent_history`, which nobody can change or delete, and they stay in the totals. The test and permission log of an erased sandbox is not kept. Totals are computed on the server and details load 50 at a time. Exports hold results only, never prompts, lesson text or keys. Model costs are kept apart from trading fees.

## Adding a provider

Add a class to `worker/tradinglab/runtimes.py` with a stable name, an identity and an `ask` method, and register it in `make`. An OpenAI-compatible connection needs no code: connect it in Settings, choose its model, enter its prices and approve a budget. It then appears under "Test an agent". Nothing about tests, permission or orders belongs in an adapter.

## Limits

- No real provider has been run. Two synthetic agents and a local stand-in for a model server were used.
- The "Reasons" test separates watching from entry with the conditions stored for the strategy. Reading the shared library has its own permission and test: [KNOWLEDGE.md](KNOWLEDGE.md).
- Lesson pictures reach the agent as a name and caption. Picture reading is tested with a generated chart.
- Agents work with single 15-minute strategies. Combined strategies are refused with a clear reason.
- One worker serves everyone. The built-in rules run first, and an answer over 60 seconds is not acted on in a live session.

## Release checks

| Check | Test in `worker/tests/test_agents.py` |
| --- | --- |
| Two owners; the browser cannot forge results or read another owner | `test_the_website_cannot_forge_evidence_or_read_other_owners` |
| Both workspaces, both identities, the same requirements | `test_both_agents_take_the_same_five_tests…`, `test_the_same_checks_apply_to_real_providers…` |
| Withdrawal during a request, and with an order waiting | `test_withdrawal_while_the_agent_is_thinking`, `test_withdrawal_with_an_order_waiting` |
| Expired, superseded, wrong market, changed model or risk | `test_only_a_current_permission…`, `test_expired_evidence…`, `test_a_changed_risk_policy…` |
| A restart multiplies nothing | `test_a_restart_never_repeats_a_trade_or_a_profit`, `test_a_question_that_may_have_been_billed_is_never_repeated` |
| Protected exits | `test_withdrawal_keeps_the_open_position_protected` |
| Times, ledger and reasons of one controlled session | `test_a_controlled_session_reconciles` |
| The database refuses an order without permission | `test_the_database_itself_refuses_an_unapproved_order` |
| Same conditions, and an agent that drops out is reported | `test_a_comparison_*` |
| History outlives a sandbox reset | `test_history_outlives_a_sandbox_reset_and_cannot_be_deleted` |
| The whole path with the owner's buttons, both languages, desktop and phone | `web/e2e/agents.spec.ts` |
