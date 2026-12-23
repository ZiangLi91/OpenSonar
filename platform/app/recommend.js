// 推荐：每小时上鱼数 = 水域类型的平均 × 地点 × 饵 × 水层 × 钓法 × 季节 × 时段 × 天气。
// 每个系数都往 1 收缩，数据越少收得越紧。概率用负二项分布，因为钓鱼有“要么不上、要么连上”的特点。
(function (root) {
  const OS = (root.OS = root.OS || {});
  const { rules, geo } = OS;
  const F = {
    section: (t) => t.section, bait: (t, s) => s.bait, layer: (t, s) => s.layer, method: (t, s) => s.method,
    season: (t) => rules.seasonOf(t.date), tod: (t) => t.tod, weather: (t) => t.weather,
  };
  const KEYS = Object.keys(F), SHRINK = 6;

  function rowsOf(trips) {
    const rows = [];
    for (const t of trips) t.segs.forEach((s, i) => {
      const r = { n: t.fish.filter((f) => f.seg === i).length, h: s.hours, who: t.angler, type: geo.section(t.section).type };
      for (const k of KEYS) r[k] = F[k](t, s);
      rows.push(r);
    });
    return rows;
  }
  function fit(trips) {
    const rows = rowsOf(trips), base = {}, f = {};
    for (const ty of rules.TYPES) {
      const g = rows.filter((r) => r.type === ty), H = g.reduce((a, r) => a + r.h, 0);
      base[ty] = H ? (g.reduce((a, r) => a + r.n, 0) + 0.2) / (H + 1) : 0;
    }
    for (const k of KEYS) f[k] = {};
    const mu = (r) => KEYS.reduce((m, k) => m * (f[k][r[k]] ?? 1), base[r.type] * r.h);
    for (let it = 0; it < 12; it++) for (const k of KEYS) {
      const obs = {}, exp = {};
      for (const r of rows) {
        const v = r[k]; obs[v] = (obs[v] || 0) + r.n;
        exp[v] = (exp[v] || 0) + mu(r) / (f[k][v] ?? 1);
      }
      for (const v in obs) f[k][v] = (obs[v] + SHRINK) / (exp[v] + SHRINK);
    }
    // 离散程度：方差 = μ + μ²/ν
    let a = 0, b = 0;
    for (const r of rows) { const m = mu(r); a += (r.n - m) ** 2 - m; b += m * m; }
    const nu = rows.length > 20 && a > 0 ? Math.min(50, Math.max(0.5, b / a)) : 5;
    return { base, f, nu, rows, mu };
  }
  const pAny = (mu, nu) => 1 - (1 + mu / nu) ** -nu;

  // 这类水域的记录够不够用来算概率
  function typeInfo(trips, type, own) {
    const g = trips.filter((t) => geo.section(t.section).type === type && !geo.section(t.section).banned);
    const info = { trips: g.length, hours: g.reduce((a, t) => a + rules.hoursOf(t), 0), anglers: new Set(g.map((t) => t.angler)).size };
    return { g, info, ok: info.hours >= (own ? 40 : 60) && (own || info.anglers >= rules.R.minAnglers) };
  }

  // q: {type, date, tod, weather, hours, own}
  function recommend(trips, q) {
    const own = !!q.own, R = rules.R;
    const { g: inType, info, ok } = typeInfo(trips, q.type, own);
    if (!ok) return { enough: false, info, list: [] };
    const m = fit(trips), combos = new Map();
    for (const r of m.rows) {
      if (r.type !== q.type) continue;
      const k = [r.bait, r.layer, r.method].join('|'), o = combos.get(k) || { h: 0, who: new Set(), bait: r.bait, layer: r.layer, method: r.method };
      o.h += r.h; o.who.add(r.who); combos.set(k, o);
    }
    const good = [...combos.values()].filter((o) => o.h >= R.baitMinHours && (own || o.who.size >= R.minAnglers));
    const list = [];
    for (const s of geo.SECTIONS) {
      if (s.type !== q.type || s.banned) continue;
      const here = rules.rate(inType.filter((t) => t.section === s.id), own);
      if (!here.enough) continue;
      for (const c of good) {
        const row = { type: q.type, h: q.hours, section: s.id, bait: c.bait, layer: c.layer, method: c.method, season: rules.seasonOf(q.date), tod: q.tod, weather: q.weather };
        const mu = m.mu(row);
        list.push({ section: s.id, bait: c.bait, layer: c.layer, method: c.method, mu, p: pAny(mu, m.nu), comboHours: c.h, hereHours: here.hours, hereAnglers: here.anglers });
      }
    }
    list.sort((a, b) => b.p - a.p);
    return { enough: list.length > 0, info, list };
  }

  // 自查：只用前面的记录去猜后面的出钓，看说的概率和实际差多少
  function backtest(trips, today, days = 120, own = false) {
    const cut = rules.addDays(today, -days);
    const train = trips.filter((t) => t.date < cut), known = {};
    for (const ty of rules.TYPES) known[ty] = typeInfo(train, ty, own).ok; // 平时不报概率的水域，这里也不考
    const test = trips.filter((t) => t.date >= cut && known[geo.section(t.section).type]);
    if (train.length < 60 || test.length < 30) return null;
    const m = fit(train);
    const pts = test.map((t) => ({ p: pAny(rowsOf([t]).reduce((a, r) => a + m.mu(r), 0), m.nu), y: t.fish.length ? 1 : 0 }));
    const base = train.filter((t) => t.fish.length).length / train.length;
    const brier = (f) => pts.reduce((a, o) => a + (f(o) - o.y) ** 2, 0) / pts.length;
    pts.sort((a, b) => a.p - b.p);
    const bins = [];
    for (let i = 0; i < 4; i++) {
      const g = pts.slice(Math.floor((i * pts.length) / 4), Math.floor(((i + 1) * pts.length) / 4));
      bins.push({ n: g.length, said: g.reduce((a, o) => a + o.p, 0) / g.length, was: g.reduce((a, o) => a + o.y, 0) / g.length });
    }
    return { n: pts.length, bins, brier: brier((o) => o.p), baseBrier: brier(() => base) };
  }
  OS.reco = { fit, recommend, backtest, pAny };
})(globalThis);
