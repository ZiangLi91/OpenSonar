"""Score held-out ponds, for several hardware choices. Writes results/benchmark.json."""
import os
for v in ("NUMBA_NUM_THREADS", "OPENBLAS_NUM_THREADS"): os.environ.setdefault(v, "1")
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

# name: (pods, elements per side, frames, number of ponds)
RUNS = {
    "5 pods 8x8 (main)": (5, 8, 100, 8),
    "3 pods 8x8": (3, 8, 60, 6),
    "1 pod 8x8": (1, 8, 60, 6),
    "5 pods 4x4": (5, 4, 60, 6),
    "5 pods single element": (5, 1, 20, 6),
}


def one(job):
    name, seed = job
    pods, side, frames, _ = RUNS[name]
    # the classifier is trained for the main layout only
    model = classify.load() if name.endswith("(main)") else None
    w, rec = simulate_and_reconstruct(seed, frames, pods, SonarConfig(n_side=side), model)
    return name, seed, score(w, rec)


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
    jobs = [(n, 2000 + i) for n, r in RUNS.items() for i in range(r[3])]
    with Pool(os.cpu_count()) as pool:
        res = pool.map(one, jobs, chunksize=1)
    out = {n: {"summary": summary([s for m, _, s in res if m == n]),
               "ponds": {sd: s for m, sd, s in res if m == n}} for n in RUNS}
    (ROOT / "results").mkdir(exist_ok=True)
    (ROOT / "results/benchmark.json").write_text(json.dumps(out, indent=1))
    for n in RUNS: print(n, json.dumps(out[n]["summary"]))
