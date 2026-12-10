# 07 - Build plan (8 weeks)

Weeks 1-2 are broken into tickets the team can start on now. Weeks 3-8 are epics, to be ticketed at the end
of week 2 with what we learned.

## How we work (quality gates)

1. **Tests first.** Every ticket lists the tests to write first. A PR without a failing-then-passing test for
   its behaviour is not merged. Database rules (RLS, constraints, transitions) are tested against a real
   Postgres + PostGIS (testcontainers or the dev compose), not mocks.
2. **Two independent reviews** per PR: one for correctness/tests, one for security/tenancy (RLS, role checks,
   idempotency). The reviewers do not pair-write the PR.
3. **Tenant leak test** in CI: a suite creates two companies and asserts every endpoint returns nothing of the
   other company (runs on every PR).
4. **Offline / airplane test** (from week 4): scripted run on a real Android phone: airplane mode for a full
   trip of 20 stops, deliveries, failures, payments, photos, then reconnect; zero lost or duplicated records.
5. **Routing benchmark** (from week 3): the POC's 500-outlet Pune day (`poc/routing/data/sample.json`,
   `traffic.yml`) runs in CI nightly. A change fails if it serves fewer stops, needs more vans, or adds more
   than 2% km versus the stored baseline, or if planning takes over 120 s.
6. **Load test** (week 8): 10 depots x 50 vans x 100 stops (50,000 stops/day): planning per depot (zone
   split) under 5 min; 500 drivers syncing + GPS every 30 s; live view under 2 s latency; API p95 < 300 ms.
7. **Definition of done:** tests pass, two reviews, migration reversible or explicitly marked, events written
   for state changes, all UI strings in translation files (no hard-coded text), docs in this pack updated if behaviour changed.

## Weeks 1-2: tickets

| Id | Title | Acceptance criteria | Tests to write first | Depends on |
|---|---|---|---|---|
| F-01 | Repo, monorepo and CI | pnpm workspace: `apps/api`, `apps/web`, `apps/driver`, `packages/db`, `packages/domain`, `packages/ui`; TypeScript strict; lint + format; CI runs typecheck, unit, db tests on every PR | CI fails on a deliberately failing sample test | - |
| F-02 | Dev environment | `docker compose` for Postgres+PostGIS, OSRM, VROOM, MinIO (S3), mail catcher; one command `pnpm dev`; seed script; README | smoke test: API `/health` checks db, osrm, vroom, storage | F-01 |
| F-03 | Migrations from `02-schema.sql` | Schema split into ordered migrations (tool: node-pg-migrate or Drizzle migrations, team's pick); applies on empty db; `raah_app` role created; down migrations or a documented "forward only" rule | migrate up on empty db; re-run is a no-op; `tests/schema/schema_test.sql` (tenant isolation, numbering, append-only events, multi-trip overlap) passes in CI | F-02 |
| F-04 | Tenancy middleware | Every request transaction runs `set_config('app.company_id', ...)` and connects as `raah_app`; no query path can skip it | two companies, every table: reads/writes of the other company return 0 rows / fail; missing tenant -> 0 rows | F-03 |
| F-05 | Better Auth: web login + memberships | Email/password + email OTP; company picker; roles from `memberships`; session cookie; `X-Company-Id` checked against memberships | login, wrong password, switch company, forbidden company -> 403, role guard per route | F-04 |
| F-06 | Better Auth: driver phone OTP | OTP via SMS provider stub (real provider behind interface); driver row links to the user on first login; rate limits | unknown number rejected; 5 wrong OTPs lock; driver sees only own company | F-05 |
| F-07 | Readable numbers + events helper | `domain.transition(entity, id, to, actor)` checks `status_transitions`, updates, writes event, queues side effects in the same tx | invalid transition -> 409 `invalid_transition`; event written exactly once; rollback leaves no event | F-04 |
| F-08 | Config API | `GET /config/*` returns defaults merged with company overrides; admins create overrides | override hides default with same code; other company unaffected | F-07 |
| F-09 | API conventions | Error format, cursor pagination, filters, idempotency keys table + middleware, request ids, rate limiting | same key+body returns stored response; key+different body -> 409; pagination stable under inserts | F-04 |
| F-10 | Web shell | React + shadcn/ui layout, navigation by role, i18n setup (English only in v1, translation files, no hard-coded strings), Indian number/date formatting, error/empty/loading components | i18n: CI fails on hard-coded UI strings / missing keys; formatting unit tests (₹1,25,000) | F-05 |
| M-01 | Company & settings screen | W3 basics: company profile, GSTIN validation, custom field definitions | GSTIN regex; custom field validation rejects wrong types | F-10, F-08 |
| M-02 | Depots & zones | W4: CRUD, map pin (MapLibre + OpenFreeMap), loading bays/minutes, earliest loading, shift, buffer, lunch; zones drawn as polygons | shift_end > shift_start; polygon stored as MultiPolygon; RLS | F-10 |
| M-03 | Vans & drivers | W5/W6: CRUD, unique registration/phone per company, driver invite stub | duplicates rejected with field error; invite job queued once | M-02 |
| M-04 | Outlets & items CRUD | W7/W8 lists, forms, map view, geocode quality badge | phone/pincode validation; outlet visible only to own company; item GST 0-40 | M-02 |
| M-05 | Geocoding job | `geocode.outlet` behind a geocoder interface (provider TBD, see open questions); OSRM `/nearest` snap; quality levels | fake geocoder: quality mapping; > 250 m from road flagged; idempotent re-run | M-04, F-07 |
| M-06 | Import: upload + mapping | W9 steps 1-2: xlsx/csv parse (20k rows), auto-suggest mapping by header, save mapping | header matching (common ERP and Tally export names); 20k-row file parses under 10 s | M-04 |
| M-07 | Import: preview, clean-up, dedupe, commit | W9 steps 3-5: row validation, address clean-up rules, duplicate grouping (phone, or similar name within 150 m), commit in batches, error file | known-duplicates fixture finds all pairs, no false merge on different phones in same building; commit resumable | M-06, M-05 |
| M-08 | Orders API + screen | `POST /orders` (IK), bulk, lines, totals in paise, order -> ready validation (outlet has location), W10 list | totals = sum of lines; ready blocked without location; external_ref unique; API key create works | F-09, M-04 |
| M-09 | API keys | Create/revoke, live/test prefixes, sha256 storage, scopes | key shown once; revoked key -> 401; scope missing -> 403 | F-09 |
| M-11 | Depot calendar + multi-trip settings | Working days (weekday toggles), holiday list, reload minutes, multi-trip mode on the depot screen; `next_working_day(depot, date)` helper used by retry-tomorrow | Diwali holiday skipped; Sunday skipped for Mon-Sat depot; holiday visible only to own company | M-02 |
| M-12 | Restricted zones (van access) | Draw polygons on the map, rule no-entry/avoid, vehicle classes, weekdays, time bands, validity dates, source note; API + list | polygon round-trip; band parsing; zone applies only to listed classes and bands (unit tests of `isRestricted(zone, class, time)`) | M-02, M-03 |
| M-13 | Credit policy settings | Company settings `credit.over_limit`, `credit.approver_roles`, `credit.collect_old_balance` with validation and defaults | invalid values rejected; defaults block / dispatcher+admin / optional | M-01 |
| M-14 | Secrets + Google geocoder option | Write-only secrets API (encrypted, key version), geocoder chain open-source -> Google (if key set) -> pincode; `geocode_source` recorded | secret never returned by any endpoint; chain falls through on provider error; Google adapter tested with recorded responses | M-05 |
| M-15 | Provider interfaces | `MessagingProvider`, `SmsProvider`, `Geocoder`, `TrafficSource` interfaces; console adapters for messaging and SMS | contract tests every adapter must pass; console adapter records messages for assertions | F-01 |
| M-10 | Seed + demo company | Script loads the POC's 500 Pune outlets, 12 vans, items and a day's orders into a demo company | seed runs twice without duplicates | M-08 |

**End of week 2 demo:** log in, set up a depot, import the POC outlets and a day's orders from Excel with
mapping and duplicate review, see them on the map. Tenant leak suite green.

## Weeks 3-8: epics

| Week | Epic | Outcome |
|---|---|---|
| 3 | **Planning** | Matrix cache, traffic profile scaling, VROOM with capacities/windows/breaks/buffer/loading waves, hour-by-hour replay and repair (port of the POC), zone split + parallel runs, unassigned with reasons, working days/holidays, **restricted zones** (no-entry/avoid by class and band), **multi-trip** (single/allow/force with side-by-side comparison), W11 Plan today, apply -> trips/stops. Routing benchmark in CI incl. `allow` never worse than `single`. |
| 4 | **Driver app core** | Expo app, OTP login, PowerSync buckets, Today (trip 1 of 2 tabs, reload), Stop detail, Arrived/Start unloading/Deliver per item/Failed visit with all four timestamps, upload queue commands with idempotency, Needs attention. Airplane test starts. |
| 5 | **Money, proof, returns** | Payments (cash/UPI/cheque/credit; credit policy block/warn/approve, old-balance collection off/optional/required), proofs with presigned uploads, returns and crates, cash summary + handover per day with per-trip breakdown, W14 End of day. |
| 6 | **Live + exceptions + messaging + learned traffic** | GPS batches, ETA job, WebSocket hub on LISTEN/NOTIFY, W12 Live view, W13 Exceptions, WhatsApp templates through the provider interface (console adapter until a BSP is chosen), `traffic.observe` per leg + nightly `traffic.learn` cells with fallback to configured factors, outlet location verification from arrivals. |
| 7 | **Documents, integrations, reports** | Invoice/challan PDFs, e-way bill fields, webhooks with HMAC + retries, events API, W15 reports incl. time-at-shop and plan-vs-actual, traffic report (learned vs configured, planned vs actual error). |
| 8 | **Hardening + pilot** | Load test (10 x 50 x 100), security review (tenancy, auth, uploads), backups/restore drill, monitoring and alerts, offline test sign-off, pilot depot onboarding with real data, calibrate traffic and parking from the first week of real stops. |

## Risks to watch

- Geocoding quality for Indian addresses (decides plan quality). Mitigate with pincode fallback, driver GPS
  verification, and the "No location" filter blocking planning.
- PowerSync + our command model: prove the sync contract in week 4 before building more screens on it.
- Planning time at scale: zone split + matrix cache are must-haves, not extras.
- Time-at-shop assumptions: the first pilot week's real timestamps may change fleet sizes a lot.
