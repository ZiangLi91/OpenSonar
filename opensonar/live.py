"""Live mapping: the picture is updated while echoes arrive, with bounded memory.

    live = LiveMapper(cfg, n_pods=5)
    for ping in source:
        view = live.add(ping)        # None, or a View once all pods have pinged
        if view: draw(view)

Differences from the batch path (reconstruct.py), which stays the reference:
- The background is a running average that ignores sudden loud echoes (fish) instead of
  a median over the whole recording, so memory does not grow with time.
- The bottom is improved a little in every frame instead of being solved from scratch.
- Pods calibrate themselves (calibrate.py) every few seconds.
- Ground that no pod sees any more keeps its last known shape.

Like reconstruct.py this never sees the simulator's World.
"""
from dataclasses import dataclass
import time
import numpy as np
from numba import njit
from scipy.ndimage import uniform_filter

from . import classify
from .calibrate import calibrate
from .config import Ping, usable
from .reconstruct import (CANDIDATE, FISH_RATIO, BG_WINDOW, MAX_OFFSET, SMOOTH, Reconstruction,
                          Reconstructor, _unit)
from .track import Tracker, length_from_ts

MEMORY = 60            # pings a background value is averaged over (12 s at 5 frames/s)
CLIP = 4.0             # an echo counts at most this many times the background
WARM_UP = 8            # pings of a pod before its background can judge fish
MOVE = 0.18            # m of drift after which a pod's background is moved along
WIDEN = 1.0            # see LiveMapper._window
FLOOR = 2.5e-10        # m^2, same floor as in reconstruct.py


@dataclass
class View:
    """What the screen shows after one frame."""
    frame: int
    t: float                    # s, time of the newest echo in it
    surface: np.ndarray         # None until enough echoes have arrived
    seen: np.ndarray            # which cells have been measured so far
    fish: list                  # dicts: id, xyz, heard, length_guess, trail
    material: np.ndarray        # None until classified
    structure: np.ndarray       # (m, 3)
    calibration: dict           # pod -> dict(tilt_deg, turn_deg, shift_m)
    pods: dict                  # pod -> corrected position
    silent: list                # pods without a usable ping this frame, or ever
    surface_age: float = 0.0    # s, oldest pod contribution still waiting to be drawn


@njit(fastmath=True, cache=True)
def _absorb(bg, S, Nu, Nv, Nl, a, clip, floor):
    nb, nr = S.shape
    for i in range(nb):
        for j in range(nr):
            s, old = S[i, j], bg[0, i, j]
            top = clip * old + floor
            g = a if s <= top else a * top / s
            bg[0, i, j] = old + g * s - a * old
            bg[1, i, j] += g * Nu[i, j] - a * bg[1, i, j]
            bg[2, i, j] += g * Nv[i, j] - a * bg[2, i, j]
            bg[3, i, j] += g * Nl[i, j] - a * bg[3, i, j]


@njit(fastmath=True, cache=True)
def _peaks(S, bg, neighbours, j0, j1, weakest, ratio, half_windows, floor, out, rat):
    """Local maxima that stand out from the background. Same rules as the batch path."""
    nb, nr = S.shape
    n = 0
    sm = lambda a, i, j: (a[i, j - 1] + a[i, j] + a[i, j + 1]) / 3
    for i in range(nb):
        half_window = half_windows[i]
        for j in range(max(j0, half_window + 1), min(j1, nr - half_window - 1)):
            s = sm(S, i, j)
            if s <= weakest or s <= ratio * sm(bg, i, j):
                continue
            loud = 0.
            for q in range(j - half_window, j + half_window + 1):
                loud = max(loud, sm(bg, i, q))
            if s <= ratio * (loud + floor):
                continue
            top = True
            for m in range(9):
                b = neighbours[i, m]
                if b < 0: continue
                for q in range(j - 3, j + 4):
                    if sm(S, b, q) > s:
                        top = False
                        break
                if not top: break
            if top and n < len(out):
                out[n, 0], out[n, 1], rat[n] = i, j, s / (loud + floor)
                n += 1
    return n


class LiveMapper(Reconstructor):
    def __init__(self, cfg, n_pods, half=6.0, model=None, self_calibrate=True,
                 position_sigma=0.05, trail=25):
        super().__init__(cfg, half=half, fast=True)
        if cfg.n_side == 1:
            raise ValueError("single-beam sonars go through singlebeam.py")
        self.n_pods, self.model, self.trail = n_pods, model, trail
        self.self_calibrate, self.position_sigma = self_calibrate, position_sigma
        self.mean, self.count, self.depth, self.clouds, self.fresh = {}, {}, {}, {}, {}
        self.moved = {}                      # pod -> pings for which it still counts as drifting
        self.tracker = Tracker(1 / cfg.frame_rate)
        self.pending, self.frame, self.t = {}, None, 0.0
        self.drawn = None                    # last frame that was finished
        self.anchor = None                   # height of each cell when it was last looked at
        n = int(round(2 * half / self.cell))
        self.axis = (np.arange(n) + .5) * self.cell - half
        self.h, self.known = None, np.zeros((n, n), bool)
        self.LtL = self._bending(n)
        self.material, self.confidence, self.structure = None, None, np.zeros((0, 3))
        self.frames_done, self.turn, self.job = 0, 0, 0
        self.neighbours = self._neighbours()
        self.cost = {}                       # seconds spent, by kind of work
        self._compile()

    def _compile(self):
        """Run every numba kernel once now, so that compiling does not hold up the picture."""
        cfg = self.cfg
        quiet = Ping(0, 0, 0., np.zeros((cfg.n_samples, cfg.n_side ** 2), np.complex64), np.zeros(3), np.eye(3))
        out = self.bf(quiet, np.zeros(3), 5.)
        bg = np.zeros((4, *out[0].shape), np.float32)
        _absorb(bg, *out, 1., 1e12, 1e-9)
        _peaks(out[0], bg[0], self.neighbours, 6, 60, CANDIDATE, FISH_RATIO,
               np.full(len(out[0]), 2), FLOOR, np.zeros((4, 2), np.int64), np.zeros(4))

    def _neighbours(self):
        g = -np.ones(np.array(self.bf.grid_shape) + 2, int)
        g[1:-1, 1:-1][self.bf.mask] = np.arange(self.bf.mask.sum())
        u, v = np.nonzero(g >= 0)
        return np.stack([g[u + a, v + b] for a in (-1, 0, 1) for b in (-1, 0, 1)], 1)

    # ------------------------------------------------------------ one ping
    def add(self, ping):
        """Take one ping. Returns a View when the frame is complete, else None."""
        view = None
        if self.drawn is not None and ping.frame <= self.drawn:
            return None                                  # late or repeated, its frame was drawn
        if self.frame is not None and ping.frame != self.frame:
            if ping.frame < self.frame:
                return None
            if self.pending:
                view = self._close()                     # some pod stayed silent
        self.frame = ping.frame
        if ping.pod in self.pending or not usable(ping):
            return view
        self.t = max(self.t, ping.t)
        self._hear(ping)
        if len(self.pending) == self.n_pods:
            view = self._close()
        return view

    def _timed(self, name, f, *a):
        t = time.perf_counter()
        r = f(*a)
        self.cost[name] = self.cost.get(name, 0.) + time.perf_counter() - t
        return r

    def _hear(self, ping):
        p = ping.pod
        if p not in self.ref:
            self.ref[p] = ping.position.copy()
            self.mean[p] = np.zeros((4, len(self.bf.dirs), len(self.bf.r)), np.float32)
            self.count[p] = 0
        elif np.linalg.norm(ping.position - self.ref[p]) > MOVE:
            self._timed("move", self._move, p, ping.position)
        out = self._timed("beams", self.bf, ping, self.ref[p], self._reach(p))
        self.pending[p] = (self._timed("fish", self._stand_out, ping, *out[:3])
                           if self.count[p] >= WARM_UP else None)
        self.count[p] += 1
        n = self.count[p]
        # at first there is no background to compare with, so take everything
        clip = CLIP if n > 4 else 1e12
        self._timed("background", _absorb, self.mean[p], *out, 1 / min(n, MEMORY), clip, 1e-9)
        self.fresh[p] = ping.t

    def _reach(self, p):
        """Listen only as far as the second bottom echo under this pod."""
        return min(max(2.6 * self.depth[p], 5.), 10.) if self.count[p] > 20 else None

    def _stand_out(self, ping, S, Nu, Nv):
        bf, p = self.bf, ping.pod
        j0, j1 = np.searchsorted(bf.r, [.3, 8.5])
        idx, ratio = np.zeros((400, 2), np.int64), np.zeros(400)
        n = _peaks(S, self.mean[p][0], self.neighbours, max(j0, 6), min(j1, S.shape[1] - 6),
                   CANDIDATE, FISH_RATIO, self._window(ping), FLOOR, idx, ratio)
        i, j, ratio = idx[:n, 0], idx[:n, 1], ratio[:n]
        s = (S[i, j - 1] + S[i, j] + S[i, j + 1]) / 3
        du, dv = Nu[i, j] / S[i, j], Nv[i, j] / S[i, j]
        lu, lv = bf.sideways(ping.position - self.ref[p])
        ok = np.hypot(du - lu[i, j], dv - lv[i, j]) < MAX_OFFSET
        i, j, s, du, dv, ratio = i[ok], j[ok], s[ok], du[ok], dv[ok], ratio[ok]
        d = _unit(bf.dirs[i, 0] + du, bf.dirs[i, 1] + dv)
        return dict(s=s, ts=s * bf.peak_to_total / bf.pattern(d), dir=d, r=bf.r[j], ratio=ratio,
                    xyz=self.ref[p] + d * bf.r[j][:, None])

    def _window(self, ping):
        """Range bins either side in which to look for the loudest background, per beam.

        A side lobe hears the bottom from another direction than the beam points to, so when
        the pod drifts that echo slides along the beam. Without a wider window it looks
        like a fish.
        """
        p, half = ping.pod, np.full(len(self.bf.dirs), int(BG_WINDOW) // 2)
        drifting = self.moved.get(p, 0) > 0 or np.linalg.norm(ping.position - self.ref[p]) > .8 * MOVE
        if drifting:
            slant = np.hypot(self.bf.dirs[:, 0], self.bf.dirs[:, 1])
            half = half + np.ceil(WIDEN * slant * MOVE / self.bf.dr).astype(int)
        self.moved[p] = max(self.moved.get(p, 0) - 1, 0)
        return half

    def _move(self, p, position):
        """The pod drifted: re-express its background as heard from the new place.

        Every (beam, range) cell of the new grid looks up where that point was in the old.
        """
        bf, old = self.bf, self.mean[p]
        delta = position - self.ref[p]
        P = bf.dirs[:, None, :] * bf.r[None, :, None] + delta        # as seen from the old place
        r = np.linalg.norm(P, axis=2)
        step = bf.axis[1] - bf.axis[0]
        iu = np.clip(np.rint((P[..., 0] / r - bf.axis[0]) / step).astype(int), 0, len(bf.axis) - 1)
        iv = np.clip(np.rint((P[..., 1] / r - bf.axis[0]) / step).astype(int), 0, len(bf.axis) - 1)
        lookup = -np.ones(bf.grid_shape, int)
        lookup[bf.mask] = np.arange(bf.mask.sum())
        beam = lookup[iu, iv]
        beam = np.where(beam < 0, np.arange(len(bf.dirs))[:, None], beam)
        j = np.clip(np.rint(r / bf.dr).astype(int), 0, len(bf.r) - 1)
        new = old[:, beam, j].copy()
        # offsets are relative to the beam axis, and the nearest old beam points elsewhere
        true_u = bf.dirs[beam, 0] + np.divide(new[1], new[0], out=np.zeros_like(new[1]), where=new[0] > 0)
        true_v = bf.dirs[beam, 1] + np.divide(new[2], new[0], out=np.zeros_like(new[2]), where=new[0] > 0)
        rj = bf.r[j]
        nu = (true_u * rj - delta[0]) / np.maximum(bf.r, .3)
        nv = (true_v * rj - delta[1]) / np.maximum(bf.r, .3)
        new[1] = new[0] * (nu - bf.dirs[:, :1])
        new[2] = new[0] * (nv - bf.dirs[:, 1:2])
        self.mean[p] = new.astype(np.float32)
        self.ref[p] = position.copy()
        self.moved[p] = MEMORY
        self.count[p] = min(self.count[p], WARM_UP + 4)              # trust new echoes more for a while

    # ------------------------------------------------------------ one frame
    def _close(self):
        heard, self.pending = self.pending, {}
        self.frames_done += 1
        lost = 0 if self.drawn is None else self.frame - self.drawn - 1
        for _ in range(min(lost, self.tracker.max_miss)):
            self.tracker.step(self.frames_done, [])          # fish swim on during lost frames
        self.drawn = self.frame
        # only pods with news: a silent one would otherwise keep the others waiting for ever
        ready = [p for p in sorted(self.mean) if self.count[p] >= 3
                 and (p not in self.clouds or self.fresh[p] > self.clouds[p]["t"])]
        if ready:
            # refresh the echo clouds of the pods that have waited longest
            ready.sort(key=lambda p: self.clouds[p]["t"] if p in self.clouds else -1)
            for p in ready[:max(2, -(-len(ready) // 2))]:
                self._timed("cloud", self._refresh, p)
            self._timed("surface", self._improve)
            self._timed("extras", self._extras)
        fish = self._timed("tracks", self._track, heard)
        waiting = [self.t - c["t"] for p, c in self.clouds.items() if p in heard]
        return View(self.frame, self.t, self.h, self.known, fish, self.material, self.structure,
                    {p: _describe(c) for p, c in self.corr.items()},
                    {p: self.ref[p] + (self.corr[p][1] if p in self.corr else 0) for p in self.ref},
                    [p for p in range(self.n_pods) if p not in heard], max(waiting, default=0.))

    def _refresh(self, p):
        self.depth[p] = self._nadir_depth(self.mean[p][0])
        self.clouds[p] = self._cloud(p, self.depth[p]) | {"t": self.fresh[p]}

    def _improve(self):
        n = len(self.axis)
        if self.h is None or self.frames_done in FULL_SOLVE:
            try:
                h, seen, _ = self._surface(self.clouds)
            except ValueError:
                return
            self.h = h if self.h is None else np.where(seen | ~self.known, h, self.h)
            self.known |= seen
            self.anchor = self.h.ravel().copy()
            return
        k, z, w = self._votes(self.clouds)
        count = np.bincount(k, minlength=n * n)
        mass = np.bincount(k, w, n * n)
        if not (count > 5).any():
            return
        w = w / np.median(mass[count > 5])
        h = self.h.ravel()
        # cells nobody looks at any more hold on to the height they had when last looked at
        looked = (uniform_filter(count.reshape(n, n).astype(float), 5) > 6).ravel()
        known = self.known.ravel()
        hold = np.where(known, np.where(looked, HOLD, HOLD_UNSEEN), 1e-6)
        keep = np.where(known & ~looked, self.anchor, h)
        for scale in (.2, .12):
            ww = w / (1 + ((z - h[k]) / scale) ** 2) ** 2
            m = np.bincount(k, ww, n * n) + hold
            rhs = np.bincount(k, ww * z, n * n) + hold * keep
            h = _solve(self.LtL, m, rhs, h)
        self.h = h.reshape(n, n)
        self.anchor = np.where(looked | ~known, h, self.anchor)
        self.known = (known | looked).reshape(n, n)

    def _extras(self):
        """Slower jobs, one per frame at most so that no single frame gets long."""
        if self.h is None:
            return
        self.job = (self.job + 1) % EXTRAS_EVERY
        if self.job == 1 and self.self_calibrate and len(self.clouds) > 1 and self.frames_done > 10:
            self._timed("calibrate", self._calibrate)
        elif self.job in (3, 3 + EXTRAS_EVERY // 2) and self.frames_done > SETTLED:
            self._timed("structure", self._structures)
        elif self.job == 6 and self.model is not None:
            self._timed("bottom type", self._classify)

    def _calibrate(self):
        corr, self.corr = self.corr, {}
        raw = {p: self._cloud(p, self.depth[p]) for p in self.clouds}
        found = calibrate(raw, self.ref, self.half, corr or None, self.position_sigma,
                          rounds=15 if not corr else 4)
        self.corr = found

    def _rec(self):
        return Reconstruction(self.half, self.axis, self.h, self.known, None, None, None, None, [],
                              np.array([self.ref[p] for p in sorted(self.clouds)]))

    def _structures(self):
        rec = self._rec()
        self._structure(rec, self.clouds)
        self.structure = rec.struct_xyz

    def _classify(self):
        rec = self._rec()
        ref, self.ref = self.ref, {p: self.ref[p] for p in self.clouds}
        try:
            self._features(rec, self.clouds)
        finally:
            self.ref = ref
        classify.apply(rec, self.model)
        self.material, self.confidence = rec.material, rec.confidence

    def _track(self, heard):
        dets = []
        for p in sorted(heard):
            c = heard[p]
            if c is None or len(c["r"]) == 0 or self.h is None:
                dets.append(None)
                continue
            c = self._corrected(p, dict(c), "dir")
            x = c["xyz"]
            ok = ((np.abs(x[:, :2]).max(1) < self.half) & (x[:, 2] < -.15)
                  & (x[:, 2] > self._height(self.h, x[:, 0], x[:, 1]) + .05))
            dets.append({k: v[ok] for k, v in c.items()})
        self.tracker.step(self.frames_done, self._fuse(dets))
        fish = []
        for t in self.tracker.live:
            t.pos, t.frames = t.pos[-self.trail:], t.frames[-self.trail:]     # bounded memory
            t.hit, t.ts = t.hit[-60:], t.ts[-60:]
            if self.tracker.confirmed(t):
                ts = 10 * np.log10(np.mean(10 ** (np.array(t.ts) / 10)))
                fish.append(dict(id=t.id, xyz=t.pos[-1], heard=t.hit[-1], trail=np.array(t.pos),
                                 length_guess=float(length_from_ts(ts, self.cfg.wavelength))))
        return fish


HOLD = 0.03                  # weight of the old height against new echoes
HOLD_UNSEEN = 3.0            # the same for ground that no pod sees at the moment
FULL_SOLVE = (3, 10, 25)     # frames that solve the bottom from scratch, early on only
SETTLED = 18                 # frames before the bottom is good enough to say what sticks out of it
EXTRAS_EVERY = 12            # frames between two runs of the same slow job


def _solve(L, m, rhs, x, steps=60):
    """Conjugate gradients for (diag(m) + SMOOTH L) x = rhs, starting from the last answer."""
    inv = 1 / (m + SMOOTH * L.diagonal())
    r = rhs - m * x - SMOOTH * (L @ x)
    z = inv * r
    p, rz = z.copy(), r @ z
    stop = 1e-10 * (rhs @ (inv * rhs)) + 1e-30
    for _ in range(steps):
        if rz < stop:
            break
        q = m * p + SMOOTH * (L @ p)
        a = rz / (p @ q)
        x = x + a * p
        r = r - a * q
        z = inv * r
        rz, old = r @ z, rz
        p = z + rz / old * p
    return x


def _describe(c):
    R, shift = c
    return dict(tilt_deg=float(np.degrees(np.arccos(np.clip(R[2, 2], -1, 1)))),
                turn_deg=float(np.degrees(np.arctan2(R[1, 0], R[0, 0]))),
                shift_m=[round(float(v), 3) for v in shift])


def scene(view, mapper, name="live"):
    """A View in the opensonar-scene/1 format that viewers already understand (no "truth")."""
    r = lambda a, d=3: np.round(np.asarray(a, float), d).tolist()
    k, fc = len(mapper.axis), mapper.feat_cell
    m = int(round(2 * mapper.half / fc))
    feat_axis = (np.arange(m) + .5) * fc - mapper.half
    mat = view.material if view.material is not None else np.ones((m, m), int)
    cell = np.minimum(((view.structure[:, :2] + mapper.half) / fc).astype(int), m - 1)
    kind = mat[cell[:, 0], cell[:, 1]] if len(cell) else []
    surface = view.surface if view.surface is not None else np.full((k, k), -3.)
    return dict(
        format="opensonar-scene/1", seed=name, frame_rate=mapper.cfg.frame_rate, n_frames=1,
        half=mapper.half, classes=["mud", "sand", "gravel", "rock", "branches"],
        axis=r(mapper.axis), class_axis=r(feat_axis),
        sonar=dict(pods=[r(view.pods[p]) for p in sorted(view.pods)], bottom=r(surface),
                   bottom_seen=view.seen.astype(int).tolist(), material=mat.tolist(),
                   confidence=r(mapper.confidence if mapper.confidence is not None else np.zeros((m, m)), 2),
                   structure=[[*r(p, 2), int(c)] for p, c in zip(view.structure, kind)],
                   fish=[dict(start=0, id=f["id"], xyz=[r(f["xyz"])], heard=bool(f["heard"]),
                              length_guess=round(f["length_guess"], 2)) for f in view.fish]))
