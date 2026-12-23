from types import SimpleNamespace

import numpy as np
import pytest

from opensonar.evaluate import score, truth_labels
from opensonar.world import BRANCH, ROCK, SAND, Fish, World

N = 20
CELL = 0.1
HALF = 1.0
AXIS = np.linspace(-0.8, 0.8, 5)
FEAT_AXIS = np.array([-0.75, -0.25, 0.25, 0.75])


def _flat_world(material=None, branches=None, fish=None):
    if material is None:
        material = np.full((N, N), SAND, dtype=np.int8)
    if branches is None:
        branches = np.zeros((0, 4))
    if fish is None:
        fish = []
    z = np.full((N, N), -3.0)
    return World(HALF, CELL, z, material, branches, fish)


def _rec(axis=AXIS, surface=None, **kwargs):
    if surface is None:
        surface = np.full((len(axis), len(axis)), -3.0)
    attrs = dict(
        axis=axis,
        surface=surface,
        struct_xyz=np.zeros((0, 3)),
        feat_axis=FEAT_AXIS,
        material=None,
        detections=[],
        tracks=[],
    )
    attrs.update(kwargs)
    return SimpleNamespace(**attrs)


def _branch_points(count, z):
    points = np.zeros((count, 4))
    points[:, 2] = z
    points[:, 3] = 1.0
    return points


def test_truth_labels_all_sand():
    """Checks that an all-sand bottom yields only sand labels."""
    labels = truth_labels(_flat_world(), FEAT_AXIS)
    assert labels.shape == (4, 4)
    assert np.all(labels == SAND)


@pytest.mark.parametrize("n_rock, expected", [(7, ROCK), (6, SAND)])
def test_truth_labels_marks_rock_only_above_quarter_share(n_rock, expected):
    """Checks that rock wins only when its share exceeds twenty-five percent."""
    material = np.full((N, N), SAND, dtype=np.int8)
    cell_indices = np.arange(25)
    rows = 10 + cell_indices[:n_rock] // 5
    cols = 10 + cell_indices[:n_rock] % 5
    material[rows, cols] = ROCK

    labels = truth_labels(_flat_world(material=material), FEAT_AXIS)

    assert labels[2, 2] == expected
    assert int(np.sum(labels == ROCK)) == (1 if n_rock == 7 else 0)


@pytest.mark.parametrize(
    "count, z, expected",
    [
        (15, -2.7, BRANCH),
        (14, -2.7, SAND),
        (15, -2.8, SAND),
    ],
)
def test_truth_labels_marks_branches_only_when_both_thresholds_met(count, z, expected):
    """Checks that branches require fifteen high enough wood pieces in a cell."""
    world = _flat_world(branches=_branch_points(count, z))
    labels = truth_labels(world, FEAT_AXIS)

    assert labels[2, 2] == expected
    assert int(np.sum(labels == BRANCH)) == (1 if expected == BRANCH else 0)


@pytest.mark.parametrize("offset, expected", [(0.0, 0.0), (0.1, 0.1)])
def test_score_bottom_error_matches_uniform_offset(offset, expected):
    """Checks that bottom error equals a correct or uniformly raised surface offset."""
    world = _flat_world()
    X, Y = np.meshgrid(AXIS, AXIS, indexing="ij")
    surface = world.height_at(X, Y) + offset

    result = score(world, _rec(surface=surface))

    assert result["bottom_mae"] == pytest.approx(expected, abs=1e-12)
    assert result["bottom_p90"] == pytest.approx(expected, abs=1e-12)


def test_score_branch_recall_is_zero_without_structure():
    """Checks that no reconstructed structure gives zero branch recall."""
    world = _flat_world(branches=_branch_points(1, -2.7))
    result = score(world, _rec())

    assert "branch_recall" in result
    assert result["branch_recall"] == 0.0


def test_score_perfect_fish_track_is_fully_visible_with_zero_error():
    """Checks that perfect fish tracks are fully visible with exactly zero error."""
    n_frames = 8
    frames = np.arange(n_frames)
    path = np.column_stack(
        [np.linspace(-0.2, 0.2, n_frames), np.zeros(n_frames), np.full(n_frames, -2.0)]
    )
    fish = Fish(0.4, path, np.tile([1.0, 0.0, 0.0], (n_frames, 1)))
    world = _flat_world(fish=[fish])
    rec = _rec(
        detections=[None] * n_frames,
        tracks=[{"frames": list(range(n_frames)), "xyz": path.copy()}],
    )

    result = score(world, rec)

    assert result["fish_time_visible"] == 1.0
    assert result["fish_seen_at_all"] == 1.0
    assert result["fish_error"] == pytest.approx(0.0, abs=1e-12)
    assert result["false_fish_per_frame"] == 0.0


def test_score_offset_fish_is_missed_and_counted_as_false_positive():
    """Checks that a point six tenths away is neither a hit nor free of false positives."""
    n_frames = 8
    path = np.column_stack(
        [np.linspace(-0.2, 0.2, n_frames), np.zeros(n_frames), np.full(n_frames, -2.0)]
    )
    fish = Fish(0.4, path, np.tile([1.0, 0.0, 0.0], (n_frames, 1)))
    shifted = path + np.array([0.6, 0.0, 0.0])
    world = _flat_world(fish=[fish])
    rec = _rec(
        detections=[None] * n_frames,
        tracks=[{"frames": list(range(n_frames)), "xyz": shifted}],
    )

    result = score(world, rec)

    assert result["fish_time_visible"] == 0.0
    assert result["fish_error"] is None
    assert result["false_fish_per_frame"] == 1.0


def test_score_omits_fish_metrics_when_world_has_no_fish():
    """Checks that fish-related score keys are absent for a fishless world."""
    result = score(_flat_world(fish=[]), _rec())
    fish_keys = {
        "fish_time_visible",
        "fish_seen_at_all",
        "fish_error",
        "false_fish_per_frame",
        "fish_by_height",
    }

    assert fish_keys.isdisjoint(result)


def test_score_confusion_matrix_counts_every_feature_cell():
    """Checks that the confusion matrix totals the number of feature cells."""
    material = np.full((4, 4), SAND, dtype=np.int8)
    result = score(_flat_world(), _rec(material=material))
    confusion = np.asarray(result["confusion"])

    assert confusion.shape == (5, 5)
    assert confusion.sum() == material.size == 16
    assert confusion[SAND, SAND] == 16
    assert result["class_accuracy"] == 1.0
