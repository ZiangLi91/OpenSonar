"""Live picture in the browser, or a recording of it, from simulated echoes.

    python scripts/live.py --seed 2003 --seconds 60                 # open http://localhost:8000
    python scripts/live.py --seed 2003 --seconds 60 --record viewer/session.json

Simulating is slower than real time, so the echoes are made first and then fed to the mapper
at the speed at which a real sonar would deliver them. Real hardware: replace `echoes` by a
generator of Ping objects.
"""
import os
for v in ("NUMBA_NUM_THREADS", "OPENBLAS_NUM_THREADS"): os.environ.setdefault(v, "1")
import argparse
import json
import queue
import sys
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from multiprocessing import Pool
from pathlib import Path
import numpy as np
ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT))
from opensonar import beamform, classify
from opensonar.config import SonarConfig
from opensonar.live import LiveMapper
from opensonar.simulate import Simulator
from opensonar.stream import DelayMeter, hello, message
from opensonar.world import make_world

beamform.WORKERS = 1
NOTE = "回声来自模拟，不是真实水域"


def simulate(job):
    seed, frames, first, last, mount, wander = job
    sim = Simulator(make_world(seed, frames), SonarConfig(), seed=seed, mount_error=mount,
                    wander=wander, noise_seed=first)
    return [sim.ping(p, f) for f in range(first, last) for p in range(5)]


def echoes(a):
    frames = int(a.seconds * SonarConfig().frame_rate)
    cuts = list(range(0, frames, 25)) + [frames]
    jobs = [(a.seed, frames, x, y, a.mount_error, a.wander) for x, y in zip(cuts, cuts[1:])]
    out = []
    with Pool(os.cpu_count()) as pool:
        for part in pool.imap(simulate, jobs):
            out += part
            print(f"\r正在造回声 {len(out) // 5}/{frames} 帧", end="", flush=True)
    print()
    return out


def run(pings, a, send, paced):
    """Feed the mapper. paced: wait for the moment each echo would really arrive."""
    cfg = SonarConfig()
    model = ROOT / "opensonar/bottom_model.pkl"
    live, meter = LiveMapper(cfg, 5, model=classify.load() if model.exists() else None), DelayMeter()
    listen, begin = 2 * cfg.max_range / cfg.c, time.perf_counter()
    send(hello(live, NOTE))
    for ping in pings:
        due = ping.t + listen
        if paced:
            time.sleep(max(begin + due - time.perf_counter(), 0))
        t = time.perf_counter()
        view = live.add(ping)
        now = time.perf_counter()
        late = now - begin - due if paced else meter.ping(due, now - t)
        if view is not None:
            # a screen gets the bottom with every frame, a recording once per second to stay small
            send(message(view, late, slow=paced or view.frame % 5 == 4))


class Hub:
    """Hands every message to every open browser; late joiners first get the latest picture."""

    def __init__(self):
        self.lock, self.clients, self.hello, self.slow = threading.Lock(), [], None, None

    def send(self, m):
        with self.lock:
            if m["type"] == "hello": self.hello, self.slow = m, None
            if "bottom" in m: self.slow = m
            for q in list(self.clients):
                try: q.put_nowait(m)
                except queue.Full: self.clients.remove(q)      # a stuck browser must not hold us up

    def join(self):
        q = queue.Queue(200)
        with self.lock:
            for m in (self.hello, self.slow):
                if m: q.put(m)
            self.clients.append(q)
        return q


def serve(hub, port):
    class Handler(SimpleHTTPRequestHandler):
        def __init__(self, *args): super().__init__(*args, directory=str(ROOT / "viewer"))
        def log_message(self, *args): pass

        def do_GET(self):
            if self.path == "/":
                self.send_response(302); self.send_header("Location", "/live.html?live"); self.end_headers()
                return
            if self.path != "/stream":
                return super().do_GET()
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()
            q = hub.join()
            try:
                while True:
                    self.wfile.write(f"data: {json.dumps(q.get())}\n\n".encode()); self.wfile.flush()
            except OSError:
                pass

    # this computer only; the picture is not offered to the network
    server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--seed", type=int, default=2003)
    ap.add_argument("--seconds", type=float, default=60)
    ap.add_argument("--mount-error", type=float, default=3.5, help="度，浮标装歪的程度")
    ap.add_argument("--wander", type=float, default=0.0, help="米，浮标漂移")
    ap.add_argument("--port", type=int, default=8000)
    ap.add_argument("--record", help="写成录像文件，不开网页")
    a = ap.parse_args()
    pings = echoes(a)
    if a.record:
        out = []
        run(pings, a, out.append, paced=False)
        lines = (json.dumps(m, separators=(",", ":")) for m in out)
        Path(a.record).write_text("[" + ",\n".join(lines) + "]\n")
        print("写好了", a.record, f"{Path(a.record).stat().st_size / 1e6:.1f} MB")
    else:
        hub = Hub()
        serve(hub, a.port)
        print(f"打开 http://localhost:{a.port} ，按 Ctrl+C 结束")
        try:
            while True:
                run(pings, a, hub.send, paced=True)
                time.sleep(3)
        except KeyboardInterrupt:
            pass
