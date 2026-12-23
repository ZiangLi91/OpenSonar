// 演示数据：14 位虚构钓友，全部由固定种子生成。日期跟着“今天”走，这样随时打开都不过期。
(function (root) {
  const OS = (root.OS = root.OS || {});
  const { geo, rules } = OS;
  function rng(seed) {
    let a = seed >>> 0;
    const u = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const norm = () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
    const pois = (m) => { let k = 0, p = Math.exp(-m), s = p; const x = u(); while (x > s && k < 60) { k++; p *= m / k; s += p; } return k; };
    const pick = (o) => { const e = Object.entries(o); let x = u() * e.reduce((n, [, w]) => n + w, 0); for (const [k, w] of e) if ((x -= w) <= 0) return k; return e[0][0]; };
    return { u, norm, pois, pick };
  }
  const NAMES = ['阿水', '老周', '河边小马', '夜钓阿强', '浮漂先生', '南岸老徐', '翘嘴猎人', '空军司令', '柳塘三哥', '野钓小林', '码头老吴', '半竿', '雨天出门', '竹竿阿婆'];
  const RIGS = { // 饵: [水层, 钓法, 倍数]
    商品饵: ['底层', '台钓', 1.1], 蚯蚓: ['底层', '底钓', 1.2], 红虫: ['底层', '台钓', 1.0], 玉米: ['底层', '底钓', 0.7],
    软饵: ['底层', '路亚', 0.8], 米诺: ['中层', '路亚', 0.75], 亮片: ['上层', '路亚', 0.7], VIB: ['中层', '路亚', 0.55],
  };
  const TYPE = {
    江: { base: 0.2, bait: { 蚯蚓: 3, 玉米: 2, 软饵: 2, 米诺: 2, 亮片: 3, VIB: 1.5, 商品饵: 1 } },
    河: { base: 0.3, bait: { 商品饵: 3, 蚯蚓: 3, 红虫: 1.5, 玉米: 1, 软饵: 2, 米诺: 1.5, 亮片: 1 } },
    塘: { base: 0.45, bait: { 商品饵: 4, 红虫: 2.5, 蚯蚓: 2, 玉米: 2, 软饵: 1 } },
  };
  const SEC = { j2: 1.15, j3: 0.85, h3: 1.3, h2: 0.9, h1: 0.75, t1: 1.2, t2: 0.9 };
  const SECW = { j2: 9, j3: 5, h3: 9, h2: 7, h1: 1.1, t1: 10, t2: 8 };
  const SEASON = { 春: 1.3, 夏: 0.95, 秋: 1.2, 冬: 0.55 }, TOD = { 清晨: 1.35, 上午: 0.95, 下午: 0.75, 傍晚: 1.25, 夜里: 0.9 };
  const WX = { 晴: 0.85, 多云: 1.05, 阴: 1.2, 小雨: 1.05 };
  const FISH = { // [平均厘米, 离散]
    鲫鱼: [19, 0.18], 鲤鱼: [42, 0.24], 草鱼: [55, 0.24], 翘嘴: [41, 0.27], 鳜鱼: [29, 0.2], 鲈鱼: [28, 0.2], 黑鱼: [44, 0.2], 鲢鳙: [57, 0.2], 青鱼: [70, 0.22],
  };
  const LURE_SP = { 江: { 翘嘴: 6, 鳜鱼: 3, 鲈鱼: 1 }, 河: { 翘嘴: 4, 鳜鱼: 3, 鲈鱼: 2, 黑鱼: 1 }, 塘: { 鲈鱼: 4, 黑鱼: 3 } };
  const BAIT_SP = { 江: { 鲤鱼: 4, 草鱼: 2, 鲫鱼: 3, 青鱼: 0.4 }, 河: { 鲫鱼: 6, 鲤鱼: 4, 草鱼: 1.5 }, 塘: { 鲫鱼: 7, 鲤鱼: 4, 草鱼: 2, 鲢鳙: 0.6 } };

  function makeTrips(today, n = 680, seed = 20261223) {
    const g = rng(seed), out = [], skill = {}, type = {};
    NAMES.forEach((w) => { skill[w] = Math.exp(0.28 * g.norm()); });
    for (let i = 0; i < n; i++) {
      const who = NAMES[Math.floor(g.u() ** 1.35 * NAMES.length)];
      const date = rules.addDays(today, -Math.floor(g.u() ** 1.3 * 430));
      const section = g.pick(SECW), ty = geo.section(section).type;
      const tod = g.pick({ 清晨: 4, 上午: 4, 下午: 3, 傍晚: 4, 夜里: 1.5 }), weather = g.pick({ 晴: 5, 多云: 4, 阴: 3, 小雨: 1.2 });
      const segs = [], fish = [], k = g.u() < 0.4 ? 2 : 1;
      for (let j = 0; j < k; j++) {
        const bait = g.pick(TYPE[ty].bait);
        if (segs.some((s) => s.bait === bait)) continue;
        const [layer, method, mul] = RIGS[bait], hours = Math.max(0.5, Math.round((1 + g.u() * (k === 2 ? 2 : 4)) * 2) / 2);
        const mu = TYPE[ty].base * SEC[section] * SEASON[rules.seasonOf(date)] * TOD[tod] * WX[weather] * mul * skill[who] * hours;
        const c = g.pois(mu * Math.exp(0.45 * g.norm() - 0.1));
        for (let q = 0; q < c; q++) {
          const species = g.pick(method === '路亚' ? LURE_SP[ty] : BAIT_SP[ty]), [cm, sd] = FISH[species];
          fish.push({ species, cm: Math.max(8, Math.round(cm * Math.exp(sd * g.norm()))), seg: segs.length, released: g.u() < 0.55, measured: g.u() < 0.6 });
        }
        segs.push({ bait, layer, method, hours });
      }
      out.push(rules.publicTrip({ who, section, date, tod, weather, segs, fish }));
    }
    return out;
  }
  // 14 个人两年里沿水面走出的勘探轨迹。中段热闹，边角没人去。
  function makeSurveys(today, n = 150, seed = 77) {
    const g = rng(seed), out = [];
    const starts = [...geo.CELLS.values()].filter((c) => !geo.section(c.section).banned);
    const hot = { j2: 6, j3: 2, h3: 6, h2: 3, h1: 0.7, t1: 6, t2: 2.2 };
    for (let i = 0; i < n; i++) {
      const sec = g.pick(hot), pool = starts.filter((c) => c.section === sec && (sec !== 'j3' || c.c < 35) && (sec !== 't2' || c.c > 25) && (sec !== 'h1' || c.r < 45));
      const s = pool[Math.floor(g.u() ** 1.6 * pool.length)];
      let x = s.c + 0.5, y = s.r + 0.5, a = g.u() * 6.28; const track = [[x, y]];
      for (let k = 0; k < 26 + g.u() * 40; k++) {
        a += g.norm() * 0.5;
        let ok = false;
        for (let tr = 0; tr < 12 && !ok; tr++) {
          const nx = x + Math.cos(a) * 0.4, ny = y + Math.sin(a) * 0.4, id = geo.sectionAt(nx, ny);
          if (id && !geo.section(id).banned) { x = nx; y = ny; ok = true; } else a += 0.7;
        }
        if (!ok) break;
        track.push([x, y]);
      }
      const old = sec === 't2' || sec === 'h2' ? 240 + g.u() * 480 : g.u() ** 1.2 * 700;
      out.push({ kind: 'survey', angler: NAMES[Math.floor(g.u() * NAMES.length)], date: rules.addDays(today, -Math.floor(old)), cells: geo.trackGrades(track) });
    }
    return out.filter((s) => s.cells.length);
  }

  // 本机的模拟水下数据：只为演示“留在手机里”长什么样
  function fakeUnderwater(cell) {
    const [c, r] = geo.parseCell(cell), type = geo.section(geo.CELLS.get(cell).section).type;
    const w = Math.sin(c * 0.9) * Math.cos(r * 0.7) + 0.5 * Math.sin(c * 0.4 + r * 0.5);
    const depth = { 江: 7, 河: 2.8, 塘: 2.2 }[type] * (1 + 0.28 * w);
    return { depth: Math.round(depth * 10) / 10, bottom: w > 0.5 ? '偏软' : w < -0.5 ? '偏硬' : '不确定' };
  }

  // 第一次打开时，“我”名下的几条演示记录，可以一键清掉
  function mySeed(today, me) {
    const d = (n) => rules.addDays(today, -n);
    const lures = [
      { id: 'L1', demo: true, name: '小亮片', bait: '亮片', g: 7, cm: 4, depthCm: 60, secs: [1.6, 1.7, 1.5] },
      { id: 'L2', demo: true, name: '悬停米诺', bait: '米诺', g: 9.5, cm: 8, depthCm: 60, secs: [6.8, 7.4, 7.1] },
      { id: 'L3', demo: true, name: '铅头软虫', bait: '软饵', g: 5, cm: 7.5, depthCm: 60, secs: [2.4, 2.2, 2.5] },
    ];
    const f = (id, species, cm, seg, released, measured, time) => ({ id, species, cm, seg, released, measured, time, photo: null });
    const T = (id, n, section, cell, tod, weather, segs, fish, shared) => ({ id, demo: true, who: me, date: d(n), section, spot: cell, tod, weather, segs, fish, shared, note: '' });
    const s = (bait, layer, method, hours, lureId = null) => ({ bait, layer, method, hours, lureId });
    const trips = [
      T('T1', 4, 'j2', 'G19-08', '傍晚', '阴', [s('亮片', '上层', '路亚', 1.5, 'L1'), s('软饵', '底层', '路亚', 1, 'L3')], [f('F1', '翘嘴', 47, 0, true, true, '17:20'), f('F2', '鳜鱼', 31, 1, true, true, '18:05')], true),
      T('T2', 13, 't1', 'G32-24', '上午', '晴', [s('商品饵', '底层', '台钓', 4)], [], true),
      T('T3', 21, 'h3', 'G15-22', '清晨', '多云', [s('米诺', '中层', '路亚', 2, 'L2')], [f('F3', '鲈鱼', 26, 0, true, false, '06:40')], true),
      T('T4', 47, 't1', 'G30-25', '傍晚', '阴', [s('红虫', '底层', '台钓', 3)], [f('F4', '鲫鱼', 18, 0, false, false, '17:10'), f('F5', '鲫鱼', 21, 0, false, true, '17:45'), f('F6', '鲤鱼', 38, 0, true, true, '18:30')], false),
      T('T5', 80, 'j3', 'G33-12', '下午', '晴', [s('VIB', '中层', '路亚', 2.5)], [], false),
    ];
    const track = [[22, 5.2], [24.2, 6.6], [25.6, 9.3], [26.6, 12.4]];
    const cells = geo.trackGrades(track);
    const surveys = [{ id: 'S1', demo: true, who: me, date: d(4), cells, shared: true }];
    return { lures, trips, surveys };
  }
  OS.demo = { NAMES, rng, makeTrips, makeSurveys, fakeUnderwater, mySeed };
})(globalThis);
