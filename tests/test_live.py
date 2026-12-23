"""Live mapping, self-calibration and the single-beam entry."""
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
