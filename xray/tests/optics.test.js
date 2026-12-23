// node --test xray/tests/
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const O = require('../optics.js');
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} != ${b} (±${tol})`);

test('拐弯处满足折射定律', () => {
  for (const [h, d, R] of [[1.6, 3, 8], [1.6, 0.4, 14], [0.2, 0.5, 1], [3, 4.5, 2]]) {
    const r = O.bendPoint(h, d, R);
    near(r / Math.hypot(r, h), O.N_WATER * (R - r) / Math.hypot(R - r, d), 1e-7);
  }
});
test('垂直往下看，深度看起来约是真实的四分之三', () => {
  const eye = [0, 0, 2], x = 0.01, a = O.apparent(eye, [x, 0, -3]);
  const slope = a[0] / (eye[2] - a[2]);          // 看到的方向
  near(x / slope - eye[2], 3 / O.N_WATER, 1e-3); // 按这个方向倒推出的视深
});
test('折射率为 1 时不拐弯，水面上的点不动', () => {
  const p = [2, 7, -3];
  O.apparent([0, -1, 1.6], p, 1).forEach((v, i) => near(v, p[i], 1e-6));
  assert.deepEqual(O.apparent([0, 0, 1.6], [1, 2, 0.1]), [1, 2, 0.1]);
});
test('折射让水下的东西看起来更高', () => {
  const eye = [0, 0, 1.6], p = [0, 8, -3], a = O.apparent(eye, p);
  assert.ok((a[2] - eye[2]) / a[1] > (p[2] - eye[2]) / p[1]);
});
test('手机姿态：平放看正下方，竖直看水平方向', () => {
  const f = (...a) => O.rotate(O.cameraQuat(...a), [0, 0, -1]);
  f(0, 0, 0, 0, 0).forEach((v, i) => near(v, [0, 0, -1][i]));
  f(0, 90, 0, 0, 0).forEach((v, i) => near(v, [0, 1, 0][i]));
  f(90, 90, 0, 0, 0).forEach((v, i) => near(v, [-1, 0, 0][i]));      // alpha 逆时针为正
  f(0, 90, 0, 0, -Math.PI / 2).forEach((v, i) => near(v, [1, 0, 0][i]));
  // 横屏：screenAngle 90 时，设备 -x 朝上，画面的“上”仍是世界的上
  const up = O.rotate(O.cameraQuat(0, 0, -90, 90, 0), [0, 1, 0]);
  near(up[2], 1);
});
test('对两个标记能找回手机位置、转角和高度', () => {
  const eye = [1.2, -7, 1.75], yaw = 0.8, p1 = [-3, -3], p2 = [3, -3], guess = 1.4;
  const seen = p => { // 按猜的高度，手机自己坐标里的落点
    const x = (p[0] - eye[0]) * guess / eye[2], y = (p[1] - eye[1]) * guess / eye[2];
    return [Math.cos(yaw) * x + Math.sin(yaw) * y, -Math.sin(yaw) * x + Math.cos(yaw) * y];
  };
  const s = O.solveTwoMarks(seen(p1), seen(p2), p1, p2, guess);
  near(s.x, eye[0]); near(s.y, eye[1]); near(s.h, eye[2]); near(s.yaw, yaw);
});
test('歪 1° 的滑动量和直接算的一致', () => {
  const h = 1.6, d = 5, a = Math.atan2(h, d), e = 0.01 * Math.PI / 180;
  near(O.slipPerDegree(h, d), (h / Math.tan(a - e) - h / Math.tan(a + e)) / 0.02, 1e-3);
});
test('落点偏差：远近和左右', () => {
  const m = O.miss([0, -8], [0, 0], [-0.5, 1]);
  near(m.far, 1); near(m.right, -0.5);
  const n = O.miss([-8, 0], [0, 0], [0, -0.5]); near(n.right, 0.5);
});
test('视角换算来回一致', () => {
  const [vw, vh, sw, sh] = [1080, 1920, 390, 844], v = O.screenFov(62, vw, vh, sw, sh);
  const px = 0.7 * sh / 2, angle = Math.atan(0.7 * Math.tan(v * Math.PI / 360));
  near(O.longFovFrom(angle, px, vw, vh, sw, sh), 62, 1e-6);
});
test('校准视角时左右转偏了也不影响结果', () => {
  const [vw, vh, sw, sh] = [1920, 1080, 844, 390], half = O.screenFov(62, vw, vh, sw, sh) * Math.PI / 360;
  const f = sh / 2 / Math.tan(half), px = 0.7 * sh / 2;
  for (const side of [0, 42, 127]) {        // 东西落在黄线上，但偏右 side 像素
    const q = O.cameraQuat(20, 0, -80, 90, 0.3), n = Math.hypot(side, px, f);
    const ray = O.rotate(q, [side / n, px / n, -f / n]);
    near(O.longFovFrom(O.riseInView(q, ray), px, vw, vh, sw, sh), 62, 1e-6);
  }
});
test('靶子避开疑似障碍，而且附近真的听到过鱼', () => {
  const S = JSON.parse(fs.readFileSync(path.join(__dirname, '../scene.json')));
  assert.equal(S.format, 'opensonar-scene/1');
  assert.ok(!('truth' in S), '透视画面不该带模拟器的答案');
  const T = O.pickTargets(S.sonar, S.half);
  assert.ok(T.length >= 2);
  for (const t of T) {
    assert.ok(t.heard > 0);
    assert.ok(S.sonar.structure.filter(p => p[3] >= 3).every(p => Math.hypot(p[0] - t.x, p[1] - t.y) >= 0.7));
  }
});
