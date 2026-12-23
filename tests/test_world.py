import numpy as np

from opensonar.world import (
    Fish,
    GRAVEL,
    MUD,
    ROCK,
    SAND,
    World,
    fish_target_strength,
    make_world,
)

_HALF = 5.0
_CELL = 0.1
_FRAMES = 6


def _world_with_z(z, half, cell):
    material = np.zeros(z.shape, dtype=np.int8)
    branches = np.zeros((0, 4))
    return World(half, cell, z, material, branches)


def test_height_at_flat_plane_scalar_and_array():
    """height_at returns the constant plane height for scalar, array, and broadcast inputs."""
    n = 8
    half, cell = 0.8, 0.2
    z = np.full((n, n), -3.25)
    world = _world_with_z(z, half, cell)

    scalar = world.height_at(0.13, -0.27)
    assert np.ndim(scalar) == 0
    assert np.allclose(scalar, -3.25)

    x = np.array([[-0.5, 0.1], [0.6, -0.2]])
    y = np.array([[0.3, -0.4], [-0.1, 0.55]])
    result = world.height_at(x, y)
    assert result.shape == x.shape
    assert np.allclose(result, -3.25)

    broadcast_result = world.height_at(0.2, np.array([-0.4, 0.0, 0.4]))
    assert broadcast_result.shape == (3,)
    assert np.allclose(broadcast_result, -3.25)


def test_height_at_sloped_plane_matches_linear_formula():
    """height_at linearly interpolates a sloped plane according to its grid-index formula."""
    n = 8
    half, cell = 0.8, 0.2
    ii, jj = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")
    z = 2.0 + 1.5 * ii - 0.75 * jj
    world = _world_with_z(z, half, cell)

    ix, iy = 1.25, 3.5
    x = (ix + 0.5) * cell - half
    y = (iy + 0.5) * cell - half
    expected = 2.0 + 1.5 * ix - 0.75 * iy
    assert np.allclose(world.height_at(x, y), expected)

    ix_array = np.array([[0.5, 2.25], [4.75, 6.5]])
    iy_array = np.array([[1.25, 0.75], [5.5, 6.25]])
    x_array = (ix_array + 0.5) * cell - half
    y_array = (iy_array + 0.5) * cell - half
    result = world.height_at(x_array, y_array)
    assert result.shape == ix_array.shape
    assert np.allclose(result, 2.0 + 1.5 * ix_array - 0.75 * iy_array)

    y_broadcast = np.array([0.5, 2.5, 5.5])
    y_coords = (y_broadcast + 0.5) * cell - half
    broadcast_result = world.height_at(x, y_coords)
    assert np.allclose(broadcast_result, 2.0 + 1.5 * ix - 0.75 * y_broadcast)


def test_height_at_outside_uses_nearest_boundary():
    """height_at clamps coordinates outside the grid to the nearest boundary sample."""
    n = 5
    half, cell = 1.0, 0.4
    ii, jj = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")
    z = 10.0 + 2.0 * ii + 5.0 * jj
    world = _world_with_z(z, half, cell)

    assert np.allclose(world.height_at(50.0, 50.0), 10.0 + 2.0 * 4 + 5.0 * 4)
    assert np.allclose(world.height_at(-50.0, -50.0), 10.0)

    y_inner = (1.5 + 0.5) * cell - half
    assert np.allclose(world.height_at(50.0, y_inner), 10.0 + 2.0 * 4 + 5.0 * 1.5)

    x_inner = (2.5 + 0.5) * cell - half
    assert np.allclose(world.height_at(x_inner, 50.0), 10.0 + 2.0 * 2.5 + 5.0 * 4)


def test_make_world_is_seed_reproducible_and_seed_varied():
    """make_world reproduces all fields for one seed and differs for another seed."""
    a = make_world(17, n_frames=4, half=_HALF, cell=_CELL)
    b = make_world(17, n_frames=4, half=_HALF, cell=_CELL)
    c = make_world(18, n_frames=4, half=_HALF, cell=_CELL)

    assert np.array_equal(a.z, b.z)
    assert np.array_equal(a.material, b.material)
    assert np.array_equal(a.branches, b.branches)
    assert len(a.fish) == len(b.fish)
    for fish_a, fish_b in zip(a.fish, b.fish):
        assert fish_a.length == fish_b.length
        assert np.array_equal(fish_a.path, fish_b.path)
        assert np.array_equal(fish_a.heading, fish_b.heading)

    assert not np.array_equal(a.z, c.z)


def test_make_world_grid_material_and_branches():
    """make_world creates correctly shaped grids with valid materials, depths, and branches."""
    world = make_world(3, n_frames=_FRAMES, half=_HALF, cell=_CELL)
    n = int(round(2 * _HALF / _CELL))

    assert world.z.shape == (n, n)
    assert world.material.shape == (n, n)
    assert np.all((world.material >= MUD) & (world.material <= ROCK))
    assert np.all(world.z <= -0.8)

    branches = world.branches
    assert branches.ndim == 2 and branches.shape[1] == 4
    assert len(branches) > 0
    assert np.all(branches[:, 2] < -0.25)
    assert np.all(branches[:, 2] > world.height_at(branches[:, 0], branches[:, 1]))
    assert np.all(np.abs(branches[:, :2]) < world.half)


def test_make_world_fish_paths_and_headings():
    """make_world creates the expected number of valid underwater fish trajectories and unit headings."""
    # with this seed a fish reaches the bottom limit, so the clamp is exercised
    world = make_world(13, n_frames=30, half=_HALF, cell=_CELL)

    assert 4 <= len(world.fish) < 8
    for fish in world.fish:
        assert fish.path.shape == (30, 3)
        assert fish.heading.shape == (30, 3)

        bottom = world.height_at(fish.path[:, 0], fish.path[:, 1])
        assert np.all(fish.path[:, 2] >= bottom + 0.12 - 1e-9)
        assert np.all(fish.path[:, 2] <= -0.3 + 1e-9)

        norms = np.linalg.norm(fish.heading, axis=1)
        assert np.allclose(norms, 1.0, rtol=0.0, atol=1e-12)


def test_make_world_zero_fish():
    """make_world honors n_fish=0 by returning a world without fish."""
    world = make_world(2, n_frames=2, half=_HALF, cell=_CELL, n_fish=0)
    assert world.fish == []


def test_fish_target_strength_increases_with_length():
    """fish_target_strength increases monotonically as fish length increases."""
    lengths = np.array([0.1, 0.2, 0.35, 0.55])
    strengths = fish_target_strength(lengths, 0.01)
    assert np.all(np.diff(strengths) > 0.0)


def test_fish_target_strength_matches_formula():
    """fish_target_strength matches the Love (1971) formula evaluated directly."""
    length = 0.35
    wavelength = 0.02
    expected = 19.1 * np.log10(length) + 0.9 * np.log10(wavelength) - 23.9
    assert np.isclose(fish_target_strength(length, wavelength), expected)
