#!/bin/sh
# Rehearse the upgrade on a COPY of your data.
#
#   scripts/rehearse-upgrade.sh path/to/dump
#
# The dump comes from pg_dump on your real database, either plain SQL or
# custom format (-Fc). Nothing here connects to your real database: the dump
# is loaded into a throwaway Postgres in Docker (127.0.0.1:54330), the current
# code upgrades it, and the report shows row counts before and after and that
# users, networks and history still read back. The container is removed at
# the end, pass or fail.
#
# To take the dump (run on the database host, not here):
#   docker compose exec postgres pg_dump -U korechat -Fc korechat > korechat.dump
set -eu
dump=${1:-}
[ -n "$dump" ] && [ -f "$dump" ] || { echo "usage: $0 path/to/dump" >&2; exit 2; }
name=kc-rehearsal
docker rm -f $name >/dev/null 2>&1 || true
docker run -d --name $name -e POSTGRES_USER=korechat -e POSTGRES_PASSWORD=rehearse \
  -p 127.0.0.1:54330:5432 postgres:16-alpine >/dev/null
trap 'docker rm -f $name >/dev/null 2>&1' EXIT
until docker exec $name pg_isready -U korechat >/dev/null 2>&1; do sleep 1; done
sleep 2
echo "loading $dump into the throwaway database..."
if head -c 5 "$dump" | grep -q PGDMP; then
  docker exec -i $name pg_restore -U korechat -d korechat --no-owner --no-privileges <"$dump" 2>&1 | tail -5 || true
else
  docker exec -i $name psql -q -U korechat -d korechat <"$dump" 2>&1 | grep -i error | head -5 || true
fi
echo "upgrading with the current code..."
REHEARSE_DSN='postgres://korechat:rehearse@127.0.0.1:54330/korechat?sslmode=disable' \
  go test -count=1 -v -run TestRehearseUpgrade ./internal/store 2>&1 | grep -v "migrations OK"
