"""Finds out how far each pod's reported angles and position are off, from the echoes alone.

All pods look at the same bottom from different places. If one is tilted, its version of
the bottom is tilted ABOUT ITSELF and stops matching the others. We look for the small
turns and shifts that make all versions agree. No reference target is needed.

What it can not see: a shift or a turn about the vertical that is common to all pods. The
whole picture then moves together, which only matters when it is laid over the real water.
"""
import numpy as np
from scipy.spatial.transform import Rotation

SIGMA_ANGLE = np.radians(5.0)     # how wrong the reported values may be (1 sigma)
SIGMA_HEIGHT = 0.02               # pods float, so their height is known well
CELL = 0.3                        # m
MIN_SHARED = 20                   # cells seen by another pod too, below which nothing is changed
RANGE = 2.2                       # slant range / depth beyond which echoes are ignored


def calibrate(clouds, positions, half, start=None, position_sigma=0.05, rounds=15):
    """clouds: pod -> dict(xyz, q, r) UNCORRECTED; positions: pod -> reported xyz.
    position_sigma: how wrong the reported horizontal positions may be, metres. Keep it
    small when they were measured well: turning about the vertical and shifting look alike.

    Returns pod -> (rotation matrix, shift vector).
    """
    pods = sorted(clouds)
    n = int(round(2 * half / CELL))
    cell = 2 * half / n                                  # a whole number of cells across
    x = {p: np.zeros(6) for p in pods}
    if start:
        for p in pods:
            if p in start:
                x[p] = np.r_[Rotation.from_matrix(start[p][0]).as_rotvec(), start[p][1]]
    pts = {}
    for p in pods:
        c = clouds[p]
        depth = positions[p][2] - np.median(c["xyz"][c["q"] > .5][:, 2]) if (c["q"] > .5).any() else 3.
        ok = (c["q"] > .1) & (c["r"] < RANGE * max(depth, 1.))
        pts[p] = c["xyz"][ok], c["q"][ok] ** .5
    if len(pods) < 2:
        return {p: (np.eye(3), np.zeros(3)) for p in pods}
    for it in range(rounds):
        scale = max(1. * .75 ** it, .15)
        maps, moved = [], []
        for p in pods:                                   # one bottom map per pod
            R = Rotation.from_rotvec(x[p][:3]).as_matrix()
            P = (pts[p][0] - positions[p]) @ R.T + positions[p] + x[p][3:]
            w = pts[p][1]
            ok = np.abs(P[:, :2]).max(1) < half - 1e-6
            P, w = P[ok], w[ok]
            ij = ((P[:, :2] + half) / cell).astype(int)
            k = ij[:, 0] * n + ij[:, 1]
            z = _robust_mean(k, P[:, 2], w, n * n)
            maps.append(z)
            cnt = np.bincount(k, minlength=n * n)
            gx = np.bincount(k, P[:, 0], n * n) / np.maximum(cnt, 1)
            gy = np.bincount(k, P[:, 1], n * n) / np.maximum(cnt, 1)
            moved.append((gx, gy, cnt))
        Z = np.array(maps)
        have = np.isfinite(Z) & (np.array([m[2] for m in moved]) > 8)
        both = have.sum(0) >= 2
        mean = np.where(both, np.where(have, Z, 0).sum(0) / np.maximum(have.sum(0), 1), np.nan)
        slope = _slope(mean.reshape(n, n), cell)
        m6 = 6 * len(pods)
        A, b = np.zeros((m6, m6)), np.zeros(m6)
        cells = np.flatnonzero(both & np.isfinite(slope[0]))
        J = np.zeros((len(pods), len(cells), 6))
        e = np.zeros((len(pods), len(cells)))
        for a, p in enumerate(pods):
            X = moved[a][0][cells] - positions[p][0]
            Y = moved[a][1][cells] - positions[p][1]
            H = np.where(have[a, cells], Z[a, cells], 0) - positions[p][2]
            sx, sy = slope[0][cells], slope[1][cells]
            # a turn w moves a point by w x P; height mismatch = dz - slope . (dx, dy)
            J[a] = np.stack([Y + sy * H, -X - sx * H, sx * Y - sy * X,
                             -sx, -sy, np.ones_like(X)], 1)
            e[a] = np.where(have[a, cells], Z[a, cells] - mean[cells], 0)
        W = have[:, cells] / (1 + (e / scale) ** 2) ** 2
        tot = np.maximum(W.sum(0), 1e-9)
        # the true bottom is unknown: eliminate it by comparing with the weighted mean
        for a in range(len(pods)):
            for c in range(len(pods)):
                w = W[a] * ((a == c) - W[c] / tot)
                A[6 * a:6 * a + 6, 6 * c:6 * c + 6] += (J[a] * w[:, None]).T @ J[c]
                b[6 * a:6 * a + 6] -= (J[a] * w[:, None]).T @ e[c]
        prior = np.r_[np.full(3, 1 / SIGMA_ANGLE ** 2), np.full(2, 1 / position_sigma ** 2), 1 / SIGMA_HEIGHT ** 2] * CELL_NOISE ** 2
        old = np.concatenate([x[p] for p in pods])
        A += np.diag(np.tile(prior, len(pods)))
        b -= np.tile(prior, len(pods)) * old
        # a pod that shares no ground with the others right now keeps what it had
        for a in range(len(pods)):
            if have[a, cells].sum() < MIN_SHARED:
                own = slice(6 * a, 6 * a + 6)
                A[own], A[:, own], b[own] = 0, 0, 0
                A[own, own] = np.eye(6)
        step = np.linalg.solve(A, b)
        for a, p in enumerate(pods):
            x[p] = x[p] + step[6 * a:6 * a + 6]
        if np.abs(step).max() < 2e-4:
            break
    return {p: (Rotation.from_rotvec(x[p][:3]).as_matrix(), x[p][3:].copy()) for p in pods}


CELL_NOISE = 0.10      # m, typical disagreement of two well aligned pods in one cell


def _robust_mean(k, z, w, n):
    m = np.bincount(k, w, n)
    with np.errstate(invalid="ignore", divide="ignore"):
        mean = np.bincount(k, w * z, n) / m
        for scale in (.4, .25):
            v = w / (1 + ((z - mean[k]) / scale) ** 2) ** 2
            mean = np.bincount(k, v * z, n) / np.bincount(k, v, n)
    return mean


def _slope(z, cell):
    """Smoothed slope; NaN where the neighbourhood is unknown."""
    from scipy.ndimage import gaussian_filter
    ok = np.isfinite(z)
    a = gaussian_filter(ok.astype(float), 1.2)
    s = gaussian_filter(np.where(ok, z, 0), 1.2) / np.maximum(a, 1e-3)
    gx, gy = np.gradient(s, cell)
    bad = a < .3
    return [np.where(bad, np.nan, g).ravel() for g in (gx, gy)]
