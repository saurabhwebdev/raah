# 06 - Jobs and integrations

## Background jobs (pg-boss)

All side effects run as jobs, queued in the same transaction as the change (pg-boss `send` inside the
transaction), so nothing is sent for a rolled-back change. Every job is idempotent (safe to run twice) and
carries `company_id`.

| Job | Trigger | What it does | Retry |
|---|---|---|---|
| `geocode.outlet` | outlet created/address changed, import commit | Pincode + address -> point through the company's geocoder chain: open-source geocoder (default), then Google Geocoding/Places if the company enabled it with its own key, then pincode centre; sets `geocode_quality` and `geocode_source`; snaps to the road network with OSRM `/nearest`; flags > 250 m from any road | 5x, backoff; then quality `failed` -> exception |
| `outlet.verify_location` | stop arrived | If 3 arrivals within 100 m of each other but > 150 m from the stored point, propose a move (exception) or auto-apply if quality is `pincode`/`area` | 3x |
| `matrix.build` | plan run, nightly for active depots | Builds/reuses the OSRM duration+distance matrix for the depot's outlets; stores in object storage; `matrix_cache` row keyed by location hash + OSRM data version | 3x |
| `plan.run` | `POST /plan-runs` | Loads orders, vans, depot settings (working days, holidays, reload, multi-trip mode), traffic profile and restricted zones; scales the matrix (learned cell factors where samples >= `min_samples`, else configured hourly x zone x van factors, as in the POC); restricted zones: `no_entry` legs blocked for that vehicle class and band (outlets inside get a window outside the band, or are unassigned with reason `access`), `avoid` adds the penalty minutes; calls VROOM with a time limit; replays the result hour by hour to get realistic times; repair pass if late; stores trips proposal, stats, unassigned with reasons. Splits by zone above 600 stops and runs zone jobs in parallel (parent run waits) | 1x, then `failed` with error |
| `plan.apply` | dispatcher applies | Creates trips/stops in one transaction, pushes notification to drivers | 3x |
| `eta.update` | GPS batch, stop status change | Recomputes ETAs for the trip's remaining stops (OSRM route x traffic factor); raises "running late" / "window at risk" exceptions | none (next ping) |
| `notify.whatsapp` | see templates below | Sends through the BSP, stores `notifications` row; provider callbacks update status | 5x |
| `webhook.deliver` | event of a subscribed type | Signs and POSTs; schedules retries (see 04-api.md) | backoff schedule |
| `invoice.pdf` | stop delivered / partially delivered | Builds GST tax invoice or delivery challan PDF (English; template i18n-ready), stores `pdf_key` | 3x |
| `traffic.observe` | stop arrived | Writes one `traffic_observations` row for the leg just driven: actual = arrival - previous departure, free-flow from OSRM, minus GPS-detected stops > 3 min (fuel, tea) ; marks unusable if GPS gaps > 5 min | 3x |
| `traffic.learn` | nightly, or on demand | Per zone x hour-of-week x vehicle class: trimmed median of actual / free-flow over the last 8 weeks -> `traffic_cells` (with p80 and sample count). Cells below `min_samples` fall back to configured factors. Report shows planned vs actual error before/after | 1x |
| `gps.rollup` | nightly | Pings older than 90 days -> `gps_track_daily` (simplified line, km, moving/stopped time), deletes raw pings | 3x |
| `import.process` | import commit | Validates, dedupes, upserts in batches of 500, queues geocoding | 1x (resumable by row) |
| `sync.watchdog` | every 5 min | Flags drivers on an in-progress trip with no sync for 30 min | none |
| `cleanup.idempotency` | hourly | Deletes idempotency keys older than 24 h | none |

## Multi-trip planning

VROOM 1.14 (our version) has no native multi-trip support. The planner handles it in `plan.run`:

1. **Single-trip solve** (always): one vehicle per van, as today.
2. **Multi-trip solve** (`allow` or `force`): for vans that return before roughly mid-afternoon with stops left
   unassigned, add a second "shift" vehicle for the same van starting at its simulated return time +
   `reload_minutes`, ending at shift end - buffer, with full capacity; re-solve the unassigned stops (and
   optionally the whole day) and re-simulate hour by hour. Repeat for a 3rd trip only if `force`.
   This is the "consecutive shifts with reload gap" method from the POC, but with the split time taken from
   each van's real return time instead of a fixed 13:30 (the fixed split is why second trips lost in the POC).
3. **Choose** (`allow`): keep the multi-trip result only if it serves more stops or needs fewer vans than the
   single-trip result, with no more late shops; otherwise keep single trips. `force` always uses it.
   The Plan today screen shows both results side by side.

Benchmark gate: on the POC's 500-stop Pune day, `allow` must never be worse than `single`.
Alternatives if this is not good enough: check whether a newer VROOM release supports multi-trip natively,
or use OR-Tools with reload nodes; decide after the week-3 benchmark.

## WhatsApp (provider not chosen yet)

Built behind a `MessagingProvider` interface (`send(template, to, variables)`, `parseCallback(req)`). v1 ships
a **console adapter** (logs messages, used in dev and tests) and a stub for the chosen BSP (Gupshup, Interakt
or other) to be filled once decided. Template names and variables below are provider-neutral.

Only to outlets with `whatsapp_opt_in = true`. Templates are approved in Meta's WhatsApp Manager through the
BSP; Raah stores the template name and variables. Never more than one of each template per stop
(unique constraint on `notifications`).

| Template | When | Body: English in v1; Hindi drafts kept for later (variables in braces) |
|---|---|---|
| `van_nearby` | ETA < 10 min or within ~500 m (whichever first), once per stop | "नमस्ते {owner}, {company} की गाड़ी {van} लगभग {minutes} मिनट में आपकी दुकान पर पहुँचेगी। ऑर्डर: {crates} क्रेट, ₹{amount}।" / "Hello {owner}, {company}'s van {van} will reach your shop in about {minutes} min. Order: {crates} crates, ₹{amount}." |
| `delivery_receipt` | stop delivered / partial | "{company}: {date} को डिलीवरी हुई। सामान ₹{delivered_amount}, भुगतान ₹{paid} ({payment_type}), बकाया ₹{balance}। बिल: {invoice_link}" / "{company}: delivered on {date}. Goods ₹{delivered_amount}, paid ₹{paid} ({payment_type}), balance ₹{balance}. Invoice: {invoice_link}" |
| `delivery_failed` | stop failed (to outlet, if reason is shop-side; always to the office group) | "{company}: आज आपकी डिलीवरी नहीं हो सकी ({reason})। अगला प्रयास: {next_attempt}।" / "{company}: we could not deliver today ({reason}). Next attempt: {next_attempt}." |
| `driver_invite` | driver created | link to the app + "log in with this number" |

Invoice links are signed, expiring (30 days) URLs to the PDF.

## GST invoice / delivery challan

- If the distributor raises GST invoices in Raah: **tax invoice** per delivered order, numbered in the
  company's own series (`invoices.doc_no`, financial-year prefix configurable, e.g. `RA/26-27/000123`).
- If invoices come from the distributor's ERP (common): Raah prints a **delivery challan** referencing the
  ERP invoice number (`orders.external_ref`) and issues a **credit note** record for returns/short delivery
  for the ERP to book.
- Fields on the PDF: supplier name, address, GSTIN, state code; recipient name, address, GSTIN (if
  registered), place of supply; doc number and date; per line: description, HSN, qty, unit, rate, taxable
  value, GST rate, CGST+SGST (intra-state) or IGST (inter-state), total; total in words; signature/stamp
  image; "Received by" with proof photo/signature reference.
- Amounts computed in paise, rounded per line, then totalled.

## E-way bill (fields stored, generation later)

Needed when a consignment's value is over the threshold (check current rules; usually ₹50,000, state rules
vary). v1 stores the fields so the ERP or the GST portal can generate it, plus the e-way bill number if the
user enters it:

`eway_bill` jsonb on `invoices`: `supply_type`, `sub_type`, `doc_type`, `doc_no`, `doc_date`, `from_gstin`,
`from_pincode`, `from_state_code`, `to_gstin`, `to_pincode`, `to_state_code`, `items[] {hsn, qty, unit,
taxable_value, tax_rates}`, `total_value`, `trans_mode = road`, `vehicle_no` (from the trip's van),
`distance_km` (from OSRM), `transporter_id` (optional). Direct generation through a GSP API is a later
feature (open question).

## Tally (later, not v1)

Plan: export delivered orders, credit notes and receipts as Tally XML vouchers, and import ledgers/stock
items from Tally exports into outlets/items via the normal import screen with a saved "Tally" mapping.

## Pluggable providers (interfaces in v1)

| Interface | v1 implementations | Later |
|---|---|---|
| `Geocoder` | open-source (Nominatim/Photon-style, self-hostable), Google Geocoding/Places (company key), pincode centroid | Mappls |
| `MessagingProvider` | console adapter; BSP stub | Gupshup / Interakt / other |
| `SmsProvider` (driver OTP) | console adapter (fixed OTP in dev) | MSG91 / Twilio / Gupshup SMS |
| `TrafficSource` | learned cells from our GPS + configured factors | Google Routes / TomTom / HERE / Mappls matrices |
| `Storage` | S3-compatible (MinIO in dev) | |

Interfaces live in `packages/domain/src/providers/` (`types.ts`). Console adapters
(`ConsoleMessagingProvider`, `ConsoleSmsProvider`) log and record sends in `.sent` for test assertions; the SMS
console adapter exposes a fixed OTP (`fixedOtp`, default `123456`). Every adapter must pass the contract suites in
`providers/contract/`.

Provider rules:

- **Callback authenticity.** `parseCallback` receives `rawBody` (exact bytes) plus headers. Real adapters verify the
  BSP's HMAC signature over `rawBody` (constant-time) and return `null` when it fails; the contract suite takes an
  optional `makeUnauthenticatedCallback` and asserts such a request is rejected. The console adapter accepts all (dev only).
- **Console adapters are dev/test only.** Provider wiring must refuse them when `NODE_ENV=production`, and `fixedOtp`
  is honoured only when the active `SmsProvider` is the console one (follow-up for the provider wiring/auth tickets).
  They log recipients, bodies and variables to stdout; real adapters must not log bodies or variables (OTPs, signed links).
- **Tenancy.** Interfaces carry no `company_id`; adapters are constructed per company (own keys and quotas), never shared.
- **Validation.** Recipient format (E.164 / `+91`) is validated at the API boundary, not in adapters.

## Other integrations

- **Maps:** MapLibre GL JS with OpenFreeMap tiles (style `https://tiles.openfreemap.org/styles/liberty`),
  CARTO light raster as fallback. Driver navigation hands off to Google Maps by deep link (no API key).
- **Object storage:** any S3-compatible service; keys `company/{company_id}/{kind}/{yyyy}/{mm}/{uuid}`.
  Photos resized on the phone to max 1600 px, JPEG quality 70.
- **OSRM/VROOM:** internal services (as in `docker-compose.yml`); OSRM data version recorded on every plan
  and matrix so caches invalidate when the map updates (monthly Geofabrik refresh).
