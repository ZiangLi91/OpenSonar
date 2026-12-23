"""Raw element data -> echo strength per direction and range, for one ping.

Beams are steered to fixed WORLD directions using the reported pose, so results
from a bobbing pod can be averaged over time.
"""
import numpy as np
from scipy.fft import fft, ifft, next_fast_len

from .config import SonarConfig, Ping, element_pattern


class Beamformer:
    def __init__(self, cfg: SonarConfig, max_sine=0.85, decimate=2):
        self.cfg, self.dec = cfg, decimate
        n = cfg.n_side
        half = max(int(np.ceil(max_sine / min(0.64 / n, 0.10))), 8)
        self.axis = np.linspace(-max_sine, max_sine, 2 * half + 1)
        U, V = np.meshgrid(self.axis, self.axis, indexing="ij")
        self.grid_shape = U.shape
        self.mask = (U ** 2 + V ** 2) <= max_sine ** 2
        u, v = U[self.mask], V[self.mask]
        self.dirs = np.stack([u, v, -np.sqrt(1 - u ** 2 - v ** 2)], 1)   # world, unit
        self.el = cfg.elements()
        w1 = np.hamming(n + 2)[1:-1] if n > 2 else np.ones(n)
        self.w = np.outer(w1, w1).ravel()
        self.w /= self.w.sum()
        self.k = 2 * np.pi / cfg.wavelength
        # main lobe curvature: turns the monopulse ratio into an angle offset
        self.kappa = self.k ** 2 * np.sum(self.w * self.el[:, 0] ** 2)
        # two-sided half-power half-width in direction sine
        self.beam_sigma = 1 / np.sqrt(2 * self.kappa) if n > 1 else 1.0

        # the lobe is not quite Gaussian, so the spread read off its slope comes out too
        # large by this factor for an echo that fills the beam
        u1 = np.linspace(-.9, .9, 2001)[:, None]
        x1 = (np.arange(n) - (n - 1) / 2) * cfg.spacing
        w1 = self.w.reshape(n, n).sum(0)
        lobe = (w1 * np.cos(self.k * u1 * x1)).sum(1)
        slope = (w1 * self.k * x1 * np.sin(self.k * u1 * x1)).sum(1)
        self.spread_bias = (np.sum(slope ** 2) / self.kappa ** 2 / np.sum((u1[:, 0] * lobe) ** 2)
                            if n > 1 else 1.0)

        ch = cfg.chirp()
        self.nf = next_fast_len(cfg.n_samples + len(ch))
        self.mf = np.conj(fft(ch, self.nf)) / np.sum(np.abs(ch) ** 2)
        # one point echo leaves this much summed power after pulse compression
        point = np.sum(np.abs(ifft(np.abs(fft(ch, self.nf)) ** 2)) ** 2) / np.sum(np.abs(ch) ** 2) ** 2
        self.nt = int(2 * cfg.max_range / cfg.c * cfg.fs) // decimate * decimate
        self.dr = cfg.c / (2 * cfg.fs) * decimate
        self.r = (np.arange(self.nt // decimate) * decimate + (decimate - 1) / 2) * cfg.c / (2 * cfg.fs)
        self.gain = (self.r ** 4 / (10 ** (cfg.source_level / 10) * point)).astype(np.float32)

    def __call__(self, ping: Ping, ref=None):
        """Returns (S, Du, Dv, Lift), each (n_beams, n_range), float32.

        S  = summed backscattering cross-section (m^2) per range bin, still weighted by
             the element pattern (see `pattern`), so that beam maxima stay in place,
        Du, Dv = S-weighted offset of the arrival direction from the beam axis (world).
        Lift = S-weighted height gain (as a fraction of range) from echoes being spread
             over an arc: their average point lies on the bottom, but INSIDE the range
             sphere. Ignoring it puts the bottom a few centimetres too deep.
        ref: reference position; echoes are moved to where that point would hear them.
        """
        x = ifft(fft(ping.data, self.nf, axis=0, workers=4) * self.mf[:, None],
                 axis=0, workers=4)[:self.nt].astype(np.complex64)
        R = ping.rotation
        loc = self.dirs @ R                                  # world -> pod frame
        A = np.exp(-1j * self.k * (loc[:, :2] @ self.el.T)) * self.w
        ex, ey = self.k * self.el[:, 0], self.k * self.el[:, 1]
        y = np.concatenate([A, A * ex, A * ey]).astype(np.complex64) @ x.T
        nb = len(self.dirs)
        s, dx, dy = y[:nb], y[nb:2 * nb], y[2 * nb:]
        P = self._dec(np.abs(s) ** 2) * self.gain
        if self.cfg.n_side == 1:
            Nu = Nv = Nl = np.zeros_like(P)
        else:
            Nx = self._dec((np.conj(s) * dx).imag) * self.gain / self.kappa
            Ny = self._dec((np.conj(s) * dy).imag) * self.gain / self.kappa
            # the array measures the offset in its own plane; follow the unit sphere to world
            Nz = -(loc[:, :1] * Nx + loc[:, 1:2] * Ny) / loc[:, 2:]
            Nu = R[0, 0] * Nx + R[0, 1] * Ny + R[0, 2] * Nz
            Nv = R[1, 0] * Nx + R[1, 1] * Ny + R[1, 2] * Nz
            lu, lv, cos = loc[:, :1], loc[:, 1:2], -loc[:, 2:]
            bend = ((1 - lv ** 2) * np.abs(dx) ** 2 + (1 - lu ** 2) * np.abs(dy) ** 2
                    + 2 * lu * lv * (dx * np.conj(dy)).real) / (2 * cos ** 3)
            Nl = self._dec(bend) * self.gain / self.kappa ** 2
        out = [P, Nu, Nv, Nl]
        if ref is not None:
            delta = ping.position - ref
            shift = np.rint(self.dirs @ delta / self.dr).astype(int)
            idx = np.clip(np.arange(P.shape[1])[None] - shift[:, None], 0, P.shape[1] - 1)
            out = [np.take_along_axis(a, idx, 1) for a in out]
            if self.cfg.n_side > 1:
                lu, lv = self.sideways(delta)
                out[1] = out[1] + out[0] * lu
                out[2] = out[2] + out[0] * lv
        return [a.astype(np.float32) for a in out]

    def sideways(self, delta):
        """Direction change caused by the pod having drifted by delta from the reference."""
        across = delta - (self.dirs @ delta)[:, None] * self.dirs
        inv = 1 / np.maximum(self.r, .3)[None]
        return across[:, :1] * inv, across[:, 1:2] * inv

    @staticmethod
    def pattern(dirs):
        """Two-way power pattern for unit directions (small pod tilts ignored)."""
        return np.maximum(element_pattern(-dirs[:, 2]) ** 4, .02)

    def _dec(self, a):
        return a.reshape(a.shape[0], -1, self.dec).sum(-1)
