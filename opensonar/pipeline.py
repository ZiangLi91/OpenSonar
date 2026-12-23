"""One-call helpers that chain the parts together."""
from .config import SonarConfig
from .reconstruct import Reconstructor
from .simulate import Simulator, pod_layout
from .track import track_fish
from .world import make_world
from . import classify

WORLD_FRAMES = 100


def reconstruct(pings, cfg, model=None, n_frames=WORLD_FRAMES):
    """A finished recording in, underwater model out. For live use see live.py."""
    R = Reconstructor(cfg, chunk=min(max(n_frames // 5, 1), 10))
    for p in pings:
        R.add(p)
    rec = R.finish()
    rec.tracks = track_fish(rec.detections, 1 / cfg.frame_rate)
    if model is not None and rec.features is not None:
        classify.apply(rec, model)
    return rec


def simulate_and_reconstruct(seed, n_frames=100, n_pods=5, cfg=None, model=None, unfamiliar=0.0):
    cfg = cfg or SonarConfig()
    # always make the full scene, so that every setup and length sees the same fish
    world = make_world(seed, max(n_frames, WORLD_FRAMES), cfg.frame_rate)
    sim = Simulator(world, cfg, pod_layout(n_pods), seed, unfamiliar)
    return world, reconstruct(sim.run(n_frames), cfg, model, n_frames)
