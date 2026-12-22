#!/usr/bin/env bash
# Creates (or recreates with --reset) the local database and applies every migration in order.
# ADMIN_DATABASE_URL must point at a server you own, e.g. postgres://postgres@127.0.0.1:54329/postgres
set -euo pipefail
cd "$(dirname "$0")/.."
: "${ADMIN_DATABASE_URL:?set ADMIN_DATABASE_URL}"
DB="${TL_DB_NAME:-tradinglab}"
: "${TL_LOCAL_DB_PASSWORD:?set TL_LOCAL_DB_PASSWORD (any local-only value)}"
case "$ADMIN_DATABASE_URL" in *supabase.co*|*supabase.com*) echo "refusing: this script is for local databases" >&2; exit 2;; esac
[[ "${1:-}" == "--reset" ]] && psql "$ADMIN_DATABASE_URL" -qc "drop database if exists \"$DB\" with (force)"
psql "$ADMIN_DATABASE_URL" -qtc "select 1 from pg_database where datname='$DB'" | grep -q 1 || psql "$ADMIN_DATABASE_URL" -qc "create database \"$DB\""
TARGET="${ADMIN_DATABASE_URL%/*}/$DB"
psql "$TARGET" -qc "create table if not exists public._local_migrations(name text primary key)"
for f in supabase/migrations/*.sql; do
  n=$(basename "$f")
  if ! psql "$TARGET" -qtc "select 1 from public._local_migrations where name='$n'" | grep -q 1; then
    psql "$TARGET" -v ON_ERROR_STOP=1 -q --single-transaction -f "$f" -c "insert into public._local_migrations values ('$n')" >/dev/null
    echo "applied $n"
  fi
done
psql "$TARGET" -v ON_ERROR_STOP=1 -q -f supabase/local_auth.sql
psql "$TARGET" -v ON_ERROR_STOP=1 -q -v pw="$TL_LOCAL_DB_PASSWORD" <<<"alter role tl_web password :'pw'; alter role tl_worker password :'pw';"
echo "database $DB ready"
