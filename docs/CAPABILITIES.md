# Capability matrix · مصفوفة القدرات

Status words used in every document: **مقترح** proposed · **منفّذ** implemented · **مختبر محليًا** tested here, with simulators or local data · **متحقق فعليًا** verified against the real provider · **متعذر** not possible now, with the reason.

**No row is «متحقق فعليًا» yet.** Every external provider was tested only against an isolated simulator written from its public documentation (reviewed 2026-12-22). Real replies can differ.

## Platforms

| Platform | What works in the code | Tested with a simulator | Real provider | What is missing |
| --- | --- | --- | --- | --- |
| OpenAI | Key check, model list, chosen model with its price, costed calls within a budget | مختبر محليًا | غير متحقق | Your key, a price and a budget. The key check itself is free of charge by design. |
| SAHMK (API) | Quote with its time, daily and intraday candles when the plan has them | مختبر محليًا | غير متحقق | Your key. 5-minute candles depend on your plan. |
| SAHMK (MCP) | Sign-in with PKCE, tool discovery, one safe read, reading tools only | مختبر محليًا | غير متحقق | Sign-in from a public https address, perhaps a registered app id |
| Tasilab | Market status, quote time and delay, paper wallet balance (read only) | مختبر محليًا | غير متحقق | Your key |
| TradingView (MCP) | Sign-in, reading tools for personal use. Blocked from schedules, learning and orders. | مختبر محليًا | غير متحقق | Sign-in from a public https address |
| Alpaca Paper | Paper account check, US candles. A live key is refused. | مختبر محليًا | غير متحقق | Paper key id and secret |
| TradingLab simulator | Paper orders, fees, slippage, risk limits, ledger | مختبر محليًا | Not needed | Nothing |
| Custom provider | MCP discovery, or an API with a field map | مختبر محليًا | غير متحقق | Its https address |
| CSV file | Import of real candles with time and price checks | مختبر محليًا | Not needed | A file you may use |
| Signed alerts (webhook) | Signature, age and repeat checks. An alert never becomes an order. | مختبر محليًا | غير متحقق | A public address |
| Alpha Feed, Beta Feed | Synthetic prices for two markets, with scripted gaps, conflicts and outages | مختبر محليًا | Never real | Nothing |
| Real broker, read only | Interface only | مقترح | متعذر | A separate decision |
| Real broker, orders | Deliberately absent. The server and the database both refuse. | Refusal is مختبر محليًا | متعذر | Outside this scope |

## Lessons and assignments

| Ability | Status | Limit |
| --- | --- | --- |
| Import many TXT, MD, SRT and VTT files at once | مختبر محليًا | PDF, Word and web pages must be saved as text first |
| Pictures and recordings beside a passage, with a time | مختبر محليًا | For people only. The agent does not see pictures or hear recordings, and nothing is transcribed. |
| Rules from the whole of a long lesson | مختبر محليًا with a simulated extractor | A real model needs your key and a budget |
| Written assignments in Arabic and English | مختبر محليًا | Six kinds of job in listed wordings. Other wordings need a model with a budget, and your confirmation. |

## Agents

| Ability | Status | Limit |
| --- | --- | --- |
| Five tests, owner permission and own paper account for every agent | مختبر محليًا | Two synthetic agents and a stand-in model server |
| Fair comparison and permanent history | مختبر محليًا | Synthetic prices |
| Shared library: both collections, search in two languages, reading by API and MCP, retrieval history | مختبر محليًا | Imported and read in full from the real files in a throwaway database. The owner's own import and approval are still to do |
| Library test for every allowed agent | مختبر محليًا | Synthetic agents prove the test works, not that a model understands |
| A real model as an agent | غير متحقق | Needs your key, its prices and an approved budget |

Details: [AGENT_RUNTIME.md](AGENT_RUNTIME.md) and [KNOWLEDGE.md](KNOWLEDGE.md).

## Markets

| Market | Status | Note |
| --- | --- | --- |
| Oasis, Harbor (synthetic) | مختبر محليًا | Different time zones, currencies, weekends, holidays and a daylight-saving change |
| Saudi Exchange and the other real markets listed in the app | منفّذ | Hours are entered but marked "needs verification". Official holidays and early closes are not loaded, so confirm them before the first live session. |

## Learning and profit

| Claim | Status | Why |
| --- | --- | --- |
| The agent follows the teacher's method | غير متحقق | The transcripts are available, but no real model has read them and no interpretation has an approved measurable rule. |
| The method is profitable | متعذر | No real market data was provided. Sandbox results are synthetic. |
