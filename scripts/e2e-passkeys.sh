#!/usr/bin/env bash
# Passkeys, end to end: the real server, a real browser with a virtual
# authenticator, and a throwaway database that is dropped at the end.
#
#   TEST_DATABASE_URL='postgres://korechat:test@127.0.0.1:54329/postgres?sslmode=disable' \
#     scripts/e2e-passkeys.sh
#
# The database must be on this machine, in a Docker container (name in
# E2E_PG_CONTAINER, default kc-testpg), the same one the Go tests use. Nothing
# else is touched. Needs Go, Node and Playwright's Chromium.
set -euo pipefail
cd "$(dirname "$0")/.."
url=${TEST_DATABASE_URL:-}
[[ $url =~ ^postgres://[^@]+@(127\.0\.0\.1|localhost)[:/] ]] || { echo "TEST_DATABASE_URL must point at a database on this machine" >&2; exit 2; }
container=${E2E_PG_CONTAINER:-kc-testpg}
user=$(sed -E 's#^postgres://([^:@]+).*#\1#' <<<"$url")
db="kc_e2e_$(date +%s)_$$"
tmp=$(mktemp -d)
psql_() { docker exec "$container" psql -U "$user" -d postgres -qv ON_ERROR_STOP=1 -c "$1"; }
cleanup() { psql_ "DROP DATABASE IF EXISTS $db WITH (FORCE)" >/dev/null 2>&1 || true; rm -rf "$tmp"; }
trap cleanup EXIT
psql_ "CREATE DATABASE $db"
go build -o "$tmp/server" ./cmd/server
base=${url%%\?*}; base=${base%/*}
cd frontend
E2E_SERVER="$tmp/server" E2E_DB="$base/$db?sslmode=disable" node scripts/e2e-passkeys.mjs
