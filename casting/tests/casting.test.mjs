import test from 'node:test';
import assert from 'node:assert/strict';
import { G, LINE_CF, SPOOL, angleToLine, inertiaAt, radiusAt, release, step } from '../core/physics.js';
import { fly, flySmart, solveBrake, maxForce } from '../core/brake.js';
import { freshBelief } from '../core/learn.js';
import { Reel } from '../core/reel.js';
import { LURES, cast, makeGear, rng } from '../core/world.js';

const lure = LURES.minnow, p = { m: lure.m, CdA: lure.CdA, lineCf: LINE_CF, spool: SPOOL };
const calm = { u: () => 0.5, n: () => 0, range: (a, b) => (a + b) / 2 };
const gear0 = makeGear(calm), rad = Math.PI / 180;

test('没有空气、线和刹车时，和抛物线公式一致', () => {
  const none = { ...SPOOL, J0: 0, lineMu: 0, friction: 0 }, v = 25, a = 30 * rad, h = 2;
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
  assert.ok(Math.abs((e0 - energy(q)) / lost - 1) < 0.05); // 模型没算线层变薄带来的小项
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
