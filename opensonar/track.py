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


def track_fish(detections, dt, gate=16.0, max_miss=5, min_hits=6):
    live, done = [], []
    for f, dets in enumerate(detections):
        for t in live: t.predict(dt)
        cost = np.full((len(live), len(dets)), 1e3)
        for i, t in enumerate(live):
            for j, d in enumerate(dets):
                e = d["xyz"] - t.x[:3]
                S = t.P[:3, :3] + d["cov"] + np.eye(3) * .05 ** 2
                m = e @ np.linalg.solve(S, e)
                if m < gate and e @ e < 1.0: cost[i, j] = m
        a, b = linear_sum_assignment(cost) if len(live) and len(dets) else ([], [])
        match = {i: j for i, j in zip(a, b) if cost[i, j] < 1e3}
        for i, t in enumerate(live): t.update(f, dets[match[i]] if i in match else None)
        live += [_Track(f, d) for j, d in enumerate(dets) if j not in match.values()]
        done += [t for t in live if t.miss >= max_miss]
        live = [t for t in live if t.miss < max_miss]
    out = []
    for t in done + live:
        last = max(i for i, h in enumerate(t.hit) if h)
        hits = sum(t.hit)
        if hits < min_hits or hits < .5 * (last + 1): continue
        out.append(dict(frames=np.array(t.frames[:last + 1]), xyz=np.array(t.pos[:last + 1]),
                        hit=np.array(t.hit[:last + 1]),       # False = predicted, not heard
                        ts=float(10 * np.log10(np.mean(10 ** (np.array(t.ts) / 10))))))
    return out


def length_from_ts(ts, wavelength):
    """Rough body length (m) from echo strength, Love (1971) solved for length."""
    return 10 ** ((ts + 23.9 - .9 * np.log10(wavelength)) / 19.1)
