"""Scores a Reconstruction against the ground truth. Never used by the reconstruction."""
import numpy as np
from scipy.optimize import linear_sum_assignment
from scipy.spatial import cKDTree

from .world import World, ROCK, BRANCH, CLASS_NAMES


def truth_labels(world: World, axis):
    """Bottom type per feature cell: majority vote, with rock/branches winning early."""
    k, fc = len(axis), axis[1] - axis[0]
    n = world.z.shape[0]
    idx = np.minimum(((np.arange(n) + .5) * world.cell / fc).astype(int), k - 1)
    I, J = np.meshgrid(idx, idx, indexing="ij")
    cnt = np.zeros((k * k, 5))
    np.add.at(cnt, ((I * k + J).ravel(), world.material.ravel()), 1)
    share = cnt / cnt.sum(1, keepdims=True)
    lab = share[:, :ROCK].argmax(1)
    lab[share[:, ROCK] > .25] = ROCK
    b = world.branches
    if len(b):
        b = b[b[:, 2] > world.height_at(b[:, 0], b[:, 1]) + .2]
        c = np.minimum(((b[:, :2] + world.half) / fc).astype(int), k - 1)
        m = np.bincount(c[:, 0] * k + c[:, 1], minlength=k * k)
        lab[m >= 15] = BRANCH                       # at least 15 cm of wood in the cell
    return lab.reshape(k, k)


def score(world: World, rec, match=0.5):
    out = {}
    X, Y = np.meshgrid(rec.axis, rec.axis, indexing="ij")
    T = world.height_at(X, Y)
    e = rec.surface - T
    out["bottom_mae"] = float(np.abs(e).mean())
    out["bottom_p90"] = float(np.quantile(np.abs(e), .9))
    out["bottom_mae_flat_guess"] = float(np.abs(T - T.mean()).mean())

    b = world.branches[:, :3]
    if len(b) and len(rec.struct_xyz):
        hb = b[b[:, 2] > world.height_at(b[:, 0], b[:, 1]) + .35]
        out["branch_recall"] = float((cKDTree(rec.struct_xyz).query(hb)[0] < .35).mean()) if len(hb) else None
        out["struct_is_branch"] = float((cKDTree(b).query(rec.struct_xyz)[0] < .35).mean())
    elif len(b):
        out["branch_recall"] = 0.0

    if rec.material is not None:
        t = truth_labels(world, rec.feat_axis)
        C = np.zeros((5, 5), int)
        np.add.at(C, (t.ravel(), rec.material.ravel()), 1)
        out["confusion"] = C.tolist()
        out["class_accuracy"] = float(np.trace(C) / C.sum())

    if world.fish:
        n = len(rec.detections)
        hit = np.zeros((len(world.fish), n), bool)      # on a track, predicted frames included
        heard = np.zeros_like(hit)                      # an echo was really detected
        h = np.zeros((len(world.fish), n)); err = []; false = 0
        owner = [dict() for _ in rec.tracks]
        for f in range(n):
            G = np.array([a.path[f] for a in world.fish])
            h[:, f] = G[:, 2] - world.height_at(G[:, 0], G[:, 1])
            act = [t for t in rec.tracks if t["frames"][0] <= f <= t["frames"][-1]]
            if not act: continue
            E = np.array([t["xyz"][f - t["frames"][0]] for t in act])
            D = np.linalg.norm(E[:, None] - G[None], axis=2)
            i, j = linear_sum_assignment(np.minimum(D, 4 * match))
            good = D[i, j] < match
            false += len(act) - good.sum()
            hit[j[good], f] = True
            for a, b in zip(i[good], j[good]):
                t = act[a]
                heard[b, f] = t["hit"][f - t["frames"][0]] if "hit" in t else True
            err += list(D[i, j][good])
        out.update(fish_time_visible=float(hit.mean()) if n else 0.0,
                   fish_time_heard=float(heard.mean()) if n else 0.0,
                   fish_seen_at_all=float((hit.sum(1) >= 5).mean()) if n else 0.0,
                   fish_error=float(np.median(err)) if err else None,
                   fish_error_p90=float(np.quantile(err, .9)) if err else None,
                   false_fish_per_frame=float(false / max(n, 1)),
                   fish_by_height={f"{a}-{b}": [int(heard[(h >= a) & (h < b)].sum()), int(((h >= a) & (h < b)).sum())]
                                   for a, b in ((0, .5), (.5, 1), (1, 1.5), (1.5, 9))})
    return out
