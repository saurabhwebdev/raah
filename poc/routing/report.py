"""Step 5: results/summary.md and results/map.html from results/results.json."""
import json
import os

from common import DEPOT, RES, hhmm, load_json

R = json.load(open(os.path.join(RES, "results.json")))
sample = load_json("sample.json")
outlets = sample["outlets"]
P = R["plans"]
_rt = os.path.join(RES, "realistic.json")
RT = json.load(open(_rt)) if os.path.exists(_rt) else None
_sc = os.path.join(RES, "scenarios.json")
SC = json.load(open(_sc)) if os.path.exists(_sc) else None
KEYS = ["baseline", "optimised", "optimised_notw"]
COLS = ["Baseline (manual)", "VROOM + windows", "VROOM, no windows"]

ROWS = [
    ("Vans used", lambda m: f"{m['vans_used']} / 12"),
    ("Total km", lambda m: f"{m['total_km']:,.0f}"),
    ("Total drive time", lambda m: f"{m['drive_h']:.1f} h"),
    ("Total route time (incl. service + waiting)", lambda m: f"{m['route_h']:.1f} h"),
    ("Avg load (crates or kg, whichever is higher)", lambda m: f"{m['avg_load_pct']:.0f}%"),
    ("Longest route", lambda m: f"{m['longest_route_h']:.1f} h"),
    ("Last van back at depot", lambda m: m["latest_return"]),
    ("Vans back after 19:00 shift end", lambda m: str(m["shift_overruns"])),
    ("Unassigned stops", lambda m: str(m["unassigned"])),
    ("Shop time-window violations", lambda m: str(m["tw_violations"])),
    ("Solver runtime", lambda m: f"{m['runtime_s']:.1f} s"),
]


def pct(a, b):
    return f"{(a - b) / b * 100:+.0f}%"


def summary():
    b, o, n = (P[k]["metrics"] for k in KEYS)
    tc = sum(x["crates"] for x in outlets)
    tk = sum(x["kg"] for x in outlets)
    tight = sum(1 for x in outlets if x["tw_end"] - x["tw_start"] < 11 * 3600)
    L = []
    L.append("# Raah routing proof of concept: results\n")
    L.append(f"Sample day: **500 outlets** across Pune and PCMC, {tc} crates / {tk:,.0f} kg to deliver, "
             f"{tight} outlets with tight time windows, **12 vans** (8 Bolero Pickup 100 crates/1,300 kg, "
             f"4 Tata Ace 60 crates/750 kg; 1,040 crates total, so the fleet is {tc / 1040:.0%} full by crates), "
             "shift 08:00-19:00 from the Hadapsar warehouse. Distances and times are real road values from "
             "OSRM (OpenStreetMap, car profile, free-flow: no traffic).\n")
    L.append("## Comparison\n")
    L.append("| Metric | " + " | ".join(COLS) + " |")
    L.append("|---|" + "---|" * len(COLS))
    for label, f in ROWS:
        L.append(f"| {label} | " + " | ".join(f(P[k]["metrics"]) for k in KEYS) + " |")
    L.append("\nAll three plans are scored the same way: the van leaves at 08:00, drives the OSRM time between "
             "stops, waits if a shop is not open yet, and a stop counts as a violation if the van arrives after "
             "the shop's window closes.\n")

    L.append("## What this means\n")
    L.append(f"- **The optimiser saves {b['total_km'] - o['total_km']:,.0f} km ({pct(o['total_km'], b['total_km'])}) "
             f"and {b['drive_h'] - o['drive_h']:.1f} driving hours ({pct(o['drive_h'], b['drive_h'])}) a day** against "
             f"a sensible manual plan (areas by direction from the depot, vans filled by capacity, nearest stop next).")
    L.append(f"- The manual plan returns its last van at {b['latest_return']}, with {b['shift_overruns']} van(s) past 19:00 "
             f"and {b['tw_violations']} shop(s) reached after closing or after their delivery window. The optimised plan "
             f"has {o['tw_violations']} violations, every van back by {o['latest_return']}, using {o['vans_used']} vans.")
    L.append(f"- Ignoring shop windows looks shorter on paper ({n['total_km']:,.0f} km vs {o['total_km']:,.0f} km), but "
             f"in practice {n['tw_violations']} shops get their goods outside their window, and because vans then "
             f"wait at shops that open at 09:00 or later, {n['shift_overruns']} vans run past 19:00 (last back "
             f"{n['latest_return']}). Time windows must be part of the model.")
    L.append(f"- Solving the full day takes about {o['runtime_s']:.0f} seconds on 2 CPU cores, of which roughly "
             "half is OSRM building the 501 x 501 travel-time matrix. That is fine for a planner pressing \"Optimise\" "
             "the evening before or in the morning.")
    L.append("- A real dispatcher who knows the city may do better than this baseline, so treat the savings as an "
             "upper-middle estimate. Customer pilots should compare against their actual route sheets.\n")

    L.append("## How it scales (VROOM, time windows on, exploration level 2, 2 CPU cores)\n")
    L.append("| Stops | Vans | Matrix (OSRM) | Solve | Total wall time | Unassigned |")
    L.append("|---|---|---|---|---|---|")
    for s in R["scaling"]:
        L.append(f"| {s['stops']:,} | {s['vans']} | {s['matrix_ms'] / 1000:.1f} s | {s['solve_ms'] / 1000:.1f} s | "
                 f"{s['wall_s']:.1f} s | {s['unassigned']} |")
    L.append("\nThe 1,000-stop set is the 500 outlets plus a jittered copy (about 150 m away), with the fleet doubled.\n")

    L.append("## Problems found and notes\n")
    L.append(f"- OSRM coverage: 9 random points (out of 509) had no road within 250 m (hills, the river, military land) "
             f"and were re-drawn; every outlet is now within 250 m of a road. All {501 * 501:,} matrix pairs were "
             f"routable ({R['unreachable_pairs']} unreachable).")
    L.append(f"- Matrix speed: OSRM's 501 x 501 table took {R['matrix_s']:.1f} s. We use the MLD algorithm "
             "(good for updating speeds/traffic later). The CH algorithm makes big matrices several times faster; "
             "worth switching if matrix time matters more than live traffic weights.")
    L.append("- I raised OSRM `--max-table-size` (default 100 locations) to 3,000 and VROOM's `maxlocations` to 3,000 "
             "and request size to 10 MB. Without that, anything over 100 stops fails.")
    L.append("- VROOM exploration level: the server default (5) had not finished the 500-stop problem after about 5 minutes, "
             "so I stopped it. Levels 0, 1 and 2 took 19, 28 and 31 s and improved cost by only about 1% from 0 to 2, "
             "so the POC uses level 2. Each request can also set a hard time limit.")
    L.append("- Travel times are free-flow (no traffic data). Real Pune times will be noticeably longer at peak hours "
             "(not measured here; my rough guess is 20-50%). Options: "
             "a per-hour speed factor, OSRM traffic updates, or a commercial traffic matrix later.")
    L.append("- The no-windows plan still keeps the van shift (08:00-19:00).\n")
    L.append("## 50 vans x 100 stops (5,000 stops) later\n")
    L.append("- Not tested yet. Extrapolating from the table above (time roughly triples each time stops double), one "
             "5,000-stop run would take well over 10 minutes, and a 5,000 x 5,000 matrix is 25 million pairs.")
    L.append("- Realistic approach: split by depot or zone first, then solve each zone "
             "of 500-1,000 stops in parallel. Each zone then behaves like the runs above (seconds to a minute).")
    L.append("- Give VROOM 4+ cores and a time limit, cache the matrix (outlets rarely move), and only re-solve "
             "changed zones during the day.\n")
    L.append("## Files\n")
    L.append("- `data/sample.json`, `data/outlets.csv`, `data/outlets.geojson`, `data/vans.csv`: sample data")
    L.append("- PostGIS (127.0.0.1:5434, db `raah`, schema `poc`): `depots`, `outlets`, `vans`, `orders`, `plan_routes` "
             "(each van's route per plan as a road LineString)")
    L.append("- Baseline note: 5 stops did not fit once the 12 vans were full (capacity or the 45-stops-per-van rule), "
             "so the baseline km are for 495 stops, not 500.")
    L.append("- `results/results.json`: every route, stop order and arrival time")
    L.append("- `results/map.html`: map of both plans (open in a browser; needs internet for map tiles)")
    L.append("- Scripts: `gen_data.py` (data), `plans.py` (plans + scaling), `realistic.py` + `traffic.yml` "
             "(traffic mode), `report.py` (this file + map); `results/realistic.json` has every traffic-mode route and "
             "simulated arrival time")
    L.extend(traffic_section())
    L.extend(options_section())
    open(os.path.join(RES, "summary.md"), "w").write("\n".join(L) + "\n")


def ret(hm):
    h, m = map(int, hm.split(":"))
    return f"{h - 24:02d}:{m:02d} next day" if h >= 24 else hm


def traffic_section():
    if not RT:
        return []
    C = RT["config"]
    ks = ["rt_baseline", "rt_vroom_ff", "rt_vroom_traffic"] + (["rt_vroom_traffic_fleet"] if "rt_vroom_traffic_fleet" in RT["plans"] else [])
    M = [RT["plans"][k]["metrics"] for k in ks]
    b, ff, ta = M[0], M[1], M[2]
    fl = M[3] if len(M) > 3 else None
    L = ["\n# With traffic and real-world factors (estimated)\n"]
    L.append("Same 500 outlets and 12 vans, but every plan is now driven through a **time-dependent simulation**: "
             "travel time = OSRM free-flow x light-vehicle factor x time-of-day factor (at the moment the van leaves) "
             "x average of the two zones' congestion factors. On top of that: vans load in waves "
             f"({C['loading_bays']} at a time, {C['loading_min']} min each, so departures at 08:30 / 09:00 / 09:30), "
             "every stop gets 3-5 extra minutes to park and walk in (5 in the old city), and each driver takes a "
             "30-minute lunch between 13:00 and 15:00. All factors are in `traffic.yml`.\n")
    L.append("VROOM can't use travel times that change through the day, so the traffic-aware plan uses a fixed "
             f"matrix scaled by the shift-average factor ({RT['avg_tod_factor']:.2f}) and zone factors, then I "
             "re-simulated it with the hour-by-hour factors and ran a repair pass (tighten windows / shift end "
             "wherever the simulation is late, re-solve, keep the best of up to 5 tries).\n")
    L.append("| Metric | " + " | ".join(m["plan"] for m in M) + " |")
    L.append("|---|" + "---|" * len(M))
    rows = [("Vans used", lambda m: f"{m['vans_used']} / {m['fleet']}"),
            ("Stops served", lambda m: f"{500 - m['unassigned']} / 500"),
            ("Total km", lambda m: f"{m['total_km']:,.0f}"),
            ("Drive time (with traffic)", lambda m: f"{m['drive_h']:.1f} h"),
            ("Route time (drive + stops + waits + lunch)", lambda m: f"{m['route_h']:.1f} h"),
            ("Longest route", lambda m: f"{m['longest_route_h']:.1f} h"),
            ("Last van back", lambda m: ret(m["latest_return"])),
            ("Vans back after 19:00", lambda m: str(m["shift_overruns"])),
            ("Shops served late (after window)", lambda m: str(m["tw_violations"])),
            ("Avg load", lambda m: f"{m['avg_load_pct']:.0f}%"),
            ("Solver time (incl. repair tries)", lambda m: f"{m['runtime_s']:.0f} s"),
            ("Avg arrival vs plan's promised time", lambda m: f"{m['promise_avg_late_min']:+.0f} min" if "promise_avg_late_min" in m else "n/a"),
            ("Stops > 15 min later than promised", lambda m: f"{m['promise_over15_pct']:.0f}%" if "promise_over15_pct" in m else "n/a")]
    for label, f in rows:
        L.append(f"| {label} | " + " | ".join(f(m) for m in M) + " |")
    L.append("\nKm and hours are not directly comparable across columns, because each plan serves a different number "
             "of stops.")
    L.append("\n## What changes with traffic\n")
    L.append(f"- **12 vans are not enough for 500 stops on a real Pune day.** The biggest cost is not traffic but time at "
             f"the shop: about {sum(o['service_s'] for o in outlets) / 3600 + sum(C['zones'][[z for z, zc in C['zones'].items() if o['area'] in zc['areas']][0]]['parking_min'] for o in outlets) / 60:.0f} "
             f"van-hours of unloading and parking, against roughly {ta['drive_h']:.0f} hours of driving. Loading waves and "
             "lunch take another ~1.5 hours off each van's day.")
    L.append(f"- **The manual plan breaks down completely:** {b['shift_overruns']} of 12 vans finish after 19:00, the last at "
             f"{ret(b['latest_return'])}, and {b['tw_violations']} shops are served after their window.")
    L.append(f"- **A free-flow plan makes promises it can't keep.** Planned without traffic, VROOM leaves {ff['unassigned']} "
             f"stops out (because of loading, parking and lunch), and in traffic its vans arrive on average "
             f"{ff['promise_avg_late_min']:.0f} min later than planned ({ff['promise_over15_pct']:.0f}% of stops more than 15 min "
             f"late); all {ff['shift_overruns']} vans run past 19:00 and {ff['tw_violations']} shops are missed.")
    L.append(f"- **The traffic-aware plan is honest:** arrival times hold (90% of stops within "
             f"{ta['promise_p90_late_min']:.0f} min of the promised time), {ta['tw_violations']} late shops, last van back "
             f"{ret(ta['latest_return'])} ({ta['shift_overruns']} vans a few minutes over). But with 12 vans it can only "
             f"serve {500 - ta['unassigned']} of 500 stops; it tells the planner up front which {ta['unassigned']} won't fit, "
             "instead of finding out at 7 pm.")
    if fl:
        L.append(f"- **To serve all 500 stops on time you need about {fl['vans_used']} vans** under these assumptions "
                 f"({fl['total_km']:,.0f} km, all back by {ret(fl['latest_return'])}, 0 late shops; 17 vans left one van "
                 "a few minutes past 19:00). Average load drops to "
                 f"{fl['avg_load_pct']:.0f}%, so the fleet is limited by time, not by space. Cheaper options to test: start "
                 "loading earlier (07:00), more loading bays, or a second short trip for vans that finish early.")
    L.append("- The repair pass helps only a little because the solver re-shuffles stops between vans on each try. A better "
             "fix (later) is to plan with a time-dependent router, or cut the day into time bands and use the band's "
             "matrix for each van.\n")
    L.append("## Estimated vs measured\n")
    L.append("- **Measured (real data):** road network and distances (OpenStreetMap via OSRM), free-flow drive times, "
             "solver run times.")
    L.append(f"- **Estimated (my assumptions, not calibrated):** time-of-day factors (1.10 night to 1.75 evening peak), "
             f"zone factors (0.95 PCMC to 1.25 old city), light-vehicle factor {C['lgv_speed_factor']}, parking 3-5 min, "
             "loading 30 min in waves of 4, lunch 30 min. The sample outlets, orders and service times are synthetic.")
    L.append("- To calibrate: record planned vs actual arrival times from the first pilot routes (the driver app will "
             "have GPS pings and delivery timestamps), fit the factors per hour and zone, and update `traffic.yml`.")
    L.append("- No paid traffic APIs were used. I did not change the OSRM car profile itself (that needs a full map "
             "rebuild); light-vehicle slowness is the single factor above.\n")
    L.append("## Goods-vehicle rules in Pune (to be checked)\n")
    L.append("- Pune traffic police and PCMC have issued time-based entry restrictions for heavy goods vehicles in "
             "parts of the city. Light commercial vehicles like the Tata Ace and Bolero Pickup are generally understood "
             "to be allowed, but **I have not verified the current notifications**. Before a pilot, check the latest "
             "Pune City and PCMC traffic police orders (restricted roads, no-entry hours, any LCV rules near the old "
             "city and on arterials) and add them as time-banned zones or roads.\n")
    return L


def options_section():
    if not SC:
        return []
    L = ["\n# Cheaper options than more vans (with traffic, estimated)\n"]
    L.append("Same outlets, traffic model and replay as the section above. Each option is run with 12 vans, then the "
             "smallest fleet is searched that serves **all 500 stops with 0 late shops and every van back by 19:00** "
             f"(19:00 is judged in the replay; the plan itself aims to finish by 18:40, a {SC['plan_buffer_min']}-min "
             f"buffer for the evening peak). Repair tries: {SC['repair_iters']}. The current setup is re-run the same "
             "way so all rows are comparable. (The section above found 18 vans for the current setup with an older search "
             "that had no planning buffer; with the buffer the same setup needs 17. That one-van gap is the kind of "
             "noise described at the end of this section.)\n")
    L.append("Second trip method: VROOM 1.14 has no multi-trip support, so each van is modelled as two shifts: "
             f"a morning run that must be back by {SC['split_back']}, lunch + reload at the depot, and an afternoon run "
             f"from {SC['afternoon_start']}, each with a full load.\n")
    L.append("| Option | Stops served with 12 vans | Vans needed for all 500 | km | Drive time | Avg load | Last van back | Late shops | Planning time (one run) |")
    L.append("|---|---|---|---|---|---|---|---|---|")
    for r in SC["scenarios"]:
        t, m = r["twelve"], r["at_min"]
        if m:
            L.append(f"| {r['scenario']['name']} | {t['served']} | **{r['min_vans']}** | {m['km']:,.0f} | {m['drive_h']:.1f} h | "
                     f"{m['avg_load_pct']:.0f}% | {m['last_back']} | {m['late_shops']} | {m['plan_s']:.0f} s |")
        else:
            L.append(f"| {r['scenario']['name']} | {t['served']} | not reached up to 24 | | | | | | |")
    L.append("\nkm, drive time, load, last van back and late shops are for the minimum fleet. Avg load is per trip.\n")
    by = {r["scenario"]["key"]: r for r in SC["scenarios"]}
    L.append("## What the options show\n")
    L.append(f"- **Starting loading at 07:00 or adding bays gives a small gain: 16 vans instead of {by['0']['min_vans']}, and "
             f"{by['A']['twelve']['served']} instead of {by['0']['twelve']['served']} stops with 12 vans.** Vans reach the first "
             "shops as they open, even though more driving falls in the 08-10 peak. One van is within the noise "
             "(see the last point), so treat this as 'helps a little', not as a sure saving.")
    L.append(f"- **More loading bays help about as much (12 bays: {by['B12']['min_vans']} vans; 6 bays: {by['B6']['min_vans']}).** "
             "Doing both (option E: 07:00 + 12 bays) " + (f"needs {by['E']['min_vans']} vans" if "E" in by and by["E"]["min_vans"] else "was not better") +
             ", so the gains do not add up: once vans leave early enough, the shop opening times (mostly 09:00) are the limit.")
    L.append(f"- **A second trip makes things worse ({by['C']['min_vans']} vans; {by['D']['min_vans']} combined with the others).** "
             "The vans are not running out of space (they were only 60-70% full), they run out of time, and driving back "
             "to Hadapsar mid-day costs time. Second trips only make sense if vans are full before lunch, e.g. on heavy "
             "order days.")
    if "A+2" in by and "A-2" in by:
        L.append(f"- **Shop time matters most.** On the best option, +2 min per stop needs {by['A+2']['min_vans']} vans and "
                 f"-2 min needs {by['A-2']['min_vans']} (14 and 15 vans already reached all 500 stops, with one shop late). With "
                 f"12 vans, -2 min serves {by['A-2']['twelve']['served']} stops vs {by['A']['twelve']['served']}: more than any "
                 "scheduling change. Faster drops (orders packed per shop the night before, digital proof of delivery, "
                 "cash-free payment) are worth more than loading changes, and parking/walk-in time is the first number to "
                 "measure in a pilot.")
    L.append("- The search results have about +/- 1 van of noise: the solver is heuristic and a single late shop can push the "
             "answer up by one. Treat 16 vs 17 as \"about the same\", and 16 vs 21 as a real difference.\n")
    return L


COLORS = ["#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#00a3a3", "#f032e6", "#7a9c00",
          "#9a6324", "#800000", "#008080", "#000075", "#808000", "#ff6f91"]


def map_html():
    data = {"depot": [DEPOT[1], DEPOT[0]],
            "outlets": [[x["lat"], x["lon"], x["name"], x["area"], x["crates"],
                         f"{x['tw_start'] // 3600:02d}:00-{x['tw_end'] // 3600:02d}:00"] for x in outlets],
            "plans": {}}
    entries = [(k, label, "Free-flow (no traffic)", P[k]) for k, label in zip(KEYS, COLS)]
    if RT:
        entries += [(k, v["metrics"]["plan"], "With traffic (estimated, simulated)", v) for k, v in RT["plans"].items()]
    if SC:
        bs = next(r for r in SC["scenarios"] if r["scenario"]["key"] == SC["best_key"])
        for sub, n in (("twelve", 12), ("min", bs["min_vans"])):
            br = SC["best_routes"][sub]
            mm = br["metrics"]
            m = {"vans_used": mm["vans_used"], "total_km": mm["km"], "drive_h": mm["drive_h"],
                 "tw_violations": mm["late_shops"], "latest_return": mm["last_back"]}
            entries.append((f"opt_{sub}", f"{bs['scenario']['name']}, {n} vans",
                            "Best cheaper option (with traffic)", {"metrics": m, "unassigned": br["unassigned"], "routes": br["routes"]}))
    for k, label, group, p in entries:
        m = p["metrics"]
        data["plans"][k] = {
            "label": label, "group": group,
            "stats": f"{m['vans_used']} vans · {m['total_km']:,.0f} km · {m['drive_h']:.1f} h driving · "
                     f"{m['tw_violations']} window violations · last van back {ret(m['latest_return'])}",
            "unassigned": p["unassigned"],
            "routes": [{"van": r["van"], "type": r["type"], "n": r["n"], "km": round(r["km"], 1),
                        "stops": r["stops"], "geom": r["geometry"],
                        "arr": [ret(a["arrive"] if isinstance(a["arrive"], str) else hhmm(a["arrive"])) for a in r["schedule"]],
                        "late": [1 if a["late"] else 0 for a in r["schedule"]],
                        "route_h": round(r["route_s"] / 3600, 1), "viol": r["tw_viol"], "load": round(r["load_pct"])}
                       for r in p["routes"] if r["n"]],
        }
    html = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Raah Routing POC</title>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css">
<script src="https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js"></script>
<link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/4.7.1/maplibre-gl.css">
<script src="https://cdnjs.cloudflare.com/ajax/libs/maplibre-gl/4.7.1/maplibre-gl.js"></script>
<script src="https://unpkg.com/@maplibre/maplibre-gl-leaflet@0.0.22/leaflet-maplibre-gl.js"></script>
<style>
:root{--bg:#fff;--fg:#1d1d1f;--muted:#6b6b70;--panel:#fafafa;--border:#e3e3e6;--accent:#1f5fd1}
@media (prefers-color-scheme:dark){:root{--bg:#141416;--fg:#ececf0;--muted:#a0a0a8;--panel:#1c1c20;--border:#2c2c32;--accent:#7aa7ff}}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
#app{display:flex;height:100%}#side{width:340px;overflow:auto;padding:16px;border-right:1px solid var(--border);background:var(--panel)}
#map{flex:1}h1{font-size:17px;margin:0 0 4px}p.sub{margin:0 0 12px;color:var(--muted);font-size:12.5px}
.seg{display:flex;flex-direction:column;gap:6px;margin-bottom:12px}
.seg button{text-align:left;padding:8px 10px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--fg);cursor:pointer;font:inherit}
.seg button.on{border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
#stats{font-size:12.5px;color:var(--muted);margin-bottom:10px}
.van{display:flex;gap:8px;align-items:center;padding:5px 4px;border-radius:6px;cursor:pointer;font-size:12.5px}
.van:hover{background:var(--border)}.sw{width:12px;height:12px;border-radius:3px;flex:none}
.van .meta{color:var(--muted);margin-left:auto;white-space:nowrap}
.warn{color:#c0392b}.grp{font-size:11.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:6px 0 0}
@media (max-width:700px){#app{flex-direction:column}#side{width:auto;max-height:45%;border-right:0;border-bottom:1px solid var(--border)}}
</style></head><body><div id="app"><div id="side">
<h1>Raah routing POC</h1><p class="sub">500 Pune outlets · Hadapsar depot. Road distances from OSRM. Traffic plans use estimated factors (traffic.yml); click an outlet for its arrival time.</p>
<div class="seg" id="seg"></div><div id="stats"></div><div id="vans"></div></div><div id="map"></div></div>
<script>
const D=__DATA__;const C=__COLORS__;
const map=L.map('map',{preferCanvas:true}).setView([18.54,73.86],12);
// Basemap: OpenFreeMap vector tiles (free, no key, works from file://). Fallback: CARTO light raster tiles.
const OSM_ATTR='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
let base=null,fellBack=false;
function fallback(){
  if(fellBack)return;fellBack=true;
  if(base){try{map.removeLayer(base)}catch(e){}}
  base=L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png',{subdomains:'abcd',maxZoom:20,
    attribution:OSM_ATTR+' &copy; <a href="https://carto.com/attributions">CARTO</a>'}).addTo(map);
}
try{
  if(!L.maplibreGL||!window.maplibregl||!maplibregl.supported||!maplibregl.supported())throw new Error('no WebGL/MapLibre');
  base=L.maplibreGL({style:'https://tiles.openfreemap.org/styles/liberty',
    attribution:'<a href="https://openfreemap.org">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/">OpenMapTiles</a> '+OSM_ATTR}).addTo(map);
  const gl=base.getMaplibreMap();
  gl.on('error',()=>{if(!gl.isStyleLoaded())fallback();});
  setTimeout(()=>{if(!gl.isStyleLoaded())fallback();},8000);
}catch(e){fallback();}
L.marker(D.depot).addTo(map).bindPopup('<b>Depot</b><br>Hadapsar warehouse');
let layer=L.layerGroup().addTo(map),lines={};
function esc(s){return String(s).replace(/[&<>]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[c]))}
function show(k){
  layer.clearLayers();lines={};const p=D.plans[k];
  document.querySelectorAll('#seg button').forEach(b=>b.classList.toggle('on',b.dataset.k===k));
  document.getElementById('stats').textContent=p.stats+(p.unassigned.length?` · ${p.unassigned.length} unassigned`:'');
  const owner={};
  p.routes.forEach((r,i)=>{const c=C[i%C.length];
    lines[r.van]=L.polyline(r.geom,{color:c,weight:3,opacity:.85}).addTo(layer)
      .bindPopup(`<b>Van ${r.van}</b> (${esc(r.type)})<br>${r.n} stops · ${r.km} km · ${r.route_h} h · load ${r.load}%`);
    r.stops.forEach((s,j)=>owner[s]=[c,r.van,j+1,r.arr[j],r.late[j]]);});
  D.outlets.forEach((o,i)=>{const w=owner[i+1];
    L.circleMarker([o[0],o[1]],{radius:4,color:w?w[0]:'#000',weight:1,fillColor:w?w[0]:'#fff',fillOpacity:.9})
     .bindPopup(`<b>${esc(o[2])}</b><br>${esc(o[3])} · ${o[4]} crates · open ${o[5]}`+(w?`<br>Van ${w[1]}, stop ${w[2]} · arrives ${w[3]}`+(w[4]?' <b class="warn">late</b>':''):'<br><b>Unassigned</b>')).addTo(layer);});
  document.getElementById('vans').innerHTML=p.routes.map((r,i)=>`<div class="van" data-v="${r.van}"><span class="sw" style="background:${C[i%C.length]}"></span>Van ${r.van} · ${esc(r.type)}<span class="meta">${r.n} stops · ${r.km} km${r.viol?` · <span class="warn">${r.viol} late</span>`:''}</span></div>`).join('');
  document.querySelectorAll('.van').forEach(el=>el.onclick=()=>{const l=lines[el.dataset.v];map.fitBounds(l.getBounds());l.openPopup();});
}
let g0='';document.getElementById('seg').innerHTML=Object.entries(D.plans).map(([k,p])=>{const h=p.group!==g0?`<div class="grp">${esc(p.group)}</div>`:'';g0=p.group;return h+`<button data-k="${k}">${esc(p.label)}</button>`;}).join('');
document.querySelectorAll('#seg button').forEach(b=>b.onclick=()=>show(b.dataset.k));
show('baseline');
</script></body></html>"""
    html = html.replace("__DATA__", json.dumps(data, separators=(",", ":"))).replace("__COLORS__", json.dumps(COLORS))
    open(os.path.join(RES, "map.html"), "w").write(html)


if __name__ == "__main__":
    summary()
    map_html()
    print("wrote", os.path.join(RES, "summary.md"), os.path.join(RES, "map.html"))
