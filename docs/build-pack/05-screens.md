# 05 - Screens

Both apps ship in **English only** in v1 but are i18n-ready: every string is in translation files, config rows
have `label_en` + `translations`, and layouts allow longer text (Hindi/Marathi later). Numbers use Indian grouping
(₹1,25,000). Dates `11 Dec 2026`, times 24 h on web, 12 h with AM/PM on the driver app.

Roles: **O** owner, **A** admin, **D** dispatcher, **C** accountant, **V** viewer, **R** driver.

Every list screen: search, filters in the URL, CSV export, empty state that says what to do next, skeleton
loading, and an error state with a retry button and the request id.

---

## Web app (React + shadcn/ui, MapLibre + OpenFreeMap)

### W1. Sign in / company picker
- **Purpose:** log in; choose company if the user has several.
- **Elements:** email, password or email OTP; company list with logos.
- **Errors:** wrong password (generic message), locked after 10 tries for 15 min.
- **Roles:** all.

### W2. Setup checklist (first run)
- **Purpose:** get a new company to its first plan in one sitting.
- **Elements:** steps with ticks: Company details -> Depot -> Vans -> Drivers -> Import outlets -> Import
  items -> Import today's orders -> Plan.
- **Actions:** each step opens its screen; "Load sample data" for demos (test-mode company only).
- **Roles:** O A.

### W3. Company & settings
- **Elements:** name, GSTIN, state, timezone, logo; delivery rules (photo required?, OTP for high value
  over ₹X?, allow credit?); **credit policy** (over limit: block / warn / needs approval by chosen roles;
  collect old balance: off / optional / required); **address lookup** (open-source default, or Google with
  the company's own API key, stored encrypted and never shown again); **WhatsApp provider** (adapter picker,
  disabled until a provider is chosen); custom fields per entity, statuses/failure reasons/payment types (shows defaults,
  "Customise" creates a company override), WhatsApp templates on/off, API keys, webhooks, members & roles.
- **Roles:** O A (members, keys: O A only).

### W4. Depots & zones
- **Elements:** list + form; map pin for depot; earliest loading time, loading bays, minutes per bay,
  shift start/end, plan buffer (default 20 min), lunch window, **reload minutes between trips**, **multi-trip
  mode** (single / allow / force); **working days** (weekday toggles) and **holiday calendar**; traffic profile
  (shows "Estimated", or "Learned from N trips" with a heat-map of hour x zone factors and sample counts);
  zones drawn on the map with traffic factor and parking minutes; **van access rules**: draw restricted
  zones (no entry / avoid), pick vehicle classes, weekdays and time bands, note the source order.
- **Empty:** "Add your first depot. Drag the pin to the gate the vans use."
- **Roles:** O A (D read).

### W5. Vans, W6. Drivers
- **Vans:** registration, model, vehicle class (2W/3W/LCV/MCV/HCV, used by access rules and learned traffic),
  capacity crates/kg, depot. **Drivers:** name, phone, depot, default van,
  language, cash limit; "Send app invite" (WhatsApp/SMS link + OTP instructions); last seen, app version.
- **Errors:** duplicate registration/phone shown inline.
- **Roles:** O A D.

### W7. Outlets
- **Purpose:** keep the outlet list clean; locations decide plan quality.
- **Elements:** table (number, name, area, phone, geocode quality badge, hours, balance, crates) + map view;
  filters "No location", "Low quality location", "Possible duplicates".
- **Actions:** edit, drag pin, re-geocode, merge duplicates (keep one, move orders/history), deactivate.
- **Detail:** visits history with time-at-shop per visit, payments, balance, crates, photos.
- **Roles:** O A D (C read).

### W8. Items
- **Elements:** SKU, name, HSN, GST rate, unit, units per crate, weight, price, MRP, returnable crate.
- **Roles:** O A D.

### W9. Import (outlets, items, orders, vans, drivers)
- **Purpose:** get data in from Excel/CSV/ERP exports without hand-editing files.
- **Flow:** 1) Upload file (xlsx/csv, up to 20,000 rows). 2) **Map columns**: each file column -> Raah field,
  auto-suggested by header name and saved mappings; unit/date formats; "use this mapping next time".
  3) **Preview & fix**: rows with errors highlighted (bad pincode, unknown SKU, negative qty), address
  clean-up suggestions (expanded abbreviations, pincode from city/area), **duplicates** grouped (same phone,
  or name+area similar and within 150 m) with "merge / keep both". 4) **Geocoding** progress for new outlets
  (quality shown). 5) Commit: summary created/updated/skipped, downloadable error file.
- **Empty:** sample templates to download.
- **Errors:** file unreadable, too many rows, mapping missing a required field (listed).
- **Roles:** O A D.

### W10. Orders
- **Elements:** day picker, depot filter, status chips with counts, table (number, outlet, area, crates,
  kg, value, window, status, attempts), side panel with lines.
- **Actions:** create, edit lines (before loading), cancel (reason), mark ready, bulk select.
- **Empty:** "No orders for 11 Dec. Import today's orders or add one."
- **Roles:** O A D (C V read).

### W11. Plan today (the main screen)
- **Purpose:** turn the day's orders into van routes the dispatcher trusts.
- **Elements:** left: vans available (toggle, driver assignment, capacity); centre: map with each route in
  its own colour; right: summary (vans used, km, drive time, last van back, average load) and
  **"Won't fit today"** list: unassigned orders grouped by reason (time, capacity, window, no location),
  with suggested fixes ("add 1 van", "move to tomorrow", "extend shift by 30 min").
- **Settings drawer:** traffic profile (shows estimated/learned), plan buffer, loading start and bays
  (pre-filled from depot), **multi-trip** (single / allow / force, default from depot; "allow" shows the
  single-trip and multi-trip result side by side and picks the one with fewer vans or fewer unserved stops),
  split by zone (auto-on above 600 stops), solve time limit.
- **Map:** restricted zones active for the plan date drawn as hatched areas; a route crossing one during its
  band is flagged. Second trips drawn dashed in the van's colour.
- **Actions:** Plan (progress bar; zone runs shown separately), drag stop between routes (re-times the
  route instantly, warns on windows/capacity), lock a route, re-plan unlocked routes, compare with previous
  run, **Apply** (creates trips; sends drivers a push notification), print/share route sheets (PDF).
- **Empty:** "No ready orders" with links to Orders/Import.
- **Errors:** planner unavailable (show last good run, retry), outlets without location (block with list).
- **Roles:** D A O (V read).

### W12. Live view
- **Purpose:** see the day as it happens.
- **Elements:** map with vans (moving icon, last ping age), route lines, stops coloured by status; side list
  of trips with progress bar (done/total), ETA to next stop, ahead/behind plan in minutes, cash collected.
- **Actions:** click van -> trip timeline (planned vs actual per stop, time at shop), call driver, move a
  stop to another van, mark stop skipped.
- **Live updates:** WebSocket; banner "Reconnecting..." when the socket drops; data age shown per van.
- **Roles:** D A O V.

### W13. Exceptions
- **Purpose:** one list of things that need a human, oldest first.
- **Types:** failed visits (with photo, reason, next action), van running late (> 20 min behind), window will
  be missed (ETA after window), arrival far from outlet (> 300 m), delivered after reassignment, credit
  limit approvals, rejected sync commands, driver not synced for 30 min, cash difference.
- **Actions:** per type (approve credit, reschedule, assign to another van, update outlet location from the
  arrival GPS, mark resolved with note).
- **Empty:** "All clear."
- **Roles:** D A O (cash items: C).

### W14. End of day / cash
- **Elements:** per driver: trips, delivered/failed counts, expected cash, UPI/cheque/credit totals, returns,
  crates in/out, handover status.
- **Actions:** count cash (denominations grid fills the total), settle, mark disputed with note, verify UPI
  and cheques (bulk), print day summary.
- **Errors:** cannot settle while the trip is in progress (button disabled with reason).
- **Roles:** C A O (D read).

### W15. Reports
- Daily summary; plan vs actual (km, time, per-stop arrival error); **time at shop** (median and spread by
  outlet type, zone, driver; parking vs unloading split); driver performance; outlet service (on-time %,
  failed visits, reasons); cash & credit ageing; traffic calibration (estimated vs actual leg times by hour).
- **Actions:** date range, depot, export CSV.
- **Roles:** O A D C V.

---

## Driver app (Expo + PowerSync, offline-first)

Big buttons (min 48 px), English (i18n-ready), works in sunlight (high contrast), one hand. Every screen shows a small
sync badge: green (synced), amber (n pending), red (needs attention).

### R1. OTP login
- **Elements:** phone number, 6-digit OTP (auto-read SMS on Android).
- **Errors:** "This number is not registered. Ask your depot." Wrong OTP: 5 tries, then wait 10 min.

### R2. Today
- **Elements:** trip tabs when the driver has several trips today ("Trip 1 of 2"), trip card (van, stops
  count, crates, start time), reload countdown between trips, Load checklist (crates by item group),
  Start trip button, then the stop list in order with status, window, ETA, and next stop highlighted.
- **Actions:** Start loading, Loaded, Start trip; open stop; navigate (opens Google Maps with the outlet
  point); call depot.
- **Empty:** "No trip for today yet. The office will send it."
- **Offline:** all works; banner "Offline: everything is saved on the phone."

### R3. Stop detail
- **Elements:** outlet name, owner, phone (tap to call), address + landmark, map, window, orders and value,
  balance/credit limit, crates held, notes; big buttons **Arrived** -> **Start unloading** ->
  **Deliver** / **Could not deliver**.
- **Rules:** Arrived records GPS; if > 300 m from the outlet asks "Are you at the shop?" (answer logged).

### R4. Deliver per item
- **Elements:** line list with ordered qty; stepper for delivered qty (defaults to full); for any shortfall
  pick a reason (damaged, expired, wrong item, refused) and returned qty; crates out/in steppers; total
  updates live.
- **Errors:** qty above ordered blocked; reason required for shortfall.

### R5. Payment
- **Elements:** amount due (this delivery + optional old balance), payment type buttons (from config),
  amount, UPI reference / cheque number when required, split payment (e.g. part cash part UPI),
  credit (blocked over limit -> "Ask office" sends an approval request; works offline as a pending request).
- **Errors:** amount over due needs confirmation; reference missing.

### R6. Proof
- **Elements:** camera (photo of goods/shop), signature pad, optional OTP from the shop owner (sent by
  WhatsApp), note. Required items come from settings and failure reason rules.
- **Offline:** photos saved on the phone, uploaded later; shown as "waiting to upload".

### R7. Failed visit
- **Elements:** reason list (from config), photo if the reason requires it, note if required,
  next action (pre-selected from reason default): try again later today / tomorrow / return to depot.
- **Actions:** Save -> next stop.

### R8. Cash summary
- **Elements:** per trip and for the day: cash collected (by stop), UPI/cheque/credit totals, returns and crates, expected cash to hand
  over; **Submit to cashier** button at the depot.
- **Errors:** cannot submit while stops are open (lists them).

### R9. Sync / needs attention
- **Elements:** last sync time, pending uploads count, photos waiting, items rejected by the office with the
  reason and what to do ("Payment above due amount: re-enter or call office"), app version, storage left.
- **Actions:** Sync now, retry photo uploads, send diagnostics to support.
