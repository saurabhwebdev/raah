"""Steps 2-4: baseline dispatcher plan, VROOM plans, comparison metrics, scaling test, PostGIS routes."""
import json
import math
import os
import random
import time

import psycopg

from common import (DEPOT, RES, S, SHIFT, VROOM, bearing, db_dsn, hhmm, load_json, osrm_route_geometry,
                    osrm_table, save_json)

MAX_STOPS_PER_VAN = 45  # dispatcher rule of thumb: ~500 stops / 12 vans, plus slack
VEHICLE_FIXED_COST = 3600  # VROOM cost units are seconds; a van costs "1 hour" extra just to send out
VROOM_OPTIONS = {"x": 2, "t": 2}  # exploration level 2 of 5; >2 gave <1% better cost for 3-10x the time

sample = load_json("sample.json")
outlets, vans = sample["outlets"], sample["vans"]
N = len(outlets)
coords = [tuple(DEPOT)] + [(o["lon"], o["lat"]) for o in outlets]  # matrix index 0 = depot, i = outlet id

t0 = time.time()
DUR, DIST = osrm_table(coords)
matrix_s = time.time() - t0
print(f"OSRM matrix {len(coords)}x{len(coords)} in {matrix_s:.1f}s")
unreachable = sum(1 for row in DUR for v in row if v is None)


def simulate(van, stops):
    """Drive a van through stops (outlet ids) in order. Driver waits if a shop is not open yet."""
    t, prev, drive, km, viol, load_c, load_k, schedule = SHIFT[0], 0, 0.0, 0.0, 0, 0, 0.0, []
    for oid in stops:
        o = outlets[oid - 1]
        drive += DUR[prev][oid]
        km += DIST[prev][oid] / 1000
        t += DUR[prev][oid]
        arrive = t
        if t < o["tw_start"]:
            t = o["tw_start"]
        late = arrive > o["tw_end"]
        viol += late
        schedule.append({"outlet": oid, "arrive": hhmm(arrive), "late": late})
        t += o["service_s"]
        load_c += o["crates"]
        load_k += o["kg"]
        prev = oid
    drive += DUR[prev][0]
    km += DIST[prev][0] / 1000
    t += DUR[prev][0]
    return {"van": van["id"], "type": van["type"], "stops": stops, "n": len(stops), "km": km,
            "drive_s": drive, "route_s": t - SHIFT[0], "end": t, "tw_viol": viol,
            "overrun": t > SHIFT[1], "load_pct": 100 * max(load_c / van["cap_crates"], load_k / van["cap_kg"]),
            "crates": load_c, "kg": load_k, "schedule": schedule}


def metrics(name, routes, unassigned, runtime_s):
    used = [r for r in routes if r["n"]]
    return {
        "plan": name, "vans_used": len(used), "total_km": sum(r["km"] for r in used),
        "drive_h": sum(r["drive_s"] for r in used) / 3600,
        "route_h": sum(r["route_s"] for r in used) / 3600,
        "avg_load_pct": sum(r["load_pct"] for r in used) / max(1, len(used)),
        "longest_route_h": max(r["route_s"] for r in used) / 3600,
        "latest_return": hhmm(max(r["end"] for r in used)),
        "shift_overruns": sum(r["overrun"] for r in used),
        "unassigned": len(unassigned), "tw_violations": sum(r["tw_viol"] for r in used),
        "runtime_s": runtime_s,
    }


# ---------------- Baseline: sweep by angle from depot, fill by capacity, nearest-neighbour order -----------
def baseline():
    t0 = time.time()
    order = sorted(outlets, key=lambda o: bearing(o["lon"], o["lat"]))
    # start the sweep at the biggest angular gap so one sector doesn't straddle two far-apart areas
    angs = [bearing(o["lon"], o["lat"]) for o in order]
    gaps = [(angs[(i + 1) % N] - angs[i]) % (2 * math.pi) for i in range(N)]
    start = (gaps.index(max(gaps)) + 1) % N
    order = order[start:] + order[:start]
    groups, cur, c, k, vi = [], [], 0, 0.0, 0
    for o in order:
        v = vans[vi] if vi < len(vans) else None
        if v and (c + o["crates"] > v["cap_crates"] or k + o["kg"] > v["cap_kg"] or len(cur) >= MAX_STOPS_PER_VAN):
            groups.append(cur)
            cur, c, k, vi = [], 0, 0.0, vi + 1
        cur.append(o["id"])
        c += o["crates"]
        k += o["kg"]
    groups.append(cur)
    unassigned = [oid for g in groups[len(vans):] for oid in g]
    routes = []
    for v, g in zip(vans, groups[:len(vans)]):
        left, seq, prev = set(g), [], 0
        while left:
            nxt = min(left, key=lambda j: DUR[prev][j])
            seq.append(nxt)
            left.remove(nxt)
            prev = nxt
        routes.append(simulate(v, seq))
    return routes, unassigned, time.time() - t0


# ---------------- VROOM -------------------------------------------------------------------------------------
def vroom_problem(job_list, van_list, with_tw=True):
    return {
        "vehicles": [{"id": v["id"], "profile": "car", "start": list(DEPOT), "end": list(DEPOT),
                      "capacity": [v["cap_crates"], int(v["cap_kg"])], "time_window": list(SHIFT),
                      "costs": {"fixed": VEHICLE_FIXED_COST}} for v in van_list],
        "jobs": [{"id": o["id"], "location": [o["lon"], o["lat"]], "service": o["service_s"],
                  "delivery": [o["crates"], int(math.ceil(o["kg"]))],
                  **({"time_windows": [[o["tw_start"], o["tw_end"]]]} if with_tw else {})} for o in job_list],
        "options": VROOM_OPTIONS,
    }


def vroom_solve(problem):
    t0 = time.time()
    r = S.post(VROOM, json=problem, timeout=900)
    wall = time.time() - t0
    d = r.json()
    if d.get("code") != 0:
        raise RuntimeError(d)
    return d, wall


def vroom_plan(with_tw):
    d, wall = vroom_solve(vroom_problem(outlets, vans, with_tw))
    by_van = {r["vehicle"]: [s["id"] for s in r["steps"] if s["type"] == "job"] for r in d["routes"]}
    routes = [simulate(v, by_van.get(v["id"], [])) for v in vans]
    return routes, [u["id"] for u in d["unassigned"]], wall, d["summary"].get("computing_times", {})


def scaling():
    rng = random.Random(7)
    extra = []
    for o in outlets:  # jittered duplicate set (~150 m) for the 1,000-stop run
        e = dict(o)
        e["id"] = o["id"] + 1000
        e["lon"] = o["lon"] + rng.gauss(0, 0.0015)
        e["lat"] = o["lat"] + rng.gauss(0, 0.0015)
        extra.append(e)
    pool = outlets + extra
    out = []
    for n in (100, 250, 500, 1000):
        k = max(1, math.ceil(len(vans) * n / 500))
        fleet = [dict(vans[i % len(vans)], id=i + 1) for i in range(k)]
        d, wall = vroom_solve(vroom_problem(pool[:n], fleet, True))
        ct = d["summary"].get("computing_times", {})
        out.append({"stops": n, "vans": k, "wall_s": wall, "matrix_ms": ct.get("loading"),
                    "solve_ms": ct.get("solving"), "unassigned": len(d["unassigned"]),
                    "vans_used": len(d["routes"])})
        print("scaling", out[-1])
    return out


def main():
    os.makedirs(RES, exist_ok=True)
    plans = {}
    b_routes, b_un, b_rt = baseline()
    plans["baseline"] = (b_routes, b_un, metrics("Baseline (manual dispatcher)", b_routes, b_un, b_rt))
    print(plans["baseline"][2])
    o_routes, o_un, o_rt, o_ct = vroom_plan(True)
    plans["optimised"] = (o_routes, o_un, metrics("VROOM optimised (with time windows)", o_routes, o_un, o_rt))
    print(plans["optimised"][2], o_ct)
    n_routes, n_un, n_rt, n_ct = vroom_plan(False)
    plans["optimised_notw"] = (n_routes, n_un, metrics("VROOM optimised (no time windows)", n_routes, n_un, n_rt))
    print(plans["optimised_notw"][2], n_ct)
    scale = scaling()

    # road geometries for the map + PostGIS
    geo = {}
    for key, (routes, un, _) in plans.items():
        geo[key] = []
        for r in routes:
            if not r["n"]:
                continue
            pts = [tuple(DEPOT)] + [(outlets[i - 1]["lon"], outlets[i - 1]["lat"]) for i in r["stops"]] + [tuple(DEPOT)]
            r["geometry"] = osrm_route_geometry(pts)

    with psycopg.connect(db_dsn()) as conn:
        conn.execute("DROP TABLE IF EXISTS poc.plan_routes")
        conn.execute("""CREATE TABLE poc.plan_routes (
            plan text, van_id int REFERENCES poc.vans, stop_ids int[], stops int, km real, drive_min real,
            route_min real, returns_at text, tw_violations int, load_pct real, geom geometry(LineString,4326),
            PRIMARY KEY (plan, van_id))""")
        with conn.cursor() as cur:
            for key, (routes, _, _) in plans.items():
                for r in routes:
                    if not r["n"]:
                        continue
                    wkt = "LINESTRING(" + ",".join(f"{lon} {lat}" for lat, lon in r["geometry"]) + ")"
                    cur.execute("INSERT INTO poc.plan_routes VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,ST_GeomFromText(%s,4326))",
                                (key, r["van"], r["stops"], r["n"], r["km"], r["drive_s"] / 60, r["route_s"] / 60,
                                 hhmm(r["end"]), r["tw_viol"], r["load_pct"], wkt))

    save_json({"matrix_s": matrix_s, "unreachable_pairs": unreachable, "scaling": scale,
               "plans": {k: {"metrics": m, "unassigned": un, "routes": routes} for k, (routes, un, m) in plans.items()}},
              os.path.join(RES, "results.json"))
    print("unreachable matrix pairs:", unreachable)


if __name__ == "__main__":
    main()
