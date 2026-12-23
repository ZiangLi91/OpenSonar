"""Links fish detections over time (constant-velocity Kalman filter)."""
import numpy as np
from scipy.optimize import linear_sum_assignment


class _Track:
    def __init__(self, f, det):
        self.x = np.r_[det["xyz"], 0, 0, 0]
        self.P = np.zeros((6, 6))
        self.P[:3, :3] = det["cov"] + np.eye(3) * .05 ** 2
        self.P[3:, 3:] = np.eye(3) * .4 ** 2
        self.frames, self.pos, self.ts, self.hit = [f], [self.x[:3].copy()], [det["ts"]], [True]
        self.miss = 0

    def predict(self, dt, q=.35):
        F = np.eye(6); F[:3, 3:] = np.eye(3) * dt
        G = np.r_[np.full(3, dt ** 2 / 2), np.full(3, dt)] * q
        self.x = F @ self.x
        Q = np.diag(G ** 2)
        for a in range(3):
            Q[a, a + 3] = Q[a + 3, a] = G[a] * G[a + 3]
        self.P = F @ self.P @ F.T + Q

    def update(self, f, det):
        if det is not None:
            S = self.P[:3, :3] + det["cov"] + np.eye(3) * .05 ** 2
            K = self.P[:, :3] @ np.linalg.inv(S)
            self.x = self.x + K @ (det["xyz"] - self.x[:3])
            self.P = self.P - K @ self.P[:3, :]
            self.ts.append(det["ts"]); self.miss = 0
        else:
            self.miss += 1
        self.frames.append(f); self.pos.append(self.x[:3].copy()); self.hit.append(det is not None)


class Tracker:
    """Feed it one frame of detections at a time; `live` holds the current tracks."""

    def __init__(self, dt, gate=16.0, max_miss=5, min_hits=6):
        self.dt, self.gate, self.max_miss, self.min_hits = dt, gate, max_miss, min_hits
        self.live, self.next_id = [], 1

    def step(self, f, dets):
        """Returns the tracks that ended with this frame."""
        live = self.live
        for t in live: t.predict(self.dt)
        cost = np.full((len(live), len(dets)), 1e3)
        for i, t in enumerate(live):
            for j, d in enumerate(dets):
                e = d["xyz"] - t.x[:3]
                S = t.P[:3, :3] + d["cov"] + np.eye(3) * .05 ** 2
                m = e @ np.linalg.solve(S, e)
                if m < self.gate and e @ e < 1.0: cost[i, j] = m
        a, b = linear_sum_assignment(cost) if len(live) and len(dets) else ([], [])
        match = {i: j for i, j in zip(a, b) if cost[i, j] < 1e3}
        for i, t in enumerate(live): t.update(f, dets[match[i]] if i in match else None)
        for j, d in enumerate(dets):
            if j not in match.values():
                live.append(_Track(f, d))
                live[-1].id = self.next_id
                self.next_id += 1
        ended = [t for t in live if t.miss >= self.max_miss]
        self.live = [t for t in live if t.miss < self.max_miss]
        return ended

    def confirmed(self, t):
        """Enough real echoes to call it a fish."""
        last = max(i for i, h in enumerate(t.hit) if h)
        hits = sum(t.hit)
        return hits >= self.min_hits and hits >= .5 * (last + 1)


def track_fish(detections, dt, gate=16.0, max_miss=5, min_hits=6):
    tr, done = Tracker(dt, gate, max_miss, min_hits), []
    for f, dets in enumerate(detections):
        done += tr.step(f, dets)
    out = []
    for t in done + tr.live:
        if not tr.confirmed(t): continue
        last = max(i for i, h in enumerate(t.hit) if h)
        out.append(dict(frames=np.array(t.frames[:last + 1]), xyz=np.array(t.pos[:last + 1]),
                        hit=np.array(t.hit[:last + 1]),       # False = predicted, not heard
                        ts=float(10 * np.log10(np.mean(10 ** (np.array(t.ts) / 10))))))
    return out


def length_from_ts(ts, wavelength):
    """Rough body length (m) from echo strength, Love (1971) solved for length."""
    return 10 ** ((ts + 23.9 - .9 * np.log10(wavelength)) / 19.1)
