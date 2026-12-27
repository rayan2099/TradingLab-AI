# Delayed Saudi quote pilot (Sahmk Free)

A paper-only experiment beside the normal candle-based trading engine. Its aim is to exercise collection, decisions, sizing, order requests, subsequent observations, simulated fills and accounting on actual delayed quotes. It is **not a validated strategy** and does not claim to implement the Abu Abdullah or RAY lessons. It uses an explicitly illustrative price-change probe. The main account, strategy approvals, agent history and live-order lock are unchanged. Pilot history is separate and independently displayed.

## Start

Fetch the pilot branch with `git fetch origin`, switch to `dev/quote-paper-pilot` with `git switch dev/quote-paper-pilot`, and restart `bash scripts/local.sh` from the same checkout. The migration is additive. Do not reset the database or reimport lessons.

On **Trade Today** (`/work/trade?market=XSAU`) choose the delayed price test, a day within seven days, the capital and the limits, then start. The user must have the Saudi primary Sahmk API and the internal paper wallet; the form adds the three test symbols (1120, 2010, 2222), the paper account and the approved limits when they are missing. The log is on the same page and under **Opportunities & Watchlists → Delayed price test**. The local worker must stay running. The date is explicit because the exchange holiday calendar is not fully verified. No quote request is made on Friday/Saturday or on a recorded holiday.

## Timing and constraints

- Riyadh market session 10:00–15:00. Poll at 10:15, 10:30, …, 15:15, at most three single-symbol requests per batch and 63 attempts on a normal session. Use the documented `data_mode=delayed` parameter. External usage shares the same account quota; the experiment stops on a quota error. Missed slots are skipped; reservations are committed before network calls so interrupted requests cannot be duplicated.
- Validate provider symbol, delayed marker, actual market timestamp, price and data freshness. Store the receipt time separately; duplicates and older quote timestamps do not lead to decisions. Individual prices and cumulative volume are never treated as OHLCV nor interpolated.
- The explicitly test-only strategy requests a buy after a 0.3% sampled price rise, subject to a nondecreasing reported cumulative volume if available, capital and current risk policy. A 1% indicative stop and 2R target exercise the exit workflow. Only one round trip is allowed. No AI API calls.
- Fills require a subsequent observed price with market timestamp at or after the receipt timestamp of the order request. Fees and slippage are applied. The risk engine rechecks entry sizing. Exit requests are triggered by an observed stop, target, limit breach or time cutoff. No simulated fills at or after 15:00 receipt time. A position without an eligible closing observation is marked unresolved, never given an invented exit. Sparse delayed prices cannot guarantee stops or actual market execution.
- Emergency stop, missing connections and risk policy failures halt the pilot or block decisions. The separate virtual cash is the amount entered in Trade Today, or the main paper cash balance when none is given; the normal ledger is not altered.
- Current results are displayed only in the test's own log and on Today, not mixed with validated strategy or model performance.
