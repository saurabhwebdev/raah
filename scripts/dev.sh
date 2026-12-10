#!/usr/bin/env bash
# One-command dev: start raah compose services, wait for postgis, then run the API.
set -euo pipefail
cd "$(dirname "$0")/.."
[ -f .env ] || { echo "Missing .env: run 'cp .env.example .env' and set POSTGRES_PASSWORD." >&2; exit 1; }
docker compose -p raah up -d
for _ in $(seq 1 30); do
  [ "$(docker inspect -f '{{.State.Health.Status}}' raah-postgis-1 2>/dev/null)" = healthy ] && break
  sleep 2
done
exec pnpm --filter @raah/api dev
