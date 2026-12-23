// 平台规则：日期、勘探颜色、积分、公开内容、上鱼率、排名、称号。没有界面，全部可以单独测试。
(function (root) {
  const OS = (root.OS = root.OS || {});
  const geo = OS.geo;

  // 这些数字都是先拟的，集中放在这里方便改。
  const R = {
    levelAt: [0, 0.01, 1, 2, 3.5], // 累计勘探量到多少算第几档
    staleDays: 180,                // 多久没测就标“旧”
    newPoints: 10,                 // 开一格新区
    refreshAfterDays: 30,          // 30 天内重复测不给分
    refreshMax: 8,                 // 刷新一格最多给几分
    minGradeForPoints: 2,          // 只擦个边不给分
    minAnglers: 3, minHours: 20,   // 公开统计至少要几个人、多少小时
    baitMinHours: 12,
    ownMinHours: 8,                // 只看自己的数据时，至少多少小时
    accessDays: 90,                // 最近多少天内分享过，才能看别人的
  };
  const TYPES = ['江', '河', '塘'];
  const SPECIES = ['鲫鱼', '鲤鱼', '草鱼', '翘嘴', '鳜鱼', '鲈鱼', '黑鱼', '鲢鳙', '青鱼', '罗非鱼', '其他'];
  const BAITS = ['商品饵', '蚯蚓', '红虫', '玉米', '软饵', '米诺', '亮片', 'VIB', '其他'];
  const LAYERS = ['上层', '中层', '底层'];
  const METHODS = ['台钓', '底钓', '路亚', '其他'];
  const TODS = ['清晨', '上午', '下午', '傍晚', '夜里'];
  const WEATHERS = ['晴', '多云', '阴', '小雨'];
  const SEASONS = ['春', '夏', '秋', '冬'];

  // ---- 日期一律用当地日期字符串 YYYY-MM-DD ----
  const pad = (n) => String(n).padStart(2, '0');
  const localDate = (d = new Date()) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const toDay = (s) => { const [y, m, d] = s.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 864e5); };
  const fromDay = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
  const addDays = (s, n) => fromDay(toDay(s) + n);
  const daysBetween = (a, b) => toDay(b) - toDay(a);
  const isDate = (s) => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && fromDay(toDay(s)) === s;
  const seasonOf = (s) => SEASONS[Math.floor(((+s.slice(5, 7) + 9) % 12) / 3)];
  const todOf = (h) => (h >= 4 && h < 8 ? '清晨' : h >= 8 && h < 12 ? '上午' : h >= 12 && h < 16 ? '下午' : h >= 16 && h < 20 ? '傍晚' : '夜里');

  // ---- 公开内容：只挑白名单里的字段，别的一律带不出去 ----
  function publicTrip(t) {
    return {
      kind: 'trip', angler: t.who, section: t.section, date: t.date, tod: t.tod, weather: t.weather,
      segs: t.segs.map((s) => ({ bait: s.bait, layer: s.layer, method: s.method, hours: s.hours })),
      fish: t.fish.map((f) => ({ species: f.species, cm: f.cm, seg: f.seg, released: !!f.released, measured: !!f.measured })),
    };
  }
  function publicSurvey(s) {
    return { kind: 'survey', angler: s.who, date: s.date, 
      // 按编号排序：不能让人从先后顺序看出怎么走的、停在哪
      cells: s.cells.map((c) => ({ cell: c.cell, grade: c.grade })).sort((a, b) => (a.cell < b.cell ? -1 : a.cell > b.cell ? 1 : 0)) };
  }

  // ---- 勘探 ----
  // surveys: 公开格式。同一个人同一天在同一格只算最好的一次，一天刷不绿。
  function surveyIndex(surveys) {
    const best = new Map();
    for (const s of surveys) for (const c of s.cells) {
      const k = c.cell + '|' + s.angler + '|' + s.date, o = best.get(k);
      if (!o || o.grade < c.grade) best.set(k, { cell: c.cell, date: s.date, grade: c.grade });
    }
    const idx = new Map();
    for (const { cell, date, grade } of best.values()) {
      const o = idx.get(cell) || { effort: 0, last: date, times: 0 };
      o.effort += grade / 4; o.times++; if (date > o.last) o.last = date;
      idx.set(cell, o);
    }
    for (const o of idx.values()) o.level = levelOf(o.effort);
    return idx;
  }
  // 算积分只看测得够细的记录，擦个边不会占掉新区，也不会挡住别人
  function pointIndex(surveys) {
    const idx = new Map();
    for (const s of surveys) addToPoints(idx, s);
    return idx;
  }
  function addToPoints(idx, s) {
    for (const c of s.cells) {
      if (c.grade < R.minGradeForPoints) continue;
      const o = idx.get(c.cell);
      if (!o) idx.set(c.cell, { last: s.date }); else if (s.date > o.last) o.last = s.date;
    }
  }
  function levelOf(effort) {
    let l = 0;
    R.levelAt.forEach((v, i) => { if (i && effort >= v) l = i; });
    return l;
  }
  function refreshPoints(age) {
    return age < R.refreshAfterDays ? 0 : Math.min(R.refreshMax, 1 + Math.floor(age / 60));
  }
  function scoreSurvey(idx, survey) {
    const out = { points: 0, fresh: 0, refreshed: 0, none: 0, cells: [] };
    const best = new Map(); // 同一格写了几次，只算最细的一次
    for (const c of survey.cells) best.set(c.cell, Math.max(best.get(c.cell) || 0, c.grade));
    for (const [cell, grade] of best) {
      const g = geo.CELLS.get(cell), had = idx.get(cell);
      let p = 0, why = '';
      if (!g || geo.section(g.section).banned) why = '禁捕水域';
      else if (grade < R.minGradeForPoints) why = '测得太少';
      else if (!had) { p = R.newPoints; why = '开新区'; out.fresh++; }
      else {
        p = refreshPoints(daysBetween(had.last, survey.date));
        why = p ? '刷新旧数据' : '最近刚测过';
        if (p) out.refreshed++;
      }
      if (!p) out.none++;
      out.points += p;
      out.cells.push({ cell, p, why });
    }
    return out;
  }
  function sectionSurvey(idx, sectionId, today) {
    let total = 0, done = 0, stale = 0, last = null;
    for (const g of geo.CELLS.values()) {
      if (g.section !== sectionId) continue;
      total++;
      const o = idx.get(g.id);
      if (!o) continue;
      done++;
      if (daysBetween(o.last, today) > R.staleDays) stale++;
      if (!last || o.last > last) last = o.last;
    }
    return { total, done, stale, last };
  }

  // ---- 渔获 ----
  const tidy = (x) => Math.round(x * 1e6) / 1e6; // 小数累加会差一点点，别因此卡在门槛外
  const hoursOf = (t) => tidy(t.segs.reduce((a, s) => a + s.hours, 0));
  function checkTrip(t, today) {
    const sec = geo.section(t.section);
    if (!sec) return '先选水域';
    if (sec.banned) return '这里是禁捕水域，不能记录出钓';
    if (!isDate(t.date)) return '日期不对';
    if (t.date > today) return '日期不能在今天之后';
    if (!t.segs.length) return '至少记一种饵';
    for (const s of t.segs) {
      if (!BAITS.includes(s.bait) || !LAYERS.includes(s.layer) || !METHODS.includes(s.method)) return '饵、水层或钓法没选好';
      if (typeof s.hours !== 'number' || !(s.hours > 0)) return '每种饵都要写用了多久，没钓到也要写';
      if (s.hours > 24) return '一种饵不能超过 24 小时';
    }
    if (hoursOf(t) > 72) return '总时间太长，请分几次记';
    for (const f of t.fish) {
      if (!SPECIES.includes(f.species)) return '鱼的品种没选';
      if (typeof f.cm !== 'number' || !(f.cm >= 2 && f.cm <= 250)) return '鱼长要在 2 到 250 厘米之间';
      if (!(Number.isInteger(f.seg) && f.seg >= 0 && f.seg < t.segs.length)) return '有一条鱼没选用的是哪种饵';
    }
    return '';
  }
  function rate(trips, own) {
    let hours = 0, fish = 0, last = null; const who = new Set();
    for (const t of trips) {
      hours += hoursOf(t); fish += t.fish.length; who.add(t.angler);
      if (t.fish.length && (!last || t.date > last)) last = t.date;
    }
    hours = tidy(hours);
    const enough = own ? hours >= R.ownMinHours : who.size >= R.minAnglers && hours >= R.minHours;
    return { trips: trips.length, hours, fish, anglers: who.size, enough, perHour: enough ? fish / hours : null, last: enough ? last : null };
  }
  function baitRates(trips, own) {
    const m = new Map();
    for (const t of trips) t.segs.forEach((s, i) => {
      const o = m.get(s.bait) || { bait: s.bait, hours: 0, fish: 0, who: new Set() };
      o.hours += s.hours; o.fish += t.fish.filter((f) => f.seg === i).length; o.who.add(t.angler);
      m.set(s.bait, o);
    });
    return [...m.values()].map((o) => {
      o.hours = tidy(o.hours);
      const enough = own ? o.hours >= R.ownMinHours / 2 : o.who.size >= R.minAnglers && o.hours >= R.baitMinHours;
      return { bait: o.bait, hours: o.hours, enough, perHour: enough ? o.fish / o.hours : null };
    }).sort((a, b) => (b.perHour ?? -1) - (a.perHour ?? -1) || b.hours - a.hours);
  }
  const seasonRates = (trips, own) => SEASONS.map((s) => ({ season: s, ...rate(trips.filter((t) => seasonOf(t.date) === s), own) }));

  // ---- 能不能看别人的 ----
  function canSeeOthers(state, today) {
    if (!state.sharing) return false;
    const ok = (d) => { const n = daysBetween(d, today); return n >= 0 && n <= R.accessDays; };
    return state.trips.some((t) => t.shared && ok(t.date)) || state.surveys.some((s) => s.shared && ok(s.date));
  }

  // ---- 时间段和排名 ----
  function period(kind, today, back = 0) {
    let [y, m] = today.split('-').map(Number);
    if (kind === '今年') { y -= back; return { from: y + '-01-01', to: y + '-12-31', name: y + ' 年' }; }
    if (kind === '本季') {
      let q = y * 4 + Math.floor((m - 1) / 3) - back; y = Math.floor(q / 4); q %= 4;
      return { from: y + '-' + pad(q * 3 + 1) + '-01', to: addDays(q === 3 ? y + 1 + '-01-01' : y + '-' + pad(q * 3 + 4) + '-01', -1), name: y + ' 年第 ' + (q + 1) + ' 季度' };
    }
    let k = y * 12 + (m - 1) - back; y = Math.floor(k / 12); m = (k % 12) + 1;
    return { from: y + '-' + pad(m) + '-01', to: addDays(m === 12 ? y + 1 + '-01-01' : y + '-' + pad(m + 1) + '-01', -1), name: y + ' 年 ' + m + ' 月' };
  }
  const within = (d, p) => d >= p.from && d <= p.to;
  // 两条赛道：big 比最大一条（只收用量鱼尺量过的），total 比总数（放流的也算）
  function ranking(trips, type, p, track) {
    const m = new Map();
    for (const t of trips) {
      if (geo.section(t.section).type !== type || !within(t.date, p)) continue;
      const o = m.get(t.angler) || { angler: t.angler, total: 0, released: 0, big: 0, species: '', at: '' };
      for (const f of t.fish) {
        o.total++; if (f.released) o.released++;
        if (track === 'total') { if (t.date > o.at) o.at = t.date; }
        else if (f.measured && (f.cm > o.big || (f.cm === o.big && t.date < o.at))) { o.big = f.cm; o.species = f.species; o.at = t.date; }
      }
      m.set(t.angler, o);
    }
    const v = (o) => (track === 'big' ? o.big : o.total);
    const rows = [...m.values()].filter((o) => v(o) > 0)
      .sort((a, b) => v(b) - v(a) || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0) || (a.angler < b.angler ? -1 : 1));
    return rows.map((o, i) => ({ ...o, rank: i + 1, value: v(o) }));
  }
  // 按时间顺序重放所有公开勘探，算出每个人在时间段内的积分
  function surveyPoints(surveys, p) {
    const m = new Map();
    const idx = new Map();
    for (const s of [...surveys].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))) {
      const sc = scoreSurvey(idx, s);
      if (!p || within(s.date, p)) {
        const o = m.get(s.angler) || { angler: s.angler, points: 0, fresh: 0, refreshed: 0 };
        o.points += sc.points; o.fresh += sc.fresh; o.refreshed += sc.refreshed;
        m.set(s.angler, o);
      }
      addToPoints(idx, s);
    }
    return [...m.values()].filter((o) => o.points > 0).sort((a, b) => b.points - a.points || (a.angler < b.angler ? -1 : 1)).map((o, i) => ({ ...o, rank: i + 1 }));
  }

  // ---- 个人称号（名字是先拟的）----
  const BADGES = [
    { name: '开张', by: 'fish', need: 1, text: '钓到第一条鱼' },
    { name: '百尾', by: 'fish', need: 100, text: '累计 100 条，放流也算' },
    { name: '半米', by: 'big', need: 50, text: '量过的一条到 50 厘米' },
    { name: '过米', by: 'big', need: 100, text: '量过的一条到 1 米' },
    { name: '开荒人', by: 'fresh', need: 20, text: '开 20 格新区' },
    { name: '拓荒者', by: 'fresh', need: 100, text: '开 100 格新区' },
    { name: '守图人', by: 'refreshed', need: 30, text: '刷新 30 格旧数据' },
  ];
  function badges(trips, pts) {
    let fish = 0, big = 0;
    for (const t of trips) for (const f of t.fish) { fish++; if (f.measured && f.cm > big) big = f.cm; }
    const have = { fish, big, fresh: pts ? pts.fresh : 0, refreshed: pts ? pts.refreshed : 0 };
    return BADGES.map((b) => ({ ...b, have: have[b.by], got: have[b.by] >= b.need }));
  }

  // ---- 饵的沉降速度：同一段深度计时几次 ----
  function sinkSpeed(depthCm, secs) {
    const v = secs.filter((s) => s > 0);
    if (!(depthCm > 0) || !v.length) return null;
    const sp = v.map((s) => depthCm / s), mean = sp.reduce((a, b) => a + b, 0) / sp.length;
    const sd = sp.length > 1 ? Math.sqrt(sp.reduce((a, b) => a + (b - mean) ** 2, 0) / (sp.length - 1)) : null;
    return { cms: mean, sd, n: sp.length };
  }

  OS.rules = { R, TYPES, SPECIES, BAITS, LAYERS, METHODS, TODS, WEATHERS, SEASONS, BADGES, localDate, addDays, daysBetween, isDate,
    seasonOf, todOf, publicTrip, publicSurvey, surveyIndex, pointIndex, levelOf, refreshPoints, scoreSurvey, sectionSurvey, hoursOf, checkTrip, rate,
    baitRates, seasonRates, canSeeOthers, period, ranking, surveyPoints, badges, sinkSpeed };
})(globalThis);
