"""Score held-out ponds, for several hardware choices. Writes results/benchmark.json."""
import os
for v in ("NUMBA_NUM_THREADS", "OPENBLAS_NUM_THREADS"): os.environ.setdefault(v, "1")
import hashlib
import json
import sys
from multiprocessing import Pool
from pathlib import Path
import numpy as np
ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT))
from opensonar import classify
from opensonar.config import SonarConfig
from opensonar.evaluate import score
from opensonar.pipeline import simulate_and_reconstruct

FRAMES = 100
# training uses 1000+, tuning used 1-8; 3000-3015, 4000-4007 and 5000-5015 were scored on
# while mistakes were still being fixed, so they are no longer unseen
FIRST_SEED = 6000
# name: (pods, elements per side, number of ponds). Every setup gets the same ponds, the
# same fish and the same duration; compare setups on "first 8 ponds", not on "summary".
RUNS = {
    "5 pods 8x8 (main)": (5, 8, 16),
    "5 pods 8x8, unfamiliar bottoms": (5, 8, 8),   # main setup, bottoms off by ~3 dB each
    "3 pods 8x8": (3, 8, 8),
    "1 pod 8x8": (1, 8, 8),
    "5 pods 4x4": (5, 4, 8),
    "5 pods single element": (5, 1, 8),
}


def one(job):
    name, seed = job
    pods, side, _ = RUNS[name]
    # the classifier is trained for the main layout only
    model = classify.load() if name.startswith("5 pods 8x8") else None
    w, rec = simulate_and_reconstruct(seed, FRAMES, pods, SonarConfig(n_side=side), model,
                                      unfamiliar=3.0 if "unfamiliar" in name else 0.0)
    return name, seed, score(w, rec)


def version():
    """Fingerprint of everything that influences a score."""
    h = hashlib.sha256(repr((FRAMES, FIRST_SEED)).encode())
    unused = {"live.py", "stream.py", "calibrate.py", "singlebeam.py"}       # not part of these runs
    files = [f for f in sorted((ROOT / "opensonar").glob("*.py")) if f.name not in unused]
    for f in files + [ROOT / "opensonar/bottom_model.pkl"]:
        h.update(f.name.encode() + f.read_bytes())
    return h.hexdigest()[:16]


def summary(rows):
    out = {}
    for k in rows[0]:
        v = [r[k] for r in rows if r.get(k) is not None]
        if not v: continue
        if k == "confusion": out[k] = np.sum(v, 0).tolist()
        elif k == "fish_by_height":
            out[k] = {h: np.sum([r[h] for r in v], 0).tolist() for h in v[0]}
        else: out[k] = round(float(np.mean(v)), 4)
    return out


if __name__ == "__main__":
    # optional argument: only run setups whose name contains it, and merge into the old file
    only = sys.argv[1] if len(sys.argv) > 1 else ""
    RUNS = {n: r for n, r in RUNS.items() if only in n}
    path = ROOT / "results/benchmark.json"
    old = json.loads(path.read_text()) if only and path.exists() else {}
    if old and old.get("version") != version():
        sys.exit("results/benchmark.json comes from other code or another model; run without an argument")
    jobs = [(n, FIRST_SEED + i) for n, r in RUNS.items() for i in range(r[2])]
    with Pool(os.cpu_count()) as pool:
        res = pool.map(one, jobs, chunksize=1)
    out = old | {"version": version()} | {n: {"summary": summary([s for m, _, s in res if m == n]),
               "first 8 ponds": summary([s for m, sd, s in res if m == n and sd < FIRST_SEED + 8]),
               "ponds": {sd: s for m, sd, s in res if m == n}} for n in RUNS}
    (ROOT / "results").mkdir(exist_ok=True)
    path.write_text(json.dumps(out, indent=1))
    for n in RUNS: print(n, json.dumps(out[n]["summary"]), "\n   first 8:", json.dumps(out[n]["first 8 ponds"]))
