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

        ch = cfg.chirp()
        self.nf = next_fast_len(cfg.n_samples + len(ch))
        self.mf = np.conj(fft(ch, self.nf)) / np.sum(np.abs(ch) ** 2)
        nt = cfg.n_samples // decimate * decimate
        self.nt = nt
        self.dr = cfg.c / (2 * cfg.fs) * decimate
        self.r = (np.arange(nt // decimate) * decimate + (decimate - 1) / 2) * cfg.c / (2 * cfg.fs)
        self.sl2 = 10 ** (cfg.source_level / 10)
        # noise after matched filter and beamforming, as power per decimated bin
        self.noise = (10 ** (cfg.noise_level / 10) / np.sum(np.abs(ch) ** 2)
                      * np.sum(self.w ** 2) * decimate)

    def __call__(self, ping: Ping, ref=None):
        """Returns (S, Du, Dv), each (n_beams, n_range).

        S  = summed backscattering cross-section (m^2) per range bin,
        Du, Dv = S-weighted offset of the true arrival direction from the beam axis.
        ref: reference position; echoes are shifted in range as if the pod sat there.
        """
        x = ifft(fft(ping.data, self.nf, axis=0, workers=4) * self.mf[:, None],
                 axis=0, workers=4)[:self.nt].astype(np.complex64)
        loc = self.dirs @ ping.rotation                      # world -> pod frame
        ph = np.exp(-1j * self.k * (loc[:, :2] @ self.el.T))
        # derivative along world u and v expressed in the pod's element coordinates
        eu = self.el @ ping.rotation[0, :2]
        ev = self.el @ ping.rotation[1, :2]
        A = np.concatenate([ph * self.w, ph * self.w * eu * self.k, ph * self.w * ev * self.k])
        y = (A.astype(np.complex64) @ x.T)
        nb = len(self.dirs)
        s, du, dv = y[:nb], y[nb:2 * nb], y[2 * nb:]
        P = self._dec(np.abs(s) ** 2)
        if self.cfg.n_side > 1:
            Nu = self._dec((np.conj(s) * du).imag) / self.kappa
            Nv = self._dec((np.conj(s) * dv).imag) / self.kappa
        else:
            Nu = Nv = np.zeros_like(P)
        pat = element_pattern(-loc[:, 2]) ** 4
        gain = (self.r ** 4)[None] / (self.sl2 * np.maximum(pat, .02)[:, None])
        out = [P * gain, Nu * gain, Nv * gain]
        if ref is not None:
            shift = np.rint(self.dirs @ (ping.position - ref) / self.dr).astype(int)
            idx = np.clip(np.arange(P.shape[1])[None] - shift[:, None], 0, P.shape[1] - 1)
            out = [np.take_along_axis(a, idx, 1) for a in out]
        return [a.astype(np.float32) for a in out]

    def _dec(self, a):
        return a.reshape(a.shape[0], -1, self.dec).sum(-1)
