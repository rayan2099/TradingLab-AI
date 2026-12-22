# TradingLab AI

**Independent, evidence-driven Saudi equity research platform.**

TradingLab AI is a fresh-start research project: one orchestrating AI agent, a transparent learning library, an interactive dashboard, and a reproducible research pipeline. The platform focuses on understanding and testing Abu Abdullah's trading methodology on newly sourced market data, not importing the previous TradingLab implementation or its historical datasets.

## Mission

1. Acquire and catalogue original methodology sources with clear attribution, provenance, versions, and licensing.
2. Convert verified lessons into explainable, reviewable rules, preserving original Arabic terminology and meaningful exceptions.
3. Research TASI securities using independently sourced weekly, daily, hourly, 15-minute and 5-minute market data.
4. Design and evaluate candidate strategies with realistic execution assumptions, transaction costs, and time-ordered out-of-sample tests.
5. Track research evidence, uncertainty, agent activities, budget, and progression toward measurable outcomes.
6. Make the library understandable to a human learner, not just machine-readable.

**No return or win-rate guarantees.** Research, paper trading and eventual live execution are separate authorization stages. No automated live order placement in the initial scope.

## Planned architecture

- **UI:** Next.js, TypeScript and a responsive Arabic-first dashboard.
- **Backend:** authenticated server-side endpoints and worker jobs.
- **Persistence:** PostgreSQL (e.g. Supabase) for sources, lessons, rules, agent runs, experiments and decisions.
- **Research:** Python for market data validation, feature engineering and backtesting.
- **AI agent:** configurable model provider; tool permissions and spend limits; activity trail with source citations.
- **Hosting:** GitHub for source history and review; Vercel for the dashboard; suitable worker hosting for long-running research.
- **Data:** select and license independent market data feeds; never silently substitute legacy datasets.

## Dashboard sections

| Section | Purpose |
| --- | --- |
| Overview | Progress toward evidence-based acceptance gates and outstanding work |
| Agent workspace | Current tasks, tool calls, traces, costs and verifications |
| Knowledge library | Source documents, lessons, terminology, rules and learning explanations |
| Market data | Symbol coverage, timeframes, ingestion status and quality |
| Strategy lab | Backtests, costs, walk-forward and out-of-sample results |
| Governance | Roles, credentials, approvals, audit records and risk limits |

## Ground rules

- Distinguish **proposed**, **implemented**, **tested** and **verified** status.
- A claimed strategy must include dataset coverage, methodology, cost assumptions, reproducible code, and out-of-sample evidence.
- Prevent look-ahead and survivorship bias; disclose data gaps and uncertainty.
- Do not confuse a summary with proof that the original lesson/source is preserved.
- Keep secrets and API tokens off GitHub; use environment variables and private service configuration.
- Treat all uploaded lessons and market files as untrusted inputs; validate and retain source provenance.
- Keep one agent as the coordinator, rather than fragmenting the product into many competing agent personalities.

## Project workflow

**Problem → Proposed solution → Implementation / owner → Verification evidence → Documentation**

The README establishes the baseline. The product dashboard, data connectors, and AI tools are not yet implemented.

## First milestones

- [x] Create a clean GitHub repository
- [x] Establish the mission and repository README
- [ ] Scaffold an Arabic-first Next.js dashboard with real navigation and honest empty states
- [ ] Create the schema and library import/review pipeline
- [ ] Define market-data licensing and ingestion connectors
- [ ] Implement the single agent's bounded tools and audit trail
- [ ] Add reproducible backtesting and acceptance gates
- [ ] Deploy a preview to Vercel, run automated checks and user acceptance testing

## Repository

https://github.com/rayan2099/TradingLab-AI
