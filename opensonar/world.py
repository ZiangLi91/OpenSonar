"""Random ponds: bottom shape, bottom material, boulders, sunken branches, fish.

This is GROUND TRUTH. Only simulate.py, evaluate.py and training labels may use it.
"""
from dataclasses import dataclass, field
import numpy as np
from scipy.ndimage import gaussian_filter, map_coordinates

MUD, SAND, GRAVEL, ROCK, BRANCH = range(5)
CLASS_NAMES = ["mud", "sand", "gravel", "rock", "branches"]

# Backscattering strength at 45 deg (dB per m^2, ~200 kHz). Sand and gravel/rock follow
# published 170-250 kHz field values; mud is an ASSUMPTION.
S45 = np.array([-30.0, -21.0, -12.0, -11.0])
# Extra return near normal incidence (dB) and its angular width (deg). ASSUMPTION.
SPEC_DB = np.array([10.0, 11.0, 5.0, 3.0])
SPEC_DEG = np.array([8.0, 10.0, 18.0, 25.0])
# Amplitude reflection coefficient driving the second bottom echo. ASSUMPTION.
REFLECT = np.array([0.08, 0.30, 0.38, 0.45])


@dataclass
class Fish:
    length: float
    path: np.ndarray      # (n_frames, 3)
    heading: np.ndarray   # (n_frames, 3) unit vectors


@dataclass
class World:
    half: float                       # scene covers [-half, half]^2
    cell: float
    z: np.ndarray                     # (n, n) bottom height (negative), index [ix, iy]
    material: np.ndarray              # (n, n) MUD..ROCK
    branches: np.ndarray              # (m, 4) x, y, z, backscattering cross-section
    fish: list = field(default_factory=list)

    def height_at(self, x, y):
        ij = [(np.asarray(x) + self.half) / self.cell - 0.5,
              (np.asarray(y) + self.half) / self.cell - 0.5]
        shape = np.broadcast(*ij).shape
        ij = [np.broadcast_to(a, shape).ravel() for a in ij]
        return map_coordinates(self.z, ij, order=1, mode="nearest").reshape(shape)


def _noise(rng, n, sigma):
    f = gaussian_filter(rng.standard_normal((n, n)), sigma, mode="reflect")
    return (f - f.mean()) / f.std()


def _grow(rng, p, d, length, radius, depth, out):
    n = max(int(length / 0.01), 2)
    for _ in range(n):
        d = d + rng.normal(0, 0.03, 3)
        d /= np.linalg.norm(d)
        p = p + d * 0.01
        # equivalent area of a 1 cm piece x (0.1 / 4 pi): ASSUMPTION for wet wood
        out.append((*p, 0.1 / (4 * np.pi) * 2 * radius * 0.01))
        if depth > 0 and rng.random() < 0.035:
            side = d + rng.normal(0, 0.7, 3)
            _grow(rng, p, side / np.linalg.norm(side), length * rng.uniform(.3, .55),
                  radius * 0.55, depth - 1, out)


def make_world(seed, n_frames=100, frame_rate=5.0, half=6.0, cell=0.03, n_fish=None):
    rng = np.random.default_rng(seed)
    n = int(round(2 * half / cell))
    ax = (np.arange(n) + 0.5) * cell - half
    X, Y = np.meshgrid(ax, ax, indexing="ij")

    # bank on one side, smooth relief, one deeper channel
    ang = rng.uniform(0, 2 * np.pi)
    along = X * np.cos(ang) + Y * np.sin(ang)
    z = -(rng.uniform(2.4, 3.2) + rng.uniform(0.08, 0.16) * along)
    z += 0.18 * _noise(rng, n, 1.3 / cell)
    ang2, off = rng.uniform(0, 2 * np.pi), rng.uniform(-2.5, 2.5)
    z -= rng.uniform(0.3, 0.8) * np.exp(
        -((X * np.cos(ang2) + Y * np.sin(ang2) - off) / rng.uniform(0.8, 1.4)) ** 2)

    f = _noise(rng, n, 1.5 / cell)
    q1, q2 = np.quantile(f, [rng.uniform(.25, .45), rng.uniform(.6, .8)])
    material = np.where(f < q1, MUD, np.where(f < q2, SAND, GRAVEL)).astype(np.int8)
    z += np.choose(material, [0.002, 0.006, 0.015]) * _noise(rng, n, 1.5)

    for _ in range(rng.integers(3, 6)):            # boulder groups
        cx, cy = rng.uniform(-half * .7, half * .7, 2)
        for _ in range(rng.integers(3, 8)):
            bx, by = cx + rng.normal(0, .55), cy + rng.normal(0, .55)
            a, b, h = rng.uniform(.2, .55), rng.uniform(.2, .55), rng.uniform(.2, .6)
            q = 1 - ((X - bx) / a) ** 2 - ((Y - by) / b) ** 2
            m = q > 0
            z[m] += h * np.sqrt(q[m])
            material[m] = ROCK
    z = np.minimum(z, -0.8)
    world = World(half, cell, z, material, np.zeros((0, 4)))

    br = []
    for _ in range(rng.integers(1, 3)):            # sunken trees / brush piles
        x, y = rng.uniform(-half * .65, half * .65, 2)
        a = rng.uniform(0, 2 * np.pi)
        for k in range(rng.integers(2, 5)):
            aa = a + rng.normal(0, .5)
            d = np.array([np.cos(aa), np.sin(aa), rng.uniform(.25, .8)])
            p = np.array([x + rng.normal(0, .15), y + rng.normal(0, .15), 0.])
            p[2] = world.height_at(p[0], p[1])
            _grow(rng, p, d / np.linalg.norm(d), rng.uniform(1.2, 2.2), .03, 2, br)
    br = np.array(br)
    ok = (br[:, 2] < -0.25) & (np.abs(br[:, :2]).max(1) < half)
    br = br[ok]
    world.branches = br[br[:, 2] > world.height_at(br[:, 0], br[:, 1])]

    dt = 1 / frame_rate
    for _ in range(n_fish if n_fish is not None else rng.integers(4, 8)):
        L = rng.uniform(.15, .55)
        for _try in range(100):
            p = np.r_[rng.uniform(-half * .6, half * .6, 2), 0.]
            zb = world.height_at(p[0], p[1])
            p[2] = rng.uniform(zb + .15, -.4)
            speed, hd = rng.uniform(.1, .5), rng.uniform(0, 2 * np.pi)
            path, head, turn, vz = [], [], 0., 0.
            for _ in range(n_frames):
                turn = .9 * turn + rng.normal(0, .25)
                if np.hypot(p[0], p[1]) > half * .7:   # steer back towards the middle
                    home = np.arctan2(-p[1], -p[0])
                    turn += .8 * np.sin(home - hd)
                hd += turn * dt
                vz = .9 * vz + rng.normal(0, .02)
                v = np.array([np.cos(hd) * speed, np.sin(hd) * speed, vz])
                p = p + v * dt
                p[2] = np.clip(p[2], world.height_at(p[0], p[1]) + .12, -.3)
                path.append(p.copy())
                head.append(v / np.linalg.norm(v))
            path = np.array(path)
            if np.abs(path[:, :2]).max() < half:
                break
        world.fish.append(Fish(L, path, np.array(head)))
    return world


def fish_target_strength(length, wavelength):
    """Love (1971), dorsal aspect, metres."""
    return 19.1 * np.log10(length) + 0.9 * np.log10(wavelength) - 23.9
