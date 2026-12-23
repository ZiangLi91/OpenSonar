"""Turns a World into raw element-level echoes (Ping objects).

Included: transmit/receive patterns, spherical spreading, speckle, angle-dependent
bottom return, penetration into mud, terrain shadowing, second bottom echo, fish
fading, noise, pods bobbing/tilting/drifting, and ERRORS in the reported pose and
sound speed. Left out: surface-wave multipath, bubbles, weeds, pod-to-pod echoes,
shadowing by branches, motion within one ping.
"""
import numpy as np
from numba import njit, prange
from scipy.fft import fft, ifft, next_fast_len
from scipy.spatial.transform import Rotation

from .config import SonarConfig, Ping, element_pattern
from .world import MUD, S45, SPEC_DB, SPEC_DEG, REFLECT, fish_target_strength

DEFAULT_PODS = np.array([[-3, -3], [3, -3], [3, 3], [-3, 3], [0, 0]], float)


def pod_layout(n):
    if n == 1:
        return np.zeros((1, 2))
    if n == 5:
        return DEFAULT_PODS.copy()
    a = np.arange(n) / n * 2 * np.pi + np.pi / 4
    return np.stack([np.cos(a), np.sin(a)], 1) * 3.2


@njit(parallel=True, fastmath=True, cache=True)
def _deposit(delay, amp, u, v, n_side, phase_step, nt, fs, fc):
    """Sum point echoes into (nt, n_el). delay in s, amp complex, u/v direction sines."""
    chunks = 8
    ne = n_side * n_side
    buf = np.zeros((chunks, nt + 1, ne), np.complex64)
    n = len(delay)
    mid = (n_side - 1) / 2
    for ch in prange(chunks):
        row = np.empty(n_side, np.complex64)
        for i in range(ch * n // chunks, (ch + 1) * n // chunks):
            s = delay[i] * fs
            k = int(s)
            if k < 0 or k >= nt:
                continue
            f = s - k
            a = amp[i] * np.exp(-2j * np.pi * ((fc * delay[i]) % 1.0))
            su = np.exp(1j * phase_step * u[i])
            sv = np.exp(1j * phase_step * v[i])
            w = np.exp(-1j * phase_step * mid * v[i])
            for q in range(n_side):
                row[q] = w
                w *= sv
            w = a * np.exp(-1j * phase_step * mid * u[i])
            e = 0
            for p in range(n_side):
                for q in range(n_side):
                    val = w * row[q]
                    buf[ch, k, e] += val * (1 - f)
                    buf[ch, k + 1, e] += val * f
                    e += 1
                w *= su
    out = np.zeros((nt, ne), np.complex64)
    for t in prange(nt):
        for ch in range(chunks):
            for e in range(ne):
                out[t, e] += buf[ch, t, e]
    return out


@njit(parallel=True, cache=True)
def _visible(px, py, pz, pts, z, half, cell):
    """Terrain line-of-sight from a pod to every point."""
    n = z.shape[0]
    out = np.ones(len(pts), np.bool_)
    for i in prange(len(pts)):
        dx, dy, dz = pts[i, 0] - px, pts[i, 1] - py, pts[i, 2] - pz
        steps = int(np.sqrt(dx * dx + dy * dy) / (2 * cell))
        for s in range(max(steps - 45, 1), steps - 1):   # obstacles are < 1 m tall
            f = s / steps
            ix = int((px + dx * f + half) / cell)
            iy = int((py + dy * f + half) / cell)
            if 0 <= ix < n and 0 <= iy < n and z[ix, iy] > pz + dz * f + 0.02:
                out[i] = False
                break
    return out


class Simulator:
    def __init__(self, world, cfg: SonarConfig, pods=None, seed=0, unfamiliar=0.0):
        """unfamiliar: spread (dB) by which this pond's mud, sand, gravel and rock each
        differ in echo strength from the standard table the classifier was trained on."""
        self.w, self.cfg = world, cfg
        self.rng = np.random.default_rng(seed + 10_000)
        self.pods = pod_layout(5) if pods is None else np.asarray(pods, float)
        self.c_true = cfg.c + self.rng.normal(0, 5.0)
        self.s45 = S45 + unfamiliar * np.random.default_rng(seed + 20_000).standard_normal(4)
        self._prepare_static()
        n = len(self.pods)
        self.bias = self.rng.normal(0, .02, (n, 3)) * [1, 1, .5]   # constant survey error
        self.phase = self.rng.uniform(0, 2 * np.pi, (n, 6))
        self.vis = {}

    def _gauss(self, n):
        return (self.rng.standard_normal(n) + 1j * self.rng.standard_normal(n)) / np.sqrt(2)

    def _prepare_static(self):
        w, rng = self.w, self.rng
        n = w.z.shape[0]
        ax = (np.arange(n) + .5) * w.cell - w.half
        X, Y = np.meshgrid(ax, ax, indexing="ij")
        x = (X + rng.uniform(-.5, .5, X.shape) * w.cell).ravel()
        y = (Y + rng.uniform(-.5, .5, Y.shape) * w.cell).ravel()
        gx, gy = np.gradient(w.z, w.cell)
        nrm = np.stack([-gx.ravel(), -gy.ravel(), np.ones(n * n)], 1)
        ln = np.linalg.norm(nrm, axis=1)
        self.pts = np.stack([x, y, w.height_at(x, y)], 1)
        self.normal = nrm / ln[:, None]
        self.mat = w.material.ravel()
        self.area = w.cell ** 2 * ln
        self.g = self._gauss(n * n)
        # mud: half of the energy comes from inside the sediment, decaying over ~8 cm
        self.sink = np.where((self.mat == MUD) & (rng.random(n * n) < .5),
                             rng.exponential(.08, n * n), 0.)
        self.g_br = self._gauss(len(w.branches))

    def pose(self, pod, t):
        """True position and rotation: slow drift, bobbing, tilting."""
        p = self.phase[pod]
        pos = np.array([
            self.pods[pod, 0] + .05 * np.sin(2 * np.pi * t / 9 + p[0]),
            self.pods[pod, 1] + .05 * np.sin(2 * np.pi * t / 11 + p[1]),
            .02 * np.sin(2 * np.pi * t / 1.7 + p[2])])
        rot = Rotation.from_euler("xyz", [
            3 * np.sin(2 * np.pi * t / 1.9 + p[3]),
            3 * np.sin(2 * np.pi * t / 2.3 + p[4]),
            10 * np.sin(2 * np.pi * t / 20 + p[5])], degrees=True)
        return pos, rot

    def ping(self, pod, frame):
        cfg, w, rng = self.cfg, self.w, self.rng
        # pods take turns inside one frame
        t = (frame + pod / len(self.pods)) / cfg.frame_rate
        pos, rot = self.pose(pod, t)
        if pod not in self.vis:
            self.vis[pod] = _visible(*pos, self.pts, w.z, w.half, w.cell)
        vis = self.vis[pod]

        P, A, extra = [], [], []
        # --- bottom
        pts, mat = self.pts[vis], self.mat[vis]
        d = pts - pos
        r = np.linalg.norm(d, axis=1)
        cosi = np.clip(-(d * self.normal[vis]).sum(1) / r, .02, 1)
        th = np.degrees(np.arccos(cosi))
        sb = (self.s45[mat] + 20 * np.log10(cosi / np.cos(np.pi / 4))
              + SPEC_DB[mat] * np.exp(-(th / SPEC_DEG[mat]) ** 2))
        # strength is per m^2 of actual bottom, the angle dependence is already inside sb
        amp = np.sqrt(10 ** (sb / 10) * self.area[vis]) * self.g[vis]
        P.append(pts); A.append(amp); extra.append(self.sink[vis])
        # --- branches
        P.append(w.branches[:, :3]); A.append(np.sqrt(w.branches[:, 3]) * self.g_br)
        extra.append(np.zeros(len(w.branches)))
        # --- fish: a few glints with random phase, so the echo fades ping to ping
        for f in w.fish:
            i = min(frame, len(f.path) - 1)
            j = min(i + 1, len(f.path) - 1)
            c0 = f.path[i] + (f.path[j] - f.path[i]) * pod / len(self.pods)
            s = np.linspace(-.3, .3, 6) * f.length
            # weaker when seen head-on or tail-on, up to 10 dB (ASSUMPTION)
            look = (c0 - pos) / np.linalg.norm(c0 - pos)
            ts = fish_target_strength(f.length, cfg.wavelength) - 10 * (look @ f.heading[i]) ** 2
            sig = 10 ** (ts / 10)
            P.append(c0 + s[:, None] * f.heading[i]); A.append(np.sqrt(sig / 6) * self._gauss(6))
            extra.append(np.zeros(6))
        P, A, extra = np.concatenate(P), np.concatenate(A), np.concatenate(extra)

        d = P - pos
        r = np.linalg.norm(d, axis=1)
        loc = rot.inv().apply(d / r[:, None])
        pat = element_pattern(-loc[:, 2]) ** 2
        sl = 10 ** (cfg.source_level / 20)
        delay = 2 * (r + extra) / self.c_true
        a = sl * pat * A / r ** 2

        # --- second bottom echo: pod -> bottom -> surface -> bottom -> pod
        nb = len(pts)
        z0 = float(w.height_at(pos[0], pos[1]))
        near = np.hypot(d[:nb, 0], d[:nb, 1]) < -1.2 * z0
        r1, one_way = r[:nb][near], np.sqrt(pat[:nb][near])
        # long leg: straight line to a bottom patch mirrored 2 * depth further down; it
        # bounces off the bottom a third of the way out
        long = d[:nb][near] + [0, 0, 2 * z0]
        r3 = np.linalg.norm(long, axis=1)
        loc3 = rot.inv().apply(long / r3[:, None])
        hit = np.clip(((pos[:2] + long[:, :2] / 3 + w.half) / w.cell).astype(int), 0, w.z.shape[0] - 1)
        refl = REFLECT[w.material[hit[:, 0], hit[:, 1]]]
        delay2 = (r1 + r3) / self.c_true
        a2 = refl * sl * one_way * element_pattern(-loc3[:, 2]) * A[:nb][near] / (r1 * r3)

        # the two legs can be travelled in either order, so half arrives from each direction
        u = np.concatenate([loc[:, 0], loc[:nb, 0][near], loc3[:, 0]])
        v = np.concatenate([loc[:, 1], loc[:nb, 1][near], loc3[:, 1]])
        delay2, a2 = np.tile(delay2, 2), np.tile(a2, 2)
        true_step = 2 * np.pi * cfg.fc / self.c_true * cfg.spacing
        x = _deposit(np.concatenate([delay, delay2]), np.concatenate([a, a2]).astype(np.complex128),
                     u, v, cfg.n_side, true_step, cfg.n_samples, cfg.fs, cfg.fc)

        ch = cfg.chirp()
        nf = next_fast_len(len(x) + len(ch))
        x = ifft(fft(x, nf, axis=0, workers=4) * fft(ch, nf)[:, None], axis=0, workers=4)[:len(x)]
        # noise_level is the level inside the chirp band; samples cover the wider fs band
        nl = 10 ** (cfg.noise_level / 20) * np.sqrt(cfg.fs / cfg.bandwidth)
        x = x + nl * self._gauss(x.shape)

        rep_pos = pos + self.bias[pod] + rng.normal(0, .01, 3)
        rep_rot = (Rotation.from_rotvec(np.radians(rng.normal(0, .5, 3))) * rot).as_matrix()
        return Ping(pod, frame, t, x.astype(np.complex64), rep_pos, rep_rot)

    def run(self, n_frames):
        for f in range(n_frames):
            for p in range(len(self.pods)):
                yield self.ping(p, f)
