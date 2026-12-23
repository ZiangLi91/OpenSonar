"""python xray/make_scene.py results/scene_2003.json   -> xray/scene.json

只留透视画面用得到的部分，去掉模拟器的标准答案（truth），免得画面不小心用到它。
"""
import json
import sys
from pathlib import Path

s = json.loads(Path(sys.argv[1]).read_text())
assert s["format"] == "opensonar-scene/1"
keep = ("format", "seed", "frame_rate", "n_frames", "half", "classes", "axis", "class_axis", "sonar")
out = Path(__file__).with_name("scene.json")
out.write_text(json.dumps({k: s[k] for k in keep}, separators=(",", ":")))
print(out, out.stat().st_size)
