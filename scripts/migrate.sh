#!/usr/bin/env bash
# `pnpm migrate [up]`: load .env, then apply pending migrations from packages/db/migrations (forward-only).
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/env.sh
[ $# -eq 0 ] && set -- up
exec pnpm --filter @raah/db migrate "$@"
