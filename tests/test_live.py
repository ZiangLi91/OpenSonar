"""Live mapping, self-calibration and the single-beam entry."""
from dataclasses import replace
import numpy as np
import pytest

from opensonar.calibrate import calibrate
from opensonar.config import SonarConfig
from opensonar.live import LiveMapper, scene
from opensonar.reconstruct import Reconstructor
from opensonar.simulate import Simulator, single_beam_profile
from opensonar.singlebeam import (BottomMap, Hardness, PingReader, Profile, analyse, encode, encode_profile)
from opensonar.stream import DelayMeter, hello, message
from opensonar.world import make_world

CFG = SonarConfig()
FRAMES = 22


@pytest.fixture(scope="module")
def crooked():
    """A short recording from pods that are mounted about 5 degrees off."""
    w = make_world(1, 100)
    sim = Simulator(w, CFG, seed=1, mount_error=3.5)
    return w, sim, list(sim.run(FRAMES))


@pytest.fixture(scope="module")
def session(crooked):
    w, sim, pings = crooked
    live = LiveMapper(CFG, 5)
    return w, sim, live, [v for v in map(live.add, pings) if v is not None]


def error(world, axis, h, seen):
    X, Y = np.meshgrid(axis, axis, indexing="ij")
    return np.abs(h - world.height_at(X, Y))[seen].mean()


def test_one_picture_per_frame_and_the_bottom_comes_early(session):
    w, _, live, views = session
    assert [v.frame for v in views] == list(range(FRAMES))
    assert views[4].surface is not None                      # after one second
    assert error(w, live.axis, views[-1].surface, views[-1].seen) < .10


def test_live_pods_straighten_themselves(session):
    _, sim, live, _ = session
    for p in range(5):
        left = live.corr[p][0] @ sim.mount[p].as_matrix()
        assert np.degrees(np.arccos(min(left[2, 2], 1))) < 2.0


def test_calibration_improves_the_bottom(crooked):
    w, _, pings = crooked
    R = Reconstructor(CFG, chunk=4)
    for p in pings: R.add(p)
    before = R.finish()
    raw = {p: R._cloud(p, R.depth[p]) for p in R.ref}
    R.corr = calibrate(raw, R.ref, R.half)
    after = R.finish()
    assert error(w, after.axis, after.surface, after.seen) < .7 * error(w, before.axis, before.surface, before.seen)


def test_silent_pod_does_not_stop_the_picture(crooked):
    live = LiveMapper(CFG, 5)
    views = [v for p in crooked[2] if not (p.pod == 2 and p.frame > 3) for v in [live.add(p)] if v]
    # with a pod missing, a frame is closed when the next one starts
    assert [v.frame for v in views] == list(range(FRAMES - 1))
    assert views[-1].silent == [2] and views[-1].surface is not None


def test_late_ping_is_ignored(crooked):
    live = LiveMapper(CFG, 5)
    for p in crooked[2][:10]: live.add(p)
    assert live.add(crooked[2][0]) is None and live.frame == 1


def test_silent_pods_do_not_block_the_working_ones(crooked):
    live = LiveMapper(CFG, 5, self_calibrate=False)
    for p in crooked[2]:
        if p.pod < 2 or p.frame < 8: live.add(p)
    assert all(live.t - live.clouds[p]["t"] < .7 for p in (0, 1))


def test_dead_or_noisy_pod_is_survived(crooked):
    rng = np.random.default_rng(0)
    for kind in ("zeros", "nan", "noise"):
        live, views = LiveMapper(CFG, 5), []
        for p in crooked[2]:
            if p.pod == 0:
                d = np.zeros_like(p.data)
                if kind == "nan": d = d + np.nan
                if kind == "noise": d = (rng.normal(size=d.shape) * 1e4).astype(np.complex64)
                p = replace(p, data=d)
            v = live.add(p)
            if v: views.append(v)
        assert np.isfinite(views[-1].surface).all()
        if kind != "noise": assert views[-1].silent == [0]


def test_repeated_ping_gives_no_second_picture(crooked):
    live = LiveMapper(CFG, 5)
    views = [live.add(p) for p in crooked[2][:5]]
    assert views[-1] is not None and live.add(crooked[2][4]) is None


def test_unseen_ground_keeps_its_shape(session):
    _, _, live, _ = session
    import copy
    m = copy.copy(live)
    n = len(m.axis)
    X, Y = np.meshgrid(m.axis, m.axis, indexing="ij")
    bump = np.exp(-(X ** 2 + Y ** 2) / .3)
    m.h = m.h + .3 * bump
    m.anchor, m.known = m.h.ravel().copy(), np.ones((n, n), bool)
    before = m.h.copy()
    far = {p: {k: (v[np.hypot(*c["xyz"][:, :2].T) > 2.5] if k != "t" else v) for k, v in c.items()}
           for p, c in live.clouds.items()}
    m.clouds, m.frames_done = far, 100
    for _ in range(30): m._improve()
    assert np.abs(m.h - before)[bump > .3].max() < .04


def test_calibration_without_shared_ground_changes_nothing(session):
    _, _, live, _ = session
    old = live.corr
    raw = {p: live._cloud(p, live.depth[p]) for p in (1, 2)}
    apart = {p: c | {"xyz": c["xyz"][(c["xyz"][:, 0] > 0) == (p == 1)], "q": c["q"][(c["xyz"][:, 0] > 0) == (p == 1)],
                     "r": c["r"][(c["xyz"][:, 0] > 0) == (p == 1)]} for p, c in raw.items()}
    new = calibrate(apart, live.ref, 5, old)                  # 5 m is not a whole number of cells
    for p in (1, 2):
        assert np.allclose(new[p][0], old[p][0], atol=1e-6)


def test_messages_are_plain_json_and_complete(session):
    import json
    _, _, live, views = session
    h = hello(live)
    m = json.loads(json.dumps(message(views[-1], .1, slow=True)))
    assert len(m["bottom"]) == len(m["seen"]) == h["n"] ** 2
    assert "bottom" not in message(views[-1], .1, slow=False)
    s = json.loads(json.dumps(scene(views[-1], live)))
    assert s["format"] == "opensonar-scene/1" and "truth" not in s


def test_delay_meter_carries_backlog():
    m = DelayMeter()
    assert m.ping(0., .5) == pytest.approx(.5)
    assert m.ping(.1, .5) == pytest.approx(.9)               # had to wait for the first
    assert m.ping(5., .1) == pytest.approx(.1)               # caught up


def test_short_recording_can_still_see_fish():
    """With one background piece the fish is part of what it is compared with."""
    from opensonar.pipeline import reconstruct
    w = make_world(1, 100)
    rec = reconstruct(Simulator(w, CFG, seed=1).run(10), CFG, n_frames=10)
    near = [f for f, d in enumerate(rec.detections)
            for a in d for t in w.fish if np.linalg.norm(a["xyz"] - t.path[f]) < .5]
    assert len(near) >= 5


# ------------------------------------------------------------------ single beam
def profile(depth=3., n=200, length=8.):
    r = (np.arange(n) + .5) * length / n
    s = 5 + 180 * np.exp(-np.clip(r - depth, 0, None) / .3) * (r >= depth)
    return Profile(s.astype(np.uint8), 0., length, gain=3, distance=depth, confidence=90, number=7, pulse=1e-4)


def test_protocol_round_trip_in_small_pieces():
    wire = b"noise B" + encode_profile(profile()) + encode(5, b"abc") + encode_profile(profile(2.))
    reader, got = PingReader(), []
    for i in range(0, len(wire), 7): got += reader.feed(wire[i:i + 7])
    assert [p.distance for p in got] == [3., 2.] and reader.bad == 0
    assert np.array_equal(got[0].strength, profile().strength) and got[0].gain == 3 and got[0].number == 7


def test_checksum_matches_the_published_rule():
    # general request for message 5: every byte up to the checksum, added up
    assert encode(6, b"\x05\x00") == b"BR\x02\x00\x06\x00\x00\x00\x05\x00\xa1\x00"


def test_damaged_packet_is_skipped_and_the_next_one_read():
    bad = bytearray(encode_profile(profile())); bad[60] ^= 0xFF
    reader = PingReader()
    got = reader.feed(bytes(bad) + encode_profile(profile(2.)))
    assert [p.distance for p in got] == [2.] and reader.bad >= 1


def test_depth_from_one_curve():
    for d in (1., 2.5, 4.):
        assert abs(analyse(profile(d)).depth - d) < .06
    assert np.isnan(analyse(Profile(np.full(200, 5.), 0., 8.)).depth)


def test_fish_above_the_bottom_is_not_the_bottom():
    p = profile(3.); p.strength[38:40] = 200                  # 8 cm of echo at 1.5 m
    assert abs(analyse(p).depth - 3.) < .1


def test_simulated_sonar_measures_depth():
    w = make_world(2, 5)
    sim, rng = Simulator(w, CFG, seed=2), np.random.default_rng(0)
    e = []
    for x, y in rng.uniform(-4.5, 4.5, (25, 2)):
        for log in (True, False):
            e.append(analyse(single_beam_profile(sim, x, y, rng, logarithmic=log)).depth + w.height_at(x, y))
    assert np.nanmean(np.abs(e)) < .2


def test_hardness_is_unsure_until_taught():
    q = analyse(profile())
    h = Hardness()
    assert h.label(h.probability(q)) == "unsure"
    m = BottomMap(hardness=h)
    assert m.add(0, 0, q) and not m.add(99, 0, q)
    z, seen = m.surface()
    assert abs(z[seen].mean() + 3.) < .1 and 0 < seen.mean() < .1


def test_fish_above_a_thin_bottom_echo():
    for thick in (.1, .3):
        p = profile(3.)
        p.strength[p.r > 3 + thick] = 5
        assert abs(analyse(p).depth - 3.) < .1
        p.strength[45:47] = 200              # 1.8 m; at exactly half the depth it could not be told apart
        assert abs(analyse(p).depth - 3.) < .1


def test_hardness_works_without_a_second_echo():
    """Range 1.2 times the depth: the second echo is never recorded."""
    rng, Q, y = np.random.default_rng(0), [], []
    for i in range(12):
        p = profile(3., length=3.6)
        p.strength = np.clip(p.strength * (1. if i % 2 else .5) + rng.normal(0, 2, 200), 0, 255)
        Q.append(analyse(p)); y.append(bool(i % 2))
    h = Hardness().fit(Q, y)
    assert [h.label(h.probability(q)) == "hard" for q in Q] == y


def test_damaged_length_does_not_hold_back_good_packets():
    bad = bytearray(encode_profile(profile())); bad[3] = 0x0E          # now claims about 3.8 kB
    reader = PingReader()
    assert [p.distance for p in reader.feed(bytes(bad) + encode_profile(profile(2.)))] == [2.]


def test_damaged_packets_do_not_shift_the_spots(tmp_path):
    import sys
    from argparse import Namespace
    from pathlib import Path
    sys.path.insert(0, str(Path(__file__).parents[1] / "scripts"))
    import ping2
    wire, spots = b"", []
    for i, d in enumerate((1., 2., 3., 4.)):
        for k in range(5):
            p = profile(d); p.number = 100 + 5 * i + k
            b = bytearray(encode_profile(p))
            if i < 2 and k < 2: b[90] ^= 0xFF
            wire += bytes(b)
        spots.append(f"{i} 0 {100 + 5 * i} {104 + 5 * i}")
    (tmp_path / "a.bin").write_bytes(wire); (tmp_path / "a.txt").write_text("\n".join(spots))
    m = ping2.from_file(Namespace(file=tmp_path / "a.bin", spots=tmp_path / "a.txt", out=tmp_path / "o" / "s.json"))
    assert np.allclose([s[2] for s in m.spots], (1., 2., 3., 4.), atol=.06)
