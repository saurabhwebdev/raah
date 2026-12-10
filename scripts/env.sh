# Sourced by dev.sh and seed.sh: load .env and make sure DATABASE_URL is set (no hard-coded credentials).
[ -f .env ] || { echo "Missing .env: run 'cp .env.example .env' and set POSTGRES_PASSWORD." >&2; exit 1; }
set -a
. ./.env
set +a
if [ -z "${DATABASE_URL:-}" ]; then
  : "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD (or DATABASE_URL) must be set in .env}"
  enc=$(node -e 'process.stdout.write(encodeURIComponent(process.env.POSTGRES_PASSWORD))')
  # Compose publishes PostGIS on 127.0.0.1:5434; user/db are raah/raah (see docker-compose.yml healthcheck).
  DATABASE_URL="postgres://${POSTGRES_USER:-raah}:${enc}@127.0.0.1:5434/${POSTGRES_DB:-raah}"
  export DATABASE_URL
fi
export PORT="${PORT:-3010}"
