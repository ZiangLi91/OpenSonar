"""Live picture as small JSON messages, for a screen or a recording (format opensonar-live/1).

First message   {"type": "hello", format, half, n, k, frame_rate, classes, note}
Every frame     {"type": "frame", frame, t, fish, pods, silent, delay}
    fish    [[id, x, y, z, heard (0/1), length], ...]     metres, z up, water surface at 0
    pods    [[x, y], ...]
    delay   s from the last echo of this frame to the finished picture (not yet sent or drawn)
Every frame on a live screen, and about once per second in a recording, also carries:
    bottom      n * n heights in cm, row by row (x first), whole numbers
    seen        n * n characters, "1" = measured
    material    k * k digits, index into classes; absent until bottom types are known
    structure   [[x, y, z], ...]
"""
import numpy as np

CLASSES = ["mud", "sand", "gravel", "rock", "branches"]


def hello(mapper, note=""):
    return dict(type="hello", format="opensonar-live/1", half=mapper.half, n=len(mapper.axis),
                k=int(round(2 * mapper.half / mapper.feat_cell)), frame_rate=mapper.cfg.frame_rate,
                classes=CLASSES, note=note)


def message(view, delay, slow):
    r = lambda v, d=2: round(float(v), d)
    m = dict(type="frame", frame=view.frame, t=r(view.t), delay=r(delay, 3),
             fish=[[f["id"], *(r(v) for v in f["xyz"]), int(f["heard"]), r(f["length_guess"])]
                   for f in view.fish],
             pods=[[r(v) for v in view.pods[p][:2]] for p in sorted(view.pods)], silent=view.silent)
    if slow and view.surface is not None:
        m["bottom"] = np.rint(view.surface * 100).astype(int).ravel().tolist()
        m["seen"] = "".join("1" if v else "0" for v in view.seen.ravel())
        m["structure"] = np.round(view.structure, 2).tolist()
        if view.material is not None:
            m["material"] = "".join(str(int(v)) for v in view.material.ravel())
    return m


class DelayMeter:
    """How late each picture is, if echoes arrive on time and one processor core does the work.

    Work can only start when the echo is there and the work before it is done, so a slow
    stretch pushes everything behind it back until it has been caught up.
    """

    def __init__(self):
        self.free = 0.0

    def ping(self, arrived, seconds):
        self.free = max(self.free, arrived) + seconds
        return self.free - arrived
