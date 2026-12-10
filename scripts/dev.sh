#!/usr/bin/env bash
# One-command dev: start raah compose services, wait for postgis, apply migrations, then run the API.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/env.sh
docker compose -p raah up -d postgis osrm vroom minio mailpit
cid=$(docker compose -p raah ps -q postgis)
status=unknown
for _ in $(seq 1 30); do
  status=$(docker inspect -f '{{.State.Health.Status}}' "$cid" 2>/dev/null || echo unknown)
  [ "$status" = healthy ] && break
  sleep 2
done
if [ "$status" != healthy ]; then
  echo "PostGIS did not become healthy within 60s (status: $status). See: docker compose -p raah logs postgis" >&2
  exit 1
fi
pnpm --filter @raah/db migrate up   # forward-only; no-op when up to date
exec pnpm --filter @raah/api dev
