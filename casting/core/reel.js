// 渔轮里的控制器。它只拿得到：饵重、线杯参数、测到的风、靶子距离，和每 10 毫秒一次的磁铁计数。
// 接真渔轮时，把 onTick 接到转速传感器上即可。
import { TICK, release, step } from './physics.js';
import { dialTorque, flySmart, maxForce, planDial, smartTorque, solveBrake } from './brake.js';
import { absorb, countToLine, fit } from './learn.js';

export const MAGNETS = 4; // 线杯每转一圈的计数
export const DELAY = 2;   // 刹车指令晚几拍才起作用，假设值；真机要先量出来

export class Reel {
  /** mode: 'smart' 飞行中不断重算；'dial' 抛之前定好一个磁刹档位；'safe' 只防炸线，不管靶子。 */
  constructor({ m, spool, lineCf, wind = 0, h = 2, target = 30, mode = 'smart', belief, expectV, dial, hedge = 0.05 }) {
    Object.assign(this, { wind, h, target, mode, belief, hedge, sd: Math.sqrt(belief.logA.var) });
    this.base = { m, spool, lineCf, CdA: Math.exp(belief.logA.mean) };
    this.line = [];
    this.taus = Array(DELAY).fill(0); // taus[i] 是第 i 拍真正起作用的力矩
    this.X = 0; this.plans = []; this.q = null; this.z = null;
    if (mode === 'dial') this.dial = dial ?? this.planDial(expectV).value;
  }
  /** 抛之前：按平时的角度和预计的出手速度，算出该拧到几档。 */
  planDial(v) {
    return planDial(release(v, this.belief.theta.mean, this.h), this.base, this.wind, this.target, this.sd);
  }
  /** 第 i 拍：收到累计计数，返回这一拍的刹车力矩。 */
  onTick(count) {
    const i = this.line.length, S = this.base.spool;
    this.line.push(countToLine(S, count, MAGNETS));
    let tau;
    if (i < 4) { // 头 40 毫秒读数太少，用粗略速度刹
      const q = release(i ? Math.max(5, this.line[i] / (i * TICK)) : 25, this.belief.theta.mean, this.h);
      tau = this.mode === 'dial' ? dialTorque(q, this.base, this.dial) : smartTorque(q, this.base, this.wind, 0, this.sd);
    } else {
      if (i === 4 || i % 6 === 0) this.refit();
      else this.q = step(this.q, this.p, this.wind, this.taus[i - 1], TICK);
      const q = this.ahead();
      tau = this.mode === 'dial' ? dialTorque(q, this.p, this.dial)
        : smartTorque(q, this.p, this.wind, this.X, this.sd);
    }
    this.taus.push(tau);
    return tau;
  }
  /** 现在发的指令要过 DELAY 拍才起作用，所以按那时的状态来算。 */
  ahead() {
    let q = this.q;
    for (let k = 0; k < DELAY; k++) q = step(q, this.p, this.wind, this.taus[this.line.length - 1 + k], TICK);
    return q;
  }
  refit() {
    const f = fit({ ...this.known(), start: this.z ?? undefined, rounds: 2 });
    this.z = f.z; this.q = f.q; this.p = f.p; this.sd = f.sd;
    if (this.mode !== 'smart' || f.q.y <= 0) return;
    const q = this.ahead();
    // 刹车只能减、不能加：前半程故意留一点余地，越接近靶子余地越小
    const left = Math.max(0, 1 - q.x / this.target);
    const aim = this.target * (1 + this.hedge * left);
    const s = solveBrake(X => flySmart(q, f.p, this.wind, X, f.sd).x, aim, maxForce(f.p), 10);
    this.X = s.value;
    this.plans.push({ t: f.q.t, x: f.q.x, X: s.value, reach: s.reach, land: flySmart(q, f.p, this.wind, s.value, f.sd).x });
  }
  known() {
    return { base: this.base, wind: this.wind, h: this.h, line: this.line, taus: this.taus.slice(0, this.line.length - 1), belief: this.belief };
  }
  /** 落水后：用整段记录再拟合一次，返回更新过的记忆。 */
  onLand() {
    this.result = fit({ ...this.known(), taus: this.taus.slice(0, this.line.length), start: this.z ?? undefined, landed: true, rounds: 10 });
    return absorb(this.belief, this.result);
  }
}
