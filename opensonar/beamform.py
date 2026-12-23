"""Raw element data -> echo strength per direction and range, for one ping.

Beams are steered to fixed WORLD directions using the reported pose, so results
from a bobbing pod can be averaged over time.
"""
import numpy as np
from numba import njit
from scipy.fft import fft, ifft, next_fast_len

from .config import SonarConfig, Ping, element_pattern

WORKERS = 4            # FFT threads


class Beamformer:
    def __init__(self, cfg: SonarConfig, max_sine=0.85, decimate=2, fast=False):
        """fast: drop to half the sample rate right after pulse compression. The chirp still
        fits in the narrower band, and everything after it costs half as much."""
        self.cfg, self.dec, self.fast = cfg, decimate, fast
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
        self.nf = 4 * next_fast_len(-(-(cfg.n_samples + len(ch)) // 4))
        if fast and cfg.bandwidth >= cfg.fs / 2:
            raise ValueError("the chirp does not fit in half the sample rate")
        self.mf = np.conj(fft(ch, self.nf)) / np.sum(np.abs(ch) ** 2)
        # one point echo leaves this much summed power after pulse compression
        peak = np.abs(ifft(np.abs(fft(ch, self.nf)) ** 2)) ** 2 / np.sum(np.abs(ch) ** 2) ** 2
        point = np.sum(peak)
        # ... but a fish is read from the mean of the 3 loudest range bins, not from the sum
        near = np.r_[peak[-3 * decimate:], peak[:3 * decimate]]
        shares = [np.convolve(near[o:o + 5 * decimate].reshape(-1, decimate).sum(1), np.ones(3) / 3).max()
                  for o in range(decimate)]
        self.peak_to_total = float(point / np.mean(shares))
        if fast:
            point, self.dec = point / 2, 1
            self.keep = np.r_[0:self.nf // 4, self.nf - self.nf // 4:self.nf]
        self.nt = int(2 * cfg.max_range / cfg.c * cfg.fs) // decimate * decimate
        self.dr = cfg.c / (2 * cfg.fs) * decimate
        centre = 0 if fast else (decimate - 1) / 2
        self.r = (np.arange(self.nt // decimate) * decimate + centre) * cfg.c / (2 * cfg.fs)
        self.r[0] = max(self.r[0], self.dr / 4)            # never divide by zero range
        self.gain = (self.r ** 4 / (10 ** (cfg.source_level / 10) * point)).astype(np.float32)

    def __call__(self, ping: Ping, ref=None, max_range=None):
        """Returns (S, Du, Dv, Lift), each (n_beams, n_range), float32.

        S  = summed backscattering cross-section (m^2) per range bin, still weighted by
             the element pattern (see `pattern`), so that beam maxima stay in place,
        Du, Dv = S-weighted offset of the arrival direction from the beam axis (world).
        Lift = S-weighted height gain (as a fraction of range) from echoes being spread
             over an arc: their average point lies on the bottom, but INSIDE the range
             sphere. Ignoring it puts the bottom a few centimetres too deep.
        max_range: skip everything further out (fast mode only); those bins come back as 0.
        ref: reference position; echoes are moved to where that point would hear them.
        """
        X = fft(ping.data, self.nf, axis=0, workers=WORKERS)
        if self.fast:
            x = ifft(X[self.keep] * self.mf[self.keep, None], axis=0, workers=WORKERS)[:self.nt // 2] / 2
        else:
            x = ifft(X * self.mf[:, None], axis=0, workers=WORKERS)[:self.nt]
        x = x.astype(np.complex64)
        R = ping.rotation
        loc = self.dirs @ R                                  # world -> pod frame
        if self.fast:
            return self._fast(x, R, loc, ping.position, ref, max_range)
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

    def _fast(self, x, R, loc, position, ref, max_range):
        """Same arithmetic as in __call__, in one pass over the data."""
        n = len(self.r)
        m = n if max_range is None else min(int(max_range / self.dr) + 1, n)
        A = (np.exp(-1j * self.k * (loc[:, :2] @ self.el.T)) * self.w)
        ex, ey = self.k * self.el[:, 0], self.k * self.el[:, 1]
        y = np.concatenate([A, A * ex, A * ey]).astype(np.complex64) @ x[:m].T
        nb = len(self.dirs)
        out = np.zeros((4, nb, n), np.float32)
        shift, across = np.zeros(nb, np.int64), np.zeros((nb, 3))
        if ref is not None:
            delta = position - ref
            shift = np.rint(self.dirs @ delta / self.dr).astype(np.int64)
            across = delta - (self.dirs @ delta)[:, None] * self.dirs
        _combine(y[:nb], y[nb:2 * nb], y[2 * nb:], self.gain, self.r, loc, R, self.kappa,
                 shift, across, out)
        return list(out)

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
        return a if self.dec == 1 else a.reshape(a.shape[0], -1, self.dec).sum(-1)


@njit(fastmath=True, cache=True)
def _combine(s, dx, dy, gain, r, loc, R, kappa, shift, across, out):
    nb, m = s.shape
    n = out.shape[2]
    for b in range(nb):
        lu, lv, cos = loc[b, 0], loc[b, 1], -loc[b, 2]
        cu = R[0, 0] + R[0, 2] * lu / cos, R[0, 1] + R[0, 2] * lv / cos
        cv = R[1, 0] + R[1, 2] * lu / cos, R[1, 1] + R[1, 2] * lv / cos
        h = 1 / (2 * cos ** 3 * kappa ** 2)
        haa, hbb, hab = (1 - lv * lv) * h, (1 - lu * lu) * h, 2 * lu * lv * h
        for j in range(n):
            q = min(max(j - shift[b], 0), n - 1)
            if q >= m:
                continue
            a, x, y, g = s[b, q], dx[b, q], dy[b, q], gain[q]
            p = (a.real * a.real + a.imag * a.imag) * g
            nx = (a.real * x.imag - a.imag * x.real) * g / kappa
            ny = (a.real * y.imag - a.imag * y.real) * g / kappa
            far = max(r[j], .3)
            out[0, b, j] = p
            out[1, b, j] = cu[0] * nx + cu[1] * ny + p * across[b, 0] / far
            out[2, b, j] = cv[0] * nx + cv[1] * ny + p * across[b, 1] / far
            out[3, b, j] = g * (haa * (x.real ** 2 + x.imag ** 2) + hbb * (y.real ** 2 + y.imag ** 2)
                                + hab * (x.real * y.real + x.imag * y.imag))
