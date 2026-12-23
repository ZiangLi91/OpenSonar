"""Bottom map from a Ping2 (or another sonar that sends the same profile message).

    python scripts/ping2.py --demo 2003                         # no hardware: simulated sonar
    python scripts/ping2.py --port /dev/tty.usbserial-XXXX      # needs: pip install pyserial
    python scripts/ping2.py --file recording.bin --spots spots.txt

With a sonar: hold it at the surface, type where it is and press Enter:
    1.5 -2          metres east and north of a point you choose (rope marks are fine)
    1.5 -2 hard     the same, and you know the bottom here is hard (or: soft)
    done            write the map
The Ping2 manual does not say how echo strength is scaled, so hard/soft stays "unsure" until
you have named at least 3 hard and 3 soft spots.

--spots has one line per spot, in the order of the recording: x y number_of_pings [hard|soft]
"""
import argparse
import json
import sys
import time
from pathlib import Path
import numpy as np
ROOT = Path(__file__).parents[1]
sys.path.insert(0, str(ROOT))
from opensonar.singlebeam import BottomMap, Hardness, PingReader, analyse, encode_profile, start_streaming

PINGS = 15                 # per spot


def at_spot(profiles):
    """One reading for a spot: the ping with the middle depth."""
    good = [q for q in map(analyse, profiles) if np.isfinite(q.depth)]
    return sorted(good, key=lambda q: q.depth)[len(good) // 2] if good else None


def finish(spots, path):
    """spots: (x, y, reading, None | "hard" | "soft")"""
    known = [(q, l == "hard") for *_, q, l in spots if l]
    hardness = Hardness()
    if sum(h for _, h in known) >= 3 and sum(not h for _, h in known) >= 3:
        hardness.fit([q for q, _ in known], [h for _, h in known])
    else:
        print("软硬没有判断：还没有各 3 个以上已知的硬底和软底位置")
    if len({q.gain for *_, q, _ in spots}) > 1:
        print("注意：增益中途变过，回声强度不能互相比较，软硬结果不可靠")
    half = max(6.0, float(np.ceil(max(max(abs(x), abs(y)) for x, y, *_ in spots) + 1)))
    m = BottomMap(half, hardness=hardness)
    for x, y, q, _ in spots: m.add(x, y, q)
    path.parent.mkdir(exist_ok=True)
    path.write_text(json.dumps(m.scene(path.stem)))
    print(f"写好了 {path}，{len(m.spots)} 个位置")
    return m


def demo(seed):
    from opensonar.config import SonarConfig
    from opensonar.simulate import Simulator, single_beam_profile
    from opensonar.world import make_world
    world = make_world(seed, 5)
    sim, rng = Simulator(world, SonarConfig(), seed=seed), np.random.default_rng(seed)
    reader, spots = PingReader(), []
    for x in np.linspace(-5, 5, 9):
        for y in np.linspace(-5, 5, 9):
            wire = b"".join(encode_profile(single_beam_profile(sim, x, y, rng)) for _ in range(3))
            spots.append((x, y, at_spot(reader.feed(wire)), None))
    m = finish([s for s in spots if s[2]], ROOT / f"results/scene_singlebeam_{seed}.json")
    h, seen = m.surface()
    X, Y = np.meshgrid(m.axis, m.axis, indexing="ij")
    print(f"81 个位置，水底平均误差 {np.abs(h - world.height_at(X, Y))[seen].mean() * 100:.0f} cm（模拟）")


def from_file(a):
    reader = PingReader()
    profiles = reader.feed(Path(a.file).read_bytes())
    print(f"读到 {len(profiles)} 次回声，{reader.bad} 个坏包")
    spots, i = [], 0
    for line in Path(a.spots).read_text().splitlines():
        if not line.strip(): continue
        x, y, n, *label = line.split()
        q, i = at_spot(profiles[i:i + int(n)]), i + int(n)
        if q: spots.append((float(x), float(y), q, label[0] if label else None))
    if i != len(profiles):
        sys.exit(f"spots 里一共写了 {i} 次回声，录音里有 {len(profiles)} 次，对不上")
    finish(spots, Path(a.out))


def from_sonar(a):
    import serial
    link, reader, spots = serial.Serial(a.port, 115200, timeout=.2), PingReader(), []
    link.write(start_streaming())
    while (line := input("位置 x y [hard|soft]，或 done：").strip()) != "done":
        try:
            x, y, *label = line.split()
            x, y = float(x), float(y)
            if label and label[0] not in ("hard", "soft"): raise ValueError
        except ValueError:
            print("没看懂，例子：1.5 -2 hard"); continue
        link.reset_input_buffer()
        got, stop = [], time.time() + 10
        while len(got) < PINGS and time.time() < stop:
            got += reader.feed(link.read(4096))
        q = at_spot(got)
        if q is None:
            print("没有听到水底，检查探头是否在水里、线是否接好"); continue
        spots.append((x, y, q, label[0] if label else None))
        print(f"水深 {q.depth:.2f} 米（声呐自己说 {got[-1].distance:.2f} 米）")
    if spots: finish(spots, Path(a.out))


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--demo", type=int)
    ap.add_argument("--port")
    ap.add_argument("--file")
    ap.add_argument("--spots")
    ap.add_argument("--out", default=str(ROOT / "results/scene_ping2.json"))
    a = ap.parse_args()
    if a.demo is not None: demo(a.demo)
    elif a.file and a.spots: from_file(a)
    elif a.port: from_sonar(a)
    else: ap.error("用 --demo、--port，或 --file 加 --spots")
