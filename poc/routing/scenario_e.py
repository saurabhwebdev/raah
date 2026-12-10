"""Extra scenario E (07:00 start + 12 bays, one trip), added after D showed the second trip hurts.
Appends E to results/scenarios.json; same method as scenarios.py."""
import json
import os

import scenarios as S
from common import RES

sc = dict(S.BASE, key="E", name="E: 07:00 start + 12 bays, one trip", load_start=7 * 3600, bays=12)
r = S.do_scenario(sc)
path = os.path.join(RES, "scenarios.json")
data = json.load(open(path))
data["scenarios"] = [x for x in data["scenarios"] if x["scenario"]["key"] != "E"]
data["scenarios"].append({"scenario": sc, "twelve": r["twelve"][0], "min_vans": r["min_vans"],
                          "at_min": r["at_min"][0] if r["at_min"] else None, "search_s": r["search_s"],
                          "tried": r["tried"]})
json.dump(data, open(path, "w"), indent=1)
print("E:", r["min_vans"], r["at_min"][0] if r["at_min"] else None)
