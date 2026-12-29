# The owner's day

One home page, **Today**, five steps in a fixed order, and the same five steps in a strip at the top of every other page. The strip has one button, "Next", which always opens the page where the next thing is done.

| Step | Needs the owner when | Done when | Where |
| --- | --- | --- | --- |
| 1 Check | The engine is down, a market data feed fails, an emergency stop is on, a task is blocked or failed within a day, or a loud alert is unread | None of these | Today |
| 2 Prepare | No feed or no strategy that passed evaluation; or nothing is scheduled and no session has run | A session is scheduled, running or finished | Trade Today |
| 3 Follow | A session is running | It ended | Trading Desk |
| 4 Review | A finished session has no conclusion, whatever day it is from | The owner saved one today and none is left | The session page |
| 5 Improve | A follow-up is due or late | None is due after a review | Today |

- The first step that needs the owner is the current one. When none does, the page says either that the day is done or that the next session is still to come.
- Nothing expires at midnight. An unreviewed session and an unfinished follow-up return the next day, and a follow-up shows how many days late it is.
- A data gap inside a session is looked at in its review and does not send the owner back to step 1.
- "Today" follows the browser's time zone.
- Reviews and follow-ups are the owner's notes. The worker has no access to these tables, so no agent or rule reads them. A sandbox reset removes the sandbox ones only.

## Trade Today

The first block on the home page and the second page in the menu. In one form the owner sets the market, when the agent trades, the capital, the risk limits and the strategy, then presses one button.

- **When:** the next session following the market, once or every trading day until stopped; or now, on a past day. In the sandbox a past day is a practice day with made-up prices.
- **Capital** is paper money. The account's cash is moved to the amount set, as a deposit or withdrawal in the ledger. It cannot change while a position or order is open. A market without an account gets one, with the fees shown in the form.
- **Limits** become a new approved version only when something changed. For a market without limits the form suggests some, and pressing start approves them.
- **Strategy:** only versions that passed evaluation for that market. The database checks again.
- Everything is saved together or not at all. The same press sent twice is one start. A start is refused during an emergency stop, while a session runs in that market, or when its schedule belongs to another agent.
- **Stop** cancels the schedule. A running session ends at once if nothing is open; otherwise it goes on to protect the open position, and the emergency stop blocks new trades meanwhile. A market has one live session a day, so a stopped one is not reopened until the next trading day.
- **Log:** every start with the settings that applied, the sessions it opened, their result, each step the agent took with its reason, and the owner's own commands. Settings of a past start cannot be edited, and the worker cannot read them.

There is still no broker and no real order. Code: `web/src/lib/trade.ts`, `web/src/components/pages/trade.tsx`, `supabase/migrations/20261224000200_trade_today.sql`.

## Delayed Saudi price test

In the real workspace, for the Saudi market, Trade Today also offers the test described in `QUOTE_PILOT.md`. It needs no strategy, so it can run before one has passed evaluation. It is a fixed rule on free prices that are 15 minutes late, and it only checks the pipeline.

- The form takes the day, the capital and the limits. The capital is virtual cash of that test: the account and its ledger do not move. Pressing start approves the limits and opens the paper account if there is none. No shares are chosen: the Scanner searches the market lists. The running day is shown live on the Trading Desk.
- The form names what is missing (Sahmk API as the main Saudi feed, the simulator as the paper wallet) and links to it. A data age limit under 18 minutes is refused, because every free price would be too old for it.
- Each day can hold one test. A stopped test is final for that day.
- On Today a waiting test completes Prepare, a running one is shown under Follow, and a finished one completes Follow. It never asks for a review and never appears on the road to profitability.
- The log keeps every order, fill, fee and price that was read, with refused prices and the reason.

Code: `web/src/lib/quote-pilot.ts`, `web/src/components/pages/quote-pilot.tsx`. Tests: `web/e2e/quote-pilot.spec.ts`.

## Road to profitability

For each market five checks: success criteria approved by the owner, the final held-out test, enough paper trades, positive net after costs, drawdown within the limit. Only paper trades of the main account in live-monitored sessions count. Practice sessions, replays and everything in the sandbox are shown apart and never count. The figures are not judged before the sample reaches the owner's minimum. When every check is met the page says the paper evidence meets the criteria, that this guarantees nothing, and that real money is a separate decision.

Logic: `web/src/lib/day-path.ts` (pure, tested in `web/tests/day.test.ts`). Data: `web/src/lib/today.ts`. Tables: `supabase/migrations/20261224000100_daily.sql`.
