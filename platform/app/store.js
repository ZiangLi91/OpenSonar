// 存储：全部在这台设备的浏览器里，没有服务器。照片单独存，免得把记录挤爆。
(function (root) {
  const OS = (root.OS = root.OS || {});
  const { rules, geo, demo } = OS;
  const KEY = 'opensonar.platform.v1', PHOTO = KEY + '.photo.';
  const ME = 'me';
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const num = (v, lo, hi, d = null) => (typeof v === 'number' && isFinite(v) && v >= lo && v <= hi ? v : d);
  const arr = (v) => (Array.isArray(v) ? v : []);
  const okId = (v) => typeof v === 'string' && /^[\w-]{1,40}$/.test(v);

  function fresh(today) {
    return { v: 1, nick: '我', sharing: true, demoDay: today, ...demo.mySeed(today, ME), live: null, draft: null, ui: {} };
  }
  // 读回来的东西（旧版本、粘贴的备份）先整理成认识的样子，不认识的丢掉
  // until：允许的最晚日期。恢复备份时传今天；开机读取不传，免得手机日期调错就把记录丢了
  function clean(raw, until = '9999-12-31') {
    if (!raw || typeof raw !== 'object' || raw.v !== 1) return null;
    const lures = arr(raw.lures).filter((l) => l && okId(l.id)).map(cleanLure).filter((l) => l.name);
    const trips = arr(raw.trips).filter((t) => t && okId(t.id)).map(cleanTrip).filter((t) => !rules.checkTrip(t, until));
    const surveys = arr(raw.surveys).filter((s) => s && okId(s.id) && rules.isDate(s.date) && s.date <= until).map((s) => ({
      id: s.id, demo: !!s.demo, who: ME, date: s.date, shared: !!s.shared,
      cells: arr(s.cells).filter((c) => c && geo.CELLS.has(c.cell) && [1, 2, 3, 4].includes(c.grade)).map((c) => ({ cell: c.cell, grade: c.grade })),
    })).filter((s) => s.cells.length);
    return { v: 1, nick: str(raw.nick, 12) || '我', sharing: raw.sharing !== false, demoDay: rules.isDate(raw.demoDay) ? raw.demoDay : null, lures, trips, surveys,
      live: raw.live && typeof raw.live === 'object' && Array.isArray(raw.live.segs) && raw.live.segs.length ? raw.live : null,
      draft: raw.draft && ['trip', 'lure'].includes(raw.draft.kind) && raw.draft.data ? raw.draft : null,
      ui: raw.ui && typeof raw.ui === 'object' ? raw.ui : {} };
  }
  function cleanLure(l) {
    return { id: l.id, demo: !!l.demo, name: str(l.name, 24), bait: rules.BAITS.includes(l.bait) ? l.bait : '其他', g: num(l.g, 0, 2000), cm: num(l.cm, 0, 100),
      floats: !!l.floats, depthCm: num(l.depthCm, 1, 2000), secs: arr(l.secs).filter((s) => num(s, 0.05, 600) != null).slice(0, 20), photo: okId(l.photo) ? l.photo : null };
  }
  function cleanTrip(t) {
    const c = geo.CELLS.get(t.spot);
    return { id: t.id, demo: !!t.demo, who: ME, date: t.date, section: t.section, spot: c && c.section === t.section ? t.spot : null,
      tod: rules.TODS.includes(t.tod) ? t.tod : '上午', weather: rules.WEATHERS.includes(t.weather) ? t.weather : '晴', shared: !!t.shared, note: str(t.note, 300),
      segs: arr(t.segs).filter(Boolean).map((s) => ({ bait: s.bait, layer: s.layer, method: s.method, hours: s.hours, lureId: okId(s.lureId) ? s.lureId : null })),
      fish: arr(t.fish).filter(Boolean).map((f) => ({ id: okId(f.id) ? f.id : uid(), species: f.species, cm: f.cm, seg: f.seg, released: !!f.released, measured: !!f.measured, time: /^\d\d:\d\d$/.test(f.time) ? f.time : '', photo: okId(f.photo) ? f.photo : null })) };
  }
  const mem = {}; let seen = null, saved = true;
  function raw(k) { try { return localStorage.getItem(k); } catch { return mem[k] || null; } }
  function put(k, v) { mem[k] = v; try { localStorage.setItem(k, v); return true; } catch { return false; } }
  function load(today) {
    let s = null;
    seen = raw(KEY);
    try { s = clean(JSON.parse(seen)); } catch { /* 坏数据按没有处理 */ }
    s = s || fresh(today);
    if (!s.demoDay) s.demoDay = today;
    return s;
  }
  const save = (s) => { saved = put(KEY, JSON.stringify(s)); seen = raw(KEY); return saved; };
  const changedElsewhere = () => raw(KEY) !== seen; // 别的标签页写过
  const getPhoto = (id) => { const v = id && raw(PHOTO + id); return v && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(v) ? v : ''; };
  const setPhoto = (id, v) => put(PHOTO + id, v);
  function sweepPhotos(s) { // 没有记录再用到的照片删掉
    const used = new Set([...s.trips.flatMap((t) => t.fish.map((f) => f.photo)), ...s.lures.map((l) => l.photo),
      ...arr(s.live && s.live.fish).map((f) => f.photo), ...arr(s.draft && s.draft.data.fish).map((f) => f.photo), s.draft && s.draft.data.photo]);
    try { for (const k of Object.keys(localStorage)) if (k.startsWith(PHOTO) && !used.has(k.slice(PHOTO.length))) localStorage.removeItem(k); } catch { /* 存不了就算了 */ }
  }
  OS.store = { ME, uid, fresh, clean, cleanTrip, cleanLure, load, save, changedElsewhere, saved: () => saved, getPhoto, setPhoto, sweepPhotos };
})(globalThis);
