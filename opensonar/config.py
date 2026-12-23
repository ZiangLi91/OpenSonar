"""Everything that is shared between the pods and the receiver software.

A real pod would come with exactly this information on its data sheet, so both
the simulator and the reconstruction are allowed to use it.
"""
from dataclasses import dataclass
import numpy as np


@dataclass(frozen=True)
class SonarConfig:
    fc: float = 200e3          # carrier, Hz
    bandwidth: float = 40e3    # chirp bandwidth, Hz
    pulse: float = 0.5e-3      # chirp length, s
    fs: float = 125e3          # complex baseband sample rate, Hz
    c: float = 1480.0          # sound speed ASSUMED by the receiver, m/s
    n_side: int = 8            # receive array is n_side x n_side elements
    max_range: float = 11.0    # m
    source_level: float = 184.0  # dB re 1 uPa @ 1 m (about 5 W acoustic, wide beam)
    noise_level: float = 87.0    # dB re 1 uPa in band, per element (thermal + 10 dB)
    frame_rate: float = 5.0      # full rounds of all pods per second

    @property
    def wavelength(self):
        return self.c / self.fc

    @property
    def spacing(self):
        return self.wavelength / 2

    @property
    def n_samples(self):
        """Record length: echoes from max_range must still arrive with their full chirp."""
        return int((2 * self.max_range / self.c + self.pulse) * self.fs)

    def elements(self):
        """(n_el, 2) element positions in the pod's own x/y plane, metres."""
        a = (np.arange(self.n_side) - (self.n_side - 1) / 2) * self.spacing
        return np.stack(np.meshgrid(a, a, indexing="ij"), -1).reshape(-1, 2)

    def chirp(self):
        t = np.arange(int(self.pulse * self.fs)) / self.fs
        k = self.bandwidth / self.pulse
        win = np.hanning(len(t) + 2)[1:-1] ** 0.25
        return win * np.exp(1j * np.pi * k * (t - self.pulse / 2) ** 2)


def element_pattern(cos_theta):
    """Amplitude pattern of a small element, used for transmit and for receive."""
    return np.sqrt(np.clip(cos_theta, 0, 1))


@dataclass
class Ping:
    """One transmit/receive cycle of one pod. This is the hardware interface."""
    pod: int
    frame: int
    t: float                 # s
    data: np.ndarray         # complex64 (n_samples, n_elements), baseband
    position: np.ndarray     # (3,) pod position AS REPORTED, metres, z up, surface = 0
    rotation: np.ndarray     # (3,3) pod->world rotation AS REPORTED by the IMU


def usable(ping):
    """False for a ping without any signal or with broken numbers: a loose cable, not water."""
    return bool(np.isfinite(ping.data).all() and ping.data.any())
