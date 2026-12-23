import test from 'node:test';
import assert from 'node:assert/strict';
import { G, LINE_CF, SPOOL, angleToLine, inertiaAt, radiusAt, release, step } from '../core/physics.js';
import { fly, flySmart, planDial, solveBrake, maxForce } from '../core/brake.js';
import { freshBelief } from '../core/learn.js';
import { DELAY, Reel } from '../core/reel.js';
import { LURES, cast, makeGear, rng } from '../core/world.js';

const lure = LURES.minnow, p = { m: lure.m, CdA: lure.CdA, lineCf: LINE_CF, spool: SPOOL };
const calm = { u: () => 0.5, n: () => 0, range: (a, b) => (a + b) / 2 };
const gear0 = makeGear(calm), rad = Math.PI / 180;

test('没有空气、线和刹车时，和抛物线公式一致', () => {
  const none = { ...SPOOL, J0: 0, lineMu: 0, friction: 0, rBarrel: SPOOL.rFull }, v = 25, a = 30 * rad, h = 2;
  const q = fly(release(v, a, h), { m: 0.01, CdA: 0, lineCf: 0, spool: none }, 0, () => 0);
  const t = (v * Math.sin(a) + Math.sqrt((v * Math.sin(a)) ** 2 + 2 * G * h)) / G;
  assert.ok(Math.abs(q.x - v * Math.cos(a) * t) < 0.02);
  assert.ok(Math.abs(q.t - t) < 0.002);
});
test('满线和空杯的转动惯量对得上 OpenSpool 的结果', () => {
  assert.ok(Math.abs(inertiaAt(SPOOL, 0) / 15.806e-7 - 1) < 0.01);
  assert.ok(Math.abs(inertiaAt(SPOOL, SPOOL.capacity) / 9.735e-7 - 1) < 1e-6);
});
test('转角换出线长度，等于半径对转角的积分', () => {
  let L = 0; const d = 0.05;
  for (let phi = 0; phi < 2500; phi += d) L += radiusAt(SPOOL, L + radiusAt(SPOOL, L) * d / 2) * d;
  assert.ok(Math.abs(angleToLine(SPOOL, 2500) - L) < 0.01);
});
test('线绷紧时，能量减少量等于风阻、刹车和摩擦做的功', () => {
  let q = release(25, 0.5, 2); const tau = 2e-3, dt = 1e-3;
  const energy = q => 0.5 * (p.m + SPOOL.lineMu * q.L) * q.vl ** 2 + 0.5 * inertiaAt(SPOOL, q.L) * (q.vl / radiusAt(SPOOL, q.L)) ** 2 + p.m * G * q.y;
  const e0 = energy(q); let lost = 0;
  while (q.t < 1) {
    const v = q.vl, r = radiusAt(SPOOL, q.L);
    lost += dt * v * (0.6 * p.CdA * v * v + 0.6 * LINE_CF * Math.PI * SPOOL.lineD * q.L * v * v + (tau + SPOOL.friction) / r);
    q = step(q, p, 0, tau, dt);
  }
  assert.ok(q.taut);
  assert.ok(Math.abs((e0 - energy(q)) / lost - 1) < 0.005);
});
test('刹车越大落得越近，解出的刹车正好落在靶上', () => {
  const land = X => flySmart(release(26, 0.5, 2), p, 0, X).x;
  const xs = [0, 0.05, 0.1, 0.2, 0.4].map(land);
  xs.forEach((x, i) => i && assert.ok(x <= xs[i - 1] + 1e-9));
  const s = solveBrake(land, xs[0] * 0.75, maxForce(p));
  assert.ok(s.reach && Math.abs(land(s.value) - xs[0] * 0.75) < 0.05);
  assert.equal(solveBrake(land, xs[0] + 5, maxForce(p)).reach, false);
});
test('完全不刹会炸线，智能刹车不会', () => {
  const off = { onTick: () => 0 }, toss = { v0: 28, theta: 0.5 }, set = { lure, gear: gear0, toss, wind: 0, h: 2, R: calm };
  assert.ok(cast({ ...set, reel: off }).backlash);
  const reel = new Reel({ m: lure.m, spool: SPOOL, lineCf: LINE_CF, target: 28, belief: freshBelief() });
  const r = cast({ ...set, reel });
  assert.ok(!r.backlash && Math.abs(r.x - 28) < 2);
});
test('抛五竿之后，风阻估得比一开始准', () => {
  const heavy = { ...lure, CdA: 6e-4 }; let belief = freshBelief();
  const off = b => Math.abs(Math.exp(b.logA.mean) / heavy.CdA - 1), before = off(belief), R = rng(5);
  for (let i = 0; i < 5; i++) {
    const reel = new Reel({ m: heavy.m, spool: SPOOL, lineCf: LINE_CF, mode: 'safe', belief });
    cast({ lure: heavy, gear: gear0, toss: { v0: 24 + i, theta: 0.5 }, wind: 0, h: 2, reel, R }); belief = reel.onLand();
  }
  assert.ok(off(belief) < 0.2 && off(belief) < before);
});
test('控制器只看计数：同样的计数，真实饵不同，刹车也完全相同', () => {
  const make = () => new Reel({ m: 0.01, spool: SPOOL, lineCf: LINE_CF, target: 25, belief: freshBelief() });
  const log = [], first = make();
  cast({ lure, gear: gear0, toss: { v0: 26, theta: 0.5 }, wind: 1, h: 2, R: rng(3), reel: { onTick: n => { const tau = first.onTick(n); log.push([n, tau]); return tau; } } });
  const second = make();
  for (const [n, tau] of log) assert.equal(second.onTick(n), tau);
});
test('没有摩擦的空转线杯，转速不变，出线随半径变小而变慢', () => {
  const S = { ...SPOOL, friction: 0 }; let q = { ...release(28, 0.5, 2), taut: false, L: 1, s: 0, vx: 0.01, vy: 0 };
  const w0 = q.vl / radiusAt(S, q.L);
  while (q.L < 30) q = step(q, { ...p, spool: S, CdA: 0 }, 0, 0, 1e-3);
  assert.ok(Math.abs(q.vl / radiusAt(S, q.L) / w0 - 1) < 1e-3);
});
test('靶子快够不着时，定档也不会为了够远而炸线', () => {
  const belief = { casts: 5, logA: { mean: Math.log(lure.CdA), var: 0.01 }, theta: { mean: 30 * rad, var: 1e-3 } };
  for (const target of [27, 29, 31, 33]) {
    const reel = new Reel({ m: lure.m, spool: SPOOL, lineCf: LINE_CF, h: 2, target, mode: 'dial', belief, expectV: 25 });
    assert.ok(!cast({ lure, gear: gear0, toss: { v0: 25, theta: 30 * rad }, wind: 0, h: 2, reel, R: calm }).backlash, `${target} 米`);
  }
  assert.equal(planDial(release(25, 30 * rad, 2), p, 0, 60).reach, false);
});
test('松线量不随步长明显变化', () => {
  const run = dt => { let q = release(28, 0.5, 2), m = 0; while (q.y > 0) { q = step(q, p, 0, 5e-4, dt); m = Math.max(m, q.L - q.s); } return m; };
  assert.ok(run(5e-4) > 0.05 && Math.abs(run(2e-3) / run(5e-4) - 1) < 0.03, `${run(2e-3)} ${run(5e-4)}`);
});
test('顺着线吹的风会减小鱼线的风阻', () => {
  const bare = { ...p, CdA: 0 }, at = w => { let q = release(30, 0.3, 2); while (q.t < 1) q = step(q, bare, w, 2e-3, 1e-3); return q.vl; };
  assert.ok(at(5) > at(0) && at(0) > at(-5));
});
test('学饵时按刹车真正起作用的时刻重放', () => {
  const reel = new Reel({ m: lure.m, spool: SPOOL, lineCf: LINE_CF, mode: 'safe', belief: freshBelief() }), sent = [];
  cast({ lure, gear: gear0, toss: { v0: 25, theta: 0.5 }, wind: 0, h: 2, R: calm, reel: { onTick: n => { const t = reel.onTick(n); sent.push(t); return t; } } });
  assert.deepEqual(reel.taus.slice(DELAY), sent);
});
