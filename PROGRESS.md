# 交接 · 2026-12-24
README c1b03ef 记录的模拟基线为 5 浮标、200 kHz、8×8 接收阵列、5 轮/秒。离线 16 池底形平均误差 4.8 cm，匹配鱼定位误差中位数 7 cm。实时 4 池听到鱼平均 39%。无实水验证。本次未复跑。
下一步先查 docs、xray、platform 和 opensonar/stream.py 既有实现。运行 python -m pytest -q tests。用固定目标和已知头部旋转验证世界坐标对齐，记录漂移与端到端延时。另测贴底鱼漏检。
