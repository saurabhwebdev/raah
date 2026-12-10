#!/usr/bin/env bash
# Applies the schema to a fresh database and runs tests/schema/schema_test.sql.
# Uses the standard PG* env vars (PGHOST, PGUSER, ...) or DATABASE_URL; PGDATABASE must be a throwaway db.
set -euo pipefail
cd "$(dirname "$0")/../../.."
target=(); [ -n "${DATABASE_URL:-}" ] && target=(-d "$DATABASE_URL")
psql -v ON_ERROR_STOP=1 -q "${target[@]}" -f docs/build-pack/02-schema.sql
psql -v ON_ERROR_STOP=1 -q "${target[@]}" -f tests/schema/schema_test.sql
