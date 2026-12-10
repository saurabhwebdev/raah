# Raah delivery module: build pack

This folder is what the build team codes Raah v1 from. It is short on purpose: if something is not here,
ask (see `08-open-questions.md`) rather than guess.

## What Raah v1 is

A delivery system for Indian FMCG distributors. A distributor imports the day's orders, Raah plans van
routes that respect traffic, shop hours, van capacity and shift times, drivers deliver with an offline-first
phone app (proof, partial delivery, payment, failed visits), and the office watches live and closes the day
with a cash handover.

## How to read it

| File | What it answers |
|---|---|
| `01-domain.md` | Words we use, the entities and how they relate (ER diagram) |
| `02-schema.sql` | The Postgres 16 + PostGIS database (reference; applied through the forward-only migrations in `packages/db/migrations`). Tested by `tests/schema/schema_test.sql` on PostGIS 3.4 |
| `03-state-machines.md` | Statuses, allowed transitions, who triggers them, side effects |
| `04-api.md` | REST API, auth, errors, webhooks, driver-app sync contract |
| `05-screens.md` | Every web and driver-app screen: purpose, elements, actions, empty/error states |
| `06-jobs-and-integrations.md` | Background jobs, WhatsApp, GST invoice/challan, e-way bill |
| `07-build-plan.md` | 8-week plan, tickets for weeks 1-2, epics for weeks 3-8, quality gates |
| `08-open-questions.md` | Decisions that need Saurabh or a pilot customer |

The routing proof of concept is in `../../poc/routing` (results in `poc/routing/results/summary.md`).

## Fixed decisions (do not revisit in v1)

- TypeScript modular monolith (one deployable, modules with clear boundaries).
- Plain Postgres 16 + PostGIS. No Supabase.
- Better Auth, users stored in our Postgres (`auth` schema). Phone OTP for drivers.
- pg-boss for background jobs (runs on the same Postgres).
- S3-compatible object storage for photos, signatures, PDFs, import files, matrices.
- Live updates: Postgres `LISTEN/NOTIFY` (channel `raah_events`) to a WebSocket hub.
- Routing: OSRM (road times) + VROOM (optimiser), self-hosted.
- Maps: MapLibre GL + OpenFreeMap tiles (no API key).
- Web: React + shadcn/ui. Driver app: Expo (React Native) with PowerSync for offline.
- WhatsApp through a BSP behind a provider interface (provider not chosen yet; console adapter for dev).
- English-only UI in v1, built i18n-ready (all strings in translation files, no hard-coded text).
- Everything that differs between distributors is configuration: van access rules, credit policy,
  working days and holidays, multi-trip mode, geocoder provider.
- Money is `bigint` paise. Never floats.
- Every row: `uuid id`, `company_id` (multi-tenant, enforced by Postgres RLS). Main entities also have a
  short readable number per company (`ORD-000123`) and `custom jsonb` for customer-specific fields.
- Append-only event log (`events`) for every state change.
- Statuses, failure reasons, payment types and import mappings are configuration rows, not code.
- Fleetbase may inspire ideas; never copy its code (AGPL).

## Lessons from the routing POC (built in)

- Plans must be traffic-aware: hourly and zone factors live in `traffic_profiles`/`zones`, and are calibrated
  from real arrival timestamps. Free-flow plans promised times that were 30 min early on average.
- Time at the shop is the biggest lever (+2 min per stop needed 2 more vans; -2 min let 12 vans serve 48 more
  stops, more than any loading change). The driver app records
  arrival, start-unload, finish-unload and departure for every stop, plus parking/walk-in time.
- Plans finish a buffer before shift end (`depots.plan_buffer_minutes`, default 20).
- The dispatcher sees in the morning which stops will not fit, with the reason, before vans leave.
- Big days are split by depot/zone and solved in parallel; distance matrices are cached per depot.
- Loading bays, loading minutes and earliest loading time are depot settings.
- Several trips per van per day are supported, but the planner only adds a second trip when it reduces vans
  or unserved stops (in the POC, forcing second trips made a normal day worse: 21 vans instead of 17).

## v1 scope

Setup (company, depots, zones, van access rules, working days and holidays, vans, drivers, outlets, items,
settings incl. credit policy and geocoder), CSV/Excel import with column mapping
and address clean-up, daily planning (traffic learned from our own GPS, multiple trips per van), driver app (offline), proof of delivery, partial delivery, failed visits,
payments (cash, UPI, cheque, credit), crates and returns, cash handover, live view, exceptions, WhatsApp
notifications, GST invoice/challan PDF, REST API + webhooks, basic reports.

## Out of scope for v1

- Warehouse management (picking, stock, bins).
- Beat / salesman route planning and order taking.
- Retailer-facing app or portal.
- Fleet maintenance, fuel, tyres, insurance.
- Marketplace / load matching / freight exchange.
- 3PL pricing, rate cards and carrier billing.
- Pickups and transfers between depots.
- Paid live traffic feeds (traffic is learned from our own GPS and stop times; a provider interface is kept).
- Languages other than English (the app is i18n-ready).
- Full accounting. Tally integration is "import later", not v1.
