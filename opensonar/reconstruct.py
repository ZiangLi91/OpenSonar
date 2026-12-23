"""Echoes -> bottom surface, structure above it, bottom features, fish detections.

RULE: this module never sees the World. Its only input is Ping objects plus the
SonarConfig data sheet (tests/test_pipeline.py enforces the import part of this).

Core idea: a small pod has blurry beams (about 15 degrees), but the phase across its
array tells where inside a beam each echo came from. Every (beam, range) cell is
therefore moved to its measured arrival direction and becomes a 3-D point; points
from several pods and many pings are then fused.
"""
from dataclasses import dataclass, field
import numpy as np
from scipy import sparse
from scipy.ndimage import maximum_filter, uniform_filter, uniform_filter1d, gaussian_filter
from scipy.sparse.linalg import spsolve

from .beamform import Beamformer
from .config import SonarConfig, usable

MAX_OFFSET = 0.12        # larger phase offsets mean "side lobe", not "main beam"


@dataclass
class Reconstruction:
    half: float
    axis: np.ndarray            # cell centres of the surface grid
    surface: np.ndarray         # (n, n) bottom height
    seen: np.ndarray            # (n, n) bool, enough echoes to trust the cell
    struct_xyz: np.ndarray      # (m, 3) voxels holding something above the bottom
    struct_strength: np.ndarray # dB
    feat_axis: np.ndarray       # cell centres of the feature grid
    features: np.ndarray        # (k, k, n_features)
    detections: list            # per frame list of fused fish detections
    pod_positions: np.ndarray
    material: np.ndarray = None # filled by classify.py
    confidence: np.ndarray = None
    tracks: list = field(default_factory=list)   # filled by track.py


class Reconstructor:
    def __init__(self, cfg: SonarConfig, half=6.0, cell=0.15, feat_cell=0.4, chunk=10, fast=False):
        # chunk: frames per piece of the background median. A recording needs at least 5 pieces,
        # or a fish stays part of the background it is compared with (pipeline.py sets this).
        self.cfg, self.half, self.chunk = cfg, half, chunk
        # whole number of cells across the scene
        self.cell = 2 * half / round(2 * half / cell)
        self.feat_cell = 2 * half / round(2 * half / feat_cell)
        self.bf = Beamformer(cfg, fast=fast)
        self.corr = {}          # pod -> (rotation, shift), from calibrate.py
        self.ref, self.sum, self.chunks, self.cand = {}, {}, {}, {}
        self.n_frames = 0

    # ---------------------------------------------------------------- streaming
    def add(self, ping):
        if not usable(ping):
            return
        p = ping.pod
        self.ref.setdefault(p, ping.position.copy())
        S, Nu, Nv, Nl = self.bf(ping, self.ref[p])
        c = ping.frame // self.chunk
        acc = self.sum.setdefault((p, c), [np.zeros_like(S) for _ in range(4)] + [0])
        acc[0] += S; acc[1] += Nu; acc[2] += Nv; acc[3] += Nl; acc[4] += 1
        self.n_frames = max(self.n_frames, ping.frame + 1)
        if self.cfg.n_side > 1:
            self._candidates(ping, S, Nu, Nv)

    def _candidates(self, ping, S, Nu, Nv):
        """Local echo maxima strong enough to be a fish; judged later against background."""
        bf = self.bf
        s = uniform_filter1d(S, 3, axis=1)
        vol = np.zeros(bf.grid_shape + (S.shape[1],), np.float32)
        vol[bf.mask] = s
        peak = (maximum_filter(vol, (3, 3, 7))[bf.mask] == s)
        peak &= (s > CANDIDATE) & (bf.r > 0.3) & (bf.r < 8.5)
        i, j = np.nonzero(peak)
        du, dv = Nu[i, j] / S[i, j], Nv[i, j] / S[i, j]
        lu, lv = bf.sideways(ping.position - self.ref[ping.pod])
        ok = np.hypot(du - lu[i, j], dv - lv[i, j]) < MAX_OFFSET
        i, j, du, dv = i[ok], j[ok], du[ok], dv[ok]
        d = _unit(bf.dirs[i, 0] + du, bf.dirs[i, 1] + dv)
        self.cand[(ping.frame, ping.pod)] = dict(
            i=i, j=j, s=s[i, j], ts=s[i, j] * bf.peak_to_total / bf.pattern(d), dir=d, r=bf.r[j], xyz=self.ref[ping.pod] + d * bf.r[j][:, None])

    # ---------------------------------------------------------------- finishing
    def finish(self):
        pods = sorted(self.ref)
        self.mean = {}
        for p in pods:
            cs = [v for (q, _), v in sorted(self.sum.items()) if q == p]
            # median over time chunks removes swimming fish from the static picture
            self.mean[p] = [np.median([c[k] / c[4] for c in cs], axis=0) for k in range(4)]
        depth = {p: self._nadir_depth(self.mean[p][0]) for p in pods}
        self.depth = depth
        clouds = {p: self._cloud(p, depth[p]) for p in pods}
        surf, seen, axis = self._surface(clouds)
        rec = Reconstruction(self.half, axis, surf, seen, None, None, None, None, [],
                             np.array([self.ref[p] for p in pods]))
        self._structure(rec, clouds)
        self._features(rec, clouds)
        if self.cfg.n_side > 1:
            self._fish(rec)
        return rec

    def _nadir_depth(self, S):
        """Depth below the pod from the first bottom echo of the central beams."""
        bf = self.bf
        near = np.hypot(bf.dirs[:, 0], bf.dirs[:, 1]) < 0.2
        e = uniform_filter1d(S[near].sum(0), 15) / bf.r ** 2
        e[bf.r < 0.7] = 0
        k = np.flatnonzero(e > 0.3 * e.max())[0]
        k = k + np.argmax(e[k:k + 40])
        return bf.r[k]

    def _cloud(self, p, d0):
        bf = self.bf
        S, Nu, Nv, Nl = self.mean[p]
        sin2 = bf.dirs[:, 0] ** 2 + bf.dirs[:, 1] ** 2
        # stop before the second bottom echo, which would look like a deeper bottom
        lim = np.minimum(1.75 * d0 / (1 - sin2) ** .25, 9.0)
        W = S / bf.r ** 2
        W = np.where((bf.r > 0.35) & (bf.r < lim[:, None]), W, 0)
        i, j = np.nonzero(W > 0)
        s = S[i, j]
        keep = s > 2.5e-10
        i, j, s = i[keep], j[keep], s[keep]
        du, dv = Nu[i, j] / s, Nv[i, j] / s
        q = W[i, j] / W.max(1)[i]
        ok = np.hypot(du, dv) < MAX_OFFSET
        i, j, s, q, du, dv = i[ok], j[ok], s[ok], q[ok], du[ok], dv[ok]
        d = _unit(bf.dirs[i, 0] + du, bf.dirs[i, 1] + dv)
        # echoes spread over an arc: move their average point off the range sphere (beamform.py)
        u, v, cos = bf.dirs[i, 0], bf.dirs[i, 1], -bf.dirs[i, 2]
        direct = ((1 - v ** 2) * du ** 2 + (1 - u ** 2) * dv ** 2 + 2 * u * v * du * dv) / (2 * cos ** 3)
        lift = np.clip(Nl[i, j] / S[i, j] / bf.spread_bias - direct, 0, .05)
        xyz = self.ref[p] + (d + lift[:, None] * [0, 0, 1]) * bf.r[j][:, None]
        cloud = dict(xyz=xyz, s=s / bf.pattern(d), q=q, d=d, r=bf.r[j])
        return self._corrected(p, cloud, "d")

    def _corrected(self, p, c, key):
        """Apply this pod's calibration: turn its echoes about the pod, then shift them."""
        if p in self.corr:
            R, shift = self.corr[p]
            c["xyz"] = (c["xyz"] - self.ref[p]) @ R.T + self.ref[p] + shift
            c[key] = c[key] @ R.T
        return c

    def _surface(self, clouds):
        n = int(round(2 * self.half / self.cell))
        axis = (np.arange(n) + .5) * self.cell - self.half
        if self.cfg.n_side == 1:                      # no angles: one depth per pod
            X, Y = np.meshgrid(axis, axis, indexing="ij")
            pos = np.array([self.ref[p] for p in sorted(clouds)])
            dep = np.array([self.ref[p][2] - self.depth[p] for p in sorted(clouds)])
            w = 1 / (np.hypot(X[..., None] - pos[:, 0], Y[..., None] - pos[:, 1]) ** 2 + .05)
            return (w * dep).sum(-1) / w.sum(-1), w.max(-1) > 1, axis
        k, z, w = self._votes(clouds)
        mass = np.bincount(k, w, n * n)
        count = np.bincount(k, minlength=n * n)
        # start from a weighted median per cell, filled in by smoothing
        has = count > 5
        if has.sum() < 0.05 * n * n:
            raise ValueError("not enough bottom echoes to build a surface")
        order = np.lexsort((z, k))
        ks, zs, cw = k[order], z[order], np.cumsum(w[order])
        first = np.searchsorted(ks, np.arange(n * n))
        base = np.r_[0, cw][first]
        med = np.searchsorted(cw, base + .5 * mass)
        z0 = zs[np.clip(med, 0, len(zs) - 1)]
        a = gaussian_filter(np.where(has, mass, 0).reshape(n, n), 1.5)
        h = (gaussian_filter(np.where(has, mass * z0, 0).reshape(n, n), 1.5) / (a + 1e-12)).ravel()
        h[a.ravel() < 1e-6] = np.median(z0[has])
        # robust smooth fit: points far from the surface lose their vote
        LtL = self._bending(n)
        w = w / np.median(mass[has])
        for scale in (.5, .3, .2, .15, .12, .12):
            e = z - h[k]
            ww = w / (1 + (e / scale) ** 2) ** 2
            m = np.bincount(k, ww, n * n)
            rhs = np.bincount(k, ww * z, n * n)
            h = spsolve((sparse.diags(m) + SMOOTH * LtL + 1e-6 * sparse.identity(n * n)).tocsc(),
                        rhs + 1e-6 * h)
        seen = uniform_filter(count.reshape(n, n).astype(float), 5) > 6
        return h.reshape(n, n), seen, axis

    def _votes(self, clouds):
        """Cell index, height and weight of every echo that may be bottom."""
        out = []
        n = int(round(2 * self.half / self.cell))
        for c in clouds.values():
            P = c["xyz"]
            ok = (c["q"] > .04) & (np.abs(P[:, 0]) < self.half - 1e-6) & (np.abs(P[:, 1]) < self.half - 1e-6)
            P = P[ok]
            ix, iy = ((P[:, :2] + self.half) / self.cell).astype(int).T
            out.append((ix * n + iy, P[:, 2], c["q"][ok] ** .5 / c["r"][ok] ** 2))
        return [np.concatenate(a) for a in zip(*out)]

    @staticmethod
    def _bending(n):
        """Quadratic form that penalises curvature of an n x n surface."""
        D = sparse.diags([1., -2., 1.], [-1, 0, 1], shape=(n, n)).tolil()
        D[0, :] = 0; D[-1, :] = 0
        I = sparse.identity(n)
        L = sparse.vstack([sparse.kron(D, I), sparse.kron(I, D)]).tocsr()
        return (L.T @ L).tocsr()

    def _height(self, h, x, y):
        n = len(h)
        i = np.clip(((x + self.half) / self.cell).astype(int), 0, n - 1)
        j = np.clip(((y + self.half) / self.cell).astype(int), 0, n - 1)
        return h[i, j]

    def _structure(self, rec, clouds, vox=0.2):
        n, nz = int(round(2 * self.half / vox)), int(6 / vox)
        vox_xy = 2 * self.half / n
        if self.cfg.n_side == 1:
            rec.struct_xyz, rec.struct_strength = np.zeros((0, 3)), np.zeros(0)
            return
        vols = []
        for c in clouds.values():
            P = c["xyz"]
            ok = (np.abs(P[:, :2]).max(1) < self.half - 1e-6) & (P[:, 2] < -.2) & (P[:, 2] > -5.9)
            P, s = P[ok], c["s"][ok]
            m = P[:, 2] > self._height(rec.surface, P[:, 0], P[:, 1]) + .22
            ijk = np.c_[((P[m, :2] + self.half) / vox_xy).astype(int), (-P[m, 2] / vox).astype(int)]
            v = np.bincount(np.ravel_multi_index(ijk.T, (n, n, nz)), s[m], n * n * nz)
            vols.append(uniform_filter(v.reshape(n, n, nz), 3))
        vols = np.sort(np.array(vols), 0)
        # at least two pods must agree, one pod alone can be fooled by its side lobes
        agree = vols[-2] if len(vols) > 1 else vols[-1]
        db = 10 * np.log10(agree + 1e-12)
        self.struct_db = db
        i, j, k = np.nonzero(db > STRUCT_DB)
        rec.struct_xyz = np.c_[(i + .5) * vox_xy - self.half, (j + .5) * vox_xy - self.half, -(k + .5) * vox]
        rec.struct_strength = db[i, j, k]

    def _features(self, rec, clouds):
        fc = self.feat_cell
        k = int(round(2 * self.half / fc))
        rec.feat_axis = (np.arange(k) + .5) * fc - self.half
        if self.cfg.n_side == 1:
            return
        gx, gy = np.gradient(gaussian_filter(rec.surface, 1.5), self.cell)
        sb, inc, below, above, high = [], [], [], [], []
        for p, c in clouds.items():
            P = c["xyz"]
            ok = np.abs(P[:, :2]).max(1) < self.half - 1e-6
            P, s, d = P[ok], c["s"][ok], c["d"][ok]
            idx = np.ravel_multi_index(((P[:, :2] + self.half) / fc).astype(int).T, (k, k))
            e = P[:, 2] - self._height(rec.surface, P[:, 0], P[:, 1])
            nx, ny = -self._height(gx, P[:, 0], P[:, 1]), -self._height(gy, P[:, 0], P[:, 1])
            cosi = np.clip(-(d[:, 0] * nx + d[:, 1] * ny + d[:, 2]) / np.sqrt(1 + nx ** 2 + ny ** 2), .05, 1)
            B = lambda m, w=s: np.bincount(idx[m], w[m], k * k)
            tot = B(np.abs(e) < .25) + 1e-9
            ci = B(np.abs(e) < .25, s * cosi) / tot
            sb.append(10 * np.log10(tot / fc ** 2 / np.maximum(ci, .2) ** 2))
            inc.append(np.degrees(np.arccos(np.clip(ci, 0, 1))))
            below.append(B((e < -.08) & (e > -.5)) / tot)
            above.append(B((e > .1) & (e < .3)) / tot)
            high.append(10 * np.log10(B((e > .3) & (P[:, 2] < -.25)) + 1e-8))
        sb, inc, below, above, high = map(np.array, (sb, inc, below, above, high))
        order = np.argsort(-sb, 0)
        s_sorted = np.take_along_axis(sb, order, 0)
        w = np.where(sb > -60, 1., 1e-3) * np.exp(-((inc - 35) / 20) ** 2) + 1e-6
        mid = (w * sb).sum(0) / w.sum(0)              # strength away from the mirror-like return
        steep = np.argmin(inc, 0)
        take = lambda a: np.take_along_axis(a, steep[None], 0)[0]
        lap = np.abs(rec.surface - gaussian_filter(rec.surface, 3))
        rough = uniform_filter(lap, 3)
        fx, fy = np.meshgrid(rec.feat_axis, rec.feat_axis, indexing="ij")
        rough = self._height(rough, fx.ravel(), fy.ravel())
        slope = self._height(np.hypot(gx, gy), fx.ravel(), fy.ravel())
        # hardness from the second bottom echo of the nearest pod
        pos = rec.pod_positions[:, :2]
        dist = np.hypot(fx.ravel()[:, None] - pos[:, 0], fy.ravel()[:, None] - pos[:, 1])
        e2 = np.array([self._second_echo(p) for p in sorted(self.ref)])
        near = dist.argmin(1)
        mid2 = uniform_filter(mid.reshape(k, k), 3).ravel()
        hs = np.sort(high, 0)
        hi2 = hs[-2] if len(hs) > 1 else hs[-1]
        F = [mid, mid2, np.median(sb, 0), s_sorted[0], take(sb), take(inc),
             np.median(below, 0), np.median(above, 0), hs[-1], hi2,
             maximum_filter(hi2.reshape(k, k), 3).ravel(), rough, slope,
             e2[near], dist.min(1)]
        rec.features = np.stack(F, -1).reshape(k, k, -1).astype(np.float32)

    def _second_echo(self, p):
        bf, d0 = self.bf, self.depth[p]
        near = np.hypot(bf.dirs[:, 0], bf.dirs[:, 1]) < 0.3
        e = self.mean[p][0][near].sum(0)
        a = e[(bf.r > .85 * d0) & (bf.r < 1.3 * d0)].sum()
        b = e[(bf.r > 1.9 * d0) & (bf.r < 2.35 * d0)].sum()
        return 10 * np.log10((b + 1e-9) / (a + 1e-9))

    # ---------------------------------------------------------------- fish
    def _fish(self, rec):
        bg = {p: maximum_filter(uniform_filter1d(m[0], 3, axis=1), (1, int(BG_WINDOW))) for p, m in self.mean.items()}
        for f in range(self.n_frames):
            dets = []
            for p in sorted(self.ref):
                c = self.cand.get((f, p))
                if c is None or len(c["i"]) == 0:
                    dets.append(None); continue
                ratio = c["s"] / (bg[p][c["i"], c["j"]] + 2.5e-10)
                c = self._corrected(p, dict(c), "dir")
                x = c["xyz"]
                ok = ((ratio > FISH_RATIO) & (np.abs(x[:, :2]).max(1) < self.half) & (x[:, 2] < -.15)
                      & (x[:, 2] > self._height(rec.surface, x[:, 0], x[:, 1]) + .05))
                dets.append({k: v[ok] for k, v in c.items()} | {"ratio": ratio[ok]})
            rec.detections.append(self._fuse(dets))

    def _fuse(self, dets):
        """Combine per-pod detections: ranges are sharp, angles are vague."""
        items = []
        for a, d in enumerate(dets):
            if d is None: continue
            for m in range(len(d["r"])):
                u = d["dir"][m]
                s_r, s_t = .04, .05 * d["r"][m] / max(-u[2], .3) + .03
                info = np.eye(3) / s_t ** 2 + np.outer(u, u) * (1 / s_r ** 2 - 1 / s_t ** 2)
                items.append((a, d["xyz"][m], info, d["ts"][m], d["ratio"][m]))
        items.sort(key=lambda t: -t[4])
        used, out = [False] * len(items), []
        for a in range(len(items)):
            if used[a]: continue
            group, J = [a], items[a][2].copy()
            x = items[a][1]
            taken = {items[a][0]}
            while True:
                best, bd = None, 14.0                  # chi-square gate, 3 dof
                C = np.linalg.inv(J)
                for b in range(len(items)):
                    if used[b] or items[b][0] in taken: continue
                    e = items[b][1] - x
                    if e @ e > LINK ** 2: continue
                    m2 = e @ np.linalg.solve(C + np.linalg.inv(items[b][2]), e)
                    if m2 < bd: best, bd = b, m2
                if best is None: break
                J2 = J + items[best][2]
                x = np.linalg.solve(J2, J @ x + items[best][2] @ items[best][1])
                J = J2; group.append(best); taken.add(items[best][0])
            # beyond the first bottom echo a fish drowns in bottom reverberation, so most
            # fish are visible to ONE pod only; accept that if the contrast is high
            if len(group) < 2 and items[a][4] <= SOLO_RATIO:
                used[a] = True                         # drop it, but leave its neighbours alone
                continue
            for g in group: used[g] = True
            # neighbouring beams and range side lobes repeat the same fish: absorb them
            for b in range(len(items)):
                if not used[b] and np.sum((items[b][1] - x) ** 2) < MERGE ** 2: used[b] = True
            out.append(dict(xyz=x, ratio=items[a][4], cov=np.linalg.inv(J), n_pods=len(group),
                            ts=10 * np.log10(np.mean([items[g][3] for g in group]))))
        return out


FISH_RATIO = 12.0      # echo / static background, needed in every contributing pod
BG_WINDOW = 5           # range bins (1.2 cm each) searched for the loudest background
SOLO_RATIO = 40.0      # same, when only one pod sees it
CANDIDATE = 10 ** -5.99  # m^2, weakest echo that is worth checking
LINK = 0.8              # m, two pods may disagree this much about one fish
MERGE = 0.6             # m; two fish closer than this are reported as one
STRUCT_DB = -51.9
SMOOTH = 0.15


def _unit(u, v):
    rho = np.hypot(u, v)
    k = np.where(rho > .97, .97 / np.maximum(rho, 1e-9), 1.)
    u, v = u * k, v * k
    return np.stack([u, v, -np.sqrt(1 - u ** 2 - v ** 2)], 1)
