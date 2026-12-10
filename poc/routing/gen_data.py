"""Step 1: generate reproducible sample data (seed 42), snap to roads, save CSV/GeoJSON, load PostGIS."""
import csv
import math
import os
import random

import psycopg

from common import DATA, DEPOT, OSRM, S, SHIFT, db_dsn, save_json

rng = random.Random(42)

# name, lat, lon, weight (relative outlet density), spread sigma in km
AREAS = [
    ("Budhwar/Raviwar Peth", 18.5150, 73.8580, 9, 0.9),
    ("Shivajinagar", 18.5308, 73.8475, 6, 1.0),
    ("Kothrud", 18.5074, 73.8077, 9, 1.4),
    ("Hadapsar", 18.5089, 73.9260, 9, 1.5),
    ("Wakad", 18.5994, 73.7623, 6, 1.3),
    ("Pimpri", 18.6298, 73.7997, 8, 1.3),
    ("Chinchwad", 18.6446, 73.7926, 5, 1.2),
    ("Nigdi", 18.6514, 73.7704, 4, 1.1),
    ("Bhosari", 18.6200, 73.8500, 4, 1.2),
    ("Kondhwa", 18.4775, 73.8907, 7, 1.3),
    ("Viman Nagar", 18.5679, 73.9143, 5, 1.0),
    ("Kharadi", 18.5515, 73.9348, 4, 1.1),
    ("Yerawada", 18.5529, 73.8797, 4, 1.0),
    ("Katraj", 18.4529, 73.8652, 6, 1.2),
    ("Bibwewadi", 18.4706, 73.8644, 4, 0.9),
    ("Swargate", 18.5018, 73.8636, 4, 0.8),
    ("Aundh", 18.5590, 73.8077, 4, 1.0),
    ("Baner", 18.5590, 73.7868, 4, 1.1),
    ("Warje", 18.4840, 73.8000, 4, 1.1),
    ("Wanowrie", 18.4900, 73.9000, 3, 0.9),
]

KINDS = [("Kirana Stores", 0.45), ("General Stores", 0.15), ("Medical", 0.15),
         ("Chemist", 0.05), ("Paan Shop", 0.12), ("Provision Stores", 0.08)]
PREFIX = ["Shree Ganesh", "Jai Bhavani", "Om Sai", "Mahalaxmi", "Balaji", "Laxmi", "Shivam",
          "Sai Krupa", "Gurukrupa", "Siddhivinayak", "Patil", "Joshi", "Kale", "Pawar", "Jagdamba",
          "Mauli", "Swami Samarth", "Navkar", "Mahavir", "Ambika", "Vighnaharta", "Datta", "New India",
          "Krishna", "Tulja Bhavani", "Ekvira", "Shubham", "Prakash", "Raj", "Anand"]

# Order size in crates, skewed small (mean about 1.8)
CRATE_P = [0.62, 0.20, 0.07, 0.04, 0.03, 0.02, 0.01, 0.01]
TIGHT_WINDOWS = [(10, 13), (11, 14), (14, 17), (16, 19), (9, 12)]

FLEET = ([("Bolero Pickup", 100, 1300)] * 8) + ([("Tata Ace", 60, 750)] * 4)


def snap(lon, lat):
    r = S.get(f"{OSRM}/nearest/v1/driving/{lon:.6f},{lat:.6f}", params={"number": 1}, timeout=30)
    w = r.json()["waypoints"][0]
    return w["location"][0], w["location"][1], w["distance"]


def main():
    os.makedirs(DATA, exist_ok=True)
    weights = [a[3] for a in AREAS]
    outlets, rejected = [], 0
    while len(outlets) < 500:
        name, alat, alon, _, sig = rng.choices(AREAS, weights=weights)[0]
        lat = alat + rng.gauss(0, sig) / 111.0
        lon = alon + rng.gauss(0, sig) / (111.0 * math.cos(math.radians(alat)))
        slon, slat, dist = snap(lon, lat)
        if dist > 250:  # point fell in a field/hill/river with no road close by
            rejected += 1
            continue
        i = len(outlets) + 1
        kind = rng.choices([k for k, _ in KINDS], weights=[w for _, w in KINDS])[0]
        crates = rng.choices(range(1, 9), weights=CRATE_P)[0]
        kg = round(crates * rng.uniform(10.5, 13.5), 1)
        if rng.random() < 0.10:
            a, b = rng.choice(TIGHT_WINDOWS)
            tw = (a * 3600, b * 3600)
        else:
            tw = (9 * 3600, 20 * 3600)
        outlets.append({
            "id": i, "code": f"OUT{i:04d}", "name": f"{rng.choice(PREFIX)} {kind}", "kind": kind,
            "area": name, "lon": round(slon, 6), "lat": round(slat, 6),
            "raw_lon": round(lon, 6), "raw_lat": round(lat, 6), "snap_m": round(dist, 1),
            "crates": crates, "kg": kg, "tw_start": tw[0], "tw_end": tw[1],
            "service_s": rng.randint(5, 12) * 60,
        })
    vans = [{"id": i + 1, "code": f"VAN{i + 1:02d}", "type": t, "cap_crates": c, "cap_kg": k,
             "shift_start": SHIFT[0], "shift_end": SHIFT[1]} for i, (t, c, k) in enumerate(FLEET)]

    save_json({"depot": DEPOT, "outlets": outlets, "vans": vans}, os.path.join(DATA, "sample.json"))
    with open(os.path.join(DATA, "outlets.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(outlets[0].keys()))
        w.writeheader()
        w.writerows(outlets)
    with open(os.path.join(DATA, "vans.csv"), "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(vans[0].keys()))
        w.writeheader()
        w.writerows(vans)
    save_json({"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [o["lon"], o["lat"]]},
         "properties": {k: v for k, v in o.items() if k not in ("lon", "lat")}} for o in outlets]},
        os.path.join(DATA, "outlets.geojson"))

    with psycopg.connect(db_dsn()) as conn:
        conn.execute("CREATE SCHEMA IF NOT EXISTS poc")
        conn.execute("DROP TABLE IF EXISTS poc.orders, poc.outlets, poc.vans, poc.depots CASCADE")
        conn.execute("""CREATE TABLE poc.depots (id int PRIMARY KEY, name text, geom geometry(Point,4326))""")
        conn.execute("""CREATE TABLE poc.outlets (
            id int PRIMARY KEY, code text UNIQUE, name text, kind text, area text,
            geom geometry(Point,4326), raw_geom geometry(Point,4326), snap_m real,
            tw_start time, tw_end time, service_min int)""")
        conn.execute("""CREATE TABLE poc.vans (
            id int PRIMARY KEY, code text UNIQUE, type text, cap_crates int, cap_kg int,
            shift_start time, shift_end time, depot_id int REFERENCES poc.depots)""")
        conn.execute("""CREATE TABLE poc.orders (
            id serial PRIMARY KEY, outlet_id int REFERENCES poc.outlets, delivery_date date,
            crates int, kg real)""")
        conn.execute("CREATE INDEX ON poc.outlets USING gist (geom)")
        conn.execute("INSERT INTO poc.depots VALUES (1, 'Hadapsar warehouse', ST_SetSRID(ST_MakePoint(%s,%s),4326))",
                     DEPOT)
        with conn.cursor() as cur:
            cur.executemany(
                """INSERT INTO poc.outlets VALUES (%s,%s,%s,%s,%s,
                   ST_SetSRID(ST_MakePoint(%s,%s),4326), ST_SetSRID(ST_MakePoint(%s,%s),4326), %s,
                   make_time(%s,0,0), make_time(%s,0,0), %s)""",
                [(o["id"], o["code"], o["name"], o["kind"], o["area"], o["lon"], o["lat"],
                  o["raw_lon"], o["raw_lat"], o["snap_m"], o["tw_start"] // 3600, o["tw_end"] // 3600,
                  o["service_s"] // 60) for o in outlets])
            cur.executemany("INSERT INTO poc.vans VALUES (%s,%s,%s,%s,%s,'08:00','19:00',1)",
                            [(v["id"], v["code"], v["type"], v["cap_crates"], v["cap_kg"]) for v in vans])
            cur.executemany("INSERT INTO poc.orders (outlet_id, delivery_date, crates, kg) VALUES (%s,'2026-12-11',%s,%s)",
                            [(o["id"], o["crates"], o["kg"]) for o in outlets])

    tc, tk = sum(o["crates"] for o in outlets), sum(o["kg"] for o in outlets)
    cc, ck = sum(v["cap_crates"] for v in vans), sum(v["cap_kg"] for v in vans)
    print(f"outlets={len(outlets)} rejected_off_road={rejected} max_snap_m={max(o['snap_m'] for o in outlets)}")
    print(f"demand crates={tc} kg={tk:.0f} | fleet cap crates={cc} kg={ck} | crate fill={tc / cc:.0%}")
    print(f"tight windows={sum(1 for o in outlets if o['tw_end'] - o['tw_start'] < 11 * 3600)}")


if __name__ == "__main__":
    main()
