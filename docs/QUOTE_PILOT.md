# Delayed Saudi quote pilot (Sahmk Free)

A paper-only experiment beside the normal candle-based trading engine. Its aim is to exercise collection, decisions, sizing, order requests, subsequent observations, simulated fills and accounting on actual delayed quotes. It is **not a validated strategy** and does not claim to implement the Abu Abdullah or RAY lessons. It uses an explicitly illustrative price-change probe. The main account, strategy approvals, agent history and live-order lock are unchanged. Pilot history is separate and independently displayed.

## Start

Update `main` and restart `bash scripts/local.sh` from the same checkout, outside a running test: a restart loses the readings of that time. The migrations are additive. Do not reset the database or reimport lessons.

On **Trade Today** (`/work/trade?market=XSAU`) choose the delayed price test, a day within seven days, the capital and the limits, then start. The user must have the Saudi primary Sahmk API and the internal paper wallet; the form adds the paper account and the approved limits when they are missing. No shares are chosen: the Scanner searches the market lists (below). The day is shown live on the **Trading Desk** (`/work/desk?market=XSAU`). The log is on the same page and under **Opportunities & Watchlists → Delayed price test**. The local worker must stay running. The date is explicit because the exchange holiday calendar is not fully verified. No quote request is made on Friday/Saturday or on a recorded holiday.

## What the Scanner searches

The free plan allows 100 requests a day, one share per quote request, and offers no candles or bulk quotes. Its market lists carry up to 50 shares with prices in one request, so each reading asks for three: most traded by value, by volume, and top gainers on TASI. If the share being held or bought is in none of them, its own price is asked for too. That is at most four requests a reading and 84 on a full day. On 2026-12-29 at 10:47 the three lists held 101 different shares.

- The day's quota is shared with every other use of the key. The day ends as incomplete when it is used up, the key is refused or the connection is stopped; another failed request only leaves its list out of that reading.
- A share qualifies when it rose at least 0.3% since the previous reading (at most 25 minutes of market time earlier), its reported volume did not fall, and at least SAR 5 million (price times volume) has traded today. The strongest qualifying rise is taken first; if limits or lot size refuse it, the next two are tried.
- A share that was not in the lists at the previous reading has no earlier price and cannot qualify yet.
- Thresholds are test settings, not findings, and rising shares are not claimed to keep rising.
- Tests armed before this change have `universe = 'fixed'` and keep their three shares (1120, 2010, 2222).

## Timing and constraints

- Riyadh market session 10:00–15:00. Poll at 10:15, 10:30, …, 15:15, 21 readings on a normal session. Use the documented `data_mode=delayed` parameter. External usage shares the same account quota; the experiment stops on a quota error. Missed slots are skipped; reservations are committed before network calls so interrupted requests cannot be duplicated.
- Validate provider symbol, delayed marker, actual market timestamp, price and data freshness. Store the receipt time separately; duplicates and older quote timestamps do not lead to decisions. Individual prices and cumulative volume are never treated as OHLCV nor interpolated.
- The explicitly test-only strategy requests a buy after a 0.3% sampled price rise, subject to a nondecreasing reported cumulative volume if available, capital and current risk policy. A 1% indicative stop and 2R target exercise the exit workflow. Only one round trip is allowed. No AI API calls.
- Fills require a subsequent observed price with market timestamp at or after the receipt timestamp of the order request. Fees and slippage are applied. The risk engine rechecks entry sizing. Exit requests are triggered by an observed stop, target, limit breach or time cutoff. No simulated fills at or after 15:00 receipt time. A position without an eligible closing observation is marked unresolved, never given an invented exit. Sparse delayed prices cannot guarantee stops or actual market execution.
- Emergency stop, missing connections and risk policy failures halt the pilot or block decisions. The separate virtual cash is the amount entered in Trade Today, or the main paper cash balance when none is given; the normal ledger is not altered.
- Current results are displayed only in the test's own log and on Today, not mixed with validated strategy or model performance.
