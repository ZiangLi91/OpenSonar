"""Mistakes that the first version made, kept from coming back."""
import numpy as np
from scipy.fft import fft, ifft

from opensonar.beamform import Beamformer
from opensonar.config import SonarConfig, Ping
from opensonar.reconstruct import Reconstructor
from opensonar.simulate import Simulator, pod_layout
from opensonar.world import GRAVEL, SAND, S45, World, make_world

CFG = SonarConfig()


def _echo(target, position, sigma=1.0):
    """Noise-free ping from a single point, level pod."""
    d = np.asarray(target, float) - position
    r = np.linalg.norm(d)
    n = CFG.n_samples
    nf = 2 * n
    f = np.fft.fftfreq(nf, 1 / CFG.fs)
    delay = 2 * r / CFG.c
    shifted = ifft(fft(CFG.chirp(), nf) * np.exp(-2j * np.pi * f * delay))[:n]
    u = d / r
    phase = np.exp(1j * 2 * np.pi / CFG.wavelength * (CFG.elements() @ u[:2]))
    amp = 10 ** (CFG.source_level / 20) * np.sqrt(sigma) * -u[2] / r ** 2
    carrier = np.exp(-2j * np.pi * CFG.fc * delay)
    return Ping(0, 0, 0., (amp * carrier * shifted[:, None] * phase).astype(np.complex64),
                np.asarray(position, float), np.eye(3))


def _locate(bf, ping, ref):
    S, Nu, Nv, _ = bf(ping, ref)
    i, j = np.unravel_index(S.argmax(), S.shape)
    u, v = bf.dirs[i, 0] + Nu[i, j] / S[i, j], bf.dirs[i, 1] + Nv[i, j] / S[i, j]
    xyz = ref + bf.r[j] * np.array([u, v, -np.sqrt(1 - u * u - v * v)])
    return xyz, S.sum(1)[i] / bf.pattern(bf.dirs[i:i + 1])[0]


def test_sideways_drift_does_not_move_the_target():
    bf, target = Beamformer(CFG), np.array([.3, -.2, -3.])
    for drift in ([0, 0, 0], [.1, 0, 0], [0, -.1, .02]):
        xyz, _ = _locate(bf, _echo(target, np.array(drift, float)), np.zeros(3))
        assert np.linalg.norm(xyz - target) < .03


def test_echo_strength_is_calibrated():
    _, sigma = _locate(Beamformer(CFG), _echo([0, 0, -3.], np.zeros(3), .01), np.zeros(3))
    assert abs(10 * np.log10(sigma / .01)) < .5


def test_flat_bottom_strength_follows_the_table_at_45_degrees():
    n = 400
    w = World(6., .03, np.full((n, n), -3.), np.full((n, n), GRAVEL, np.int8), np.zeros((0, 4)), [])
    sim = Simulator(w, CFG, pod_layout(1), seed=0)
    bf = Beamformer(CFG)
    power = 0
    for f in range(6):
        x = ifft(fft(sim.ping(0, f).data, bf.nf, axis=0) * bf.mf[:, None], axis=0)[:bf.nt]
        power = power + bf._dec((np.abs(x) ** 2).mean(1)[None])[0] * bf.gain / 6
    ring = (bf.r > 4.0) & (bf.r < 4.5)                     # slant range, 41 to 48 degrees off nadir
    cos = 3. / bf.r[ring]
    area = 2 * np.pi * bf.r[ring] * bf.dr
    seen = 10 * np.log10(power[ring].sum() / (area * cos ** 2).sum())
    assert abs(seen - (S45[GRAVEL] + 10 * np.log10((2 * cos ** 2).mean()))) < 1.0


def test_flat_bottom_is_not_reconstructed_too_deep():
    n = 400
    w = World(6., .03, np.full((n, n), -3.), np.full((n, n), SAND, np.int8), np.zeros((0, 4)), [])
    sim = Simulator(w, CFG, pod_layout(5), seed=0)
    sim.bias[:] = 0
    R = Reconstructor(CFG)
    for p in sim.run(8):
        R.add(p)
    rec = R.finish()
    mid = np.abs(rec.axis) < 4
    assert abs(rec.surface[np.ix_(mid, mid)].mean() + 3.) < .02


def test_rejected_fish_candidate_leaves_its_neighbours():
    R = Reconstructor(CFG)

    def det(xyz, ratio):
        xyz = np.array(xyz, float)
        r = np.linalg.norm(xyz)
        return dict(r=np.array([r]), dir=(xyz / r)[None], xyz=xyz[None], s=np.array([1e-4]),
                    ts=np.array([1e-4]), ratio=np.array([ratio]))

    pair = [det([.52, 0, -2.5], 38.), det([.52, 0, -2.5], 30.)]
    blip = {k: np.concatenate([det([.1, 0, -2.23], 39.)[k], pair[0][k]]) for k in pair[0]}
    # the blip is the loudest, stands alone and is too weak to count by itself
    assert len(R._fuse([blip, pair[1]])) == 1


def test_setups_are_compared_on_the_same_fish():
    from opensonar import pipeline
    a, _ = pipeline.simulate_and_reconstruct(5, 2, 5)
    b = make_world(5, pipeline.WORLD_FRAMES)
    assert np.array_equal(a.fish[0].path, b.fish[0].path)
