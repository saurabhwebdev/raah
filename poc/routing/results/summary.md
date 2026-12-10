# Raah routing proof of concept: results

Sample day: **500 outlets** across Pune and PCMC, 938 crates / 11,306 kg to deliver, 54 outlets with tight time windows, **12 vans** (8 Bolero Pickup 100 crates/1,300 kg, 4 Tata Ace 60 crates/750 kg; 1,040 crates total, so the fleet is 90% full by crates), shift 08:00-19:00 from the Hadapsar warehouse. Distances and times are real road values from OSRM (OpenStreetMap, car profile, free-flow: no traffic).

## Comparison

| Metric | Baseline (manual) | VROOM + windows | VROOM, no windows |
|---|---|---|---|
| Vans used | 12 / 12 | 11 / 12 | 11 / 12 |
| Total km | 1,143 | 865 | 814 |
| Total drive time | 29.9 h | 23.9 h | 22.7 h |
| Total route time (incl. service + waiting) | 147.4 h | 114.9 h | 131.0 h |
| Avg load (crates or kg, whichever is higher) | 90% | 96% | 95% |
| Longest route | 15.2 h | 11.0 h | 14.5 h |
| Last van back at depot | 23:10 | 18:59 | 22:27 |
| Vans back after 19:00 shift end | 8 | 0 | 8 |
| Unassigned stops | 5 | 0 | 0 |
| Shop time-window violations | 75 | 0 | 65 |
| Solver runtime | 0.0 s | 34.2 s | 27.1 s |

All three plans are scored the same way: the van leaves at 08:00, drives the OSRM time between stops, waits if a shop is not open yet, and a stop counts as a violation if the van arrives after the shop's window closes.

## What this means

- **The optimiser saves 278 km (-24%) and 6.0 driving hours (-20%) a day** against a sensible manual plan (areas by direction from the depot, vans filled by capacity, nearest stop next).
- The manual plan returns its last van at 23:10, with 8 van(s) past 19:00 and 75 shop(s) reached after closing or after their delivery window. The optimised plan has 0 violations, every van back by 18:59, using 11 vans.
- Ignoring shop windows looks shorter on paper (814 km vs 865 km), but in practice 65 shops get their goods outside their window, and because vans then wait at shops that open at 09:00 or later, 8 vans run past 19:00 (last back 22:27). Time windows must be part of the model.
- Solving the full day takes about 34 seconds on 2 CPU cores, of which roughly half is OSRM building the 501 x 501 travel-time matrix. That is fine for a planner pressing "Optimise" the evening before or in the morning.
- A real dispatcher who knows the city may do better than this baseline, so treat the savings as an upper-middle estimate. Customer pilots should compare against their actual route sheets.

## How it scales (VROOM, time windows on, exploration level 2, 2 CPU cores)

| Stops | Vans | Matrix (OSRM) | Solve | Total wall time | Unassigned |
|---|---|---|---|---|---|
| 100 | 3 | 1.1 s | 1.0 s | 2.1 s | 0 |
| 250 | 6 | 3.9 s | 6.6 s | 10.5 s | 0 |
| 500 | 12 | 11.2 s | 19.8 s | 31.1 s | 0 |
| 1,000 | 24 | 36.4 s | 67.3 s | 103.7 s | 0 |

The 1,000-stop set is the 500 outlets plus a jittered copy (about 150 m away), with the fleet doubled.

## Problems found and notes

- OSRM coverage: 9 random points (out of 509) had no road within 250 m (hills, the river, military land) and were re-drawn; every outlet is now within 250 m of a road. All 251,001 matrix pairs were routable (0 unreachable).
- Matrix speed: OSRM's 501 x 501 table took 11.8 s. We use the MLD algorithm (good for updating speeds/traffic later). The CH algorithm makes big matrices several times faster; worth switching if matrix time matters more than live traffic weights.
- I raised OSRM `--max-table-size` (default 100 locations) to 3,000 and VROOM's `maxlocations` to 3,000 and request size to 10 MB. Without that, anything over 100 stops fails.
- VROOM exploration level: the server default (5) had not finished the 500-stop problem after about 5 minutes, so I stopped it. Levels 0, 1 and 2 took 19, 28 and 31 s and improved cost by only about 1% from 0 to 2, so the POC uses level 2. Each request can also set a hard time limit.
- Travel times are free-flow (no traffic data). Real Pune times will be noticeably longer at peak hours (not measured here; my rough guess is 20-50%). Options: a per-hour speed factor, OSRM traffic updates, or a commercial traffic matrix later.
- The no-windows plan still keeps the van shift (08:00-19:00).

## 50 vans x 100 stops (5,000 stops) later

- Not tested yet. Extrapolating from the table above (time roughly triples each time stops double), one 5,000-stop run would take well over 10 minutes, and a 5,000 x 5,000 matrix is 25 million pairs.
- Realistic approach: split by depot or zone first, then solve each zone of 500-1,000 stops in parallel. Each zone then behaves like the runs above (seconds to a minute).
- Give VROOM 4+ cores and a time limit, cache the matrix (outlets rarely move), and only re-solve changed zones during the day.

## Files

- `data/sample.json`, `data/outlets.csv`, `data/outlets.geojson`, `data/vans.csv`: sample data
- PostGIS (127.0.0.1:5434, db `raah`, schema `poc`): `depots`, `outlets`, `vans`, `orders`, `plan_routes` (each van's route per plan as a road LineString)
- Baseline note: 5 stops did not fit once the 12 vans were full (capacity or the 45-stops-per-van rule), so the baseline km are for 495 stops, not 500.
- `results/results.json`: every route, stop order and arrival time
- `results/map.html`: map of both plans (open in a browser; needs internet for map tiles)
- Scripts: `gen_data.py` (data), `plans.py` (plans + scaling), `realistic.py` + `traffic.yml` (traffic mode), `report.py` (this file + map); `results/realistic.json` has every traffic-mode route and simulated arrival time

# With traffic and real-world factors (estimated)

Same 500 outlets and 12 vans, but every plan is now driven through a **time-dependent simulation**: travel time = OSRM free-flow x light-vehicle factor x time-of-day factor (at the moment the van leaves) x average of the two zones' congestion factors. On top of that: vans load in waves (4 at a time, 30 min each, so departures at 08:30 / 09:00 / 09:30), every stop gets 3-5 extra minutes to park and walk in (5 in the old city), and each driver takes a 30-minute lunch between 13:00 and 15:00. All factors are in `traffic.yml`.

VROOM can't use travel times that change through the day, so the traffic-aware plan uses a fixed matrix scaled by the shift-average factor (1.45) and zone factors, then I re-simulated it with the hour-by-hour factors and ran a repair pass (tighten windows / shift end wherever the simulation is late, re-solve, keep the best of up to 5 tries).

| Metric | Manual baseline | VROOM, free-flow times | VROOM, traffic-aware + repair | VROOM, traffic-aware, 18 vans |
|---|---|---|---|---|
| Vans used | 12 / 12 | 12 / 12 | 12 / 12 | 18 / 18 |
| Stops served | 495 / 500 | 442 / 500 | 403 / 500 | 500 / 500 |
| Total km | 1,143 | 792 | 736 | 1,056 |
| Drive time (with traffic) | 46.6 h | 35.5 h | 30.9 h | 45.5 h |
| Route time (drive + stops + waits + lunch) | 179.7 h | 132.4 h | 119.9 h | 160.0 h |
| Longest route | 18.8 h | 11.6 h | 10.7 h | 10.5 h |
| Last van back | 03:17 next day | 20:13 | 19:09 | 18:58 |
| Vans back after 19:00 | 11 | 12 | 4 | 0 |
| Shops served late (after window) | 166 | 13 | 0 | 0 |
| Avg load | 90% | 82% | 76% | 60% |
| Solver time (incl. repair tries) | 0 s | 72 s | 327 s | 160 s |
| Avg arrival vs plan's promised time | n/a | +30 min | -2 min | -5 min |
| Stops > 15 min later than promised | n/a | 85% | 0% | 3% |

Km and hours are not directly comparable across columns, because each plan serves a different number of stops.

## What changes with traffic

- **12 vans are not enough for 500 stops on a real Pune day.** The biggest cost is not traffic but time at the shop: about 102 van-hours of unloading and parking, against roughly 31 hours of driving. Loading waves and lunch take another ~1.5 hours off each van's day.
- **The manual plan breaks down completely:** 11 of 12 vans finish after 19:00, the last at 03:17 next day, and 166 shops are served after their window.
- **A free-flow plan makes promises it can't keep.** Planned without traffic, VROOM leaves 58 stops out (because of loading, parking and lunch), and in traffic its vans arrive on average 30 min later than planned (85% of stops more than 15 min late); all 12 vans run past 19:00 and 13 shops are missed.
- **The traffic-aware plan is honest:** arrival times hold (90% of stops within 3 min of the promised time), 0 late shops, last van back 19:09 (4 vans a few minutes over). But with 12 vans it can only serve 403 of 500 stops; it tells the planner up front which 97 won't fit, instead of finding out at 7 pm.
- **To serve all 500 stops on time you need about 18 vans** under these assumptions (1,056 km, all back by 18:58, 0 late shops; 17 vans left one van a few minutes past 19:00). Average load drops to 60%, so the fleet is limited by time, not by space. Cheaper options to test: start loading earlier (07:00), more loading bays, or a second short trip for vans that finish early.
- The repair pass helps only a little because the solver re-shuffles stops between vans on each try. A better fix (later) is to plan with a time-dependent router, or cut the day into time bands and use the band's matrix for each van.

## Estimated vs measured

- **Measured (real data):** road network and distances (OpenStreetMap via OSRM), free-flow drive times, solver run times.
- **Estimated (my assumptions, not calibrated):** time-of-day factors (1.10 night to 1.75 evening peak), zone factors (0.95 PCMC to 1.25 old city), light-vehicle factor 1.1, parking 3-5 min, loading 30 min in waves of 4, lunch 30 min. The sample outlets, orders and service times are synthetic.
- To calibrate: record planned vs actual arrival times from the first pilot routes (the driver app will have GPS pings and delivery timestamps), fit the factors per hour and zone, and update `traffic.yml`.
- No paid traffic APIs were used. I did not change the OSRM car profile itself (that needs a full map rebuild); light-vehicle slowness is the single factor above.

## Goods-vehicle rules in Pune (to be checked)

- Pune traffic police and PCMC have issued time-based entry restrictions for heavy goods vehicles in parts of the city. Light commercial vehicles like the Tata Ace and Bolero Pickup are generally understood to be allowed, but **I have not verified the current notifications**. Before a pilot, check the latest Pune City and PCMC traffic police orders (restricted roads, no-entry hours, any LCV rules near the old city and on arterials) and add them as time-banned zones or roads.


# Cheaper options than more vans (with traffic, estimated)

Same outlets, traffic model and replay as the section above. Each option is run with 12 vans, then the smallest fleet is searched that serves **all 500 stops with 0 late shops and every van back by 19:00** (19:00 is judged in the replay; the plan itself aims to finish by 18:40, a 20-min buffer for the evening peak). Repair tries: 2. The current setup is re-run the same way so all rows are comparable. (The section above found 18 vans for the current setup with an older search that had no planning buffer; with the buffer the same setup needs 17. That one-van gap is the kind of noise described at the end of this section.)

Second trip method: VROOM 1.14 has no multi-trip support, so each van is modelled as two shifts: a morning run that must be back by 13:30, lunch + reload at the depot, and an afternoon run from 14:00, each with a full load.

| Option | Stops served with 12 vans | Vans needed for all 500 | km | Drive time | Avg load | Last van back | Late shops | Planning time (one run) |
|---|---|---|---|---|---|---|---|---|
| Current setup (4 bays from 08:00, one trip) | 388 | **17** | 1,047 | 45.2 h | 63% | 18:45 | 0 | 118 s |
| A: loading starts 07:00 | 406 | **16** | 1,011 | 44.4 h | 68% | 18:45 | 0 | 51 s |
| B: 6 loading bays | 398 | **17** | 1,029 | 45.7 h | 64% | 18:42 | 0 | 44 s |
| B: 12 loading bays (all leave 08:30) | 403 | **16** | 1,036 | 45.8 h | 68% | 18:46 | 0 | 156 s |
| C: second trip (back by 13:30, reload, out 14:00) | 337 | **21** | 1,723 | 64.2 h | 25% | 18:43 | 0 | 35 s |
| D: 07:00 start + 12 bays + second trip | 356 | **18** | 1,607 | 58.2 h | 30% | 18:46 | 0 | 38 s |
| A: loading starts 07:00, parking +2 min | 363 | **18** | 1,069 | 46.4 h | 59% | 18:45 | 0 | 50 s |
| A: loading starts 07:00, parking -2 min | 454 | **16** | 983 | 43.4 h | 70% | 18:44 | 0 | 72 s |
| E: 07:00 start + 12 bays, one trip | 405 | **16** | 1,032 | 44.3 h | 67% | 18:47 | 0 | 39 s |

km, drive time, load, last van back and late shops are for the minimum fleet. Avg load is per trip.

## What the options show

- **Starting loading at 07:00 or adding bays gives a small gain: 16 vans instead of 17, and 406 instead of 388 stops with 12 vans.** Vans reach the first shops as they open, even though more driving falls in the 08-10 peak. One van is within the noise (see the last point), so treat this as 'helps a little', not as a sure saving.
- **More loading bays help about as much (12 bays: 16 vans; 6 bays: 17).** Doing both (option E: 07:00 + 12 bays) needs 16 vans, so the gains do not add up: once vans leave early enough, the shop opening times (mostly 09:00) are the limit.
- **A second trip makes things worse (21 vans; 18 combined with the others).** The vans are not running out of space (they were only 60-70% full), they run out of time, and driving back to Hadapsar mid-day costs time. Second trips only make sense if vans are full before lunch, e.g. on heavy order days.
- **Shop time matters most.** On the best option, +2 min per stop needs 18 vans and -2 min needs 16 (14 and 15 vans already reached all 500 stops, with one shop late). With 12 vans, -2 min serves 454 stops vs 406: more than any scheduling change. Faster drops (orders packed per shop the night before, digital proof of delivery, cash-free payment) are worth more than loading changes, and parking/walk-in time is the first number to measure in a pilot.
- The search results have about +/- 1 van of noise: the solver is heuristic and a single late shop can push the answer up by one. Treat 16 vs 17 as "about the same", and 16 vs 21 as a real difference.

