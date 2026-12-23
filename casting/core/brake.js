// 刹车规则和落点预测。
import { TICK, forces, radiusAt, step } from './physics.js';

/**
 * 刚好不松线的刹车（力，N），再留余量。饵减速时，线杯也得跟着减。
 * sd 是对风阻还有多没把握（ln 的标准差）：越没把握，防炸线刹得越重。
 */
export function safeForce(q, p, w, sd = 0) {
  const f = forces(q, p, w, 0);
  return Math.max(0, 1.35 * Math.exp(sd) * -f.Je * f.Fu / f.M - f.K) + 0.015;
}

/** 智能刹车：不低于防炸线的下限；X 是为了落到靶子额外要的恒定刹车力。饵很慢时放开，免得半空拽停。 */
export function smartTorque(q, p, w, X, sd = 0) {
  const ease = Math.min(1, Math.max(0, (q.vl - 2) / 3));
  const r = radiusAt(p.spool, q.L);
  return Math.min(p.spool.tauMax, Math.max(safeForce(q, p, w, sd), X * ease) * r);
}

/** 普通磁刹：力矩和转速成正比，档位 c 抛之前就定死。 */
export const dialTorque = (q, p, c) =>
  Math.min(p.spool.tauMax, c * q.vl / radiusAt(p.spool, q.L));

/** 从状态 q 飞到落水。rule(q) 给出刹车力矩。 */
export function fly(q, p, w, rule, keep) {
  for (let i = 0; i < 1500 && q.y > 0; i++) {
    const last = q;
    q = step(q, p, w, rule(q), TICK);
    if (q.y <= 0) { // 插值到水面
      const f = last.y / (last.y - q.y);
      q = { ...q, x: last.x + f * (q.x - last.x), y: 0, t: last.t + f * TICK };
    }
    keep?.push(q);
  }
  return q;
}
export const flySmart = (q, p, w, X, sd = 0) => fly(q, p, w, s => smartTorque(s, p, w, X, sd));

/** 刹车越大落得越近，所以用二分法。land(b) 是刹车 b 时的落点。 */
export function solveBrake(land, target, hi, n = 14) {
  if (land(0) <= target) return { value: 0, reach: false };
  let lo = 0;
  if (land(hi) > target) return { value: hi, reach: true };
  for (let i = 0; i < n; i++) { const m = (lo + hi) / 2; if (land(m) > target) lo = m; else hi = m; }
  return { value: (lo + hi) / 2, reach: true };
}
/** 抛之前定档。q 是预计的出手状态。档位不能低于出手瞬间防炸线要的力，所以太远的靶子会够不着。 */
export function planDial(q, p, w, target, sd = 0) {
  const r = radiusAt(p.spool, 0), floor = Math.min(DIAL_MAX, safeForce(q, p, w, sd) * r * r / q.vl);
  const land = c => fly(q, p, w, s => dialTorque(s, p, c)).x;
  const s = solveBrake(c => land(floor + c), target, DIAL_MAX - floor), value = floor + s.value;
  return { value, reach: s.reach, land: land(value) };
}
export const maxForce = p => p.spool.tauMax / p.spool.rFull;
export const DIAL_MAX = 6e-6; // 档位 10 对应的磁刹系数 N·m·s，假设值
