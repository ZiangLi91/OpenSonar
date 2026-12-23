import { LINE_CF, SPOOL, release } from './core/physics.js';
import { DIAL_MAX, flySmart, planDial } from './core/brake.js';
import { freshBelief } from './core/learn.js';
import { Reel } from './core/reel.js';
import { LURES, cast, makeGear, makeThrow, rng, speedFor } from './core/world.js';

const $ = id => document.getElementById(id), rad = Math.PI / 180, H = 2.2;
const MODES = { smart: '智能刹车：边飞边算', dial: '定档刹车：抛前算好档位', safe: '只防炸线：不管靶子' };
const NAME = { smart: '智能刹车', dial: '定档刹车', safe: '只防炸线' };
const KNOBS = [
  ['target', '靶子距离', 10, 50, 1, v => `${v} 米`], ['speed', '出手速度', 15, 35, 1, v => `每秒 ${v} 米`],
  ['angle', '出手角度', 10, 50, 1, v => `${v}°`], ['wind', '风', -5, 5, 1, v => v ? `${v > 0 ? '顺' : '逆'}风 ${Math.abs(v)} 米/秒` : '没风'],
];
const S = { lure: 'minnow', target: 25, speed: 25, angle: 30, wind: 0, mode: 'smart', seed: 7, minds: {}, log: [] };
let shot = null, frame = 0, busy = false;

const mind = () => S.minds[S.lure] ??= { belief: freshBelief(), history: [] };
const model = CdA => ({ m: LURES[S.lure].m, CdA, lineCf: LINE_CF, spool: SPOOL });
const col = m => `var(--${m})`;

function throwOne() {
  const lure = LURES[S.lure], R = rng(S.seed++ * 7919), me = mind(), gear = makeGear(rng(42));
  const felt = S.wind + 0.5 * R.n(), reel = new Reel({ m: lure.m, spool: SPOOL, lineCf: LINE_CF, wind: felt, h: H, target: S.target, mode: S.mode, belief: me.belief, expectV: S.speed });
  const r = cast({ lure, gear, toss: makeThrow(R, S.speed, S.angle * rad), wind: S.wind, h: H, reel, R, keep: true });
  // 炸线那一竿的读数不可信，不拿来学
  if (!r.backlash) { me.belief = reel.onLand(); me.history.push({ mean: Math.exp(me.belief.logA.mean), sd: Math.sqrt(me.belief.logA.var) }); }
  const reach = reel.plans.at(-1)?.reach ?? true;
  shot = { ...r, mode: S.mode, target: S.target, dial: reel.dial, reach, lure: S.lure };
  S.log.push({ x: r.x, mode: S.mode, target: S.target }); S.log = S.log.slice(-20);
}

// ---------- 场景 ----------
function drawScene(upto = Infinity) {
  const el = $('scene'), W = el.clientWidth, HH = el.clientHeight; if (!W) return;
  const path = shot?.path ?? [], far = Math.max(S.target, ...path.map(p => p.x), ...S.log.map(l => l.x)) * 1.12 + 1;
  const x0 = Math.max(74, W * 0.11), sx = (W - x0 - 12) / far, top = Math.max(...path.map(p => p.y), 6), wy = HH * 0.72;
  const sy = Math.min(sx * 2.2, (wy - 70) / top), X = x => x0 + x * sx, Y = y => wy - y * sy;
  const seen = path.filter(p => p.t <= upto), now = seen.at(-1), done = upto >= (path.at(-1)?.t ?? 0), tipY = Y(H);
  const ridge = (y, a, k) => `M0 ${wy} ` + Array.from({ length: 25 }, (_, i) => `L${W * i / 24} ${y - a * (Math.sin(i * k) + Math.sin(i * k * 2.3 + 1) * .5)}`).join(' ') + ` L${W} ${wy}Z`;
  const ticks = []; for (let d = 10; d < far; d += 10) ticks.push(d);
  const foot = wy - 8, hip = foot - 26, sh = hip - 26, bx = x0 - 46;
  el.innerHTML = `<defs><linearGradient id="a" x2="0" y2="1"><stop stop-color="var(--sky1)"/><stop offset="1" stop-color="var(--sky2)"/></linearGradient>
  <linearGradient id="b" x2="0" y2="1"><stop stop-color="var(--water1)"/><stop offset="1" stop-color="var(--water2)"/></linearGradient></defs>
  <rect width="${W}" height="${wy + 1}" fill="url(#a)"/><path d="${ridge(wy - 44, 16, .55)}" fill="var(--far)"/><path d="${ridge(wy - 18, 9, .9)}" fill="var(--near)"/>
  <rect y="${wy}" width="${W}" height="${HH - wy}" fill="url(#b)"/>
  ${[.25, .5, .78].map((f, i) => `<path d="M${W * (.3 + i * .2)} ${wy + (HH - wy) * f}h${W * .1}M${W * (.72 - i * .14)} ${wy + (HH - wy) * f + 6}h${W * .06}" stroke="#ffffff30" stroke-width="2" stroke-linecap="round"/>`).join('')}
  ${ticks.map(d => `<path d="M${X(d)} ${wy}v8" stroke="#ffffffa0"/><text x="${X(d)}" y="${wy + 24}" text-anchor="middle" style="fill:#f4fbf8">${d} 米</text>`).join('')}
  <path d="M0 ${wy - 10}H${x0 - 24}q12 2 18 ${HH - wy + 10}H0Z" fill="var(--figure)"/>
  <g stroke="var(--figure)" fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="M${bx - 8} ${foot}L${bx - 2} ${hip}L${bx + 8} ${foot}" stroke-width="8"/><path d="M${bx - 1} ${hip}L${bx + 2} ${sh + 4}" stroke-width="14"/><path d="M${bx + 3} ${sh + 5}L${bx + 15} ${sh + 13}L${bx + 24} ${sh + 5}" stroke-width="6"/><path d="M${bx + 16} ${sh + 11}L${X(0)} ${tipY}" stroke-width="2.5"/></g>
  <circle cx="${bx + 4}" cy="${sh - 9}" r="8" fill="var(--figure)"/><path d="M${bx - 6} ${sh - 12}h24l-7 -3q-1 -8 -8 -8q-7 0 -8 8z" fill="var(--go)"/>
  <g transform="translate(${X(S.target)} ${wy + 1})"><ellipse rx="${Math.max(13, 2 * sx)}" ry="7" fill="#fff"/><ellipse rx="${Math.max(9, 1.3 * sx)}" ry="4.6" fill="#e2412c"/><ellipse rx="${Math.max(4, .6 * sx)}" ry="2.2" fill="#fff"/></g>
  <text x="${X(S.target)}" y="${wy + 44}" text-anchor="middle" style="fill:#fff;font-weight:600">靶子 ${S.target} 米</text>
  ${S.log.slice(0, done ? undefined : -1).map((l, i, a) => `<circle cx="${X(l.x)}" cy="${wy + 2}" r="${i === a.length - 1 && done ? 7 : 4.5}" fill="${col(l.mode)}" stroke="#fff" stroke-width="2" opacity="${i === a.length - 1 ? 1 : .75}"/>`).join('')}
  ${now ? `<path d="M${seen.map(p => `${X(p.x).toFixed(1)} ${Y(p.y).toFixed(1)}`).join('L')}" fill="none" stroke="var(--figure)" stroke-width="2"/>${done ? '' : `<ellipse cx="${X(now.x)}" cy="${Y(now.y)}" rx="8" ry="4.5" fill="#e2412c" stroke="#fff" stroke-width="1.5"/>`}` : ''}`;
  verdict(done, now);
}
function verdict(done, now) {
  const v = $('verdict'); if (!shot) return v.textContent = '';
  if (!done) return v.innerHTML = `<b>${now.x.toFixed(0)} 米</b>${Math.round(now.rpm / 100) * 100} 转/分 · 刹车 ${(now.F * 102).toFixed(0)} 克力`;
  const e = shot.x - shot.target, word = shot.backlash ? '炸线了' : Math.abs(e) < 0.5 ? '正中靶子' : `${e > 0 ? '远' : '近'}了 ${Math.abs(e).toFixed(1)} 米`;
  v.innerHTML = `<b>${word}</b>落在 ${shot.x.toFixed(1)} 米${shot.mode === 'dial' ? ` · 用了 ${(shot.dial / DIAL_MAX * 10).toFixed(1)} 档` : ''}`;
}

// ---------- 图表 ----------
function drawFlight() {
  const el = $('flight'), W = el.clientWidth; if (!W || !shot) return;
  const P = shot.path.slice(0, -1), L = 52, R = 10, xm = Math.max(shot.x, shot.target) * 1.04, X = x => L + x / xm * (W - L - R), c = col(shot.mode);
  const panel = (y0, h, get, max, ticks, title, fmt) => {
    const Y = v => y0 + h - v / max * h, pts = P.map(p => `${X(p.x).toFixed(1)} ${Y(get(p)).toFixed(1)}`).join('L');
    return `<text x="${L}" y="${y0 - 8}" style="font-weight:600;fill:var(--ink)">${title}</text>` + ticks.map(t => `<path d="M${L} ${Y(t)}H${W - R}" stroke="var(--rule)"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end">${fmt(t)}</text>`).join('')
      + `<path d="M${pts}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>`;
  };
  const top = Math.max(...P.map(p => p.rpm)), rm = Math.ceil(top / 5000) * 5000, fm = Math.max(20, Math.ceil(Math.max(...P.map(p => p.F * 102)) / 20) * 20);
  const xt = []; for (let d = 0; d <= xm; d += W < 500 ? 10 : 5) xt.push(d);
  el.innerHTML = panel(24, 92, p => p.rpm, rm, [0, rm / 2, rm], '线杯转速（转/分）', v => v.toLocaleString()) + panel(158, 92, p => p.F * 102, fm, [0, fm / 2, fm], '刹车力（克力，算在线上）', v => v)
    + `<path d="M${X(shot.target)} 20V250" stroke="var(--soft)" stroke-width="1.5" stroke-dasharray="6 4"/>`
    + xt.map(d => `<text x="${X(d)}" y="270" text-anchor="middle">${d}</text>`).join('') + `<text x="${W - R}" y="290" text-anchor="end">离钓手多远（米），虚线是靶子 ${shot.target} 米</text><path id="cross" stroke="var(--ink)"/>`;
  $('legend').innerHTML = `<span><i class="key" style="background:${c}"></i>${NAME[shot.mode]}</span>`;
  el.onpointermove = e => {
    const x = (e.clientX - el.getBoundingClientRect().left - L) / (W - L - R) * xm, p = P.reduce((a, b) => Math.abs(b.x - x) < Math.abs(a.x - x) ? b : a);
    $('cross').setAttribute('d', `M${X(p.x)} 20V250`);
    $('readout').textContent = `飞了 ${p.t.toFixed(2)} 秒，${p.x.toFixed(1)} 米远，${p.y.toFixed(1)} 米高：${Math.round(p.rpm).toLocaleString()} 转/分，刹车 ${(p.F * 102).toFixed(1)} 克力，松线 ${(p.slack * 100).toFixed(0)} 厘米。`;
  };
}
function drawLearn() {
  const el = $('learn'), W = el.clientWidth; if (!W) return;
  const truth = LURES[S.lure].CdA * 1e4, all = [{ mean: 3e-4, sd: 0.6 }, ...mind().history], from = Math.max(0, all.length - 12), hs = all.slice(from);
  const L = 34, R = 14, T = 24, B = 262, max = 8, X = i => L + 24 + i * (W - L - R - 48) / Math.max(5, hs.length - 1), Y = v => B - Math.min(max, v) / max * (B - T);
  el.innerHTML = `<text x="${L}" y="14" style="font-weight:600;fill:var(--ink)">风阻面积（平方厘米）</text>` + [0, 2, 4, 6, 8].map(t => `<path d="M${L} ${Y(t)}H${W - R}" stroke="var(--rule)"/><text x="${L - 6}" y="${Y(t) + 4}" text-anchor="end">${t}</text>`).join('')
    + `<path d="M${L} ${Y(truth)}H${W - R}" stroke="var(--soft)" stroke-width="1.5" stroke-dasharray="6 4"/>`
    + `<text x="${W - R}" y="${Y(truth) - 7}" text-anchor="end" style="paint-order:stroke;stroke:var(--bg);stroke-width:4">真值 ${truth.toFixed(1)}，渔轮不知道</text>`
    + hs.map((h, i) => { const m = h.mean * 1e4; return `<g><title>${from + i ? `第 ${from + i} 竿后` : '没抛之前'}：${m.toFixed(1)} 平方厘米</title><path d="M${X(i)} ${Y(m * Math.exp(h.sd))}V${Y(m * Math.exp(-h.sd))}" stroke="var(--smart)" stroke-width="2"/><circle cx="${X(i)}" cy="${Y(m)}" r="5" fill="var(--smart)" stroke="var(--bg)" stroke-width="2"/></g><text x="${X(i)}" y="282" text-anchor="middle">${from + i || '猜'}</text>`; }).join('')
    + `<text x="${W - R}" y="298" text-anchor="end">第几竿</text>`;
  const last = all.at(-1), n = all.length - 1, off = Math.round((last.mean * 1e4 / truth - 1) * 100);
  $('drag').textContent = n ? `抛了 ${n} 竿，估计是 ${(last.mean * 1e4).toFixed(1)} 平方厘米，比真值${off ? `${off > 0 ? '大' : '小'} ${Math.abs(off)}%` : '几乎不差'}。` : '还没抛过，先猜 3 平方厘米。';
}

// ---------- 控件 ----------
function hint() {
  const b = mind().belief, p = model(Math.exp(b.logA.mean)), sd = Math.sqrt(b.logA.var), reach = flySmart(release(S.speed, S.angle * rad, H), p, S.wind, 0, sd).x;
  if (S.mode === 'dial') {
    const d = planDial(release(S.speed, S.angle * rad, H), p, S.wind, S.target, sd);
    if (!d.reach) return $('hint').textContent = `档位再低就可能炸线，这样抛最远大约到 ${d.land.toFixed(0)} 米。出手再快一点，或者把靶子挪近。`;
  }
  if (reach >= S.target * 1.05) return $('hint').textContent = `按现在对这颗饵的了解，这样抛大约能飞 ${reach.toFixed(0)} 米，够得着靶子，多出来的交给刹车。`;
  const need = speedFor(S.target * 1.15, p, S.angle * rad, H, S.wind, sd);
  $('hint').textContent = need < 35 ? `这样抛大约只能飞 ${reach.toFixed(0)} 米。刹车不能让饵飞得更远，出手要到每秒 ${Math.ceil(need)} 米左右。` : `这样抛大约只能飞 ${reach.toFixed(0)} 米。这颗饵很难抛到 ${S.target} 米，换重一点或风阻小的饵，或者把靶子挪近。`;
}
function controls() {
  $('modes').innerHTML = Object.entries(MODES).map(([k, v]) => `<label><input type="radio" name="mode" id="m-${k}" value="${k}" ${S.mode === k ? 'checked' : ''}>${v}</label>`).join('');
  $('knobs').innerHTML = `<label for="lure"><span>饵</span><output></output><select id="lure">${Object.entries(LURES).map(([k, l]) => `<option value="${k}" ${k === S.lure ? 'selected' : ''}>${l.name} ${l.m * 1000} 克</option>`).join('')}</select></label>`
    + KNOBS.map(([k, n, a, b, s, f]) => `<label for="${k}"><span>${n}</span><output id="${k}-o">${f(S[k])}</output><input type="range" id="${k}" min="${a}" max="${b}" step="${s}" value="${S[k]}"></label>`).join('');
  $('modes').onchange = e => { S.mode = e.target.value; hint(); };
  $('lure').onchange = e => { S.lure = e.target.value; S.log = []; shot = null; all(); };
  for (const [k, , , , , f] of KNOBS) $(k).oninput = e => {
    S[k] = +e.target.value; $(`${k}-o`).textContent = f(S[k]); hint();
    if (k === 'target') { S.log = []; shot = null; drawScene(); }
  };
}
function all() { drawScene(); drawFlight(); drawLearn(); hint(); }
function lock(on) { busy = on; for (const e of document.querySelectorAll('#desk button,#desk input,#desk select')) e.disabled = on; }
function play(done) {
  const end = shot.path.at(-1).t, t0 = performance.now();
  if (matchMedia('(prefers-reduced-motion:reduce)').matches) return done();
  const tick = now => { const t = Math.max(0, now - t0) / 1000; if (t >= end) return done(); drawScene(t); frame = requestAnimationFrame(tick); };
  frame = requestAnimationFrame(tick);
}
$('cast').onclick = () => { if (busy) return; lock(true); throwOne(); play(() => { lock(false); all(); }); };
$('five').onclick = () => { if (busy) return; for (let i = 0; i < 5; i++) throwOne(); all(); };
$('clear').onclick = () => { delete S.minds[S.lure]; S.log = []; shot = null; all(); };

async function score() {
  const d = await (await fetch('results/benchmark.json')).json(), one = v => (Math.round(v * 10 + 1e-6) / 10).toFixed(1), at = (m, n) => d.summary.find(s => s.mode === m && s.learned === n);
  const rows = [['smart', '智能刹车，边飞边算'], ['dial', '定档刹车，抛前算好档位'], ['safe', '只防炸线，靠人控制力度']], max = at('safe', 5).median * 1.35;
  $('scoreTitle').textContent = `学过 5 竿后，智能刹车一半的抛投离靶子不到 ${(Math.ceil(at('smart', 5).median * 10) / 10).toFixed(1)} 米`;
  $('scoreNote').textContent = `${at('smart', 5).casts} 组没用来调参的模拟抛投，靶子 ${d.target_m[0]} 到 ${d.target_m[2]} 米，多数在 ${Math.round(d.target_m[1])} 米左右。下面是落点误差的中位数，越短越好。`;
  $('score').innerHTML = rows.map(([m, n]) => `<div class="bar" title="九成在 ${one(at(m, 5).p90)} 米以内"><span>${n}</span><div><s style="width:${at(m, 5).median / max * 85}%;background:${col(m)}"></s><b>${one(at(m, 5).median)} 米</b></div></div>`).join('');
  $('scoreMore').textContent = `九成的抛投：智能刹车在 ${one(at('smart', 5).p90)} 米内，定档 ${one(at('dial', 5).p90)} 米，靠人 ${one(at('safe', 5).p90)} 米。前两种由系统建议出手速度，多抛两成距离，再由刹车收回来。定档的中位数和靠人差不多，好处是抛偏很多的情况少一些。这里假设人完全懂这颗饵和风，力度每次差约 5%、角度差约 3°。学饵主要帮到定档刹车：没学过时误差中位数 ${one(at('dial', 0).median)} 米，学 5 竿后 ${one(at('dial', 5).median)} 米。智能刹车靠飞行中自己纠正，学饵前后是 ${one(at('smart', 0).median)} 米和 ${one(at('smart', 5).median)} 米。`;
}

function start(saved) {
  if (saved?.lure in LURES) Object.assign(S, saved);
  controls();
  if (!S.log.length) { throwOne(); throwOne(); }
  else throwOne();
  all();
}
new ResizeObserver(() => { if (!busy) all(); }).observe(document.body);
const hot = window.claude?.hot;
hot?.snapshot?.(() => JSON.parse(JSON.stringify(S)));
hot?.ready ? hot.ready(start) : start(hot?.data);
score().catch(() => { $('scoreNote').textContent = '成绩文件没有读到。'; });
