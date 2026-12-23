// 只从渔轮读数学两件事：这颗饵的风阻，和这个人的出手角度。
// 每一竿拟合出手速度 v0、角度 theta、风阻 ln(CdA)，再把后两项并进长期记忆。
import { TICK, angleToLine, release, step } from './physics.js';

const VAR = { theta: (3 * Math.PI / 180) ** 2, logA: 0.1 ** 2 }; // 每一竿之间本来就有的变化，假设值
// 抛再多竿也不会比这更有把握：线的风阻、弧度这些固定偏差会混进来，多抛消不掉
const FLOOR = [0, (1 * Math.PI / 180) ** 2, 0.1 ** 2];

/** 什么都没学过时：风阻面积猜 3 cm²（可能差一倍），角度猜 30°±8°。 */
export const freshBelief = () => ({
  casts: 0, logA: { mean: Math.log(3e-4), var: 0.6 ** 2 },
  theta: { mean: 30 * Math.PI / 180, var: (8 * Math.PI / 180) ** 2 },
});

/** 磁铁计数换成出线长度。 */
export const countToLine = (spool, n, magnets) => angleToLine(spool, (n + 0.5) * 2 * Math.PI / magnets);

/** 用记录下来的刹车力矩重放一遍，返回每一拍的出线长度和状态。 */
function replay(z, base, w, h, taus) {
  const p = { ...base, CdA: Math.exp(z[2]) }, L = [0];
  let q = release(z[0], z[1], h);
  for (const tau of taus) { q = step(q, p, w, tau, TICK); L.push(q.L); }
  return { q, L, p };
}

/**
 * 最大后验拟合（高斯牛顿法，带阻尼）。
 * line[i] 是第 i 拍的出线读数，taus[i] 是第 i 拍发出的刹车力矩，landed 为真时表示最后一拍刚落水。
 */
export function fit({ base, wind, h, line, taus, belief, start, landed, rounds = 5 }) {
  const prior = [null,
    { mean: belief.theta.mean, var: belief.theta.var + VAR.theta },
    { mean: belief.logA.mean, var: belief.logA.var + VAR.logA }];
  let z = start ?? [Math.max(3, (line[4] - line[0]) / (4 * TICK)), prior[1].mean, prior[2].mean];
  const pick = [];
  for (let i = 2; i < line.length; i += 4) pick.push(i);
  const residuals = z => {
    const { q, L } = replay(z, base, wind, h, taus), r = [];
    for (const i of pick) r.push((line[i] - L[i]) / (0.03 + 0.006 * line[i]));
    if (landed) r.push(q.y / 0.35);
    for (const j of [1, 2]) r.push((z[j] - prior[j].mean) / Math.sqrt(prior[j].var));
    return r;
  };
  const sum = r => r.reduce((a, b) => a + b * b, 0), eps = [0.02, 0.002, 0.01];
  let r = residuals(z), cost = sum(r), damp = 1e-3, H;
  for (let n = 0; n < rounds; n++) {
    const J = z.map((_, j) => {
      const zz = z.slice(); zz[j] += eps[j];
      return residuals(zz).map((v, i) => (v - r[i]) / eps[j]);
    });
    H = J.map(a => J.map(b => a.reduce((s, v, i) => s + v * b[i], 0)));
    const g = J.map(a => a.reduce((s, v, i) => s + v * r[i], 0));
    let better = false;
    for (let tries = 0; tries < 5 && !better; tries++) {
      const d = solve3(H.map((row, i) => row.map((v, j) => i === j ? v * (1 + damp) : v)), g);
      const zz = [Math.max(2, z[0] - d[0]), clamp(z[1] - d[1], -0.2, 1.3), clamp(z[2] - d[2], Math.log(2e-5), Math.log(4e-3))];
      const rr = residuals(zz), c = sum(rr);
      if (c < cost) { better = cost - c > 1e-3; z = zz; r = rr; cost = c; damp /= 5; if (!better) tries = 9; } else damp *= 8;
    }
    if (!better) break;
  }
  return { z, H, prior, sd: Math.sqrt(solve3(H, [0, 0, 1])[2]), ...replay(z, base, wind, h, taus) };
}

/** 一竿抛完后更新长期记忆：把这一竿带来的新信息从后验里拆出来，再和旧记忆加权。 */
export function absorb(belief, f) {
  const merge = (old, j, spread) => {
    const e = [0, 0, 0]; e[j] = 1;
    const post = solve3(f.H, e)[j], pr = f.prior[j], info = 1 / post - 1 / pr.var;
    if (!(info > 1e-6)) return old;
    const R = 1 / info, seen = R * (f.z[j] / post - pr.mean / pr.var), K = old.var / (old.var + R + spread);
    return { mean: old.mean + K * (seen - old.mean), var: Math.max(FLOOR[j], (1 - K) * old.var) };
  };
  return { casts: belief.casts + 1, theta: merge(belief.theta, 1, VAR.theta), logA: merge(belief.logA, 2, VAR.logA) };
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
function solve3(A, b) {
  const M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < 3; i++) {
    let p = i; for (let k = i + 1; k < 3; k++) if (Math.abs(M[k][i]) > Math.abs(M[p][i])) p = k;
    [M[i], M[p]] = [M[p], M[i]];
    for (let k = 0; k < 3; k++) if (k !== i) {
      const f = M[k][i] / M[i][i];
      for (let c = i; c < 4; c++) M[k][c] -= f * M[i][c];
    }
  }
  return M.map((r, i) => r[3] / r[i]);
}
