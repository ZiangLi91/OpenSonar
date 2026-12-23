"""Train the bottom-type classifier on ponds that are never used for testing."""
import os
for v in ("NUMBA_NUM_THREADS", "OPENBLAS_NUM_THREADS"): os.environ.setdefault(v, "1")
import sys
from multiprocessing import Pool
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).parents[1]))
from opensonar import classify
from opensonar.evaluate import truth_labels
from opensonar.pipeline import simulate_and_reconstruct


def one(seed):
    w, rec = simulate_and_reconstruct(seed, n_frames=40)
    t = truth_labels(w, rec.feat_axis)
    return rec.features.reshape(-1, rec.features.shape[-1]), t.ravel()


if __name__ == "__main__":
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 24
    with Pool(os.cpu_count()) as pool:
        r = pool.map(one, range(1000, 1000 + n), chunksize=1)
    X, y = np.concatenate([a for a, _ in r]), np.concatenate([b for _, b in r])
    (Path(__file__).parents[1] / "results").mkdir(exist_ok=True)
    np.savez_compressed(Path(__file__).parents[1] / "results/training_cells.npz", X=X, y=y)
    print("cells per class", np.bincount(y))
    classify.save(classify.train(X, y))
