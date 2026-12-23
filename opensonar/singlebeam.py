"""Entry for single-beam sonars such as the Blue Robotics Ping2.

Such a sonar gives ONE echo-strength curve per ping, straight down, about 25 degrees wide.
That is enough for depth and for "rather hard / rather soft", and by moving it around, for a
map. It can not tell directions, so there is no 3-D structure and no fish position.

    reader = PingReader()
    for profile in reader.feed(serial_port.read(4096)):
        reading = analyse(profile)
        bottom.add(x, y, reading)

Protocol: https://github.com/bluerobotics/ping-protocol (message 1300, "profile").
"""
from dataclasses import dataclass
import struct
import numpy as np
from scipy.ndimage import gaussian_filter1d

PROFILE, CONTINUOUS_START, GENERAL_REQUEST = 1300, 1400, 6
BEAM_DEG = 25.0
SHORT = .15                 # m of echo; a bottom under a 25 degree beam lasts longer in most cases
EDGE = .95                  # of the peak; close to it because the strength scaling is undocumented


@dataclass
class Profile:
    strength: np.ndarray        # 0..255, nearest first
    start: float                # m from the sonar
    length: float               # m covered by `strength`
    gain: int = 0               # device gain setting; strengths compare only at equal gain
    distance: float = 0.0       # m, the device's own depth
    confidence: int = 0         # %, the device's own
    number: int = 0             # ping counter of the device
    pulse: float = 0.0          # s

    @property
    def r(self):
        n = len(self.strength)
        return self.start + (np.arange(n) + .5) * self.length / max(n, 1)


# ---------------------------------------------------------------- wire format
def encode(message_id, payload=b"", source=0, target=0):
    head = b"BR" + struct.pack("<HHBB", len(payload), message_id, source, target)
    body = head + payload
    return body + struct.pack("<H", sum(body) & 0xFFFF)


def start_streaming():
    """Bytes to send so that the device keeps sending profiles."""
    return encode(CONTINUOUS_START, struct.pack("<H", PROFILE))


def encode_profile(p: Profile):
    data = np.asarray(p.strength, np.uint8).tobytes()
    return encode(PROFILE, struct.pack(
        "<IHHIIIIH", int(p.distance * 1000), p.confidence, int(p.pulse * 1e6), p.number,
        int(round(p.start * 1000)), int(round(p.length * 1000)), p.gain, len(data)) + data)


class PingReader:
    """Turns a raw byte stream (serial port or a recorded file) into profiles."""

    def __init__(self):
        self.buf = bytearray()
        self.bad = 0                      # damaged packets skipped

    def feed(self, data):
        self.buf += data
        out = []
        while True:
            i = self.buf.find(b"BR")
            if i < 0:
                del self.buf[:max(len(self.buf) - 1, 0)]     # an "R" may still follow
                return out
            del self.buf[:i]
            if len(self.buf) < 8:
                return out
            size, message = struct.unpack_from("<HH", self.buf, 2)
            if size > 4096:                                  # not a real header
                self.bad += 1
                del self.buf[:2]
                continue
            if len(self.buf) < size + 10:
                later = self._good_packet_behind()
                if later is None:
                    return out
                self.bad += 1                                # the length itself was damaged
                del self.buf[:later]
                continue
            packet = bytes(self.buf[:size + 10])
            if sum(packet[:-2]) & 0xFFFF != struct.unpack_from("<H", packet, size + 8)[0]:
                self.bad += 1
                del self.buf[:2]
                continue
            del self.buf[:size + 10]
            if message == PROFILE:
                p = _decode(packet[8:-2])
                if p is not None: out.append(p)
                else: self.bad += 1

    def _good_packet_behind(self):
        """Start of a complete, undamaged packet after the one we are waiting for, or None."""
        i = self.buf.find(b"BR", 2)
        while 0 <= i <= len(self.buf) - 10:
            size, = struct.unpack_from("<H", self.buf, i + 2)
            end = i + 8 + size
            if (size <= 4096 and end + 2 <= len(self.buf)
                    and sum(self.buf[i:end]) & 0xFFFF == struct.unpack_from("<H", self.buf, end)[0]):
                return i
            i = self.buf.find(b"BR", i + 2)
        return None


def _decode(b):
    if len(b) < 26:
        return None
    dist, conf, pulse, number, start, length, gain, n = struct.unpack_from("<IHHIIIIH", b)
    data = np.frombuffer(b, np.uint8, offset=26)
    if n != len(data) or n < 20 or length == 0:
        return None
    return Profile(data.astype(float), start / 1000, length / 1000, gain, dist / 1000, conf, number, pulse / 1e6)


# ---------------------------------------------------------------- reading one curve
@dataclass
class Reading:
    depth: float                # m below the sonar, NaN when no bottom was found
    quality: float              # 0..1
    features: np.ndarray        # what the hardness judgement is based on
    gain: int = 0


def analyse(p: Profile, blind=0.35):
    """Depth and echo-shape numbers from one curve."""
    s = gaussian_filter1d(p.strength, 1.0)
    r, dr = p.r, p.length / len(p.strength)
    s = np.where(r < blind, 0, s)
    floor = np.percentile(s[r >= blind], 20) if (r >= blind).any() else 0
    e = np.clip(s - floor, 0, None)
    none = Reading(float("nan"), 0., np.full(4, np.nan), p.gain)
    if e.max() < 8:
        return none
    # the bottom is the first echo that is both strong and lasting; a fish is short
    strong = e > .5 * e.max()
    runs = np.flatnonzero(np.diff(np.r_[0, strong.astype(int), 0]))
    starts, ends = runs[::2], runs[1::2]
    span = max(int(round(.4 / dr)), 1)
    weight = np.array([e[a:a + span].sum() for a in starts])
    good = [(a, b) for a, b, w in zip(starts, ends, weight) if w > .5 * weight.max()]
    a, b = good[0]
    # a short echo followed by another good one is a fish, unless the other one sits at twice
    # the depth: then it is the same bottom heard again via the surface
    while len(good) > 1 and (b - a) * dr < SHORT and not 1.85 < r[good[1][0]] / r[a] < 2.2:
        good.pop(0)
        a, b = good[0]
    top = a + int(np.argmax(e[a:b]))
    # just before the peak. Half height would sit far down a log-scaled curve, too shallow
    k = top
    while k > 0 and e[k - 1] > EDGE * e[top]:
        k -= 1
    if k > 0 and e[k] > e[k - 1]:
        edge = r[k] - dr * (e[k] - EDGE * e[top]) / (e[k] - e[k - 1])
    else:
        edge = r[k]
    depth = float(edge)

    def total(lo, hi):
        m = (r >= lo * depth) & (r < hi * depth)
        return e[m].sum() * dr if m.any() and r[-1] >= hi * depth * .98 else np.nan
    first, tail, second = total(.95, 1.12), total(1.12, 1.6), total(1.9, 2.4)
    f = np.array([e[top], tail / max(first, 1e-9), second / max(first, 1e-9), np.log(depth)])
    return Reading(depth, float(min(e[top] / 60, 1)), f, p.gain)


class Hardness:
    """Rather hard or rather soft. Must be taught on spots whose bottom is known.

    The device does not document how it scales echo strength, so there are no built-in
    thresholds: until `fit` has been called every answer is "unsure".
    """
    LABELS = ("soft", "hard", "unsure")

    def __init__(self, sure=.7):
        self.w, self.sure = None, sure

    def fit(self, readings, is_hard, steps=400):
        X = np.array([q.features for q in readings])
        y = np.asarray(is_hard, float)
        # with a short range setting the second echo is never recorded: leave that number out
        self.use = np.isfinite(X).any(0)
        X = X[:, self.use]
        self.fill = np.nanmedian(X, 0)
        X = np.where(np.isfinite(X), X, self.fill)
        self.mean, self.std = X.mean(0), X.std(0) + 1e-9
        Z = np.c_[(X - self.mean) / self.std, np.ones(len(X))]
        w = np.zeros(Z.shape[1])
        for _ in range(steps):                               # logistic regression
            p = 1 / (1 + np.exp(-Z @ w))
            H = (Z * (p * (1 - p))[:, None]).T @ Z + np.eye(len(w)) * .1
            step = np.linalg.solve(H, Z.T @ (y - p) - .1 * w)
            w += step
            if np.abs(step).max() < 1e-6: break
        self.w = w
        return self

    def probability(self, reading):
        if self.w is None or not np.isfinite(reading.depth):
            return .5
        x = reading.features[self.use]
        x = np.where(np.isfinite(x), x, self.fill)
        return float(1 / (1 + np.exp(-np.r_[(x - self.mean) / self.std, 1] @ self.w)))

    def label(self, p):
        return "hard" if p >= self.sure else "soft" if p <= 1 - self.sure else "unsure"


# ---------------------------------------------------------------- a map from many spots
class BottomMap:
    """Depth map from readings taken at known places (rope marks, phone GPS, a boat)."""

    def __init__(self, half=6.0, cell=0.15, class_cell=0.4, hardness=None):
        self.half, self.hardness = half, hardness or Hardness()
        self.n, self.k = int(round(2 * half / cell)), int(round(2 * half / class_cell))
        self.cell, self.class_cell = 2 * half / self.n, 2 * half / self.k
        self.axis = (np.arange(self.n) + .5) * self.cell - half
        self.class_axis = (np.arange(self.k) + .5) * self.class_cell - half
        self.spots = []                                      # x, y, depth, quality, p(hard)

    def add(self, x, y, reading):
        if not np.isfinite(reading.depth) or max(abs(x), abs(y)) >= self.half:
            return False
        self.spots.append((x, y, reading.depth, reading.quality, self.hardness.probability(reading)))
        return True

    def surface(self, bend=0.3):
        """(height, measured) grids. Cells outside every footprint are filled in smoothly
        but marked as not measured."""
        from scipy import sparse
        from scipy.sparse.linalg import spsolve
        from .reconstruct import Reconstructor
        if not self.spots:
            raise ValueError("no usable readings yet")
        S = np.array(self.spots)
        ij = ((S[:, :2] + self.half) / self.cell).astype(int)
        k = ij[:, 0] * self.n + ij[:, 1]
        size = self.n ** 2
        w = .1 + S[:, 3]
        z = -S[:, 2]
        A0 = bend * Reconstructor._bending(self.n) + 1e-5 * sparse.identity(size)
        h = np.full(size, np.median(z))
        for scale in (1., .4, .25):                          # single wrong depths lose their vote
            v = w / (1 + ((z - h[k]) / scale) ** 2) ** 2
            A = A0 + sparse.diags(np.bincount(k, v, size))
            h = spsolve(A.tocsc(), np.bincount(k, v * z, size) + 1e-5 * np.median(z))
        X, Y = np.meshgrid(self.axis, self.axis, indexing="ij")
        reach = np.tan(np.radians(BEAM_DEG / 2))
        seen = np.zeros((self.n, self.n), bool)
        for x, y, d, _, _ in self.spots:
            seen |= (X - x) ** 2 + (Y - y) ** 2 < (d * reach) ** 2
        return h.reshape(self.n, self.n), seen

    def hard_soft(self):
        """p(hard) per class cell, NaN where nothing was measured."""
        X, Y = np.meshgrid(self.class_axis, self.class_axis, indexing="ij")
        num, den = np.zeros_like(X), np.zeros_like(X)
        for x, y, d, q, p in self.spots:
            reach = max(d * np.tan(np.radians(BEAM_DEG / 2)), self.class_cell / 2)
            w = q * np.exp(-((X - x) ** 2 + (Y - y) ** 2) / reach ** 2)
            w[w < .2 * q] = 0
            num += w * p; den += w
        return np.where(den > 0, num / np.maximum(den, 1e-9), np.nan)

    def scene(self, name="single-beam"):
        """opensonar-scene/1, plus "hardness": p(hard) per class cell or null.

        `material` is only there for old viewers: hard is shown as gravel, soft as mud and
        unsure as sand. Prefer `hardness`.
        """
        h, seen = self.surface()
        p = self.hard_soft()
        lab = np.where(p >= self.hardness.sure, 2, np.where(p <= 1 - self.hardness.sure, 0, 1))
        r = lambda a, d=3: np.round(np.asarray(a, float), d).tolist()
        return dict(
            format="opensonar-scene/1", seed=name, frame_rate=5.0, n_frames=1, half=self.half,
            classes=["mud", "sand", "gravel", "rock", "branches"],
            axis=r(self.axis), class_axis=r(self.class_axis),
            sonar=dict(pods=[], bottom=r(h), bottom_seen=seen.astype(int).tolist(),
                       material=lab.tolist(), confidence=r(np.nan_to_num(np.abs(p - .5) * 2), 2),
                       hardness=[[None if np.isnan(v) else round(float(v), 2) for v in row] for row in p],
                       tracks=r([s[:2] for s in self.spots], 2), structure=[], fish=[]))
