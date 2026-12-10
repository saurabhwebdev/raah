#!/usr/bin/env bash
# `pnpm test:db`: migrate DATABASE_URL (a throwaway database) to the latest schema, run
# tests/schema/schema_test.sql on it, then run the migration suite (test/*.db.test.ts), which
# creates and drops its own databases through TEST_DATABASE_ADMIN_URL.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${DATABASE_URL:?DATABASE_URL must point at a throwaway database}"
pnpm run migrate up
psql -v ON_ERROR_STOP=1 -q -d "$DATABASE_URL" -f ../../tests/schema/schema_test.sql
if [ -n "${TEST_DATABASE_ADMIN_URL:-}" ]; then
  pnpm exec vitest run -c vitest.db.config.ts
else
  echo "TEST_DATABASE_ADMIN_URL not set: skipping the migration suite (CI always sets it)" >&2
fi
