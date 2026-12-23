# Operations

## Where each part runs

| Part | Needs | Status |
| --- | --- | --- |
| Website | Any Node host, such as Vercel | منفّذ. Not deployed; that needs the owner's permission. |
| Worker | A host that keeps a Python process running, with outbound https. Vercel is not suitable. | منفّذ. Not deployed. |
| Database | PostgreSQL 16 or Supabase | مختبر محليًا on PostgreSQL 16. Not run on Supabase: the owner chose local for now. |

Settings are listed by name in `.env.example`. The settings page shows the worker's last heartbeat, and late schedules raise an alert.

## Moving to Supabase

1. Create a project, then run `supabase link` and `supabase db push`. The migrations use Supabase's file naming and roles.
2. Set passwords for `tl_web` and `tl_worker` in the SQL editor. Do **not** run `supabase/local_auth.sql`; it is for local sign-in only.
3. Give the website `WEB_DATABASE_URL` (role `tl_web`), `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and leave `AUTH_MODE` empty. Give the worker `WORKER_DATABASE_URL` (role `tl_worker`).
4. Set `CONNECTION_KEY` and `PUBLIC_URL` on both, as in [CONNECTORS.md](CONNECTORS.md).
5. Run the isolated session as the first check, and Supabase's security advisor as the second.

## Migrations

One file per change in `supabase/migrations/`, applied in order and never edited after release. Locally, `scripts/db-setup.sh` applies what is missing, each file in one transaction. On Supabase use `supabase db push`. Take a backup first.

## Backup and restore

```bash
pg_dump -Fc -f tradinglab.dump "$ADMIN_URL/tradinglab"

psql "$ADMIN_URL/postgres" -c 'create database tradinglab_restored'
pg_restore --exit-on-error -d "$ADMIN_URL/tradinglab_restored" tradinglab.dump
```

Restoring on a **new** server also needs the roles `tl_web` and `tl_worker` first: run `create role tl_web login noinherit; create role tl_worker login noinherit;`, then set their passwords. Keep `CONNECTION_KEY` in a separate safe place. A dump without it cannot reveal the saved keys, and cannot use them either. After a library import a dump holds the private lessons too, so store it as privately as the lessons.

Checked on 2026-12-22 on one server: a dump of a test database with 1,086 decisions, 531 audit entries, 357 tasks and 31 sealed keys was restored, and all counts matched.

## Rollback

| What went wrong | Do this |
| --- | --- |
| A bad website or worker release | Redeploy the previous commit. Work in progress continues from its last saved step. |
| A bad migration | Stop the worker, restore the backup into a new database, point both programs at it, then redeploy the previous commit. |
| A strategy version performs badly | Use "Go back to this one" on the strategy page. Nothing is deleted. |
| Something looks wrong in a session | Press the emergency stop in Portfolio and Risk. New paper orders are refused by the engine and by the database. |
| A key may have leaked | Cancel it at the provider first, then replace or disconnect it in settings. |

## After an interruption

The worker saves its place in the same transaction as the work, so a restart repeats nothing. If the database goes away, it waits and reconnects. If one provider goes away, only its markets are affected.
