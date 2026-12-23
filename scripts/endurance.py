"""Pass mark of stage 1: ten minutes without a break, picture at most 1 s behind.

    python scripts/endurance.py [seconds] [seed] [drift in metres, default 1]

Pods are mounted about 5 degrees crooked and drift by up to a metre or two. Simulating the
echoes is slower than real time, so other processes do that, while ONE process maps. Each
ping's computing time is measured and placed on the clock at which it would have arrived.
Writes results/endurance_<seed>.json.

Delay is counted from the arrival of an echo until the message for the screen is ready. Sending
it and drawing it are not included. bottom_delay_s adds the age of the oldest pod contribution
still waiting. A bottom that really changes shows up much later than that, because the
background is an average over about 12 s.
"""
import os
for v in ("NUMBA_NUM_THREADS", "OPENBLAS_NUM_THREADS"): os.environ.setdefault(v, "1")
import json
import resource
import sys
import time
from multiprocessing import Pool
from pathlib import Path
import numpy as np
from scipy.optimize import linear_sum_assignment
ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT))
from opensonar import beamform, classify
from opensonar.config import SonarConfig
from opensonar.live import LiveMapper
from opensonar.simulate import Simulator
from opensonar.stream import DelayMeter, message
from opensonar.world import make_world

MOUNT_ERROR, WANDER, BLOCK = 3.5, 1.0, 5
beamform.WORKERS = 1


def start(seed, frames, wander):
    global SIM, SEED
    SEED = seed
    SIM = Simulator(make_world(seed, frames), SonarConfig(), seed=seed, mount_error=MOUNT_ERROR, wander=wander)


def block(first):
    SIM.rng = np.random.default_rng([SEED, first, 77])
    return [SIM.ping(p, f) for f in range(first, first + BLOCK) for p in range(len(SIM.pods))]


def memory_mb():
    """In use now on Linux; elsewhere the most ever used."""
    if os.path.exists("/proc/self/statm"):
        with open("/proc/self/statm") as f:
            return int(f.read().split()[1]) * os.sysconf("SC_PAGE_SIZE") / 1e6
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return peak / 1e6 if sys.platform == "darwin" else peak / 1e3


def blocks(pool, frames, ahead=8):
    """Like imap, but never more than a few blocks waiting in memory."""
    todo, waiting = list(range(0, frames, BLOCK)), []
    while todo or waiting:
        while todo and len(waiting) < ahead:
            waiting.append(pool.apply_async(block, (todo.pop(0),)))
        yield from waiting.pop(0).get()


def main(seconds=600, seed=6000, wander=WANDER):
    cfg = SonarConfig()
    frames = int(seconds * cfg.frame_rate) // BLOCK * BLOCK
    world = make_world(seed, frames)
    live, clock = LiveMapper(cfg, 5, model=classify.load()), DelayMeter()
    X, Y = np.meshgrid(live.axis, live.axis, indexing="ij")
    truth = world.height_at(X, Y)
    listen = 2 * cfg.max_range / cfg.c
    delay, work, cpu, age, rows, spent, busy = [], [], [], [], [], 0.0, 0.0
    tally = np.zeros(4)                                       # fish present, heard, false, frames
    err = []
    with Pool(max(os.cpu_count() - 1, 1), start, (seed, frames, wander)) as pool:
        for ping in blocks(pool, frames):
            t, c = time.perf_counter(), time.process_time()
            view = live.add(ping)
            if view is not None:                              # what scripts/live.py sends to the screen
                sent = json.dumps(message(view, 0., slow=True))
            dt = time.perf_counter() - t
            late = clock.ping(ping.t + listen, dt)
            spent += dt
            busy += time.process_time() - c
            if view is None: continue
            delay.append(late); work.append(spent); cpu.append(busy); age.append(view.surface_age)
            spent = busy = 0.0
            if view.frame >= 20:
                G = np.array([f.path[view.frame] for f in world.fish])
                E = np.array([f["xyz"] for f in view.fish if f["heard"]]).reshape(-1, 3)
                D = np.linalg.norm(E[:, None] - G[None], axis=2)
                a, b = linear_sum_assignment(np.minimum(D, 2))
                good = D[a, b] < .5
                err += list(D[a, b][good])
                tally += [len(G), good.sum(), len(E) - good.sum(), 1]
            if (view.frame + 1) % int(60 * cfg.frame_rate) == 0 or view.frame == frames - 1:
                rows.append(dict(
                    minute=round((view.frame + 1) / cfg.frame_rate / 60, 2),
                    bottom_error_m=round(float(np.abs(view.surface - truth)[view.seen].mean()), 3),
                    seen=round(float(view.seen.mean()), 2), fish_heard=round(float(tally[1] / tally[0]), 3),
                    false_fish_per_frame=round(float(tally[2] / tally[3]), 3),
                    max_delay_s=round(max(delay[-300:]), 3), memory_mb=round(memory_mb())))
                tally[:] = 0
                print(rows[-1], flush=True)
    d, bottom = np.array(delay), np.array(delay) + age
    total = lambda k: round(float(np.mean([r[k] for r in rows])), 3)
    out = dict(seconds=frames / cfg.frame_rate, pings=frames * 5, seed=seed, one_core=True,
               mount_error_deg_per_axis=MOUNT_ERROR, wander_m=wander,
               fish_delay_s=dict(median=round(float(np.median(d)), 3), p99=round(float(np.quantile(d, .99)), 3), max=round(float(d.max()), 3)),
               bottom_delay_s=dict(median=round(float(np.median(bottom)), 3), p99=round(float(np.quantile(bottom, .99)), 3), max=round(float(bottom.max()), 3)),
               # wall clock far above processor time means the machine was busy with something else
               slowest_frame=dict(at_s=round(int(np.argmax(work)) / cfg.frame_rate, 1), wall_s=round(max(work), 3),
                                  processor_s=round(cpu[int(np.argmax(work))], 3)),
               mean_bottom_error_m=total("bottom_error_m"), mean_fish_heard=total("fish_heard"),
               mean_false_fish_per_frame=total("false_fish_per_frame"),
               share_of_real_time=round(float(np.sum(work) * cfg.frame_rate / frames), 3),
               fish_error_m=round(float(np.median(err)), 3) if err else None,
               angles_left_deg=angles_left(live, seed, frames),
               passed=bool(frames / cfg.frame_rate >= 600 and max(d.max(), bottom.max()) <= 1.0), minutes=rows)
    (ROOT / f"results/endurance_{seed}{'' if wander else '_still'}.json").write_text(json.dumps(out, indent=1))
    print(json.dumps({k: v for k, v in out.items() if k != "minutes"}, indent=1))


def angles_left(live, seed, frames):
    """pod -> (tilt, turn) that self-calibration has not removed. Turn is hard to notice from
    a smooth bottom, tilt is what bends the map."""
    start(seed, frames, 0.)
    out = {}
    for p, mount in enumerate(SIM.mount):
        R = (live.corr[p][0] if p in live.corr else np.eye(3)) @ mount.as_matrix()
        out[p] = [round(float(np.degrees(np.arccos(np.clip(R[2, 2], -1, 1)))), 2),
                  round(float(np.degrees(np.arctan2(R[1, 0], R[0, 0]))), 2)]
    return out


if __name__ == "__main__":
    main(*(int(a) for a in sys.argv[1:]))
