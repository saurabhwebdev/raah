# 08 - Open questions

Decisions that need Saurabh or a pilot customer. Each has a default so work is not blocked; the default is
what the team builds until someone decides otherwise.

| # | Question | Why it matters | Default until decided | Who |
|---|---|---|---|---|
| 1 | Pune (city + PCMC) goods-vehicle entry rules: are Tata Ace / Bolero Pickup restricted on any roads or hours? | Could ban some routes at peak hours | Assume light vans allowed everywhere; support "no entry" zones with time bands in the planner (data, not code) | Saurabh / pilot, check current traffic police orders |
| 2 | Credit policy: who can approve over-limit credit, and is old balance collected at delivery? | Payment screen and exceptions | Block over limit; dispatcher approves; show old balance, collection optional | Pilot |
| 3 | Which WhatsApp BSP: Gupshup or Interakt? Who owns the WhatsApp Business account (us or each distributor)? | Templates, costs, onboarding | Build behind an interface; start with whichever gives a sandbox first; per-distributor number | Saurabh |
| 4 | Hosting: where do we run it (Indian region for data residency)? Managed Postgres or self-run? | Cost, backups, latency | Docker on an Indian-region VM; managed Postgres with PostGIS if available, else self-run with daily backups | Saurabh |
| 5 | Geocoder for Indian addresses: Google (paid, best), MapmyIndia/Mappls (local), or open (Nominatim/Photon + pincode)? | Plan quality depends on outlet locations | Open geocoder + pincode centroid fallback + driver GPS verification; paid geocoder pluggable | Saurabh |
| 6 | Live traffic data: buy a source (Google Routes, TomTom, HERE, Mappls) or rely on calibrated profiles? | ETAs and plan accuracy | Calibrated profiles from our own GPS + stop timestamps; evaluate a paid matrix after the pilot | Saurabh |
| 7 | Invoices: does the pilot raise GST invoices in Raah, or only print challans against ERP invoices? | Invoice numbering, credit notes, legal format | Challan against ERP invoice; tax invoice mode behind a setting | Pilot |
| 8 | E-way bill: store fields only, or generate through a GSP API? | Compliance work and cost | Store fields + manual number entry | Pilot |
| 9 | SMS provider for driver OTP (MSG91, Twilio, Gupshup SMS)? DLT template registration needed | Driver login | Behind an interface; dev uses a fixed OTP | Saurabh |
| 10 | Test-mode API keys: separate test company, or flagged rows in the live company? | Integration testing | Flagged rows (`custom.test = true`) excluded from plans/reports | Saurabh |
| 11 | Working days and holidays per depot (Sundays, festivals)? | `retry_tomorrow` date, planning | Mon-Sat working; holiday list per depot in settings | Pilot |
| 12 | Do drivers carry a printed route sheet as backup? | Print feature priority | Yes, PDF route sheet from Plan today | Pilot |
| 13 | Proof rules: photo for every delivery, or only above a value / for credit? Shop OTP ever? | Time at shop (each step costs seconds) | Photo only for failures and credit; OTP off | Pilot |
| 14 | Crates: are crates tracked per outlet with deposits, or just counted? | Crate module depth | Count in/out per outlet, balance shown; no deposit money | Pilot |
| 15 | Pricing and schemes (discounts, free goods): calculated in Raah or always from the ERP? | Order totals and disputes | Prices come with the order; Raah does not compute schemes | Pilot |
| 16 | Data retention: GPS 90 days raw (then daily tracks); photos how long? | Storage cost, privacy | Photos 1 year, then delete; configurable | Saurabh |
| 17 | Languages beyond Hindi/English (Marathi for Pune drivers)? | Translation work | EN + HI in v1; Marathi strings added if the pilot asks | Pilot |
| 18 | Multi-trip per van: needed for any pilot customer (e.g. heavy beverage days)? | POC showed it hurts on normal days | Not in v1 | Pilot |

## Assumptions made while writing this pack

- Roles are fixed (`owner`, `admin`, `dispatcher`, `accountant`, `driver`, `viewer`) with permissions in
  code; only statuses, reasons, payment types and mappings are configuration rows.
- Line, link and log tables (order lines, stop orders, GPS pings, events, deliveries) have uuid +
  `company_id` but no readable number.
- Better Auth tables are included in the schema for completeness; they must be regenerated with the Better
  Auth CLI for the installed version (column names follow Better Auth's defaults).
- One trip per van per day is enforced in the database (`trips.trip_seq = 1` check); lifting it is a migration.
- E-way bill threshold and GST rules quoted are typical values to be checked, not legal advice.
