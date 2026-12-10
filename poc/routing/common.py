"""Shared settings and helpers for the Raah routing proof of concept."""
import json
import math
import os

import requests

OSRM = "http://127.0.0.1:5001"
VROOM = "http://127.0.0.1:3001"

BASE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(BASE, "data")
RES = os.path.join(BASE, "results")
ENV_FILE = os.path.join(BASE, "..", "..", ".env")

DEPOT = (73.935, 18.503)  # lon, lat - distributor warehouse, Hadapsar industrial area
SHIFT = (8 * 3600, 19 * 3600)  # 08:00-19:00, seconds since midnight

S = requests.Session()


def hhmm(sec):
    sec = int(round(sec))
    return f"{sec // 3600:02d}:{(sec % 3600) // 60:02d}"


def db_dsn():
    env = {}
    with open(ENV_FILE) as f:
        for line in f:
            if "=" in line:
                k, v = line.strip().split("=", 1)
                env[k] = v
    return (f"host=127.0.0.1 port=5434 dbname={env['POSTGRES_DB']} "
            f"user={env['POSTGRES_USER']} password={env['POSTGRES_PASSWORD']}")


def osrm_table(coords):
    """coords: list of (lon, lat). Returns (durations_s, distances_m) as lists of lists."""
    path = ";".join(f"{lon:.6f},{lat:.6f}" for lon, lat in coords)
    r = S.get(f"{OSRM}/table/v1/driving/{path}", params={"annotations": "duration,distance"}, timeout=600)
    r.raise_for_status()
    d = r.json()
    if d.get("code") != "Ok":
        raise RuntimeError(d)
    return d["durations"], d["distances"]


def osrm_route_geometry(coords):
    """Road geometry for an ordered list of (lon, lat). Returns [[lat, lon], ...]."""
    path = ";".join(f"{lon:.6f},{lat:.6f}" for lon, lat in coords)
    r = S.get(f"{OSRM}/route/v1/driving/{path}",
              params={"overview": "full", "geometries": "geojson"}, timeout=120)
    r.raise_for_status()
    d = r.json()
    return [[round(lat, 5), round(lon, 5)] for lon, lat in d["routes"][0]["geometry"]["coordinates"]]


def load_json(name):
    with open(os.path.join(DATA, name)) as f:
        return json.load(f)


def save_json(obj, path):
    with open(path, "w") as f:
        json.dump(obj, f, indent=1)


def bearing(lon, lat):
    dx = (lon - DEPOT[0]) * math.cos(math.radians(DEPOT[1]))
    dy = lat - DEPOT[1]
    return math.atan2(dy, dx)
