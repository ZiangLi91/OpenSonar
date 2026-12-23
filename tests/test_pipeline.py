import ast
from pathlib import Path
import numpy as np
import pytest

from opensonar.beamform import Beamformer
from opensonar.config import SonarConfig
from opensonar.simulate import Simulator, pod_layout
from opensonar.track import track_fish
from opensonar.world import World, Fish, SAND, make_world

PKG = Path(__file__).parents[1] / "opensonar"


@pytest.mark.parametrize("name", ["beamform", "reconstruct", "track", "classify", "config",
                                  "calibrate", "live", "singlebeam", "stream"])
def test_receiver_code_never_touches_the_answer_key(name):
    for node in ast.walk(ast.parse((PKG / f"{name}.py").read_text())):
        if isinstance(node, (ast.Import, ast.ImportFrom)):
            names = [getattr(node, "module", None) or ""] + [a.name for a in node.names]
            assert not any(w in n for n in names for w in ("world", "simulate", "evaluate"))


def _flat_world(fish):
    n = 400
    return World(6.0, .03, np.full((n, n), -5.5), np.full((n, n), SAND, np.int8),
                 np.zeros((0, 4)), fish)


@pytest.mark.parametrize("xyz", [(1.0, 0.4, -2.5), (-0.8, 1.5, -2.0), (0.0, -1.2, -3.0)])
def test_single_fish_is_found_where_it_is(xyz):
    """Checks beam signs, delays and the angle refinement end to end."""
    cfg = SonarConfig()
    fish = Fish(.4, np.tile(xyz, (3, 1)).astype(float), np.tile([1., 0, 0], (3, 1)))
    sim = Simulator(_flat_world([fish]), cfg, pod_layout(1), seed=0)
    ping = sim.ping(0, 0)
    bf = Beamformer(cfg)
    S, Nu, Nv, _ = bf(ping)
    S = np.where((bf.r > .5) & (bf.r < 4.5), S, 0)
    i, j = np.unravel_index(S.argmax(), S.shape)
    u = bf.dirs[i, 0] + Nu[i, j] / S[i, j]
    v = bf.dirs[i, 1] + Nv[i, j] / S[i, j]
    p = ping.position + bf.r[j] * np.array([u, v, -np.sqrt(1 - u * u - v * v)])
    assert np.linalg.norm(p - xyz) < .3


def test_tracker_follows_one_fish_and_ignores_single_blips():
    rng = np.random.default_rng(0)
    cov = np.eye(3) * .05 ** 2
    frames = []
    for f in range(40):
        d = [dict(xyz=np.array([.06 * f, 0, -2]) + rng.normal(0, .04, 3), cov=cov, ts=-38.)]
        if f % 9 == 0:
            d.append(dict(xyz=rng.uniform(-5, 5, 3), cov=cov, ts=-50.))
        frames.append(d)
    t = track_fish(frames, .2)
    assert len(t) == 1 and len(t[0]["frames"]) == 40


def test_ponds_are_reproducible():
    a, b = make_world(7, 5), make_world(7, 5)
    assert np.array_equal(a.z, b.z) and np.array_equal(a.branches, b.branches)
