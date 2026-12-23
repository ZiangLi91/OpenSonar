import numpy as np
import pytest

from opensonar.track import length_from_ts, track_fish
from opensonar.world import fish_target_strength

_COV = np.eye(3) * 0.05 ** 2


def _det(xyz, ts=-30.0):
    return {
        "xyz": np.asarray(xyz, dtype=float),
        "cov": _COV.copy(),
        "ts": float(ts),
    }


def test_empty_input_returns_no_tracks():
    """An empty sequence of frames produces no tracks."""
    assert track_fish([], dt=1.0) == []


def test_all_empty_frames_return_no_tracks():
    """Frames containing only empty detection lists produce no tracks."""
    assert track_fish([[], [], [], [], []], dt=0.2) == []


def test_fewer_than_min_hits_is_discarded():
    """A track with fewer than the default six hits is discarded."""
    frames = [[_det((0.0, 0.0, -2.0))] for _ in range(5)]
    assert track_fish(frames, dt=0.2) == []


def test_two_separated_fish_produce_two_tracks():
    """Two fish separated by more than one metre form two independent tracks."""
    frames = [
        [_det((0.0, 0.0, -2.0)), _det((3.0, 0.0, -2.0))]
        for _ in range(8)
    ]
    tracks = track_fish(frames, dt=0.2)

    assert len(tracks) == 2
    starts = sorted(float(t["xyz"][0, 0]) for t in tracks)
    ends = sorted(float(t["xyz"][-1, 0]) for t in tracks)
    assert np.allclose(starts, [0.0, 3.0])
    assert np.allclose(ends, [0.0, 3.0])
    assert all(len(t["frames"]) == 8 for t in tracks)


def test_two_middle_misses_keep_one_track():
    """Two consecutive missed frames shorter than max_miss do not split a track."""
    frames = [
        [] if f in (5, 6) else [_det((0.0, 0.0, -2.0))]
        for f in range(12)
    ]
    tracks = track_fish(frames, dt=0.2)

    assert len(tracks) == 1
    assert np.array_equal(tracks[0]["frames"], np.arange(12))
    assert tracks[0]["xyz"].shape == (12, 3)


def test_gap_longer_than_max_miss_splits_the_track():
    """A gap longer than max_miss ends the old track and starts a new one."""
    frames = (
        [[_det((0.0, 0.0, -2.0))] for _ in range(8)]
        + [[] for _ in range(6)]
        + [[_det((0.0, 0.0, -2.0))] for _ in range(8)]
    )
    tracks = sorted(track_fish(frames, dt=0.2), key=lambda t: int(t["frames"][0]))

    assert len(tracks) == 2
    assert np.array_equal(tracks[0]["frames"], np.arange(0, 8))
    assert np.array_equal(tracks[1]["frames"], np.arange(14, 22))


def test_trailing_misses_are_trimmed_from_output():
    """Missed frames at the end of a track are removed from frames and xyz."""
    frames = (
        [[_det((0.0, 0.0, -2.0))] for _ in range(9)]
        + [[] for _ in range(3)]
    )
    tracks = track_fish(frames, dt=0.2)

    assert len(tracks) == 1
    assert np.array_equal(tracks[0]["frames"], np.arange(9))
    assert tracks[0]["xyz"].shape == (9, 3)


def test_constant_velocity_fish_has_small_position_error():
    """A constant-velocity fish is tracked with small position error after warm-up."""
    n = 20
    frames = [[_det((0.1 * f, 0.0, -2.0))] for f in range(n)]
    tracks = track_fish(frames, dt=1.0)

    assert len(tracks) == 1
    truth = np.column_stack([
        0.1 * np.arange(n),
        np.zeros(n),
        np.full(n, -2.0),
    ])
    errors = np.linalg.norm(tracks[0]["xyz"][5:] - truth[5:], axis=1)
    assert errors.max() < 0.05


def test_frames_are_consecutive_and_match_xyz_length():
    """Returned frames are consecutive from start to finish and match xyz in length."""
    frames = []
    for f in range(14):
        if f < 2 or f in (6, 7):
            frames.append([])
        else:
            frames.append([_det((0.0, 0.0, -2.0))])
    tracks = track_fish(frames, dt=0.2)

    assert len(tracks) == 1
    result_frames = tracks[0]["frames"]
    assert np.array_equal(result_frames, np.arange(2, 14))
    assert np.all(np.diff(result_frames) == 1)
    assert len(result_frames) == len(tracks[0]["xyz"])


def test_ts_is_power_averaged_then_converted_to_db():
    """Track ts is ten times log10 of the linear mean of hit powers."""
    ts_values = np.array([-40.0, -30.0, -40.0, -30.0,
                          -40.0, -30.0, -40.0, -30.0])
    frames = [[_det((0.0, 0.0, -2.0), ts=ts)] for ts in ts_values]
    tracks = track_fish(frames, dt=0.2)

    assert len(tracks) == 1
    expected = 10.0 * np.log10(np.mean(10.0 ** (ts_values / 10.0)))
    assert np.isclose(tracks[0]["ts"], expected, rtol=0.0, atol=1e-12)
    assert abs(tracks[0]["ts"] - ts_values.mean()) > 1.0


@pytest.mark.parametrize(
    "length, wavelength",
    [(0.15, 0.0075), (0.30, 0.0075), (0.55, 0.01)],
)
def test_length_from_ts_and_fish_target_strength_are_inverses(length, wavelength):
    """length_from_ts and fish_target_strength undo each other in both directions."""
    ts = fish_target_strength(length, wavelength)
    recovered_length = length_from_ts(ts, wavelength)

    assert np.isclose(recovered_length, length, rtol=1e-12)
    assert np.isclose(
        fish_target_strength(recovered_length, wavelength),
        ts,
        atol=1e-10,
    )
