# 03 - State machines

The allowed transitions are seeded in `status_transitions` (global defaults, `company_id = NULL`). Code must
check that table, not hard-code the lists below; this page explains them. A company may add statuses or
transitions (for example an extra `on_hold`), but may not remove a terminal status used by reports.

Every transition, in the same database transaction:
1. checks the transition exists for the actor's role (`system` = Raah itself),
2. updates the row,
3. inserts one `events` row: `event_type = '<entity>.<new_status>'`, `data = {from, to, reason?, ...}`,
4. queues side effects as pg-boss jobs (never call WhatsApp/webhooks inside the transaction).

Implemented by `transition(tx, {entity, id, to, actor, reason?, occurredAt?, idempotencyKey?, sideEffects?})` in
`packages/domain/src/transition.ts`. It runs on the caller's tenant transaction, locks the row, and prefers a
company `status_transitions` row over the global one. An illegal move or a role not in `roles` throws
`TransitionError` (`invalid_transition`, HTTP 409). A missing row, or one hidden by RLS, throws `not_found` (404).

Driver actions arrive through sync and may be minutes or hours late. They carry the phone time
(`occurred_at`); see `04-api.md` for conflict rules.

## Order

```mermaid
stateDiagram-v2
  [*] --> new
  new --> ready: validated (outlet geocoded, lines ok)
  ready --> planned: plan run applied
  planned --> ready: removed from plan
  planned --> loaded: trip loaded
  loaded --> out_for_delivery: trip started
  out_for_delivery --> delivered: all lines delivered
  out_for_delivery --> partially_delivered: some lines delivered
  out_for_delivery --> failed: stop failed
  failed --> ready: next action = retry
  failed --> returned: next action = return to depot
  failed --> cancelled
  new --> cancelled
  ready --> cancelled
```

| Transition | Who | Side effects |
|---|---|---|
| new -> ready | system (after validation), dispatcher | none. Blocked if outlet has no location. |
| ready -> planned | system (plan apply) | event only |
| planned -> ready | dispatcher | removes the stop_order link; stop deleted if empty |
| planned -> loaded -> out_for_delivery | system (follows trip) | event only |
| out_for_delivery -> delivered / partially_delivered | system (from stop outcome) | invoice PDF job; webhook `stop.delivered` |
| out_for_delivery -> failed | system (from stop outcome, unless next action is retry_today) | webhook `stop.failed`; WhatsApp failure alert to the office if configured |
| failed -> ready | system (retry_today / retry_tomorrow), dispatcher | `retry_tomorrow` moves `delivery_date` to the next working day; `attempts` + 1 |
| failed -> returned | system (return_to_depot), dispatcher | stock comes back; credit note if invoiced |
| * -> cancelled | dispatcher, admin | only before delivery; event with reason |

Order status is **derived from its lines** when the stop closes:
all lines `delivered` -> order `delivered`; some delivered -> `partially_delivered`; none -> `failed`.

## Order line (partial delivery)

`pending` -> `delivered` (qty_delivered = qty_ordered) | `partial` (0 < qty_delivered < qty_ordered) |
`refused` (qty_delivered = 0, with a failure reason that `applies_to = 'order_line'`).
`qty_returned` records stock brought back for that line (damaged/expired). Rule:
`qty_delivered + qty_returned <= qty_ordered` (database check).

## Trip

A van can do several trips a day (`trip_seq` 1, 2, ...). Trip *n+1* can only move to `loading` after trip
*n* of the same van is `completed`; the planner leaves at least `depots.reload_minutes` between them, and
the database rejects overlapping planned times for one van.

```mermaid
stateDiagram-v2
  [*] --> planned
  planned --> loading
  loading --> loaded
  loaded --> in_progress: driver taps Start
  in_progress --> returning: last stop closed
  returning --> completed: back at depot
  in_progress --> completed: dispatcher force-close
  completed --> closed: cash handover settled
  planned --> cancelled
```

| Transition | Who | Side effects |
|---|---|---|
| planned -> loading -> loaded | dispatcher or driver (depot screen / app) | orders -> loaded; `loaded_at` set |
| loaded -> in_progress | driver | orders -> out_for_delivery; GPS tracking on; first stop -> en_route |
| in_progress -> returning | system (all stops terminal) or driver | ETA to depot shown in live view |
| returning -> completed | driver (geofence at depot or tap) | cash handover for the day opened (or updated) with expected cash; per-trip cash and crate subtotals shown |
| in_progress -> completed | dispatcher | open stops -> failed with reason `no_time` unless chosen otherwise |
| completed -> closed | accountant, admin, system (handover settled) | trip locked for edits; all of the driver's trips that day close together |
| completed (trip n) -> next trip loading | driver, dispatcher | crates returned on trip n recorded; reload starts; next trip's ETAs recalculated from the actual return time |
| planned -> cancelled | dispatcher, admin | its orders -> ready |

## Stop

```mermaid
stateDiagram-v2
  [*] --> planned
  planned --> en_route: previous stop closed / trip started
  en_route --> arrived: driver taps Arrived (or geofence)
  planned --> arrived
  arrived --> unloading: driver taps Start unloading
  unloading --> delivered
  unloading --> partially_delivered
  arrived --> failed
  unloading --> failed: everything refused
  en_route --> failed
  planned --> failed
  planned --> skipped: dispatcher moves it
  en_route --> skipped
```

Timestamps recorded on the phone (all required for calibration):

| Step | Column |
|---|---|
| Driver taps Arrived (or 50 m geofence + speed < 5 km/h for 30 s) | `arrived_at`, `arrival_location`, `arrival_distance_m` |
| Driver taps Start unloading | `unload_started_at`; `parking_seconds = unload_started_at - arrived_at` |
| Driver finishes items + payment | `unload_finished_at` |
| Driver leaves (moves > 100 m or taps Next) | `departed_at` |

| Transition | Who | Side effects |
|---|---|---|
| -> en_route | system | ETA recalculated; WhatsApp "van nearby" job armed (sent at ~500 m) |
| -> arrived | driver / geofence | event `stop.arrived`; arrival > 300 m from outlet flags "location check" exception |
| -> delivered / partially_delivered | driver | order lines + orders updated; payment recorded; WhatsApp receipt; webhook `stop.delivered` |
| -> failed | driver (reason required; photo if the reason requires it), dispatcher | next action from reason default (driver may change: retry later today / tomorrow / return to depot); webhook `stop.failed`; exception for dispatcher |
| -> skipped | dispatcher | stop moved to another trip or back to unplanned |

**Failed visit, next action:**
- `retry_today`: the failed stop stays as history; a new stop for the same outlet and orders is added at the
  end of the same trip (or another van, dispatcher's choice) with `attempt_no` + 1. The order stays
  `out_for_delivery` and does not pass through `failed`.
- `retry_tomorrow`: order -> ready with next delivery date; appears in tomorrow's plan.
- `return_to_depot`: goods come back; order -> returned at trip close.
- `cancel`: only dispatcher/admin.

## Payment

`collected` -> `handed_over` (in a submitted cash handover; cash only) -> `verified` (accountant).
Non-cash: `collected` -> `verified` (accountant matches UPI/bank statement; or system via payment-gateway
webhook later). `verified` -> `bounced` (cheque bounce, UPI reversal): outlet balance goes back up, event
`payment.bounced`. `collected` -> `voided` (entered by mistake; accountant only, reason required).
Credit sales are a payment with `payment_type = credit`: no money, outlet `balance_paise` increases.
A stop is blocked from credit if `balance + amount > credit_limit` unless a dispatcher approves (event logged).

## Cash handover

One handover per driver per day covers all of that driver's trips; the End of day screen shows the
breakdown per trip (cash, UPI, cheque, credit, crates out/in) so differences can be traced to a trip.

```mermaid
stateDiagram-v2
  [*] --> open: trip completed
  open --> submitted: driver submits
  submitted --> settled: counted = expected
  submitted --> disputed: counted != expected
  disputed --> settled: resolved with note
```

| Transition | Who | Side effects |
|---|---|---|
| open -> submitted | driver (app) | cash payments -> handed_over; expected = sum of cash payments |
| submitted -> settled | accountant, admin | `counted_paise`, denominations, `received_by`; trip -> closed; webhook `cash.settled` |
| submitted -> disputed | accountant, admin | difference shown on End of day; owner notified |
| disputed -> settled | accountant, admin | note required (e.g. "Rs 200 short, deducted") |

## Plan run

`queued` -> `running` -> `done` (ready to review) -> `applied` | `discarded`; `running` -> `failed`.
Applying is one transaction: creates trips (with `trip_seq` for 2nd trips) + stops, moves orders to `planned`, writes events. A newer applied
run for the same depot/date replaces trips that have not started (`planned` status only).
