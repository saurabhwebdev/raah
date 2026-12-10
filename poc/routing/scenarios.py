"""Cheaper options than buying more vans, under the same estimated traffic model as realistic.py.

Scenarios: earlier loading start, more loading bays, second trips, all combined, and a parking-time
sensitivity check on the best one. Each is run with 12 vans, then the smallest fleet that serves all
500 stops with 0 late shops and no van after its shift end is searched.

Second trips: VROOM 1.14 has no multi-trip support, so each van is modelled as TWO vehicle shifts:
morning (departure -> back by SPLIT_BACK) and afternoon (AFTERNOON_START -> 19:00), each with a full
load. Lunch + reloading happen at the depot in between, so neither shift has a break.
"""
import json
import math
import os
import time
from concurrent.futures import ThreadPoolExecutor

import plans
import realistic as R
from common import DEPOT, RES, hhmm, osrm_route_geometry, save_json

outlets, vans, DIST = R.outlets, R.vans, R.DIST
CFG = R.CFG
SPLIT_BACK = 13 * 3600 + 30 * 60      # morning run must be back at the depot by 13:30
AFTERNOON_START = 14 * 3600           # 30 min lunch + reload, then afternoon run
REPAIR_ITERS = 2                      # fewer repair tries than realistic.py (4) to keep the search fast
PLAN_BUFFER = 20 * 60                 # plan every shift to end 20 min early; the replay still judges against the real end
MATRIX = R.static_matrix(True)        # same traffic-scaled planning matrix as realistic.py

BASE = {"name": "Current setup (4 bays from 08:00, one trip)", "load_start": 8 * 3600, "bays": 4,
        "two_trips": False, "parking_delta_min": 0}
SCENARIOS = [
    dict(BASE, key="0"),
    dict(BASE, key="A", name="A: loading starts 07:00", load_start=7 * 3600),
    dict(BASE, key="B6", name="B: 6 loading bays", bays=6),
    dict(BASE, key="B12", name="B: 12 loading bays (all leave 08:30)", bays=12),
    dict(BASE, key="C", name="C: second trip (back by 13:30, reload, out 14:00)", two_trips=True),
    dict(BASE, key="D", name="D: 07:00 start + 12 bays + second trip", load_start=7 * 3600, bays=12, two_trips=True),
]


def service(sc):
    return [0] + [max(60, R.SERVICE[o["id"]] + sc["parking_delta_min"] * 60) for o in outlets]


def shifts_for(sc, fleet):
    out = []
    for k, v in enumerate(fleet):
        dep = sc["load_start"] + CFG["loading_min"] * 60 * (k // sc["bays"] + 1)
        if sc["two_trips"]:
            out.append({"id": v["id"], "van": v, "start": dep, "end": SPLIT_BACK, "lunch": False, "fixed": plans.VEHICLE_FIXED_COST})
            out.append({"id": v["id"] + 10000, "van": v, "start": AFTERNOON_START, "end": R.SHIFT[1], "lunch": False, "fixed": 0})
        else:
            out.append({"id": v["id"], "van": v, "start": dep, "end": R.SHIFT[1], "lunch": True, "fixed": plans.VEHICLE_FIXED_COST})
    return out


def simulate(sh, stops, svc):
    """Same leg-by-leg time-dependent replay as realistic.simulate, with a given start, end limit and lunch flag."""
    t = sh["start"]
    prev, drive, km, viol, lunch_done, sched, c, kg = 0, 0.0, 0.0, 0, not sh["lunch"], [], 0, 0.0
    for oid in stops:
        if not lunch_done and t >= R.LUNCH[0]:
            t += R.LUNCH[2]
            lunch_done = True
        d = R.leg(prev, oid, t)
        drive += d
        km += DIST[prev][oid] / 1000
        t += d
        o = outlets[oid - 1]
        arrive = t
        t = max(t, o["tw_start"])
        late = arrive > o["tw_end"]
        viol += late
        sched.append({"outlet": oid, "arrive": int(arrive), "late": late})
        t += svc[oid]
        c += o["crates"]
        kg += o["kg"]
        prev = oid
    if stops and not lunch_done and t >= R.LUNCH[0]:
        t += R.LUNCH[2]
    if stops:
        d = R.leg(prev, 0, t)
        drive += d
        km += DIST[prev][0] / 1000
        t += d
    v = sh["van"]
    return {"shift": sh["id"], "van": v["id"], "type": v["type"], "stops": stops, "n": len(stops), "km": km,
            "drive_s": drive, "start": sh["start"], "end": t if stops else sh["start"], "limit": sh["end"],
            "over": bool(stops) and t > sh["end"], "tw_viol": viol, "schedule": sched,
            "load_pct": 100 * max(c / v["cap_crates"], kg / v["cap_kg"]) if stops else 0}


def problem(shifts, svc, tw_over, end_over):
    return {
        "vehicles": [{
            "id": s["id"], "profile": "car", "start_index": 0, "end_index": 0,
            "capacity": [s["van"]["cap_crates"], int(s["van"]["cap_kg"])],
            "time_window": [s["start"], end_over.get(s["id"], s["end"] - PLAN_BUFFER)],
            **({"breaks": [{"id": s["id"], "time_windows": [[R.LUNCH[0], R.LUNCH[1]]], "service": R.LUNCH[2]}]} if s["lunch"] else {}),
            "costs": {"fixed": s["fixed"]}} for s in shifts],
        "jobs": [{"id": o["id"], "location_index": o["id"], "service": svc[o["id"]],
                  "delivery": [o["crates"], int(math.ceil(o["kg"]))],
                  "time_windows": [[o["tw_start"], max(o["tw_start"], tw_over.get(o["id"], o["tw_end"]))]]}
                 for o in outlets],
        "matrices": {"car": {"durations": MATRIX}},
        "options": {"x": 2, "t": 2},
    }


def run(sc, n_vans):
    fleet = vans + [dict(vans[0], id=100 + i, code=f"EXTRA{i}") for i in range(max(0, n_vans - len(vans)))]
    fleet = fleet[:n_vans]
    shifts = shifts_for(sc, fleet)
    svc = service(sc)
    tw_over, end_over, wall, best = {}, {}, 0.0, None
    for it in range(REPAIR_ITERS + 1):
        d, w = plans.vroom_solve(problem(shifts, svc, tw_over, end_over))
        wall += w
        by = {r["vehicle"]: [s["id"] for s in r["steps"] if s["type"] == "job"] for r in d["routes"]}
        sims = [simulate(s, by.get(s["id"], []), svc) for s in shifts]
        un = [u["id"] for u in d["unassigned"]]
        viol = sum(r["tw_viol"] for r in sims)
        over = sum(r["over"] for r in sims)
        score = (len(un) + viol + over, viol + over)
        if best is None or score < best[0]:
            best = (score, sims, un)
        if viol + over == 0:
            break
        for r in sims:
            for s in r["schedule"]:
                if s["late"]:
                    o = outlets[s["outlet"] - 1]
                    tw_over[o["id"]] = tw_over.get(o["id"], o["tw_end"]) - int(s["arrive"] - o["tw_end"]) - 300
            if r["over"]:
                end_over[r["shift"]] = end_over.get(r["shift"], r["limit"] - PLAN_BUFFER) - int(r["end"] - r["limit"]) - 300
    _, sims, un = best
    used = [r for r in sims if r["n"]]
    m = {"vans": n_vans, "vans_used": len({r["van"] for r in used}), "trips": len(used),
         "served": len(outlets) - len(un), "unassigned": len(un), "km": sum(r["km"] for r in used),
         "drive_h": sum(r["drive_s"] for r in used) / 3600,
         "avg_load_pct": sum(r["load_pct"] for r in used) / max(1, len(used)),
         "last_back": hhmm(max(r["end"] for r in used)), "late_shops": sum(r["tw_viol"] for r in used),
         "overruns": sum(r["over"] for r in used), "plan_s": wall}
    m["ok"] = m["unassigned"] == 0 and m["late_shops"] == 0 and m["overruns"] == 0
    return m, sims, un


def min_fleet(sc, first):
    """Smallest fleet with m['ok']: start from an estimate based on the 12-van result, then step/bisect."""
    tried = {12: first}
    est = max(13, math.ceil(12 * len(outlets) / max(1, first[0]["served"])))
    lo, hi = 12, None
    n = est
    while hi is None:
        tried[n] = run(sc, n)
        print(f"  {sc['key']} {n} vans: served {tried[n][0]['served']} late {tried[n][0]['late_shops']} over {tried[n][0]['overruns']}", flush=True)
        if tried[n][0]["ok"]:
            hi = n
        else:
            lo = n
            n += 1
            if n > 24:
                return None, tried
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if mid not in tried:
            tried[mid] = run(sc, mid)
            print(f"  {sc['key']} {mid} vans: served {tried[mid][0]['served']} late {tried[mid][0]['late_shops']} over {tried[mid][0]['overruns']}", flush=True)
        if tried[mid][0]["ok"]:
            hi = mid
        else:
            lo = mid
    return hi, tried


def do_scenario(sc):
    t0 = time.time()
    first = run(sc, 12)
    print(f"{sc['key']} 12 vans: served {first[0]['served']}", flush=True)
    if first[0]["ok"]:
        need, tried = 12, {12: first}
    else:
        need, tried = min_fleet(sc, first)
    return {"scenario": sc, "twelve": first, "min_vans": need, "at_min": tried.get(need), "search_s": time.time() - t0,
            "tried": {n: t[0] for n, t in tried.items()}}


def main():
    t0 = time.time()
    with ThreadPoolExecutor(max_workers=2) as ex:  # 2 solves x 2 threads = 4 CPUs (VROOM container cap)
        results = list(ex.map(do_scenario, SCENARIOS))
    ok = [r for r in results if r["min_vans"] and r["scenario"]["key"] != "0"]
    best = min(ok, key=lambda r: (r["min_vans"], r["at_min"][0]["km"]))
    print("best:", best["scenario"]["name"], best["min_vans"])
    sens = []
    with ThreadPoolExecutor(max_workers=2) as ex:
        sens = list(ex.map(do_scenario, [dict(best["scenario"], key=best["scenario"]["key"] + f"{d:+d}",
                                              name=f"{best['scenario']['name']}, parking {d:+d} min", parking_delta_min=d)
                                         for d in (2, -2)]))
    # road geometry for the best scenario at its minimum fleet (and 12 vans) for the map
    def geoms(sims):
        by_van = {}
        for r in sims:
            if r["n"]:
                by_van.setdefault(r["van"], []).append(r)
        routes = []
        for van_id, trips in by_van.items():
            trips.sort(key=lambda r: r["start"])
            pts = [tuple(DEPOT)]
            for tr in trips:
                pts += [(outlets[i - 1]["lon"], outlets[i - 1]["lat"]) for i in tr["stops"]] + [tuple(DEPOT)]
            routes.append({"van": van_id, "type": trips[0]["type"], "n": sum(t["n"] for t in trips),
                           "km": sum(t["km"] for t in trips), "stops": [s for t in trips for s in t["stops"]],
                           "schedule": [s for t in trips for s in t["schedule"]], "trips": len(trips),
                           "route_s": max(t["end"] for t in trips) - trips[0]["start"],
                           "tw_viol": sum(t["tw_viol"] for t in trips),
                           "load_pct": max(t["load_pct"] for t in trips), "geometry": osrm_route_geometry(pts)})
        return routes

    out = {"plan_buffer_min": PLAN_BUFFER // 60, "split_back": hhmm(SPLIT_BACK), "afternoon_start": hhmm(AFTERNOON_START), "repair_iters": REPAIR_ITERS,
           "runtime_s": time.time() - t0,
           "scenarios": [{"scenario": r["scenario"], "twelve": r["twelve"][0], "min_vans": r["min_vans"],
                          "at_min": r["at_min"][0] if r["at_min"] else None, "search_s": r["search_s"], "tried": r["tried"]}
                         for r in results + sens],
           "best_key": best["scenario"]["key"],
           "best_routes": {"min": {"metrics": best["at_min"][0], "unassigned": best["at_min"][2], "routes": geoms(best["at_min"][1])},
                           "twelve": {"metrics": best["twelve"][0], "unassigned": best["twelve"][2], "routes": geoms(best["twelve"][1])}}}
    save_json(out, os.path.join(RES, "scenarios.json"))
    print(f"done in {(time.time() - t0) / 60:.1f} min")


if __name__ == "__main__":
    main()
