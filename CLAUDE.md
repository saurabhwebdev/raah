# CLAUDE.md: Raah

Raah is a delivery planning and driver app for Indian FMCG distributors. The spec is in
`docs/build-pack/` (read its README first). The build is done by a team of agents defined in
`.claude/agents/`, following `docs/agents/WORKFLOW.md`. Escalate per `docs/agents/ESCALATION.md`.

## Fixed decisions (do not revisit)

- TypeScript modular monolith, pnpm workspace. TypeScript `strict`.
- Postgres 16 + PostGIS (no Supabase). Better Auth (users in our Postgres). pg-boss for jobs.
- S3-compatible storage. Live updates: Postgres LISTEN/NOTIFY -> WebSockets.
- OSRM + VROOM for routing. MapLibre GL + OpenFreeMap tiles.
- Web: React + shadcn/ui. Driver app: Expo + PowerSync (offline-first).
- Messaging, SMS, geocoding and traffic providers sit behind interfaces (see build pack 06).
- English-only UI in v1, i18n-ready: no hard-coded UI strings.
- Fleetbase may inspire ideas; never copy its code (AGPL).

## Rules for all code

- Money is `bigint` paise. Never floats for money.
- Every business row has `uuid id` and `company_id`; main entities also have a readable number and `custom jsonb`.
- Tenancy is enforced by Postgres RLS: every request transaction sets `app.company_id` and connects as
  `raah_app`. Never bypass it in app code.
- Statuses, transitions, failure reasons, payment types, import mappings, credit policy, access rules and
  calendars are configuration data. Never hard-code them.
- Every state change writes one `events` row in the same transaction. Side effects go to pg-boss jobs.
- Driver actions are idempotent commands with an idempotency key (build pack 04).
- Time is `timestamptz` (UTC); show in the company timezone.
- Schema changes are migrations derived from `docs/build-pack/02-schema.sql`; update that file and
  `tests/schema/schema_test.sql` in the same PR.

## Repo layout

| Path | Contents |
|---|---|
| `docs/build-pack/` | Spec: domain, schema, state machines, API, screens, jobs, build plan, open questions |
| `docs/agents/` | Agent workflow, escalation, hooks placeholder |
| `.claude/agents/` | One file per agent role |
| `tests/schema/` | SQL tests for the schema |
| `poc/routing/` | Routing proof of concept and the benchmark day (Pune, 500 stops) |
| `apps/`, `packages/` | Product code (created by ticket F-01) |

## Run things

```bash
docker compose -p raah up -d            # PostGIS 127.0.0.1:5434, OSRM :5001, VROOM :3001
docker compose -p raah ps
psql -v ON_ERROR_STOP=1 -d <fresh db> -f docs/build-pack/02-schema.sql
psql -v ON_ERROR_STOP=1 -d <fresh db> -f tests/schema/schema_test.sql
pnpm install && pnpm test             # typecheck: pnpm typecheck; lint: pnpm lint; db tests: DATABASE_URL=... pnpm test:db
pnpm migrate                          # apply packages/db/migrations (forward-only, see packages/db/README.md)
ruff check .                            # Python POC lint
```

Only use `docker compose -p raah ...` and containers named `raah-*`. Never touch other containers, ports or
apps on this server. Never print or commit `.env` contents.

## Quality gates (a PR merges only when all pass)

1. Tests written first (red, then green). Database rules tested against real PostGIS.
2. Two independent reviews (`reviewer-a`, `reviewer-b`), neither wrote the code.
3. CI green: schema tests, lint, typecheck, unit, integration, tenant-leak suite, secret scan.
4. Offline/airplane test for driver-app changes (from week 4).
5. Routing benchmark not worse than baseline for planner changes (from week 3).
6. Docs in `docs/build-pack/` updated when behaviour changes.

## Git

- One ticket per branch and PR: `feat/<ticket-id>-<slug>`, `fix/<issue>-<slug>`, `chore/<slug>`.
- Never push to `main` directly, never force-push `main`, never rewrite published history.
- Conventional commit messages; reference the issue (`Refs #12`).

## Escalate, don't guess

Stop and open a `decision-needed` issue (see `docs/agents/ESCALATION.md`) for: spending money or new paid
services/sign-ups; real customer data, payments or contracts; deleting production data or any irreversible
change; security incidents; product direction changes; licence or repo visibility changes; anything that
touches other apps on this server. Decide everything else yourself and log the decision in the PR or issue.
