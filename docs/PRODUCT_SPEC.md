# TradingLab AI — Product specification v0.1

## Product principle

An Arabic-first, technical research dashboard run by **one coordinating AI agent**. The agent orchestrates tools, learns from source materials, inspects fresh TASI market data, and manages reproducible strategy experiments. A human can inspect each claim and the underlying evidence.

## Primary navigation

1. **Overview / الرئيسية** — goal progress, data freshness, accepted knowledge, latest experiments and blockers.
2. **Agent workspace / الوكيل الذكي** — task queue, current stage, logs, invoked tools, token/API costs and approval requests.
3. **Knowledge library / المكتبة المعرفية** — sources, original lessons, extracted rules, concepts, examples, source citations, conflicts, human-readable explanations and review status.
4. **Market / السوق** — securities, ingest coverage, weekly/daily/1h/15m/5m intervals, timezones, missing candles, volume, corporate actions.
5. **Strategy lab / مختبر الاستراتيجيات** — hypotheses, experiment configuration, chronological splits, trading costs, benchmarks, trade ledger, metrics and reproducibility artefacts.
6. **Settings / الإعدادات** — model configuration, connectors, budget caps, permission controls, audit log.

## Single-agent contract

One coordinator with separately permissioned tools: source ingestion, knowledge extraction, market-data retrieval, offline analysis, strategy testing and reporting. It does **not** modify validated source texts without a new revision; it does **not** place live trades by default. Every tool action has a task ID, inputs, output reference, cost and timestamp.

The external model provider can change without losing persisted knowledge, audit history or experiment lineage.

## Library schema (conceptual)

- Source: title, author, origin URL/upload, rights, provenance, checksum and version.
- Lesson: exact source references, Arabic transcript, topic, revision and accessibility status.
- Knowledge unit: type (rule, exception, observation, hypothesis), definition, prerequisites, evidence offsets, confidence and review state.
- Strategy: associated rule versions, assumptions and research status.
- Experiment: dataset snapshot, symbols, timeframe, code hash, parameters, fees, slippage, chronological train/test split, metrics and trade evidence.
- Agent run: mission, task state, tool calls, costs, evidence, approvals and failures.

Missing source content must be marked unavailable, never invented or treated as ingested.

## Metrics and acceptance

**North star:** evidence-supported progress toward a robust, positive *net-of-cost* out-of-sample trading process, not merely a win-rate or an attractive backtest.

Separate acceptance gates:
- Knowledge verified: original passage plus explicit rule and reviewed interpretation.
- Data verified: rights, complete coverage, correct time ordering, quality checks.
- Experiment verified: independent OOS, realistic fees/slippage, leakage and benchmark controls.
- Paper trading verified: forward-only shadow decisions and execution reconciliation.
- Live deployment: separately authorized after risk review; excluded from initial release.

Display gate progress rather than an invented global percentage when no scoring framework is approved.

## UI states

Every integration displays one of: **not configured**, **connected**, **syncing**, **partial**, **error**, **verified**. Empty states must never show made-up trades, P/L or market prices.

## Initial release criteria

Responsive RTL layout, real navigation, accessible components, accurate empty states, basic library CRUD with provenance, agent activity log and settings design. Live providers and trading actions are disabled until explicitly configured and verified.
