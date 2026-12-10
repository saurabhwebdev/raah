# 01 - Domain

## Glossary

| Term | Meaning |
|---|---|
| Company | A distributor using Raah. The tenant. Every row belongs to exactly one company. |
| Depot | A warehouse vans leave from and return to. Holds loading and shift settings. |
| Zone | An area served by a depot. Used to split big planning days and for traffic/parking factors. |
| Outlet | A retail shop we deliver to (kirana, medical, paan shop...). Has location and opening hours. |
| Item | A product (SKU) with price, GST rate, weight and crate size. |
| Vehicle / van | A delivery vehicle with capacity in crates and kg. Belongs to a depot. |
| Driver | Person who drives and delivers. Logs in to the app with phone OTP. |
| Order | What one outlet should receive on one delivery date. Has lines. |
| Order line | One item and quantity in an order. Delivered fully, partly or refused. |
| Plan run | One optimisation of a depot's (or zone's) day. Produces proposed trips, plus unassigned orders with reasons. |
| Trip | One van's route for the day: depot, stops in order, back to depot. One per van per day in v1. |
| Stop | One visit to one outlet in a trip. Can serve several orders for that outlet. |
| Attempt | One try at delivering at a stop (delivered, partial, failed). A retried stop has several. |
| Proof | Photo, signature, OTP or note attached to a stop or attempt. |
| Payment | Money (or credit) recorded at a stop: cash, UPI, cheque, credit, bank transfer. |
| Cash handover | Driver hands the day's cash to the depot cashier, who counts and settles it. |
| Return | Item quantity brought back from an outlet (damaged, expired, refused). |
| Crate movement | Returnable crates left at or collected from an outlet. |
| Event | Append-only record of something that happened (status change, payment, GPS arrival...). |
| Traffic profile | Hour-of-day factors (weekday/Sat/Sun) and van speed factor used to plan realistic times. |
| Time at shop | Arrival to departure at a stop: parking/walk-in + unloading + payment. The biggest planning lever. |
| Plan buffer | Minutes before shift end that plans must finish by (default 20). |
| Config data | Statuses, transitions, failure reasons, payment types, import mappings. Rows, not code. Global defaults have `company_id = NULL`; a company row with the same code overrides it. |

## Entities and relationships

- **Company** has many Depots, Users (via Memberships), Outlets, Items, Vehicles, Drivers, Orders, config rows.
- **User** (Better Auth) belongs to Companies through **Membership** with one role:
  `owner`, `admin`, `dispatcher`, `accountant`, `driver`, `viewer`. A membership can be limited to some depots.
- **Depot** has Zones, Vehicles, Drivers, a Traffic profile, and loading/shift settings.
- **Outlet** belongs to a Depot and Zone (optional until geocoded), has a location (geography point),
  hours, service and parking minutes, credit limit, balance and crates held.
- **Order** belongs to an Outlet and a Depot, has Order lines (each an Item and quantity).
- **Plan run** belongs to a Depot (and optionally a Zone, with a parent run for the whole day). Applying a run
  creates Trips and Stops.
- **Trip** belongs to a Vehicle, Driver, Depot and date. Has ordered Stops.
- **Stop** belongs to a Trip and an Outlet, serves one or more Orders (via `stop_orders`), has Attempts,
  Proofs, Payments, Returns and Crate movements.
- **Payment** belongs to an Outlet and usually a Stop/Order; cash payments are grouped into a **Cash handover**
  per driver per day.
- **Invoice** (tax invoice / delivery challan / credit note) belongs to an Order.
- **Event** points at any entity by `(entity_type, entity_id)`.
- **GPS ping** belongs to a Driver and Trip; rolled up to **GPS track daily** after 90 days.
- **Matrix cache** belongs to a Depot: cached OSRM durations/distances for a set of locations.
- Integration tables: **API key**, **Webhook endpoint**, **Webhook delivery**, **Idempotency key**,
  **Notification**, **Import batch**, **Import mapping**, **Company settings**.

## ER diagram

```mermaid
erDiagram
  COMPANY ||--o{ MEMBERSHIP : has
  USER ||--o{ MEMBERSHIP : "belongs via"
  COMPANY ||--o{ DEPOT : has
  COMPANY ||--o{ TRAFFIC_PROFILE : has
  DEPOT }o--|| TRAFFIC_PROFILE : uses
  DEPOT ||--o{ ZONE : has
  DEPOT ||--o{ VEHICLE : has
  DEPOT ||--o{ DRIVER : has
  DRIVER |o--|| USER : "logs in as"
  COMPANY ||--o{ OUTLET : has
  OUTLET }o--o| ZONE : "in"
  OUTLET }o--o| DEPOT : "served by"
  COMPANY ||--o{ ITEM : has
  OUTLET ||--o{ ORDER : receives
  ORDER ||--|{ ORDER_LINE : has
  ITEM ||--o{ ORDER_LINE : "ordered as"
  DEPOT ||--o{ PLAN_RUN : plans
  PLAN_RUN |o--o{ PLAN_RUN : "zone runs"
  PLAN_RUN }o--o| MATRIX_CACHE : uses
  PLAN_RUN ||--o{ TRIP : creates
  VEHICLE ||--o{ TRIP : drives
  DRIVER ||--o{ TRIP : drives
  TRIP ||--|{ STOP : has
  OUTLET ||--o{ STOP : "visited at"
  STOP ||--|{ STOP_ORDER : serves
  ORDER ||--o{ STOP_ORDER : "served by"
  STOP ||--o{ ATTEMPT : has
  STOP ||--o{ PROOF : has
  STOP ||--o{ PAYMENT : collects
  STOP ||--o{ RETURN : "brings back"
  STOP ||--o{ CRATE_MOVEMENT : records
  DRIVER ||--o{ CASH_HANDOVER : hands
  CASH_HANDOVER ||--o{ PAYMENT : groups
  ORDER ||--o{ INVOICE : billed
  DRIVER ||--o{ GPS_PING : sends
  COMPANY ||--o{ EVENT : logs
  COMPANY ||--o{ API_KEY : has
  COMPANY ||--o{ WEBHOOK_ENDPOINT : has
  WEBHOOK_ENDPOINT ||--o{ WEBHOOK_DELIVERY : sends
  EVENT ||--o{ WEBHOOK_DELIVERY : "delivered as"
```

## Rules that cut across entities

- **Tenancy.** The API sets `app.company_id` at the start of every transaction (`set_config(..., true)`).
  The app role `raah_app` is not the table owner, so RLS always applies. Sign-up and support tools use a
  separate privileged role.
- **Readable numbers** are assigned by a trigger per company and prefix (`ORD-000123`); they never change
  and are what people say on the phone. Use the uuid in URLs and APIs, show the number in the UI.
- **Custom fields.** `custom jsonb` on main entities. Field definitions (label, type, required, show in app)
  live in `company_settings` key `custom_fields.<entity>`.
- **Events.** Every status change, payment, proof, plan apply and setting change writes one `events` row in
  the same transaction. Events are never updated or deleted. Webhooks, live view and audit read from it.
- **Time.** Store `timestamptz` (UTC). Show in the company timezone (default Asia/Kolkata). Driver actions
  carry the phone's time as `occurred_at`; the server's time is `recorded_at`.
- **Money.** `bigint` paise; GST split (CGST/SGST or IGST) computed on invoices, rounded per line.
- **Location.** `geography(Point,4326)`. Outlet locations improve over time: a driver's arrival GPS within
  100 m on 3 visits marks the outlet `gps_verified`.
