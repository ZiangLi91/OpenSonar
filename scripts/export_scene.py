"""Write one reconstructed pond as JSON for viewers (3-D page, video, glasses).

Everything under "sonar" comes from the echoes. Everything under "truth" is the
simulator's answer key, for comparison only.  Units: metres, z up, water surface z = 0.
"""
import json
import sys
from pathlib import Path
import numpy as np
ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT))
from opensonar import classify
from opensonar.config import SonarConfig
from opensonar.evaluate import score, truth_labels
from opensonar.pipeline import simulate_and_reconstruct
from opensonar.track import length_from_ts
from opensonar.world import CLASS_NAMES


def r(a, d=3):
    return np.round(np.asarray(a, float), d).tolist()


def scene(seed, frames=100):
    cfg = SonarConfig()
    w, rec = simulate_and_reconstruct(seed, frames, 5, cfg, classify.load())
    k, fc = len(rec.feat_axis), rec.feat_axis[1] - rec.feat_axis[0]
    cell = np.minimum(((rec.struct_xyz[:, :2] + rec.half) / fc).astype(int), k - 1)
    kind = rec.material[cell[:, 0], cell[:, 1]] if len(cell) else np.zeros(0, int)
    X, Y = np.meshgrid(rec.axis, rec.axis, indexing="ij")
    rng = np.random.default_rng(0)
    b = w.branches[:, :3]
    b = b[rng.permutation(len(b))[:2500]]
    return dict(
        format="opensonar-scene/1", seed=seed, frame_rate=cfg.frame_rate, n_frames=frames,
        half=rec.half, classes=CLASS_NAMES, axis=r(rec.axis), class_axis=r(rec.feat_axis),
        sonar=dict(pods=r(rec.pod_positions), bottom=r(rec.surface), bottom_seen=rec.seen.astype(int).tolist(),
                   material=rec.material.tolist(), confidence=r(rec.confidence, 2),
                   structure=[[*r(p, 2), int(c)] for p, c in zip(rec.struct_xyz, kind)],
                   fish=[dict(start=int(t["frames"][0]), xyz=r(t["xyz"]),
                              length_guess=round(float(length_from_ts(t["ts"], cfg.wavelength)), 2))
                         for t in rec.tracks]),
        truth=dict(bottom=r(w.height_at(X, Y)), material=truth_labels(w, rec.feat_axis).tolist(),
                   branches=r(b, 2),
                   fish=[dict(length=round(float(f.length), 2), xyz=r(f.path)) for f in w.fish]),
        score=score(w, rec))


if __name__ == "__main__":
    seed = int(sys.argv[1])
    out = ROOT / "results" / f"scene_{seed}.json"
    out.write_text(json.dumps(scene(seed), separators=(",", ":")))
    print(out, out.stat().st_size)
