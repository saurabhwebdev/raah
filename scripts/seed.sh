#!/usr/bin/env bash
# `pnpm seed`: load .env, then run the db seed.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/env.sh
exec pnpm --filter @raah/db seed
