# Connections

## Setup for the deployer (once)

Quick Connect refuses to save a key until these are in place. It explains what is missing and never falls back to plain storage. `scripts/local.sh` does all of this for a local run.

| Setting | Website | Worker | Note |
| --- | --- | --- | --- |
| `CONNECTION_KEY` | yes | same value | 64 hex characters: `openssl rand -hex 32`. Keep it in the host's secret store, never in the database, and back it up apart from database backups. If it is lost, every saved key must be entered again. |
| `PUBLIC_URL` | yes | same value | The https address people open. Sign-in returns to `PUBLIC_URL/api/connect/callback`. |
| `OAUTH_CLIENT_ID_SAHMK`, `OAUTH_CLIENT_ID_TRADINGVIEW` | no | if needed | Only when the provider does not accept automatic registration. Register the callback address above with the provider. |
| Outbound https | no | yes | Only the worker contacts providers. |

Changing `CONNECTION_KEY` makes saved keys unreadable. Stop both programs, change it in both, start them, then enter the keys again from the settings page.

## How a key travels

The browser sends the key once. The website encrypts it (AES-256-GCM, tied to that owner, space, connection and address) and has no database right to read it back. The worker opens it, checks it with a harmless read, and keeps it only if that worked. A failed replacement leaves the old key working. Records, logs and pages carry only a reference and a mask.

The worker calls only the hosts listed for that provider, resolves the address itself, refuses private and cloud-metadata addresses, does not follow a redirect with a key, and limits time and reply size.

Saving a connection gives it no role and starts nothing. A connection is used after you assign it to a market or a role.

## Adding a third platform

1. **Choose the shape.** If the platform speaks MCP or offers candles as JSON over https, try *Custom provider* on the settings page first. That needs no code.
2. **Add its template** in a new migration: one row in `tl.providers` with its official domains, fixed addresses, required fields, documentation links and the date you read them. Set `restricted` if its terms forbid automated use.
3. **Teach the worker**, in `worker/tradinglab/connect.py`: how it wants the key (`Link.headers`), which harmless read proves the key works (`check`), its market and test symbol (`MARKET`), and how its candles look (`ApiFeed.fetch`). For MCP, list the allowed reading tools in `MCP_TOOLS`.
4. **Or write a full connector** when the platform is not request-and-reply: one class in `worker/tradinglab/providers.py` with `capabilities`, `check` and `bars`, added to `PROVIDERS`. `bars` must return the time each candle *arrived*, because decisions may use only what had arrived.
5. **Simulate it** in `worker/tradinglab/sim.py`, including a refused key, a used-up quota and an outage.
6. **Name it** in both languages under `provider` in `web/src/i18n/connect.ts`. A test fails if a reason the worker can give has no text.
7. **Test it**: add it to `worker/tests/test_connect.py`, then add its row to [CAPABILITIES.md](CAPABILITIES.md) as «مختبر محليًا». It becomes «متحقق فعليًا» only after a real check, with its date.

The agent, the sessions and the pages need no change.
