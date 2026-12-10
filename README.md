# Raah

Delivery planning and driver app for Indian FMCG distributors: import the day's orders, plan traffic-aware
van routes (shop hours, capacity, shifts, multiple trips), deliver with an offline-first driver app (proof,
partial delivery, payments, failed visits), watch it live and close the day with a cash handover.

**Status:** design and proof-of-concept stage. The product code has not been written yet; this repo holds the
build pack the team codes from, the routing proof of concept, and the local routing services.

## Repo layout

| Path | What it is |
|---|---|
| `docs/build-pack/` | **Start here.** Domain, Postgres/PostGIS schema, state machines, API, screens, jobs, 8-week build plan, open questions |
| `tests/schema/` | Self-checking SQL tests for the schema (tenant isolation, numbering, append-only events, multi-trip) |
| `poc/routing/` | Routing proof of concept on a synthetic 500-outlet Pune day: baseline vs optimised, traffic model, cheaper-option scenarios. Results in `poc/routing/results/summary.md` |
| `docker-compose.yml` | Local PostGIS, OSRM and VROOM services |
| `vroom-conf/` | VROOM settings (points VROOM at the OSRM container) |
| `.github/workflows/ci.yml` | CI: schema tests on PostGIS, Python lint, secret scan |
| `CLAUDE.md`, `.claude/agents/`, `docs/agents/` | The agent team that builds Raah: rules, 21 role definitions, workflow and escalation |
| `apps/office/` | Agent Office: one-screen command centre for the agent team (see its README) |
| `ops/agents/` | 24/7 agent runner (start/stop/status in its README) |
| `.github/workflows/routing-benchmark.yml` | Nightly planner benchmark (skipped until the planner exists) |

## Local services

| Service | Image | Host port |
|---|---|---|
| PostGIS | `postgis/postgis:16-3.4` | `127.0.0.1:5434` |
| MinIO (S3) | `minio/minio` | `127.0.0.1:9000` (console `9001`) |
| Mailpit (mail catcher) | `axllent/mailpit` | SMTP `127.0.0.1:1025`, web UI `127.0.0.1:8026` |
| OSRM | `ghcr.io/project-osrm/osrm-backend:v5.27.1` (car profile, MLD) | `127.0.0.1:5001` |
| VROOM | `ghcr.io/vroom-project/vroom-docker:v1.14.0` | `127.0.0.1:3001` |

All ports bind to 127.0.0.1 only. Compose project name `raah` keeps container, network and volume names
separate from other apps on the same machine.

```bash
cp .env.example .env            # then set a strong POSTGRES_PASSWORD; .env is git-ignored
chmod 600 .env

# road data for OSRM (India western zone, about 225 MB download, ~10 min to prepare on 4 cores)
mkdir -p osrm-data && cd osrm-data
curl -L -o western-zone-latest.osm.pbf https://download.geofabrik.de/asia/india/western-zone-latest.osm.pbf
IMG=ghcr.io/project-osrm/osrm-backend:v5.27.1
docker run --rm --cpus 4 -v "$PWD:/data" $IMG osrm-extract -p /opt/car.lua /data/western-zone-latest.osm.pbf
docker run --rm --cpus 4 -v "$PWD:/data" $IMG osrm-partition /data/western-zone-latest.osrm
docker run --rm --cpus 4 -v "$PWD:/data" $IMG osrm-customize /data/western-zone-latest.osrm
cd ..

docker compose -p raah up -d     # start
docker compose -p raah ps        # status
docker compose -p raah down      # stop (keeps the database volume; never add -v unless you mean it)
```

## Dev environment

```bash
pnpm install
pnpm dev     # docker compose -p raah up -d, waits for PostGIS, then starts the API on 127.0.0.1:3010 (PORT to change; 3000 is used by other apps on the shared server)
pnpm migrate # apply pending migrations (forward-only; pnpm dev runs this too)
pnpm seed    # idempotent demo data (company "demo"); needs the migrations applied
curl http://127.0.0.1:3010/health   # {"status":"ok","checks":{"db":..,"osrm":..,"vroom":..,"storage":..}}
```

`/health` returns 200 when PostGIS, OSRM, VROOM and MinIO storage all respond, otherwise 503 (no error details
are exposed). The smoke test `apps/api/test/health.smoke.test.ts` calls it against a running stack
(`pnpm --filter @raah/api test:smoke`; `API_URL` overrides the base URL). Create the MinIO bucket named in `S3_BUCKET` from the console on first use.
Outgoing dev mail (SMTP `127.0.0.1:1025`) is caught by Mailpit; read it at http://127.0.0.1:8026.

Quick checks:

```bash
curl "http://127.0.0.1:5001/route/v1/driving/73.8567,18.5204;73.9143,18.5679?overview=false"
curl -X POST http://127.0.0.1:3001 -H 'Content-Type: application/json' \
  -d '{"vehicles":[{"id":1,"start":[73.8567,18.5204]}],"jobs":[{"id":1,"location":[73.9143,18.5679]}]}'
```

Resource limits: PostGIS 2 CPU / 4 GB, OSRM 4 CPU / 12 GB, VROOM 4 CPU / 4 GB.

## Schema tests

```bash
createdb raah_test
psql -v ON_ERROR_STOP=1 -d raah_test -f docs/build-pack/02-schema.sql
psql -v ON_ERROR_STOP=1 -d raah_test -f tests/schema/schema_test.sql   # prints "schema tests passed"
```

The schema creates a `raah_app` role (cluster-wide); drop it after testing on a shared server.

Migrations (`packages/db/migrations`, see `packages/db/README.md`) are tested with
`DATABASE_URL=<throwaway db> TEST_DATABASE_ADMIN_URL=<admin url> pnpm test:db`: migrate up on an empty
database, re-run is a no-op, `schema_test.sql` passes, and the result matches `02-schema.sql`.

## Routing proof of concept

```bash
cd poc/routing
python3 -m venv .venv && .venv/bin/pip install requests numpy "psycopg[binary]" pyyaml
.venv/bin/python gen_data.py      # sample data (needs OSRM and PostGIS running)
.venv/bin/python plans.py         # baseline vs VROOM, scaling test
.venv/bin/python realistic.py     # traffic mode (~40 min)
.venv/bin/python scenarios.py && .venv/bin/python scenario_e.py   # cheaper options (~25 min)
.venv/bin/python report.py        # results/summary.md + results/map.html
```

## Licence

No licence has been chosen yet, so all rights are reserved by default.
