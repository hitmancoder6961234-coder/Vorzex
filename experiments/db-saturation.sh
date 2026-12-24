#!/usr/bin/env sh
# usage: ./db-saturation.sh <seconds>
# Starts a disposable Postgres with max_connections=20 and opens 25 idle sessions against it.
# Register a Vorzex service (kind=database) with a health URL of an app using this DB to see dependency effects.
set -eu
SECS=${1:-600}
docker run -d --rm --name vorzex-exp-pg -e POSTGRES_PASSWORD=exp -p 127.0.0.1:55432:5432 postgres:16-alpine -c max_connections=20
sleep 8
echo "start: $(date -u +%FT%TZ)"
for i in $(seq 1 25); do
  docker exec -d vorzex-exp-pg psql -U postgres -c "select pg_sleep(${SECS})" || true
done
sleep "$SECS"
docker logs vorzex-exp-pg 2>&1 | grep -i "connection slots" | tail -3 || true
docker stop vorzex-exp-pg
echo "end:   $(date -u +%FT%TZ)"
