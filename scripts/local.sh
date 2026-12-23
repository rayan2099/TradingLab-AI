#!/usr/bin/env bash
# Runs the whole platform on this machine: database migrations, website and background worker.
# Needs Node 20.9+, Python 3.12+, psql, and either Docker or your own PostgreSQL 16 (set ADMIN_DATABASE_URL in .env).
set -euo pipefail
cd "$(dirname "$0")/.."
secret() { python3 -c 'import secrets; print(secrets.token_hex(32))'; }

if [[ ! -f .env ]]; then
  pw=$(secret)
  umask 077
  cat > .env <<ENV
ADMIN_DATABASE_URL=${ADMIN_DATABASE_URL:-postgres://postgres:$pw@127.0.0.1:54329/postgres}
TL_LOCAL_DB_PASSWORD=$pw
AUTH_MODE=local
COOKIE_SECURE=false
SESSION_SECRET=$(secret)
WEBHOOK_MASTER_SECRET=$(secret)
CONNECTION_KEY=$(secret)
ENV
  echo "wrote .env (private, ignored by Git)"
fi
grep -q '^CONNECTION_KEY=' .env || echo "CONNECTION_KEY=$(secret)" >> .env
set -a; . ./.env; set +a
export PUBLIC_URL="${PUBLIC_URL:-http://localhost:${PORT:-3000}}"
at="${ADMIN_DATABASE_URL#*@}"; at="${at%/*}"
export WEB_DATABASE_URL="${WEB_DATABASE_URL:-postgres://tl_web:$TL_LOCAL_DB_PASSWORD@$at/${TL_DB_NAME:-tradinglab}}"
export WORKER_DATABASE_URL="${WORKER_DATABASE_URL:-postgres://tl_worker:$TL_LOCAL_DB_PASSWORD@$at/${TL_DB_NAME:-tradinglab}}"

if ! psql "$ADMIN_DATABASE_URL" -qtc 'select 1' >/dev/null 2>&1; then
  command -v docker >/dev/null || { echo "PostgreSQL is not answering and Docker is not installed. Set ADMIN_DATABASE_URL in .env." >&2; exit 1; }
  docker compose up -d --wait db
fi
scripts/db-setup.sh

[[ -d worker/.venv ]] || python3 -m venv worker/.venv
worker/.venv/bin/pip install -q -e worker
[[ -d web/node_modules ]] || npm --prefix web ci --no-audit --no-fund
[[ "${1:-}" == "--no-build" ]] || npm --prefix web run build

(cd worker && exec .venv/bin/python -m tradinglab.main) & w=$!
(cd worker && exec .venv/bin/python -m tradinglab.knowledge_server) & k=$!   # lesson tools for outside agents, this machine only
(cd web && exec node_modules/.bin/next start -H 127.0.0.1 -p "${PORT:-3000}") & s=$!
trap 'kill $w $s $k 2>/dev/null; wait' EXIT
echo "open http://localhost:${PORT:-3000}  (Ctrl+C stops everything)"
while kill -0 $w 2>/dev/null && kill -0 $s 2>/dev/null; do sleep 1; done
