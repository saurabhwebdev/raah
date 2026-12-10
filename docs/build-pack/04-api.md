# 04 - API

One REST API serves the web app, the driver app's online calls, and customer integrations.
Base path `/api/v1`. JSON only. All ids are uuids; responses also include the readable `number`.

## Auth

| Caller | How | Tenant |
|---|---|---|
| Web app | Better Auth session cookie (httpOnly, SameSite=Lax), email + password or email OTP | Header `X-Company-Id` (must match a membership); default = last used |
| Driver app | Better Auth phone-number OTP, bearer session token kept in secure storage | Company from the driver's membership |
| Integrations | `Authorization: Bearer rk_live_...` or `rk_test_...` API key | Company of the key |

### Web login and company selection (F-05)

- Better Auth is mounted at `/api/auth/*` (`sign-in/email`, `email-otp/send-verification-otp`,
  `sign-in/email-otp`, `sign-out`). OTP sign-in only works for existing users; an OTP for an unverified
  password user deletes that password (Better Auth anti pre-hijack), so members are verified when invited. Public `sign-up/email` is disabled (`disableSignUp`): users are created only
  by a privileged path (invites/support), so nobody can pre-register an invited email or probe which emails exist.
- `GET /me` -> `{ user, memberships:[{company_id, company_name, role}], active_company_id }` (active memberships only).
  `active_company_id` = `X-Company-Id`, else last used, else the only membership, else `null` (show the company picker).
- `POST /session/company { company_id }` -> `{ active_company_id }`; remembers the choice as "last used"
  (`auth."user"."lastCompanyId"`). 403 without an active membership there.
- Every tenant route: no session -> 401 `unauthenticated`; `X-Company-Id` malformed, unknown or not one of the
  user's active memberships -> 403 `forbidden` (same answer for all three); no header and no resolvable default -> 403;
  role not allowed on the route -> 403. The role is read from `memberships` on every request, so demotion or
  deactivation applies at once. The route then runs in `withTenant(company_id)` (RLS).
- Cross-company lookups use `app.user_memberships(user_id)` (SECURITY DEFINER), called only with the session's user id.

### Driver phone login (F-06)

- `POST /api/auth/phone-number/send-otp { phoneNumber }` and `POST /api/auth/phone-number/verify { phoneNumber, code }`
  (E.164, e.g. `+919800000001`). `verify` returns `{ token, user }` and the header `set-auth-token`; the driver app
  keeps that bearer token and sends `Authorization: Bearer <token>` to `/api/v1/*`.
- Only numbers of an **active driver** may request or verify an OTP; any other number gets 400 and no SMS is sent, and
  no user is ever created by OTP alone (`app.driver_phone_allowed`). The code is sent through the `SmsProvider`
  interface (build pack 06); the real provider plugs in at `createApi({ smsProvider })`.
- First successful verify (`app.link_driver_user`): `drivers.user_id` is set to the user, an active `driver`
  membership is created in the driver's company (an existing membership is left alone) and a `driver.user_linked`
  event is written. Later logins reuse the same user. A number used by drivers in several companies links all of them.
- Limits: 6-digit code valid 5 minutes; 5 wrong codes lock the **number** for 30 minutes: `send-otp` and `verify`
  are both refused (429), so asking for a new code cannot reset the guess counter. Sends are limited per number to
  5 per minute and 20 per hour (429). The send log and lock state are in memory, so with several API instances they
  must move to the database.
- Drivers sign in by OTP only: the other phone-number endpoints (`sign-in/phone-number`, `request-password-reset`,
  `reset-password`) and `verify` with `updatePhoneNumber` are refused. `drivers.phone` may be stored as 10 digits;
  it matches the E.164 login number as `+91` + 10 digits (`app.phone_digits`, which only adds `91` to numbers with no
  leading `+`). v1 is India-only: the API accepts one canonical spelling, `+91[6-9]` + 9 digits, and refuses anything
  else before Better Auth sees it, so a foreign number cannot alias an Indian driver. `verify` only counts guesses
  while a code is pending for the number. Accepted: a known driver number gets a different error from an unknown one
  (the ticket requires rejecting unknown numbers).

- API keys: shown once, stored as sha256, prefix visible (`rk_live_ab12`). Scopes: `orders:write`,
  `orders:read`, `outlets:write`, `outlets:read`, `trips:read`, `payments:read`, `webhooks:manage`.
- **Test mode** (`rk_test_`): writes go to the same tables flagged `custom.test = true` and are excluded from
  plans, reports and webhooks to live endpoints. (Assumption; see open questions.)
- Every request runs in one transaction that first calls `set_config('app.company_id', ..., true)`.
- Role checks happen in the API (see the role column); RLS is the second wall.
- Credit rules come from company settings: `credit.over_limit` = `block` | `warn` | `approve`,
  `credit.approver_roles` (e.g. `["dispatcher","admin"]`), `credit.collect_old_balance` = `off` | `optional` | `required`.
- Responses are English in v1; error `message` texts come from translation files (keyed by `code`).

Roles: **O** owner, **A** admin, **D** dispatcher, **C** accountant (cash/payments), **R** driver, **V** viewer, **K** API key.

## Conventions

- **Pagination:** cursor-based. `?limit=50` (max 200) `&cursor=<opaque>`. Response:
  `{ "data": [...], "next_cursor": "..." | null }`.
- **Filters:** plain query params: `?status=ready,planned&delivery_date=2026-12-11&depot_id=...`,
  ranges as `created_after` / `created_before`, search as `q=`. Sort with `sort=-created_at`.
- **Money:** integers in paise (`"total_paise": 125000`). **Time:** ISO 8601 with offset.
  **Points:** `{ "lat": 18.52, "lng": 73.85 }`.
- **Custom fields:** `custom: {...}` object, validated against the company's field definitions.
- **Idempotency:** `Idempotency-Key` header (any unique string, kept 24 h in `idempotency_keys`). Same key +
  same body returns the stored response; same key + different body returns 409. Required where marked **IK**.
- **Errors:** HTTP status + body
  ```json
  { "error": { "code": "invalid_transition", "message": "Stop STP-000123 is delivered; cannot mark failed.",
               "details": { "from": "delivered", "to": "failed" }, "request_id": "req_..." } }
  ```
  Codes: `validation_failed` (422, `details.fields`), `not_found` (404), `forbidden` (403), `unauthenticated`
  (401), `conflict` (409), `invalid_transition` (409), `idempotency_mismatch` (409), `rate_limited` (429),
  `internal` (500).
- **Rate limits:** 600 req/min per API key, 120 req/min per user for writes. `Retry-After` on 429.

## Endpoints

| Resource | Method + path | Purpose | Roles | IK |
|---|---|---|---|---|
| Company | `GET /company` / `PATCH /company` | Read / update profile, GSTIN, timezone | all / O A | |
| Members | `GET /members`, `POST /members/invite`, `PATCH /members/{id}`, `DELETE /members/{id}` | Manage users and roles | O A | |
| Settings | `GET /settings`, `PUT /settings/{key}` | Company settings incl. custom field definitions | O A | |
| Config | `GET /config/{statuses,transitions,failure-reasons,payment-types}`, `POST`/`PATCH` same | Read effective config (defaults + overrides), add overrides | all / O A | Effective = global defaults minus those whose natural key (statuses entity+code; transitions entity+from+to; failure reasons / payment types: code) the company overrides, plus the company's rows; each item has `source` (`default`/`company`); `?entity=` filters statuses/transitions. `PATCH` edits only the company's own override (defaults and other companies' rows: 404). 422 `validation_failed` with `details.fields`; 409 `conflict` on a duplicate key; one `events` row per change. Integrity (03): a status override of a default terminal status must keep `is_terminal` and `active` (422 on `is_terminal`); a transition's `from_code`/`to_code` must be effective statuses of the entity and `from_code` must not be terminal (422 on `from_code`/`to_code`). |
| Depots | `GET/POST /depots`, `GET/PATCH /depots/{id}` | Depots incl. loading bays, shift, buffer | O A D(read) | |
| Zones | `GET/POST /zones`, `PATCH /zones/{id}` | Zones, traffic factor, parking minutes | O A D | |
| Restricted zones | `GET/POST /restricted-zones`, `PATCH/DELETE /restricted-zones/{id}` | Van access rules: polygon, no-entry/avoid, vehicle classes, weekdays, time bands | O A D | |
| Holidays | `GET/POST /depots/{id}/holidays`, `DELETE /depots/{id}/holidays/{holiday_id}`; working days via `PATCH /depots/{id}` | Depot calendar | O A D | |
| Secrets | `PUT /secrets/{key}` (write-only), `DELETE /secrets/{key}`, `GET /secrets` (keys and last update only, never values) | e.g. `geocoder.google.api_key`, `whatsapp.token` | O A | |
| Traffic profiles | `GET/POST /traffic-profiles`, `PATCH /traffic-profiles/{id}`, `GET /traffic-profiles/{id}/cells`, `POST /traffic-profiles/{id}/learn` | Configured factors (fallback) and learned cells (zone x hour-of-week x vehicle class, with sample counts); re-run learning | O A | |
| Vehicles | `GET/POST /vehicles`, `PATCH /vehicles/{id}` | Vans and capacities | O A D | |
| Drivers | `GET/POST /drivers`, `PATCH /drivers/{id}` | Drivers; creating one sends an app invite by WhatsApp/SMS | O A D | |
| Outlets | `GET/POST /outlets`, `GET/PATCH /outlets/{id}`, `POST /outlets/{id}/geocode`, `POST /outlets/merge` | Outlets, re-geocode, merge duplicates | O A D K | POST |
| Items | `GET/POST /items`, `PATCH /items/{id}` | Products | O A D K | POST |
| Imports | `POST /imports` (upload), `POST /imports/{id}/mapping`, `GET /imports/{id}` (preview, errors, duplicates), `POST /imports/{id}/commit` | CSV/Excel import with column mapping | O A D | commit |
| Import mappings | `GET/POST /import-mappings`, `PATCH/DELETE /import-mappings/{id}` | Saved column mappings | O A D | |
| Orders | `GET/POST /orders`, `GET/PATCH /orders/{id}`, `POST /orders/{id}/cancel`, `POST /orders/bulk` (max 1,000) | Create and manage orders | O A D K | POST, bulk |
| Plan runs | `POST /plan-runs` (`{depot_id, date, vehicle_ids?, split_by_zone?, multi_trip?: single\|allow\|force}`), `GET /plan-runs/{id}` (trips, unassigned + reasons, stats), `POST /plan-runs/{id}/apply`, `POST /plan-runs/{id}/discard` | Plan a day, review, apply | O A D | POST, apply |
| Trips | `GET /trips?date=&depot_id=`, `GET /trips/{id}` (stops, geometry), `PATCH /trips/{id}` (driver/vehicle), `POST /trips/{id}/transition` (`{to}`) | Day's trips; load, start, close | O A D C V K(read) R(own) | transition |
| Stops | `GET /stops/{id}`, `POST /stops/{id}/move` (`{trip_id, seq}`), `POST /stops/{id}/transition`, `POST /trips/{id}/resequence` | Manual changes during the day | O A D | yes |
| Delivery (driver) | `POST /stops/{id}/arrive`, `/start-unloading`, `/deliver` (lines, payment, proofs), `/fail` (reason, next action), `/depart` | Driver actions when online (same commands as sync) | R | yes |
| Proof upload | `POST /proofs/{id}/upload-url` -> presigned S3 PUT; `POST /proofs/{id}/uploaded` | Photo/signature files | R | yes |
| Payments | `GET /payments`, `POST /payments/{id}/verify`, `/void`, `/bounce` | Accountant checks | O A C | yes |
| Cash handovers | `GET /cash-handovers?date=`, `POST /cash-handovers/{id}/submit` (R), `/settle` (`{counted_paise, denominations, note}`) | End of day cash | R(own) C A O | yes |
| Returns / crates | `GET /returns`, `GET /outlets/{id}/crates` | Returns and crate balance | O A D C | |
| Exceptions | `GET /exceptions?date=` | Late stops, failed visits, location mismatches, cash differences, sync problems | O A D | |
| Live | `GET /live?depot_id=` (snapshot) + WebSocket `/ws` | Van positions, ETAs, stop statuses | O A D V | |
| GPS | `POST /gps` (batch of pings) | Driver location (also via sync) | R | |
| Events | `GET /events?entity_type=&entity_id=&after_seq=` | Audit trail / integration catch-up | O A K | |
| Invoices | `GET /invoices?order_id=`, `GET /invoices/{id}/pdf` | GST invoice / challan PDFs | O A C K(read) | |
| Reports | `GET /reports/{daily-summary,driver-performance,outlet-service,time-at-shop,cash,plan-vs-actual}?from=&to=` | JSON + `?format=csv` | O A D C V | |
| API keys | `GET/POST /api-keys`, `DELETE /api-keys/{id}` | Manage keys | O A | |
| Webhooks | `GET/POST /webhooks`, `PATCH/DELETE /webhooks/{id}`, `POST /webhooks/{id}/test`, `GET /webhooks/{id}/deliveries`, `POST /webhook-deliveries/{id}/retry` | Manage endpoints | O A K(webhooks:manage) | |

WebSocket `/ws`: authenticated with the session; client subscribes to `depot:{id}` channels. The hub
LISTENs on `raah_events`, filters by company and depot, loads the changed row and pushes
`{type, entity, data}`. Clients re-fetch the snapshot after reconnecting (`after_seq` catch-up).

## Webhooks

Events v1: `order.created`, `order.updated`, `stop.delivered` (includes lines delivered, payment, proof URLs),
`stop.failed` (reason, next action), `trip.completed`, `cash.settled`.

```
POST <endpoint url>
Content-Type: application/json
Raah-Event: stop.delivered
Raah-Delivery: <webhook_delivery id>
Raah-Timestamp: 1765372800
Raah-Signature: v1=<hex HMAC-SHA256(secret, timestamp + "." + raw_body)>

{ "id": "<event id>", "type": "stop.delivered", "created_at": "...", "company_id": "...", "data": { ... } }
```

- Receivers must check the signature and reject timestamps older than 5 minutes.
- Retries with backoff: 1 min, 5 min, 30 min, 2 h, 6 h, 24 h, then `dead`. Endpoint auto-disabled after
  20 consecutive dead deliveries (owner notified).
- At-least-once delivery: receivers dedupe on the event `id`.
- Order of delivery is not guaranteed; use `created_at` / `GET /events?after_seq=` to catch up.

## Driver app sync contract (PowerSync)

The driver app works fully offline for the whole day. PowerSync streams rows down from Postgres to SQLite on
the phone; the phone writes to a local upload queue that PowerSync sends to our API.

**Download buckets** (sync rules, per driver):

| Bucket | Contents |
|---|---|
| `driver_profile` | the driver row, company name, language, cash limit |
| `config` | effective statuses, transitions, failure reasons, payment types for the company |
| `my_trips` | trips where `driver_id = me` and `trip_date` in [today - 1, today + 1], all `trip_seq` |
| `my_stops` | stops, stop_orders, orders, order_lines for those trips |
| `my_outlets` | outlets on those stops (name, phone, location, hours, balance, credit limit, crates) |
| `my_items` | items appearing in those order lines |
| `my_money` | my payments and cash handover for today |

**Upload queue** (writes from the phone). Each entry is a command, not a raw row edit:

```json
{ "op": "stop.deliver", "idempotency_key": "<uuid made on the phone>", "occurred_at": "2026-12-11T10:42:07+05:30",
  "stop_id": "...", "lines": [{"order_line_id": "...", "qty_delivered": 8, "reason_code": "damaged", "qty_returned": 2}],
  "payment": {"type": "cash", "amount_paise": 84000}, "crates": {"out": 3, "in": 2},
  "proof_ids": ["..."], "location": {"lat": 18.52, "lng": 73.85, "accuracy_m": 12} }
```

Commands: `trip.load`, `trip.start`, `stop.arrive`, `stop.start_unloading`, `stop.deliver`, `stop.fail`,
`stop.depart`, `proof.create`, `payment.create`, `cash.submit`, `gps.batch`.

**Server rules for uploads**
- Idempotent: a repeated `idempotency_key` returns the original result and changes nothing.
- Commands apply in the order the phone created them, per stop.
- Validation uses the state at `occurred_at` order, not arrival order.

**Conflict rules**
- Office wins on planning fields (sequence, trip, vehicle, outlet details). Phone wins on what happened at
  the shop (timestamps, quantities, payment, proofs), because the driver was there.
- If the dispatcher moved or skipped a stop while the driver was offline and the driver then delivered it,
  the delivery is **accepted** (goods are gone) and an exception "delivered after reassignment" is raised.
- If a command is invalid (e.g. deliver on a cancelled order, payment over the open amount, credit over
  limit without approval), the server stores it as **rejected** with a reason and the phone shows it under
  **Needs attention**. Nothing the driver entered is silently dropped.
- Clock skew: if `occurred_at` is more than 10 minutes in the future of server time, the server uses its own
  time and flags the device in exceptions.

**Needs attention** (driver app screen + dispatcher exceptions): rejected commands, photos not uploaded after
2 hours online, phone storage low, app version too old, last sync more than 30 minutes ago while the trip is
in progress (shown to the dispatcher).

Photos are uploaded separately (presigned URL) after the command syncs; the proof row tracks
`upload_status`. A delivery is valid without the photo file arriving yet.
