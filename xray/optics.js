// 透视画面用到的几何计算，不碰画面，浏览器和 Node 都能用。
// 坐标：米，x 向右，y 向前（离岸越来越远），z 向上，水面 z = 0。
(function (root) {
'use strict';
const N_WATER = 1.333;

// 人眼在水面上方 h，水下一点在水面下 d、水平距离 R。
// 光从这一点出来，在离人水平距离 r 的水面处拐弯，再进眼睛。返回 r。
// app.js 的顶点着色器里有同样的一段，改这里要一起改。
function bendPoint(h, d, R, n = N_WATER) {
  let lo = 0, hi = R;
  for (let i = 0; i < 40; i++) {
    const m = (lo + hi) / 2;
    if (m / Math.hypot(m, h) < n * (R - m) / Math.hypot(R - m, d)) lo = m; else hi = m;
  }
  return (lo + hi) / 2;
}

// 水下的点 p 在人眼 eye 看来在哪。落在拐弯后的视线上，远近顺序不变。
function apparent(eye, p, n = N_WATER) {
  if (p[2] >= 0) return p.slice();
  const vx = p[0] - eye[0], vy = p[1] - eye[1], R = Math.hypot(vx, vy);
  if (R < 1e-6) return p.slice();
  const r = bendPoint(eye[2], -p[2], R, n);
  const s = [eye[0] + vx / R * r, eye[1] + vy / R * r, 0];
  const a = Math.hypot(r, eye[2]), below = Math.hypot(R - r, p[2]);
  return [0, 1, 2].map(i => s[i] + (s[i] - eye[i]) / a * below);
}

// 从 eye 沿 dir 看出去，碰到水面的位置 [x, y]。
// 抬头看天，或者低头不到约 1.15°（远近误差太大）时返回 null。
function hitWater(eye, dir) {
  if (dir[2] > -0.02) return null;
  const t = -eye[2] / dir[2];
  return [eye[0] + dir[0] * t, eye[1] + dir[1] * t];
}

// 手机离水面 h，看水面上水平距离 d 的一点：上下歪 1° 时，准星在水面上滑开多少。
function slipPerDegree(h, d) { return (d * d + h * h) / h * Math.PI / 180; }

// 手机姿态（deviceorientation 事件，角度）-> 镜头朝向四元数 [x, y, z, w]，世界 z 向上。
// 镜头看向手机背面（设备 -z），yaw 是对准时算出的水平转角（弧度）。
function cameraQuat(alpha, beta, gamma, screenAngle, yaw) {
  const k = Math.PI / 360, z = (a) => [0, 0, Math.sin(a), Math.cos(a)];
  let q = z(yaw / 2);
  q = mul(q, z(alpha * k));
  q = mul(q, [Math.sin(beta * k), 0, 0, Math.cos(beta * k)]);
  q = mul(q, [0, Math.sin(gamma * k), 0, Math.cos(gamma * k)]);
  return mul(q, z(-screenAngle * k));
}
function mul(a, b) {
  return [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
          a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
          a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
          a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
}
function rotate(q, v) {
  const r = mul(mul(q, [v[0], v[1], v[2], 0]), [-q[0], -q[1], -q[2], q[3]]);
  return [r[0], r[1], r[2]];
}

// 准星先后对准水面上两个已知位置 p1、p2。g1、g2 是按估计高度 h 算出的落点，
// 以手机脚下为原点、手机自己的水平方向为准。算出手机真正的位置、转角和高度。
function solveTwoMarks(g1, g2, p1, p2, h) {
  const gx = g2[0] - g1[0], gy = g2[1] - g1[1], px = p2[0] - p1[0], py = p2[1] - p1[1];
  const measured = Math.hypot(gx, gy);
  if (measured < 1e-6) return null;
  const scale = Math.hypot(px, py) / measured;
  const yaw = Math.atan2(py, px) - Math.atan2(gy, gx);
  return { ...solveOneMark([g1[0] * scale, g1[1] * scale], p1, yaw), h: h * scale, scale };
}
// 只对一个点：转角 yaw 已知，算手机位置。
function solveOneMark(g, p, yaw) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { x: p[0] - (c * g[0] - s * g[1]), y: p[1] - (s * g[0] + c * g[1]), yaw };
}

// 落点相对靶子：far > 0 是抛远了，right > 0 是偏右（从抛的人看）。
function miss(from, target, land) {
  const dx = target[0] - from[0], dy = target[1] - from[1], d = Math.hypot(dx, dy) || 1;
  const ex = land[0] - target[0], ey = land[1] - target[1];
  return { far: (ex * dx + ey * dy) / d, right: (ex * dy - ey * dx) / d, total: Math.hypot(ex, ey) };
}

// 选靶子：周围 1 米内声呐听到鱼的次数最多，并且离疑似障碍至少 clear 米。
// 这只是“这 20 秒里鱼在哪”，不是上鱼概率。
function pickTargets(sonar, half, count = 3, clear = 0.7) {
  const snags = sonar.structure.filter(p => p[3] >= 3), found = [];
  const pts = sonar.fish.flatMap(f => f.xyz);
  for (let x = -half + 1; x <= half - 1; x += 0.5) for (let y = -half + 1; y <= half - 1; y += 0.5) {
    const near = pts.filter(p => Math.hypot(p[0] - x, p[1] - y) < 1);
    if (!near.length || snags.some(p => Math.hypot(p[0] - x, p[1] - y) < clear)) continue;
    found.push({ x, y, heard: near.length, depth: -near.reduce((s, p) => s + p[2], 0) / near.length });
  }
  found.sort((a, b) => b.heard - a.heard);
  const out = [];
  for (const f of found) if (out.length < count && out.every(o => Math.hypot(o.x - f.x, o.y - f.y) >= 2)) out.push(f);
  return out;
}

// 视频长边视角（度）-> 画面铺满屏幕后，屏幕竖直方向的视角（度）。
function screenFov(longFov, videoW, videoH, screenW, screenH) {
  const f = Math.max(videoW, videoH) / 2 / Math.tan(longFov * Math.PI / 360);
  const zoom = Math.max(screenW / videoW, screenH / videoH);
  return 2 * Math.atan(screenH / 2 / (f * zoom)) * 180 / Math.PI;
}
// 反过来：同一个东西先在准星上，再转手机让它到离中心 px 像素处，中间转了 angle 弧度。
function longFovFrom(angle, px, videoW, videoH, screenW, screenH) {
  const f = px / Math.tan(angle) / Math.max(screenW / videoW, screenH / videoH);
  return 2 * Math.atan(Math.max(videoW, videoH) / 2 / f) * 180 / Math.PI;
}

// 世界方向 ray 在镜头 q 的画面里比中心高多少（弧度，按竖直方向算；左右偏开不影响）。
function riseInView(q, ray) { const d = rotate([-q[0], -q[1], -q[2], q[3]], ray); return Math.atan2(d[1], -d[2]); }

const api = { N_WATER, bendPoint, apparent, hitWater, slipPerDegree, cameraQuat, rotate, solveTwoMarks, solveOneMark,
  miss, pickTargets, screenFov, longFovFrom, riseInView };
if (typeof module === 'object') module.exports = api; else root.Optics = api;
})(this);
