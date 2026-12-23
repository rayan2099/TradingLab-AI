#!/usr/bin/env bash
# Imports the owner's private lesson library into the local database. Keep the folder outside this repository.
# Usage: scripts/import-library.sh <folder> [--both] [--space work|sandbox] [--check]
set -euo pipefail
folder="$(cd "${1:?folder with AbuAbdullah.sqlite and RAY.sqlite}" && pwd)"; shift
cd "$(dirname "$0")/.."
[[ -f .env && -x worker/.venv/bin/python ]] || { echo "Run scripts/local.sh once first." >&2; exit 1; }
set -a; . ./.env; set +a
at="${ADMIN_DATABASE_URL#*@}"; at="${at%/*}"
export WEB_DATABASE_URL="${WEB_DATABASE_URL:-postgres://tl_web:$TL_LOCAL_DB_PASSWORD@$at/${TL_DB_NAME:-tradinglab}}"
worker/.venv/bin/python -m tradinglab.library_import "$folder" "$@"
