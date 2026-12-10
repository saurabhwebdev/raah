"""Realistic mode: traffic (time-of-day + zone), LGV speed, staggered loading, parking time, lunch break.

VROOM cannot use time-dependent travel times, so:
  1. plan with a static matrix (free-flow, or traffic-scaled by the shift-average factor per zone pair),
  2. re-simulate every plan leg by leg with the time-of-day factor at the moment the van departs,
  3. repair: tighten windows / shift ends where the simulation shows lateness and re-solve.
All factors live in traffic.yml and are ESTIMATES.
"""
import copy
import json
import os
import time

import yaml

import plans  # reuses the OSRM matrix (plans.DUR / plans.DIST), outlets, vans, baseline grouping
from common import DEPOT, RES, hhmm, osrm_route_geometry, save_json

CFG = yaml.safe_load(open(os.path.join(os.path.dirname(__file__), "traffic.yml")))
outlets, vans, DUR, DIST = plans.outlets, plans.vans, plans.DUR, plans.DIST
N = len(outlets)


def hm(s):
    h, m = s.split(":")
    return int(h) * 3600 + int(m) * 60


SHIFT = (hm(CFG["shift"]["start"]), hm(CFG["shift"]["end"]))
LUNCH = (hm(CFG["lunch"]["from"]), hm(CFG["lunch"]["to"]), CFG["lunch"]["minutes"] * 60)
LGV = CFG["lgv_speed_factor"]

AREA_ZONE = {a: z for z, zc in CFG["zones"].items() for a in zc["areas"]}
ZF = [CFG["depot_zone_factor"]] + [CFG["zones"][AREA_ZONE[o["area"]]]["factor"] for o in outlets]
SERVICE = [0] + [o["service_s"] + CFG["zones"][AREA_ZONE[o["area"]]]["parking_min"] * 60 for o in outlets]


def tod_factor(t):
    h = (t % 86400) / 3600
    for r in CFG["time_of_day"]:
        if not r.get("default") and r["from"] <= h < r["to"]:
            return r["factor"]
    return next(r["factor"] for r in CFG["time_of_day"] if r.get("default"))


def leg(i, j, t):
    """Time-dependent duration of leg i->j departing at time t (seconds)."""
    return DUR[i][j] * LGV * tod_factor(t) * (ZF[i] + ZF[j]) / 2


def departure(k):
    """Van k (0-based) leaves after its loading wave."""
    return SHIFT[0] + CFG["loading_min"] * 60 * (k // CFG["loading_bays"] + 1)


# shift-average time factor (what a static plan can know about traffic)
_hours = range(SHIFT[0] // 3600, SHIFT[1] // 3600)
AVG_TOD = sum(tod_factor(h * 3600) for h in _hours) / len(_hours)


def static_matrix(traffic):
    out = []
    for i in range(N + 1):
        row = []
        for j in range(N + 1):
            d = DUR[i][j] * LGV
            if traffic:
                d *= AVG_TOD * (ZF[i] + ZF[j]) / 2
            row.append(int(round(d)))
        out.append(row)
    return out


def simulate(k, van, stops):
    """Leg-by-leg time-dependent simulation. Lunch taken at the first stop boundary at/after 13:00."""
    t = dep = departure(k)
    prev, drive, km, viol, late_min, lunch_done, sched = 0, 0.0, 0.0, 0, 0.0, False, []
    c = kg = 0
    for oid in stops:
        if not lunch_done and t >= LUNCH[0]:
            t += LUNCH[2]
            lunch_done = True
        d = leg(prev, oid, t)
        drive += d
        km += DIST[prev][oid] / 1000
        t += d
        o = outlets[oid - 1]
        arrive = t
        t = max(t, o["tw_start"])
        late = arrive > o["tw_end"]
        viol += late
        late_min += max(0, arrive - o["tw_end"]) / 60
        sched.append({"outlet": oid, "arrive": int(arrive), "late": late})
        t += SERVICE[oid]
        c += o["crates"]
        kg += o["kg"]
        prev = oid
    if stops and not lunch_done and t >= LUNCH[0]:
        t += LUNCH[2]
    d = leg(prev, 0, t)
    drive += d
    km += DIST[prev][0] / 1000
    t += d
    return {"van": van["id"], "type": van["type"], "stops": stops, "n": len(stops), "km": km, "drive_s": drive,
            "depart": dep, "end": t, "route_s": t - dep, "overrun": t > SHIFT[1], "tw_viol": viol,
            "late_min": late_min, "schedule": sched,
            "load_pct": 100 * max(c / van["cap_crates"], kg / van["cap_kg"]) if stops else 0}


def metrics(name, routes, unassigned, runtime_s, extra=None):
    used = [r for r in routes if r["n"]]
    m = {"plan": name, "vans_used": len(used), "fleet": len(routes), "total_km": sum(r["km"] for r in used),
         "drive_h": sum(r["drive_s"] for r in used) / 3600, "route_h": sum(r["route_s"] for r in used) / 3600,
         "avg_load_pct": sum(r["load_pct"] for r in used) / max(1, len(used)),
         "longest_route_h": max(r["route_s"] for r in used) / 3600, "latest_return": hhmm(max(r["end"] for r in used)),
         "shift_overruns": sum(r["overrun"] for r in used), "unassigned": len(unassigned),
         "tw_violations": sum(r["tw_viol"] for r in used), "late_min_total": sum(r["late_min"] for r in used),
         "runtime_s": runtime_s}
    m.update(extra or {})
    return m


def vroom_problem(matrix, fleet, tw_end_override=None, shift_end_override=None):
    tw_end_override = tw_end_override or {}
    shift_end_override = shift_end_override or {}
    return {
        "vehicles": [{
            "id": v["id"], "profile": "car", "start_index": 0, "end_index": 0,
            "capacity": [v["cap_crates"], int(v["cap_kg"])],
            "time_window": [departure(k), shift_end_override.get(v["id"], SHIFT[1])],
            "breaks": [{"id": v["id"], "time_windows": [[LUNCH[0], LUNCH[1]]], "service": LUNCH[2]}],
            "costs": {"fixed": plans.VEHICLE_FIXED_COST}} for k, v in enumerate(fleet)],
        "jobs": [{"id": o["id"], "location_index": o["id"], "service": SERVICE[o["id"]],
                  "delivery": [o["crates"], int(-(-o["kg"] // 1))],
                  "time_windows": [[o["tw_start"], max(o["tw_start"], tw_end_override.get(o["id"], o["tw_end"]))]]}
                 for o in outlets],
        "matrices": {"car": {"durations": matrix}},
        "options": plans.VROOM_OPTIONS,
    }


def solve(matrix, fleet, **kw):
    d, wall = plans.vroom_solve(vroom_problem(matrix, fleet, **kw))
    by_van = {r["vehicle"]: r for r in d["routes"]}
    stops = {v["id"]: [s["id"] for s in by_van[v["id"]]["steps"] if s["type"] == "job"] if v["id"] in by_van else []
             for v in fleet}
    promised = {s["id"]: s["arrival"] for r in d["routes"] for s in r["steps"] if s["type"] == "job"}
    return stops, [u["id"] for u in d["unassigned"]], wall, promised


def run_plan(matrix, fleet, repair):
    """Solve; optionally repair by tightening windows/shift ends where the simulation is late."""
    tw_over, end_over, total_wall, best, history = {}, {}, 0.0, None, []
    for it in range(CFG["repair_iterations"] + 1 if repair else 1):
        stops, un, wall, promised = solve(matrix, fleet, tw_end_override=tw_over, shift_end_override=end_over)
        total_wall += wall
        routes = [simulate(k, v, stops[v["id"]]) for k, v in enumerate(fleet)]
        viol = sum(r["tw_viol"] for r in routes)
        over = sum(r["overrun"] for r in routes if r["n"])
        history.append({"iteration": it, "violations": viol, "overruns": over, "unassigned": len(un)})
        score = (viol + over + len(un), viol + over)
        if best is None or score < best[0]:
            best = (score, routes, un, promised)
        if viol + over == 0:
            break
        margin = CFG["repair_margin_min"] * 60
        for r in routes:
            for s in r["schedule"]:
                if s["late"]:
                    o = outlets[s["outlet"] - 1]
                    tw_over[o["id"]] = tw_over.get(o["id"], o["tw_end"]) - int(s["arrive"] - o["tw_end"]) - margin
            if r["n"] and r["overrun"]:
                end_over[r["van"]] = end_over.get(r["van"], SHIFT[1]) - int(r["end"] - SHIFT[1]) - margin
    _, routes, un, promised = best
    return routes, un, total_wall, promised, history


def promise_gap(routes, promised):
    """How far the simulated arrival is from what the plan promised (seconds, + = later)."""
    gaps = [s["arrive"] - promised[s["outlet"]] for r in routes for s in r["schedule"] if s["outlet"] in promised]
    if not gaps:
        return {}
    gaps.sort()
    return {"promise_avg_late_min": sum(gaps) / len(gaps) / 60, "promise_max_late_min": gaps[-1] / 60,
            "promise_p90_late_min": gaps[int(0.9 * (len(gaps) - 1))] / 60,
            "promise_over15_pct": 100 * sum(g > 900 for g in gaps) / len(gaps)}


def main():
    out = {"config": CFG, "avg_tod_factor": AVG_TOD, "plans": {}}
    # 1. manual baseline: same grouping and stop order as the free-flow run, now simulated with traffic
    b_routes_ff, b_un, b_rt = plans.baseline()
    b_routes = [simulate(k, v, r["stops"]) for k, (v, r) in enumerate(zip(vans, b_routes_ff))]
    out["plans"]["rt_baseline"] = {"metrics": metrics("Manual baseline", b_routes, b_un, b_rt),
                                   "routes": b_routes, "unassigned": b_un}

    # 2. VROOM planned on free-flow times (incl. loading, parking, lunch) - what a traffic-blind planner promises
    ff = static_matrix(False)
    r2, un2, w2, prom2, _ = run_plan(ff, vans, repair=False)
    out["plans"]["rt_vroom_ff"] = {"metrics": metrics("VROOM, free-flow times", r2, un2, w2, promise_gap(r2, prom2)),
                                   "routes": r2, "unassigned": un2}

    # 3. VROOM planned on traffic-scaled matrix, with repair pass
    tm = static_matrix(True)
    r3, un3, w3, prom3, hist3 = run_plan(tm, vans, repair=True)
    out["plans"]["rt_vroom_traffic"] = {
        "metrics": metrics("VROOM, traffic-aware + repair", r3, un3, w3, {**promise_gap(r3, prom3), "repair": hist3}),
        "routes": r3, "unassigned": un3}

    # 4. how many vans does the traffic-aware plan need to serve every outlet?
    for extra in range(1, 9):
        fleet = vans + [dict(vans[0], id=100 + i, code=f"EXTRA{i}") for i in range(extra)]  # extra Bolero Pickups
        r4, un4, w4, prom4, hist4 = run_plan(tm, fleet, repair=True)
        m4 = metrics(f"VROOM, traffic-aware, {len(fleet)} vans", r4, un4, w4, {**promise_gap(r4, prom4), "repair": hist4})
        print("fleet", len(fleet), {k: m4[k] for k in ("vans_used", "unassigned", "tw_violations", "shift_overruns")})
        if not un4 and not m4["tw_violations"] and not m4["shift_overruns"]:
            out["plans"]["rt_vroom_traffic_fleet"] = {"metrics": m4, "routes": r4, "unassigned": un4}
            break

    for k, p in out["plans"].items():
        print(k, {x: (round(y, 1) if isinstance(y, float) else y) for x, y in p["metrics"].items() if x != "repair"})
        for r in p["routes"]:
            if r["n"]:
                pts = [tuple(DEPOT)] + [(outlets[i - 1]["lon"], outlets[i - 1]["lat"]) for i in r["stops"]] + [tuple(DEPOT)]
                r["geometry"] = osrm_route_geometry(pts)
    save_json(out, os.path.join(RES, "realistic.json"))


if __name__ == "__main__":
    main()
