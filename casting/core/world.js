// 模拟的“真实世界”。控制器看不到这里的任何真值，只收到磁铁计数。
import { AIR, LINE_CF, SPOOL, TICK, release, step } from './physics.js';
import { flySmart } from './brake.js';
import { MAGNETS } from './reel.js';

export function rng(seed) {
  let a = seed >>> 0;
  const u = () => { a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  return { u, n: () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u()), range: (a, b) => a + (b - a) * u() };
}

// 风阻面积（迎风面积 × 阻力系数）全部是假设值，没有量过实物
export const LURES = {
  minnow: { name: '米诺', m: 0.010, CdA: 3.2e-4 },
  vib: { name: 'VIB', m: 0.014, CdA: 2.2e-4 },
  spoon: { name: '亮片', m: 0.010, CdA: 2.0e-4 },
  jig: { name: '铅头软饵', m: 0.007, CdA: 2.4e-4 },
  popper: { name: '波爬', m: 0.012, CdA: 4.5e-4 },
  spinner: { name: '复合亮片', m: 0.014, CdA: 7.0e-4 },
};
const LAG = 2; // 刹车实际晚几拍（每拍 10 毫秒），假设值
export const LIMIT = 0.4; // 线杯上松出超过这么多米，就算炸线，假设值

/** 一套装备固定不变的偏差：线径读数、刹车力度、摩擦、线的风阻都和标称值不完全一样。 */
export const makeGear = R => ({
  radius: 1 + 0.01 * R.n(), brake: 1 + 0.05 * R.n(), friction: Math.exp(0.3 * R.n()), lineCf: LINE_CF * Math.exp(0.3 * R.n()),
});

/** 人这一竿实际抛出来的样子：速度和角度都有手抖。 */
export const makeThrow = (R, v, theta) => ({ v0: v * (1 + 0.05 * R.n()), theta: theta + 3 * Math.PI / 180 * R.n() });

/** 想自然飞到 dist（只防炸线、无阵风）需要的出手速度。 */
export function speedFor(dist, p, theta, h, w, sd = 0) {
  let lo = 5, hi = 60;
  for (let i = 0; i < 18; i++) { const v = (lo + hi) / 2; if (flySmart(release(v, theta, h), p, w, 0, sd).x < dist) lo = v; else hi = v; }
  return (lo + hi) / 2;
}

/**
 * 抛一竿。bow：线在空中有弧度，放出的线比饵飞的路长 0 到 5%，假设值。只影响读数。
 * reel 只通过 onTick(count) 和这个世界打交道。
 */
export function cast({ lure, gear, toss, wind, h, reel, R, keep = false }) {
  const spool = { ...SPOOL, rFull: SPOOL.rFull * gear.radius, rBarrel: SPOOL.rBarrel * gear.radius, friction: SPOOL.friction * gear.friction };
  const perCast = Math.exp(0.06 * R.n()), phase = R.u(), bow = 1 + Math.max(0, 0.02 + 0.015 * R.n()), sub = 5, dt = TICK / sub;
  const gustSd = 0.3 + 0.15 * Math.abs(wind);
  let q = release(toss.v0, toss.theta, h), wob = R.n() * 0.1, gust = R.n() * gustSd, slack = 0, tau = 0;
  const queue = Array(LAG).fill(0);
  const path = [];
  while (q.y > 0 && q.t < 15) {
    queue.push(reel.onTick(Math.floor(q.phi * bow / (2 * Math.PI) * MAGNETS + phase)));
    tau = queue.shift() * gear.brake; // 刹车晚 LAG 拍才起作用
    if (keep) path.push({ t: q.t, x: q.x, y: q.y, vl: q.vl, v: Math.hypot(q.vx, q.vy), rpm: q.vl / SPOOL.rFull * 60 / (2 * Math.PI), F: tau / SPOOL.rFull, slack: q.L - q.s });
    wob += -wob * TICK / 0.15 + 0.1 * Math.sqrt(2 * TICK / 0.15) * R.n();
    gust += -gust * TICK / 0.5 + gustSd * Math.sqrt(2 * TICK / 0.5) * R.n();
    const p = { m: lure.m, CdA: lure.CdA * perCast * Math.exp(wob), lineCf: gear.lineCf, spool };
    for (let k = 0; k < sub && q.y > 0; k++) {
      const last = q; q = step(q, p, wind + gust, tau, dt);
      slack = Math.max(slack, q.L - q.s);
      if (q.y <= 0) { const f = last.y / (last.y - q.y); q = { ...q, x: last.x + f * (q.x - last.x), y: 0, t: last.t + f * dt }; }
    }
  }
  if (keep) path.push({ ...path.at(-1), t: q.t, x: q.x, y: 0 });
  return { x: q.x, t: q.t, v: Math.hypot(q.vx, q.vy), slack, backlash: slack > LIMIT, path };
}
export { AIR };
