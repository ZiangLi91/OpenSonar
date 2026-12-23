// 大量模拟抛投打分。用法：node casting/scripts/benchmark.mjs [起始种子] [人数] [输出文件]
import { writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { LINE_CF, SPOOL, release } from '../core/physics.js';
import { flySmart } from '../core/brake.js';
import { Reel } from '../core/reel.js';
import { freshBelief } from '../core/learn.js';
import { LURES, cast, makeGear, makeThrow, rng, speedFor } from '../core/world.js';

const seed0 = +(process.argv[2] ?? 1), people = +(process.argv[3] ?? 100), out = process.argv[4];
const LEARN = [0, 1, 3, 5], OVER = 1.2;

/**
 * 一个人、一套装备、一颗饵：边抛边学，在第 0、1、3、5 竿之后考同一道题（同一个靶子、风和手抖）。
 * smart 和 dial 按系统建议的力度出手，系统只用学到的风阻、习惯角度和测到的风；safe 是人自己凭手感对准靶子。
 * dialEdge 让人刚好抛到靶子那么远，专门查定档会不会为了够远而炸线。
 */
function person(s) {
  const rows = [], drag = [];
  const R = rng(s), kinds = Object.values(LURES), base = kinds[s % kinds.length];
  const lure = { ...base, CdA: base.CdA * Math.exp(0.25 * R.n()) }, gear = makeGear(R), h = R.range(1.8, 2.5);
  const habit = R.range(20, 40) * Math.PI / 180, p = { m: lure.m, CdA: lure.CdA, lineCf: LINE_CF, spool: SPOOL };
  const weather = () => { const wind = R.range(-4, 4); return { wind, felt: wind + 0.5 * R.n() }; };
  const E = rng(s + 5e6), wind = E.range(-4, 4), felt = wind + 0.5 * E.n();
  // 靶子按这颗饵够得着的距离来定：出手每秒 18 到 32 米能自然飞多远，再除以 1.2
  const target = flySmart(release(E.range(18, 32), habit, h), p, wind, 0, 0.1).x / OVER;
  let belief = freshBelief();
  for (let n = 0; n <= LEARN.at(-1); n++) {
    if (LEARN.includes(n)) {
      drag.push({ learned: n, err: Math.abs(Math.exp(belief.logA.mean) / lure.CdA - 1) });
      const known = { ...p, CdA: Math.exp(belief.logA.mean) }, sd = Math.sqrt(belief.logA.var);
      for (const [mode, over] of [['safe', 1], ['dial', OVER], ['dialEdge', 1], ['smart', OVER]]) {
        const v = mode === 'safe' ? speedFor(target, p, habit, h, wind, 0.1)
          : Math.min(35, speedFor(target * over, known, belief.theta.mean, h, felt, sd));
        const RR = rng(s + 9e6); // 每种方式、每次考试都用同一次手抖和同一阵风，才好比
        const toss = makeThrow(RR, v, habit);
        const reel = new Reel({ m: lure.m, spool: SPOOL, lineCf: LINE_CF, wind: felt, h, target, mode, belief, expectV: v });
        const r = cast({ lure, gear, toss, wind, h, reel, R: RR });
        rows.push({ seed: s, learned: n, mode, target, err: r.x - target, backlash: r.backlash, slack: r.slack, v: r.v });
      }
    }
    if (n === LEARN.at(-1)) break;
    const air = weather(), toss = makeThrow(R, R.range(18, 32), habit);
    const reel = new Reel({ m: lure.m, spool: SPOOL, lineCf: LINE_CF, wind: air.felt, h, mode: 'safe', belief });
    cast({ lure, gear, toss, wind: air.wind, h, reel, R }); belief = reel.onLand();
  }
  return { rows, drag };
}

if (!isMainThread) {
  parentPort.postMessage(workerData.map(person));
} else {
  const n = Math.min(people, availableParallelism()), jobs = Array.from({ length: n }, () => []);
  for (let i = 0; i < people; i++) jobs[i % n].push(seed0 + i);
  const done = (await Promise.all(jobs.map(j => new Promise((ok, no) =>
    new Worker(new URL(import.meta.url), { workerData: j }).on('message', ok).on('error', no))))).flat();
  report(done.flatMap(d => d.rows), done.flatMap(d => d.drag));
}

function report(rows, drag) {
  const q = (a, f) => a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * f))];
  const round = (v, d = 2) => +v.toFixed(d), summary = [];
  for (const mode of ['safe', 'dial', 'dialEdge', 'smart']) for (const n of LEARN) {
    const g = rows.filter(r => r.mode === mode && r.learned === n), e = g.map(r => Math.abs(r.err));
    summary.push({ mode, learned: n, casts: g.length, median: round(q(e, .5)), p90: round(q(e, .9)), within1m: round(e.filter(x => x <= 1).length / e.length),
      within2m: round(e.filter(x => x <= 2).length / e.length), short2m: round(g.filter(r => r.err < -2).length / g.length), bias: round(g.reduce((a, r) => a + r.err, 0) / g.length), backlash: round(g.filter(r => r.backlash).length / g.length, 3) });
  }
  const dragErr = LEARN.map(n => ({ learned: n, median: round(q(drag.filter(d => d.learned === n).map(d => d.err), .5), 3), p90: round(q(drag.filter(d => d.learned === n).map(d => d.err), .9), 3) }));
  console.table(summary); console.table(dragErr);
  if (out) writeFileSync(out, JSON.stringify({ note: '全部是模拟数据', seeds: [seed0, seed0 + people - 1], over: OVER, target_m: [Math.min(...rows.map(r => r.target)), q(rows.map(r => r.target), .5), Math.max(...rows.map(r => r.target))].map(v => round(v, 1)), speed_mps: [18, 32], wind_mps: [-4, 4], summary, dragErr }, null, 1) + '\n');
}
