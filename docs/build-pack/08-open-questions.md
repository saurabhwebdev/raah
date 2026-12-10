# 08 - Open questions

Status after Saurabh's answers (10 Dec 2026). **Decided** items are built as written. **Open** items have a
default the team builds against until someone decides; "Default" items keep the default unless a pilot
customer asks otherwise.

| # | Question | Status | What we build |
|---|---|---|---|
| 1 | Van access rules (e.g. Pune goods-vehicle entry restrictions) | **Decided: configurable** | Restricted zones as data per company/depot: polygon, no-entry or avoid, vehicle classes, weekdays, time bands, validity dates, source note. The planner blocks or penalises them; the plan map shows them. No rules hard-coded. Actual Pune/PCMC orders still need to be entered by the customer. |
| 2 | Credit over the limit; old balance at delivery | **Decided: configurable** | Company settings: over limit `block` / `warn` / `approve` (roles chosen by the company); collect old balance `off` / `optional` / `required`. Defaults: block, dispatcher + admin approve, optional. |
| 3 | WhatsApp provider (Gupshup, Interakt, other); who owns the account | **Open** | `MessagingProvider` interface, console adapter for dev/tests, a stub for the chosen BSP. No provider-specific code until decided. |
| 4 | Hosting (cloud, region, managed vs self-run Postgres) | **Open** | Docker-based and cloud-neutral; S3-compatible storage; nothing tied to one cloud. Decide before week 8 (pilot). |
| 5 | Address lookup | **Decided** | Open-source geocoder by default, pincode-centre fallback, driver GPS corrects locations; **Google Geocoding/Places as an optional per-company provider** (company's own API key, stored encrypted). Pluggable `Geocoder` interface. |
| 6 | Traffic data | **Decided** | Learn speeds from our drivers' GPS and stop timestamps (per zone x hour-of-week x vehicle class) into traffic cells once there are enough samples; configured factors are the fallback. Paid traffic provider later through a `TrafficSource` interface. |
| 7 | Invoices | **Decided** | Delivery challan against the ERP invoice by default; GST tax invoice mode behind a setting. |
| 8 | E-way bill: store fields or generate via a GST provider? | Default | Store the fields + manual e-way bill number. |
| 9 | SMS provider for driver OTP (DLT registration needed) | Default | `SmsProvider` interface; dev uses a fixed OTP. Pick a provider before the pilot. |
| 10 | Test-mode API keys | Default | Flagged rows (`custom.test = true`) excluded from plans, reports and live webhooks. |
| 11 | Working days and holidays | **Decided: configurable** | Per depot: weekday toggles (default Mon-Sat) and a holiday calendar. Planning and "retry tomorrow" skip non-working days. |
| 12 | Printed route sheet backup | Default | Yes, PDF route sheet from Plan today. |
| 13 | Proof rules | Default (configurable) | Photo for failed visits and credit sales; shop OTP off. Settings allow photo on every delivery or OTP above a value. |
| 14 | Crates | Default | Count in/out per outlet, show balance; no deposit money. |
| 15 | Prices and schemes | Default | Prices come with the order; Raah does not compute schemes. |
| 16 | Data retention | Default (configurable) | Raw GPS 90 days then daily tracks; photos 1 year. |
| 17 | Languages | **Decided** | English only in v1. i18n-ready: all UI strings in translation files, config rows have `translations` jsonb, locale columns kept. Hindi/Marathi added later without code changes to screens. |
| 18 | Multiple trips per van per day | **Decided: in v1** | `trip_seq` per van per day, reload minutes per depot, trips of one van cannot overlap (DB constraint). Planner modes `single` / `allow` / `force` (default `allow`: add a 2nd trip only if it needs fewer vans or serves more stops; the POC showed forced second trips can make normal days worse). Driver app shows "Trip 1 of 2"; cash and crates reconcile per trip and per day. |

## Still to decide (short list)

1. WhatsApp provider and account ownership (#3).
2. Hosting (#4), before the pilot.
3. SMS provider for OTP (#9), before the pilot.
4. Pilot customer answers for #8, #12-#16.

## Assumptions made while writing this pack

- Roles are fixed (`owner`, `admin`, `dispatcher`, `accountant`, `driver`, `viewer`) with permissions in
  code; statuses, reasons, payment types, mappings, credit policy, access rules and calendars are data.
- Line, link and log tables (order lines, stop orders, GPS pings, events, traffic observations, deliveries)
  have uuid + `company_id` but no readable number.
- Better Auth tables are included for completeness; regenerate them with the Better Auth CLI for the
  installed version (column names follow Better Auth's defaults).
- Up to 6 trips per van per day are allowed by the database (`trip_seq` 1-6); the planner uses at most 2 unless
  `force`.
- Hindi labels are kept in the seed `translations` so Hindi can be switched on later; the v1 UI shows English.
- E-way bill threshold and GST rules quoted are typical values to be checked, not legal advice.
