# Shared knowledge library

Two private collections live in one library. **AA** is Abu Abdullah's method and the foundation. **RAY** is complementary. Agents the owner allows can read the approved excerpts of both. The lessons themselves are never in this repository: the owner imports them from their own folder into their own database.

## Import

Start the platform once with `scripts/local.sh`, create your account, then:

```bash
scripts/import-library.sh <your folder> --both
```

The folder holds `AbuAbdullah.sqlite`, `RAY.sqlite` and `hashes.json`. The importer checks the checksums, writes everything in one transaction, counts what arrived and finds every quote again at its exact place in the stored text. A second run changes nothing. `--check` only reads the files, and `--space sandbox` imports into the sandbox. With several accounts set `LIBRARY_OWNER_EMAIL`. It adds to a library that the package's own importer filled, without duplicates.

| | AA | RAY | Together |
| --- | --- | --- | --- |
| Lessons | 5 | 23 | 28 |
| Knowledge units | 49 | 252 | 301 |
| Entries | 54 | 275 | **329** |
| Exact citations | 125 | 369 | **494** |
| Relationships | 141 | 990 | 1,131 |
| Case studies / proposed experiments | none | 40 / 168 | 40 / 168 |

**What stays out.** The AA file also holds 883 archived messages and 8 supervisory decisions. They are counted to prove the file is whole and never written to the database, so no page or agent can reach them. Proposed experiments are shown as "not run", and are not part of what agents receive.

**What each unit rests on** is stored and shown beside it: a rule as reported (R), an observation (O), an exception or ambiguity (E), a hypothesis (H), an engineering implication no teacher stated (G), the teacher's words as transcribed automatically (T), or a preliminary TradingLab interpretation that is not a quotation (I). The gaps in RAY lessons 1, 9 and 16 are shown where they matter.

## From library to agent

1. **Approve.** Library, "Shared library": state your right to use the text and approve the collection, or review entries one by one. Everything arrives as "pending" with unknown rights, and nothing is released before that.
2. **Test.** The agent version passes the learning test, like any other ([AGENT_RUNTIME.md](AGENT_RUNTIME.md)).
3. **Allow.** Agents Performance, "What agents may study": choose the lessons. This is separate from permission to trade on paper, holds for this tested version only, and can be withdrawn at any time.
4. **Read.** Every door leads to the same code, checks and receipts:

| Door | How |
| --- | --- |
| Inside the platform | "Start a study session". Works with any provider, native tool calling or not. |
| HTTP API | `POST http://127.0.0.1:8787/v1/sessions`, then `POST /v1/tools/<name>` with the header `Study-Session` |
| MCP (streamable HTTP) | `http://127.0.0.1:8787/mcp` |

The API and MCP need `Authorization: Bearer <key>`. A key is created on the same page, belongs to one agent version and is shown once; the database keeps only its fingerprint. The server listens on this machine only (`KNOWLEDGE_PORT` changes the port).

The tools are `knowledge_search` (Arabic or English), `knowledge_get`, `knowledge_list`, `knowledge_confirm` and `study_finish`. None of them can trade, change a rule or give access. A session lasts 60 minutes and 60 retrievals.

Permission is read again before every single retrieval. Access stops, also inside an open session, when the owner withdraws it, an approved excerpt changes, the agent, its rules or the risk limits change, or the test expires. The library is closed to an agent while it sits a test or replays past days.

## What is recorded

Three facts are kept apart, on Agents Performance, "Knowledge retrieval history":

1. **Retrieved:** which exact excerpts, by which agent version, through which door.
2. **Delivery confirmed:** the server picks a few words from what it sent, and the agent must repeat them.
3. **Used:** the excerpts the agent's conclusion cites. It can only cite what it confirmed.

The history keeps codes, positions and fingerprints, not lesson text. It outlives a sandbox reset and cannot be edited or deleted.

## The library test

The same test for every agent, whatever its provider. The server draws up to three entries from each collection the agent may study and shows only a few words from inside each.

| Part | The agent must |
| --- | --- |
| Find | Search in its own words and point to the excerpt that holds the clue |
| Receive | Repeat the requested words of every delivery |
| Understand | Name the entry, tell foundation from complementary, and pick the condition or limit the text states |
| Apply | Judge new candles by the measurable rules of the baseline |

Every attempt is kept, failures included. An agent that finds nothing, mixes the collections, misreads a limit, skips a confirmation or guesses the candles fails that part, and each of these has a test.

## New strategies

A study may end with one proposal. It becomes a separate strategy whose author is the agent, with the baseline as its parent, and is tested on paper against the unchanged baseline over the same stored data. The baseline keeps its version, and the database refuses to add a RAY unit to it (`TL011`). A proposal never puts itself into use.

## Limits

- **Real models are untested.** The evidence comes from two synthetic agents and a stand-in model server. They follow instructions mechanically, so they prove that delivery, checks and marking work. They do not prove that a language model understands the lessons.
- The 47 AA interpretations have no measurable form yet. "Apply" therefore uses the measurable rules already accepted for the baseline. Turning an interpretation into such a rule is a decision for the owner.
- The AA lessons are automatic transcripts that were not compared with the recordings.
- Checksums prove that text arrived unchanged, not that it is right or profitable.
- A database backup now contains private lessons. Keep it as private as the lessons.

## Checks on the real files

Run on 2026-12-23 in a throwaway local database, by the developer acting as the test owner. The owner's own library was not touched or approved.

| Check | Result |
| --- | --- |
| Import of both collections, then again | 329 entries and 494 exact citations; the second run changed nothing |
| Atlas through MCP (official Python SDK 2.4.1) | Received all 494 excerpts, each identical to the file, 106 of 106 deliveries confirmed |
| Cedar through the HTTP API | The same 494 excerpts, 106 of 106 deliveries confirmed |
| Library test, five draws per agent | Both passed all four parts each time |
| One study per agent | Each proposed its own strategy; the baseline stayed the same |

Automatic tests: `worker/tests/test_study.py`, `worker/tests/test_lesson_access.py`, `web/e2e/library.spec.ts`. They use an invented library, so no lesson text is needed to run them.
