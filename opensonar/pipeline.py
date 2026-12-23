"""One-call helpers that chain the parts together."""
from .config import SonarConfig
from .reconstruct import Reconstructor
from .simulate import Simulator, pod_layout
from .track import track_fish
from .world import make_world
from . import classify


def reconstruct(pings, cfg, model=None):
    """Echoes in, underwater model out. This is the call a real system would make."""
    R = Reconstructor(cfg)
    for p in pings:
        R.add(p)
    rec = R.finish()
    rec.tracks = track_fish(rec.detections, 1 / cfg.frame_rate)
    if model is not None and rec.features is not None:
        classify.apply(rec, model)
    return rec


def simulate_and_reconstruct(seed, n_frames=100, n_pods=5, cfg=None, model=None):
    cfg = cfg or SonarConfig()
    world = make_world(seed, n_frames, cfg.frame_rate)
    sim = Simulator(world, cfg, pod_layout(n_pods), seed)
    return world, reconstruct(sim.run(n_frames), cfg, model)
