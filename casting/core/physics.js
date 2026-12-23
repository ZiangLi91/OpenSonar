// 抛投物理：饵、鱼线、线杯。全部用国际单位（米、秒、千克、牛）。
// 平面内计算：x 指向靶子，y 向上，水面 y = 0。方向由人掌握，这里不管左右。
export const G = 9.81, AIR = 1.2;

// 线杯默认值：用 OpenSpool（提交 95fa7e7）的 evaluate(DEFAULTS) 算出，那组尺寸本身是假设值。
// J 用 kg·m²，1 g·cm² = 1e-7 kg·m²。
export const SPOOL = {
  J0: 9.735e-7,        // 空杯加轴
  rFull: 0.016,        // 满线半径
  rBarrel: 0.014,      // 槽底半径
  capacity: 88,        // 线容量（0.2 mm PE）
  lineMu: 3.047e-5,    // 每米线重
  lineD: 0.0002,
  friction: 1e-4,      // 轴承摩擦力矩 N·m，假设值
  tauMax: 9.6e-3,      // 刹车最大力矩 N·m（满线时约 0.6 N），假设值
};
export const LINE_CF = 0.012; // 细线顺着自己方向运动的空气摩擦系数，假设值
export const TICK = 0.01;     // 渔轮每 10 毫秒读一次转速、发一次刹车

/** 剩余线层的半径随出线变小：r² = rFull² − c·L。 */
export const layerC = s => (s.rFull ** 2 - s.rBarrel ** 2) / s.capacity;
export const radiusAt = (s, L) =>
  Math.sqrt(Math.max(s.rBarrel ** 2, s.rFull ** 2 - layerC(s) * Math.max(0, L)));
export const inertiaAt = (s, L) => {
  const r = radiusAt(s, L), left = Math.max(0, s.capacity - L) * s.lineMu;
  return s.J0 + left * (r * r + s.rBarrel ** 2) / 2;
};
/** 线杯转过的角度（弧度）换成出线长度，dL = r·dφ 的积分。 */
export const angleToLine = (s, phi) => s.rFull * phi - layerC(s) * phi * phi / 4;

export const release = (v0, theta, h) => ({
  t: 0, x: 0, y: h, vx: v0 * Math.cos(theta), vy: v0 * Math.sin(theta),
  s: 0,        // 饵飞过的路程
  L: 0,        // 线杯放出的线
  vl: v0,      // 出线速度
  taut: true, T: 0, phi: 0,
});

/**
 * 受力。p: { m, CdA, lineCf, spool }，w: 沿 x 的风（顺风为正），tau: 刹车力矩。
 * 鱼线只算顺着自己方向的空气摩擦；K 是线层变薄带来的一项：转速不变时，半径变小，出线也会变慢。
 * 线绷紧时，饵和线杯沿飞行方向一起减速；算出的张力小于 0，说明线杯转得比饵快，线要松。
 */
export function forces(q, p, w, tau) {
  const { spool: S } = p, v = Math.hypot(q.vx, q.vy) || 1e-9, ux = q.vx / v, uy = q.vy / v;
  const rx = q.vx - w, vr = Math.hypot(rx, q.vy), k = 0.5 * AIR * p.CdA;
  const along = v - w * ux, line = 0.5 * AIR * p.lineCf * Math.PI * S.lineD * q.L * along * Math.abs(along);
  const Fx = -k * vr * rx - line * ux, Fy = -k * vr * q.vy - p.m * G - line * uy;
  const r = radiusAt(S, q.L), Je = inertiaAt(S, q.L) / (r * r), M = p.m + S.lineMu * q.L;
  const B = (tau + S.friction) / r, Fu = Fx * ux + Fy * uy;
  const thin = layerC(S) * (q.taut ? v : q.vl) ** 2 / (2 * r * r), K = Je * thin;
  return { ux, uy, v, Fx, Fy, Fu, r, Je, M, B, K, thin };
}

/** 走一步 dt（中点法）。返回新状态。 */
export function step(q, p, w, tau, dt) {
  let n = advance(q, advance(q, q, p, w, tau, dt / 2), p, w, tau, dt);
  if (n.taut && n.T < 0) { // 线推不动饵：这一步改按松线重算
    q = { ...q, taut: false };
    n = advance(q, advance(q, q, p, w, tau, dt / 2), p, w, tau, dt);
  }
  if (n.taut) {
    n.L = n.s; n.vl = Math.hypot(n.vx, n.vy);
  } else {
    const v = Math.hypot(n.vx, n.vy);
    if (n.L <= n.s) { // 松线被重新拉直：饵和线杯按动量合到同一速度
      const f = forces(n, p, w, tau), both = (f.M * v + f.Je * n.vl) / (f.M + f.Je);
      n.vx *= both / v; n.vy *= both / v; n.vl = both; n.L = n.s; n.taut = true;
    }
  }
  return n;
}

function advance(q, at, p, w, tau, dt) {
  const f = forces(at, p, w, tau), n = { ...q, t: q.t + dt };
  let ax, ay, al;
  if (q.taut) {
    const a = (f.Fu - f.B - f.K) / (f.M + f.Je);
    n.T = f.B + f.K + f.Je * a;
    ax = a * f.ux + (f.Fx - f.Fu * f.ux) / p.m; ay = a * f.uy + (f.Fy - f.Fu * f.uy) / p.m; al = a;
  } else {
    n.T = 0;
    ax = f.Fu / f.M * f.ux + (f.Fx - f.Fu * f.ux) / p.m;
    ay = f.Fu / f.M * f.uy + (f.Fy - f.Fu * f.uy) / p.m;
    al = -f.B / f.Je - f.thin;
  }
  n.vx = q.vx + ax * dt; n.vy = q.vy + ay * dt;
  n.x = q.x + at.vx * dt; n.y = q.y + at.vy * dt;
  n.s = q.s + f.v * dt;
  n.vl = Math.max(0, q.vl + al * dt);
  n.L = q.L + Math.max(0, at.vl) * dt;
  n.phi = q.phi + Math.max(0, at.vl) / f.r * dt;
  return n;
}
