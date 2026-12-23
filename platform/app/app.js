// 界面。所有数据变化走 commit()，所有点击走 data-a，所有输入走 data-f。
(function (root) {
  const OS = root.OS, { geo, rules: R, reco, demo, store } = OS, { ME } = store;
  const $ = (i) => document.getElementById(i);
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const today = () => R.localDate();
  let S = store.load(today()), tab = 'map', sheet = null, map = null, mode = null, ver = 0, cache = {}, swStart = 0, toastT = 0, toastFn = null, ai = null, aiBusy = false;
  S.ui = { layer: 'survey', recs: '记录', type: '河', per: '本季', track: 'big', rtype: '河', rtod: null, rw: '多云', rh: 3, ...S.ui };
  const others = (() => { let k, v; return () => { const t = S.demoDay; if (k !== t) { k = t; v = { trips: demo.makeTrips(t), surveys: demo.makeSurveys(t) }; } return v; }; })();

  // ---- 派生数据，按版本缓存 ----
  const memo = (k, f) => { const t = today() + '|' + ver + k; if (!(t in cache)) cache[t] = f(); return cache[t]; };
  const access = () => memo('acc', () => R.canSeeOthers(S, today()));
  const mineAll = () => memo('mine', () => S.trips.map(R.publicTrip));
  const mineShared = () => memo('shared', () => (S.sharing ? S.trips.filter((t) => t.shared) : []).map(R.publicTrip));
  const sharedSurveys = () => memo('ss', () => (S.sharing ? S.surveys.filter((s) => s.shared) : []).map(R.publicSurvey));
  const statTrips = () => memo('st', () => (access() ? others().trips.concat(mineShared()) : mineAll()));
  const pubSurveys = () => memo('ps', () => others().surveys.concat(sharedSurveys()));
  const viewIdx = () => memo('vi', () => R.surveyIndex((access() ? others().surveys : []).concat(S.surveys.map(R.publicSurvey))));
  const myPts = () => memo('mp', () => R.surveyPoints(pubSurveys()).find((o) => o.angler === ME) || { points: 0, fresh: 0, refreshed: 0 });
  function commit() { ver++; cache = {}; persist(); }
  function persist() { $('nosave').hidden = store.save(S); }
  // 每次操作前先看看别的标签页有没有改过，改过就用新的，免得互相盖掉
  function sync() {
    if (!store.changedElsewhere()) return;
    const u = S.ui; S = store.load(today()); S.ui = { ...S.ui, ...u }; ver++; cache = {};
    const k = sheet && sheet.kind, gone = (k === 'view' || k === 'ask') && !S.trips.some((t) => t.id === sheet.id);
    if (((k === 'trip' || k === 'lure') && (!S.draft || S.draft.kind !== k)) || (k === 'rig' && !S.live) || (k === 'fish' && !S.live) || gone) closeSheet(); else { if (sheet) drawSheet(); render(true); }
  }

  // ---- 小工具 ----
  const nameOf = (a) => (a === ME ? S.nick : a);
  const md = (d) => +d.slice(5, 7) + ' 月 ' + +d.slice(8, 10) + ' 日';
  const day = (d) => (d.slice(0, 4) === today().slice(0, 4) ? '' : d.slice(0, 4) + ' 年 ') + md(d);
  const ago = (d) => { const n = R.daysBetween(d, today()); return n <= 0 ? '今天' : n === 1 ? '昨天' : n < 60 ? n + ' 天前' : n < 700 ? Math.round(n / 30) + ' 个月前' : Math.round(n / 365) + ' 年前'; };
  const hrs = (h) => (h < 0.95 && h > 0 ? Math.max(1, Math.round(h * 60)) + ' 分钟' : String(Math.round(h * 10) / 10) + ' 小时');
  const per = (v) => v.toFixed(2) + ' 条/小时';
  const opts = (a, v, blank) => (blank ? `<option value="">${blank}</option>` : '') + a.map((o) => { const [k, n] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(k)}"${k === v ? ' selected' : ''}>${esc(n)}</option>`; }).join('');
  const seg = (act, list, cur) => `<div class="seg">${list.map((o) => { const [k, n] = Array.isArray(o) ? o : [o, o]; return `<button data-a="${act}" data-v="${esc(k)}" aria-pressed="${k === cur}">${esc(n)}</button>`; }).join('')}</div>`;
  const bars = (rows) => { const m = Math.max(0.01, ...rows.map((r) => r.v ?? 0)); return rows.map((r) => `<div class="bar"><span>${esc(r.n)}</span><span>${r.v == null ? '' : `<i style="width:${Math.max(1, (r.v / m) * 100)}%"></i>`}</span><span>${r.v == null ? '数据不够' : r.v.toFixed(2)}</span></div>`).join(''); };
  const lureName = (id) => { const l = S.lures.find((x) => x.id === id); return l ? l.name : ''; };
  const openSecs = () => geo.SECTIONS.filter((s) => !s.banned).map((s) => [s.id, s.name + '（' + s.type + '）']);
  const segText = (s) => (lureName(s.lureId) || s.bait) + '，' + s.layer + '，' + s.method;
  function toast(t, fn) {
    clearTimeout(toastT); toastFn = fn || null; const e = $('toast');
    e.innerHTML = `<span>${esc(t)}${store.saved() ? '' : '。但没能存进浏览器，关掉页面就没了'}</span>${fn ? '<button data-a="undo">撤销</button>' : ''}`;
    try { e.hidePopover(); e.showPopover(); } catch { /* 老浏览器没有弹层 */ }
    toastT = setTimeout(() => { try { e.hidePopover(); } catch { /* 同上 */ } }, fn ? 7000 : 3500);
  }
  const FISH = '<path d="M4 40C24 12 66 8 96 34l24-20c-4 14-4 38 0 52L96 46C66 72 24 68 4 40Z"/>';

  // ---- 页面 ----
  const ICON = {
    map: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14"/>', trips: '<path d="M4 21L17 3M17 3c3 3 3 7 2 11M19 14a2 2 0 1 1-3 2"/>',
    reco: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/><path d="M12 12h.01"/>', rank: '<path d="M7 4h10v5a5 5 0 0 1-10 0zM7 6H4c0 3 1 5 4 5M17 6h3c0 3-1 5-4 5M12 14v4M8 21h8"/>',
    me: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-5 4-7 8-7s7 2 8 7"/>',
  };
  const TABS = [['map', '地图'], ['trips', '出钓'], ['reco', '推荐'], ['rank', '排行'], ['me', '我的']];
  function render(keep) {
    $('tabs').innerHTML = TABS.map(([k, n]) => `<button data-a="tab" data-v="${k}"${k === tab ? ' aria-current="page"' : ''}><svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>${n}</button>`).join('');
    $('pts').textContent = myPts().points + ' 积分';
    $('view-map').hidden = tab !== 'map'; $('view').hidden = tab === 'map';
    if (tab === 'map') renderMap();
    else { const v = $('view'), y = v.scrollTop; v.innerHTML = { trips: vTrips, reco: vReco, rank: vRank, me: vMe }[tab](); v.scrollTop = keep ? y : 0; }
  }

  function renderMap() {
    $('layers').innerHTML = [['survey', '勘探进度'], ['rate', '上鱼率']].map(([k, n]) => `<button data-a="layer" data-v="${k}" aria-pressed="${S.ui.layer === k}">${n}</button>`).join('');
    const sv = S.ui.layer === 'survey';
    $('mapmsg').innerHTML = mode === 'draw' ? '在水面上划一条线，当作船走过的路 <button data-a="drawoff">取消</button>'
      : mode === 'pick' ? '点一下你钓鱼的位置 <button data-a="pickoff">取消</button>' : access() ? '' : '现在只看得到你自己的数据 <button data-a="tab" data-v="me">为什么</button>';
    $('legend').innerHTML = sv
      ? `<div class="ramp">${[0, 1, 2, 3, 4].map((i) => `<i style="background:var(--l${i})"></i>`).join('')}</div><div class="lg"><span>没测过</span><span>反复测过</span></div><div><i class="hatch"></i> 半年以上没更新</div>`
      : `<div class="ramp">${[1, 2, 3, 4].map((i) => `<i style="background:var(--r${i})"></i>`).join('')}</div><div class="lg"><span>低</span><span>每小时上鱼数</span><span>高</span></div>`;
    $('survey').hidden = !!mode || !sv;
    const own = !access(), last = {}, rates = {}, idx = viewIdx();
    for (const s of geo.SECTIONS) {
      last[s.id] = R.sectionSurvey(idx, s.id, today()).last;
      rates[s.id] = R.rate(statTrips().filter((t) => t.section === s.id), own).perHour;
    }
    map.set({ idx, none: own ? '你没测过' : '没人测过', layer: S.ui.layer, last, rates, today: today(), spots: [...new Set(S.trips.map((t) => t.spot).filter(Boolean))], sel: sheet && sheet.kind === 'cell' ? sheet.id : null });
  }

  function tripRow(t) {
    const h = R.hoursOf(t), big = t.fish.reduce((a, f) => (!a || f.cm > a.cm ? f : a), null), ph = big && store.getPhoto(big.photo);
    return `<li><button class="item" data-a="trip" data-v="${t.id}">${ph ? `<img class="thumb" alt="" src="${ph}">` : ''}<span><b>${t.fish.length ? t.fish.length + ' 条，最大' + esc(big.species) + ' ' + big.cm + ' 厘米' : '没上鱼'}</b><small>${day(t.date)}，${esc(geo.section(t.section).name)}，${hrs(h)}</small></span><span class="tag">${t.shared && S.sharing ? '已分享' : '只有自己看'}</span></button></li>`;
  }
  function vTrips() {
    const sw = `<div class="row sp" style="margin-bottom:16px">${seg('recs', ['记录', '饵库'], S.ui.recs)}<button class="text" data-a="${S.ui.recs === '记录' ? 'newtrip' : 'newlure'}">${S.ui.recs === '记录' ? '补记一趟' : '加一个饵'}</button></div>`;
    const dr = S.draft ? `<div class="box row sp"><span>有一份没写完的${S.draft.kind === 'trip' ? '记录' : '饵'}</span><span><button data-a="resume">继续写</button> <button class="text bad" data-a="dropdraft">丢掉</button></span></div>` : '';
    if (S.ui.recs === '饵库') return sw + dr + vLures();
    const L = S.live;
    const live = L ? `<section class="live"><div>${esc(geo.section(L.section)?.name || '')}，${esc(segText(L.segs[L.segs.length - 1]))}</div><div class="clock" id="clock">${clock()}</div><div>${L.fish.length ? '已上 ' + L.fish.length + ' 条' : '还没上鱼'}${L.since ? '' : '，已暂停'}</div>
      <div class="row" style="margin-top:14px"><button class="pri" data-a="livefish">上鱼了</button><button data-a="liverig">换饵</button><button data-a="livepause">${L.since ? '暂停' : '继续'}</button><button data-a="livestop">收竿</button></div></section>`
      : `<section class="live"><h2>今天去哪钓？</h2><p>开始后自动计时，收竿就存。没钓到也会记下来，这样上鱼率才算得准。</p><button class="pri" data-a="golive">开始出钓</button></section>`;
    const T = [...S.trips].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    const n = T.reduce((a, t) => a + t.fish.length, 0), h = T.reduce((a, t) => a + R.hoursOf(t), 0);
    return sw + live + dr + `<h2>${T.length ? `${T.length} 趟，${n} 条` : '还没有记录'}</h2>${T.length ? `<p class="s">共 ${hrs(h)}，平均 ${per(n / h)}。${T.some((t) => t.demo) ? '其中有几条是演示记录，可以在“我的”里清掉。' : ''}</p>` : '<p>开始一次出钓，或者补记以前的。</p>'}<ul class="list">${T.map(tripRow).join('')}</ul>`;
  }
  function vLures() {
    if (!S.lures.length) return '<h2>饵库是空的</h2><p>加上你常用的饵。重量和沉降速度以后给抛投和刹车计算用。</p>';
    return `<h2>${S.lures.length} 个饵</h2><ul class="list">${S.lures.map((l) => {
      let h = 0, n = 0; for (const t of S.trips) t.segs.forEach((s, i) => { if (s.lureId === l.id) { h += s.hours; n += t.fish.filter((f) => f.seg === i).length; } });
      const v = R.sinkSpeed(l.depthCm, l.secs), ph = store.getPhoto(l.photo);
      return `<li><button class="item" data-a="lure" data-v="${l.id}">${ph ? `<img class="thumb" alt="" src="${ph}">` : ''}<span><b>${esc(l.name)} <span class="tag">${esc(l.bait)}</span></b><small>${[l.g != null ? l.g + ' 克' : '', l.cm != null ? l.cm + ' 厘米' : '', l.floats ? '浮水' : v ? '每秒沉 ' + v.cms.toFixed(0) + ' 厘米' : '没测沉降'].filter(Boolean).join('，')}<br>${h ? `用了 ${hrs(h)}，上 ${n} 条` : '还没用过'}</small></span></button></li>`;
    }).join('')}</ul>`;
  }

  function vReco() {
    const u = S.ui, own = !access(), tod = u.rtod || R.todOf(new Date().getHours());
    const q = { type: u.rtype, date: today(), tod, weather: u.rw, hours: u.rh, own };
    const r = memo('r' + JSON.stringify(q), () => reco.recommend(statTrips(), q));
    const form = `<h2>今天怎么钓</h2><div class="row" style="margin:12px 0">${seg('rtype', R.TYPES, u.rtype)}</div>
      <div class="g2" style="grid-template-columns:repeat(3,minmax(0,1fr))"><label>时段<select data-ui="rtod" id="rtod">${opts(R.TODS, tod)}</select></label><label>天气<select data-ui="rw" id="rw">${opts(R.WEATHERS, u.rw)}</select></label><label>打算钓<select data-ui="rh" id="rh">${opts([1, 2, 3, 4, 6, 8].map((n) => [n, n + ' 小时']), u.rh)}</select></label></div>`;
    const advice = `<div class="box"><b>老话先参考着：</b>春钓滩，夏钓潭，秋钓荫，冬钓阳。现在是${R.seasonOf(today())}天。这是经验，不是算出来的。</div>`;
    if (!r.enough) return form + `<h3>数据不够，不报概率</h3><p>${own ? `你自己记了 ${r.info.trips} 趟、${hrs(r.info.hours)}${esc(u.rtype)}钓。攒到 40 小时，或者分享记录后看大家的数据，就能算了。` : `这类水域只有 ${r.info.anglers} 个人、${hrs(r.info.hours)}的记录。`}</p>${advice}`;
    const bySec = []; for (const o of r.list) { const g = bySec.find((x) => x[0].section === o.section); if (g) g.push(o); else bySec.push([o]); }
    const p5 = (p) => (p < 0.05 ? '不到 5%' : p > 0.95 ? '95% 以上' : Math.round(p * 20) * 5 + '%');
    const spot = (id) => {
      const mine = [...new Set(S.surveys.flatMap((s) => s.cells.map((c) => c.cell)))].filter((c) => geo.CELLS.get(c).section === id);
      let best = null;
      for (const a of mine) for (const b of mine) { const [c, d] = geo.parseCell(a), [e, f] = geo.parseCell(b); if (a < b && Math.abs(c - e) <= 1 && Math.abs(d - f) <= 1) { const k = Math.abs(demo.fakeUnderwater(a).depth - demo.fakeUnderwater(b).depth); if (!best || k > best.k) best = { k, a }; } }
      return best && best.k >= 0.3 ? `<p class="s">你测过的地方里，水深变化最大的在 ${best.a} 一带，可以先试。这一步只在手机里算，水深是模拟的。<button class="text" data-a="goto" data-v="${best.a}">在地图上看</button></p>` : '';
    };
    const bt = memo('bt', () => reco.backtest(statTrips(), today(), 120, own));
    return form + `<p class="s" style="margin-top:16px">百分数是“${u.rh} 小时里至少上一条”的可能性，从${own ? '你自己的' : ''} ${r.info.trips} 趟记录里算出来${own ? '。' : '，其中别人的都是演示数据，不能当真去钓。'}</p>` +
      bySec.map((g) => { const o = g[0]; return `<section class="reco"><div class="top"><div><h3>${esc(geo.section(o.section).name)}</h3><div>${esc(o.bait)}，${esc(o.layer)}，${esc(o.method)}</div><div class="s">这里 ${o.hereAnglers} 个人记了 ${hrs(o.hereHours)}</div></div><div class="pct"${o.p < 0.05 || o.p > 0.95 ? ' style="font-size:28px"' : ''}>${p5(o.p)}</div></div>${g.length > 1 ? `<p class="s">也可以用${g.slice(1, 3).map((x) => `${esc(x.bait)}（${p5(x.p)}）`).join('、')}</p>` : ''}${spot(o.section)}</section>`; }).join('') +
      (bt ? `<details><summary>这个概率准不准</summary><p>用 4 个月以前的记录，去猜最近 4 个月的 ${bt.n} 趟，再和实际对照：</p>${bt.bins.map((b) => `<div class="row sp"><span>平均说 ${Math.round(b.said * 100)}%</span><b>实际 ${Math.round(b.was * 100)}%</b></div>`).join('')}<p class="s">演示数据本来就是按类似规律编的，所以这里只能说明算法没算错，不能说明真鱼也这么听话。有了真实记录要重新对照。</p></details>` : '') + advice;
  }

  const champs = (p, tr, ty) => R.ranking(statTrips(), ty, p, tr);
  const val = (o, tr) => (tr === 'big' ? o.value + ' 厘米' : o.value + ' 条');
  function vRank() {
    const u = S.ui, svy = u.type === '勘探', p = R.period(u.per, today());
    const top = `<h2>排行</h2><div class="row" style="margin:10px 0">${seg('type', [['江', '江冠'], ['河', '河冠'], ['塘', '塘冠'], ['勘探', '勘探']], u.type)}</div><div class="row">${seg('per', ['本月', '本季', '今年'], u.per)}${svy ? '' : seg('track', [['big', '最大一条'], ['total', '总数']], u.track)}</div>`;
    if (!access()) return top + `<div class="box"><h3 style="margin-top:0">分享后才能看排名</h3><p>你现在没有分享记录，所以只有自己的数据。</p><button data-a="tab" data-v="me">去看分享设置</button></div>`;
    const rows = svy ? R.surveyPoints(pubSurveys(), p).map((o) => ({ ...o, value: o.points })) : champs(p, u.track, u.type);
    const v = (o) => (svy ? o.points + ' 分' : val(o, u.track));
    const sub = (o) => (svy ? `新开 ${o.fresh} 格，刷新 ${o.refreshed} 格` : u.track === 'big' ? `${esc(o.species)}，${day(o.at)}` : `放流 ${o.released} 条`);
    const title = svy ? '勘探第一' : u.type + '冠';
    const past = [1, 2, 3].map((b) => { const q = R.period(u.per, today(), b), w = (svy ? R.surveyPoints(pubSurveys(), q) : champs(q, u.track, u.type))[0]; return `<li class="row sp"><span>${q.name}</span><span><b>${w ? esc(nameOf(w.angler)) : '空缺'}</b> ${w ? v(w) : ''}</span></li>`; }).join('');
    const i = rows.findIndex((o) => o.angler === ME), show = rows.slice(0, 10); if (i >= 10) show.push(rows[i]);
    return top + (rows.length ? `<div class="champ"><div><div class="s">${title}，${p.name}暂时领先</div><strong>${esc(nameOf(rows[0].angler))}</strong><div class="s">${sub(rows[0])}</div></div><div class="v">${v(rows[0])}</div></div>
      <ul class="list">${show.map((o) => `<li><div class="rk${o.angler === ME ? ' me' : ''}"><b class="num">${o.rank}</b><span><b>${esc(nameOf(o.angler))}</b><br><small>${sub(o)}</small></span><b class="num">${v(o)}</b></div></li>`).join('')}</ul>${i < 0 ? '<p class="s">你在这个榜上还没有成绩。</p>' : ''}` : `<div class="box">${p.name}还没有人上榜。</div>`) +
      `<h3>往期${title}</h3><ul class="list">${past}</ul><p class="s" style="margin-top:14px">${svy ? '只算分享出来的勘探。禁捕水域没有积分。' : u.track === 'big' ? '只收用量鱼尺量过的鱼。' : '放流的鱼也算。'}</p>`;
  }

  function vMe() {
    const a = access(), pts = myPts(), B = R.badges(S.trips, pts), hasDemo = S.trips.some((t) => t.demo) || S.surveys.some((s) => s.demo) || S.lures.some((l) => l.demo);
    const sh = S.surveys.filter((s) => s.shared).length, st = S.trips.filter((t) => t.shared).length;
    return `<h2>${esc(S.nick)}</h2><label style="max-width:240px">排行上显示的名字<input id="nick" data-nick maxlength="12" value="${esc(S.nick)}"></label>
      <h3>分享</h3><label class="ck"><input type="checkbox" id="sharing" data-sharing${S.sharing ? ' checked' : ''}>参与分享</label>
      <p>${a ? '你能看到别人的上鱼统计、勘探进度和排行。' : S.sharing ? `最近 ${R.R.accessDays} 天内分享过一条记录或一次勘探，就能看别人的数据。` : '现在你的记录全部收回，也看不到别人的。自己的记录、饵库和勘探照常用。'}</p>
      <p class="s">${S.sharing ? `已分享 ${st} 趟出钓、${sh} 次勘探。每次公开前都会再问你。` : ''}准确钓点、水深和底质始终留在这台设备上。</p>
      <div class="row"><button data-a="surveys">我的勘探</button></div>
      <h3>积分</h3><div class="row" style="align-items:end"><span class="pct">${pts.points}</span><span>新开 ${pts.fresh} 格，刷新 ${pts.refreshed} 格</span></div><p class="s">积分能换什么还没定。</p>
      <h3>称号</h3><ul class="list">${B.map((b) => `<li class="${b.got ? '' : 'off'}"><div class="row sp"><b>${b.name}</b><span class="s">${b.got ? '已获得' : Math.min(b.have, b.need) + ' / ' + b.need}</span></div><div class="s">${b.text}</div>${b.got ? '' : `<div class="meter"><i style="width:${Math.min(100, (b.have / b.need) * 100)}%"></i></div>`}</li>`).join('')}</ul>
      <details style="margin-top:22px"><summary>规则</summary><ul class="pub"><li>开一格新区 ${R.R.newPoints} 分。</li><li>${R.R.refreshAfterDays} 天内重测同一格不给分。之后越旧分越高，最多 ${R.R.refreshMax} 分。</li><li>同一个人一天内反复测同一格，颜色只算一次。</li><li>禁捕水域不能勘探，也不能记出钓。</li><li>一片水域至少有 ${R.R.minAnglers} 个人、${R.R.minHours} 小时的记录，才公开上鱼率。</li></ul><p class="s">这些数字和称号名字是先拟的，可以改。</p></details>
      <details><summary>备份</summary><p>记录存在这个浏览器里，换手机或清掉浏览器数据就没了。照片不在备份里。</p><div class="row"><button data-a="export">导出备份</button><button data-a="import">恢复备份</button></div></details>
      ${hasDemo ? '<div class="block"><p>“我”名下有几条演示记录，方便你先看样子。真要用时清掉它们。</p><button data-a="cleardemo">清掉我的演示记录</button></div>' : ''}
      ${R.daysBetween(S.demoDay, today()) > 30 ? '<div class="block"><p>钓友的演示数据停在 ' + day(S.demoDay) + '。挪到今天后，你的积分可能会变。</p><button data-a="demoday">挪到今天</button></div>' : ''}
      <p class="s" style="margin-top:20px">雏形版本。水域是虚构的，其他钓友是演示数据，没有连服务器，“分享”只在这台设备上模拟。</p>`;
  }

  // ---- 弹出页 ----
  const head = (t) => `<div class="sh"><h2>${t}</h2><button class="text" data-a="close">关闭</button></div>`;
  function openSheet(s) { sheet = s; drawSheet(); const d = $('sheet'); if (!d.open) d.showModal(); d.scrollTop = 0; if (tab === 'map') renderMap(); }
  function drawSheet() {
    const d = $('sheet'), y = d.scrollTop, id = document.activeElement && document.activeElement.id;
    $('sheetbody').innerHTML = SHEETS[sheet.kind](sheet); d.scrollTop = y;
    if (id && $(id) && d.contains($(id))) $(id).focus({ preventScroll: true });
  }
  function closeSheet() {
    swStart = 0; const was = sheet; sheet = null; $('sheet').open && $('sheet').close();
    if (was && was.kind === 'track') { map.clearTrack(); mode = null; map.drawMode(false); }
    render(true);
  }

  const photoBlock = (p, act) => { const v = store.getPhoto(p); return `${v ? `<img class="photo" alt="照片" src="${v}">` : ''}<div class="row"><span class="file">${v ? '换一张' : '拍照或选照片'}<input type="file" accept="image/*" aria-label="选照片" data-photo="${act}"></span>${v ? `<button class="text bad" data-a="rmphoto" data-v="${act}">去掉</button>` : ''}</div>`; };
  const SHEETS = {
    cell(s) {
      const c = geo.CELLS.get(s.id), sec = geo.section(c.section), o = viewIdx().get(s.id), own = !access();
      if (sec.banned) return head(sec.name) + '<p>这里是禁捕水域。不能记录出钓，不能勘探，也不给积分和推荐。</p>';
      const T = statTrips().filter((t) => t.section === sec.id), r = R.rate(T, own), ss = R.sectionSurvey(viewIdx(), sec.id, today());
      const old = o && R.daysBetween(o.last, today()) > R.R.staleDays, lv = o ? o.level : 0;
      const mine = S.trips.filter((t) => t.spot === s.id), uw = S.surveys.some((q) => q.cells.some((x) => x.cell === s.id)) ? demo.fakeUnderwater(s.id) : null;
      const po = R.pointIndex(pubSurveys()).get(s.id), pts = po ? R.refreshPoints(R.daysBetween(po.last, today())) : R.R.newPoints;
      return head(sec.name) + `<p style="margin-top:0"><i class="swatch" style="background:var(--l${lv})"></i><b>${[own ? '这一格你没测过' : '这一格没人测过', '刚测过一点', '测过一些', '测得比较细', '反复深度勘探过'][lv]}</b>${o ? `<br>上次勘探是 ${day(o.last)}，${ago(o.last)}${old ? '，该刷新了' : ''}` : ''}<br><span class="s">${pts ? `现在认真测这一格能得 ${pts} 分` : '现在测不加分，最近刚有人测过'}。整片测过 ${ss.done} / ${ss.total} 格。</span></p>
        <h3>${own ? '你在这片水域的成绩' : '这片水域的上鱼统计'}</h3>${r.enough ? `<p><b>${per(r.perHour)}</b>，上次上鱼 ${r.last ? ago(r.last) : '还没有'}<br><span class="s">${own ? '' : r.anglers + ' 个人，'}${r.trips} 趟，${hrs(r.hours)}</span></p>
        <h3>哪种饵上鱼多</h3><p class="s">每小时条数，按这种饵用了多久算</p>${bars(R.baitRates(T, own).filter((b) => b.enough).slice(0, 6).map((b) => ({ n: b.bait, v: b.perHour })))}
        <h3>哪个季节好</h3>${bars(R.seasonRates(T, own).map((x) => ({ n: x.season, v: x.perHour })))}` : `<p>数据不够，不报数字。${own ? `满 ${R.R.ownMinHours} 小时就能算。` : ''}</p>`}
        ${mine.length || uw ? `<div class="box"><b>只在这台设备上</b>${uw ? `<br>水深约 ${uw.depth} 米，底质${uw.bottom}（模拟数据）` : ''}${mine.map((t) => `<br>${day(t.date)}在这里${t.fish.length ? '上了 ' + t.fish.length + ' 条' : '没上鱼'}`).join('')}</div>` : ''}
        ${own ? '' : (() => { const f = others().trips.filter((t) => t.section === sec.id && t.fish.length).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 4); return r.enough && f.length ? `<h3>钓友最近分享的</h3><ul class="list">${f.map((t) => `<li>${+t.date.slice(5, 7)} 月${+t.date.slice(8) <= 10 ? '上旬' : +t.date.slice(8) <= 20 ? '中旬' : '下旬'}，${esc(t.tod)}，${esc(t.segs.map((x) => x.bait).join('和'))}，${t.fish.length} 条<br><small>最大${(() => { const b = t.fish.reduce((a, x) => (x.cm > a.cm ? x : a)); return esc(b.species) + ' ' + b.cm + ' 厘米'; })()}</small></li>`).join('')}</ul>` : ''; })()}
        <div class="act"><button class="pri" data-a="${S.live ? 'tab' : 'golive'}" data-v="${S.live ? 'trips' : s.id}">${S.live ? '回到正在进行的出钓' : '在这里开始钓'}</button><button data-a="newtrip" data-v="${s.id}">补记一趟</button></div>`;
    },
    track(s) {
      const pub = R.publicSurvey(s.data), sc = R.scoreSurvey(R.pointIndex(pubSurveys()), pub), km = (s.len * geo.CELL_M) / 1000;
      return head(`这次测了 ${s.data.cells.length} 格`) + `<p>大约走了 ${km.toFixed(1)} 公里。${S.sharing ? `上传后得 <b>${sc.points} 分</b>：新开 ${sc.fresh} 格，刷新 ${sc.refreshed} 格${sc.none ? `，${sc.none} 格不给分（刚有人测过，或者只擦了个边）` : ''}。` : '你没有参与分享，所以只存在本机，没有积分。'}</p>
        <div class="g2"><div><b>会公开</b><ul class="pub"><li>格子编号</li><li>每格测得多细</li><li>日期</li></ul></div><div><b>留在本机</b><ul class="pub"><li>水深和底质</li><li>走过的路线</li></ul></div></div>
        <details><summary>看看实际上传什么</summary><pre>${esc(JSON.stringify({ ...pub, angler: S.nick, cells: pub.cells.slice(0, 5) }, null, 1))}${pub.cells.length > 5 ? '\n…共 ' + pub.cells.length + ' 格' : ''}</pre></details>
        <p class="s">没有真声呐，这次勘探是模拟的，数据也没有真的上传。</p>
        <div class="act">${S.sharing ? '<button class="pri" data-a="savetrack" data-v="1">上传并得分</button>' : ''}<button data-a="savetrack" data-v="">只存在本机</button></div><button class="text" data-a="redraw">重新划</button>`;
    },
    golive(s) {
      const d = s.data;
      return head('开始出钓') + `<label>水域<select id="l-sec" data-f="section">${opts(openSecs(), d.section, '选一片水域')}</select></label>${spotLine(d)}${rigFields(d, 'segs.0', d.segs[0])}
        <label style="margin-top:10px">天气<select id="l-w" data-f="weather">${opts(R.WEATHERS, d.weather)}</select></label>${s.err ? `<p class="err">${esc(s.err)}</p>` : ''}<div class="act"><button class="pri" data-a="startlive">开始计时</button></div>`;
    },
    rig(s) { return head('换饵') + '<p>前一种饵的时间会单独记下，算上鱼率要用。</p>' + rigFields(s.data, 'segs.0', s.data.segs[0]) + '<div class="act"><button class="pri" data-a="applyrig">换好了</button></div>'; },
    fish(s) {
      const f = s.data;
      return head('上鱼了') + photoBlock(f.photo, 'fish') + aiBlock(f) + `<div class="g2"><label>品种<select id="f-sp" data-f="species">${opts(R.SPECIES, f.species, '选品种')}</select></label><label>长度（厘米）<input id="f-cm" data-f="cm" data-num inputmode="decimal" value="${esc(f.cm ?? '')}"></label></div>
        <label class="ck"><input type="checkbox" id="f-m" data-f="measured"${f.measured ? ' checked' : ''}>用量鱼尺量过</label><label class="ck"><input type="checkbox" id="f-r" data-f="released"${f.released ? ' checked' : ''}>放流了</label>
        <p class="s">量过的才参加“最大一条”。放流的也算总数。</p>${s.err ? `<p class="err">${esc(s.err)}</p>` : ''}<div class="act"><button class="pri" data-a="addfish">记下</button></div>`;
    },
    trip() {
      const d = S.draft.data, isNew = !S.trips.some((t) => t.id === d.id);
      return head(isNew ? '记一趟' : '改这趟记录') + `<div class="g2"><label>日期<input type="date" id="t-d" data-f="date" max="${today()}" value="${esc(d.date)}"></label><label>时段<select id="t-t" data-f="tod">${opts(R.TODS, d.tod)}</select></label></div>
        <div class="g2"><label>水域<select id="t-s" data-f="section">${opts(openSecs(), d.section, '选一片水域')}</select></label><label>天气<select id="t-w" data-f="weather">${opts(R.WEATHERS, d.weather)}</select></label></div>${spotLine(d)}
        <h3>用了什么，用了多久</h3>${d.segs.map((s, i) => `<div class="block">${rigFields(d, 'segs.' + i, s)}<div class="row sp" style="margin-top:10px;align-items:end"><label style="width:150px">用了几小时<input id="t-h${i}" data-f="segs.${i}.hours" data-num inputmode="decimal" value="${s.hours > 0 ? Math.max(0.01, +s.hours.toFixed(2)) : esc(s.hours ?? '')}"></label>${d.segs.length > 1 ? `<button class="text bad" data-a="rmseg" data-v="${i}">去掉这种饵</button>` : ''}</div></div>`).join('')}<button data-a="addseg">再加一种饵</button>
        <h3>鱼</h3>${d.fish.length ? d.fish.map((f, i) => `<div class="block">${photoBlock(f.photo, 'trip' + i)}${aiBlock(f, i)}<div class="g2"><label>品种<select id="t-sp${i}" data-f="fish.${i}.species">${opts(R.SPECIES, f.species, '选品种')}</select></label><label>长度（厘米）<input id="t-cm${i}" data-f="fish.${i}.cm" data-num inputmode="decimal" value="${esc(f.cm ?? '')}"></label></div>
          <div class="g2"><label>用的饵<select id="t-fs${i}" data-f="fish.${i}.seg" data-num>${opts(d.segs.map((s, k) => [k, (k + 1) + '. ' + (lureName(s.lureId) || s.bait)]), f.seg)}</select></label><label>几点<input type="time" id="t-ft${i}" data-f="fish.${i}.time" value="${esc(f.time)}"></label></div>
          <div class="row"><label class="ck"><input type="checkbox" id="t-m${i}" data-f="fish.${i}.measured"${f.measured ? ' checked' : ''}>用尺量过</label><label class="ck"><input type="checkbox" id="t-r${i}" data-f="fish.${i}.released"${f.released ? ' checked' : ''}>放流了</label><button class="text bad" data-a="rmfish" data-v="${i}">删掉这条</button></div></div>`).join('') : '<p>没上鱼也可以直接保存。</p>'}<button data-a="plusfish">加一条鱼</button>
        <label style="margin-top:18px">备注（只有自己看）<textarea id="t-n" data-f="note" maxlength="300">${esc(d.note)}</textarea></label>${sheet.err ? `<p class="err" role="alert">${esc(sheet.err)}</p>` : ''}
        <div class="act"><button class="pri" data-a="savetrip">保存</button></div>`;
    },
    ask(s) {
      const t = S.trips.find((x) => x.id === s.id), p = R.publicTrip(t);
      return head('要分享这趟吗？') + `<p>分享后，大家算上鱼率会用到它。${access() ? '' : '你也能看到别人的数据。'}</p><b>会公开</b><ul class="pub"><li>${day(p.date)}${p.tod}，${esc(geo.section(p.section).name)}这一片，${p.weather}</li>${p.segs.map((x) => `<li>${esc(x.bait)}，${x.layer}，${x.method}，${hrs(x.hours)}</li>`).join('')}<li>${p.fish.length ? p.fish.map((f) => esc(f.species) + ' ' + f.cm + ' 厘米').join('，') : '没上鱼（这个也很有用）'}</li><li>你在排行上的名字：${esc(S.nick)}</li></ul>
        <h3>不会公开</h3><ul class="pub"><li>准确钓点</li><li>照片、备注和几点上的鱼</li><li>你用的是饵库里哪一个</li></ul><div class="act"><button class="pri" data-a="share" data-v="1">分享</button><button data-a="share" data-v="">只留给自己</button></div>`;
    },
    view(s) {
      const t = S.trips.find((x) => x.id === s.id);
      return head(day(t.date)) + `<p style="margin-top:0">${esc(geo.section(t.section).name)}，${t.tod}，${t.weather}${t.demo ? '，演示记录' : ''}${t.spot ? `<br><span class="s">准确位置 ${t.spot}，只有你能看</span> <button class="text" data-a="goto" data-v="${t.spot}">看地图</button>` : ''}</p>
        <ul class="list">${t.segs.map((x, i) => `<li><b>${esc(segText(x))}</b><br><small>${hrs(x.hours)}，${t.fish.filter((f) => f.seg === i).length} 条</small></li>`).join('')}</ul>
        ${t.fish.length ? `<h3>${t.fish.length} 条鱼</h3><ul class="list">${t.fish.map((f, i) => { const ph = store.getPhoto(f.photo); return `<li><div class="item">${ph ? `<img class="thumb" alt="" src="${ph}">` : ''}<span><b>${esc(f.species)} ${f.cm} 厘米</b><small>${[f.time, f.measured ? '量过' : '估的', f.released ? '放流' : ''].filter(Boolean).join('，')}</small></span><button data-a="card" data-v="${i}">做成图</button></div></li>`; }).join('')}</ul>` : '<p>没上鱼。</p>'}${t.note ? `<p>${esc(t.note)}</p>` : ''}
        ${S.sharing ? `<label class="ck"><input type="checkbox" id="v-sh" data-tshare="${t.id}"${t.shared ? ' checked' : ''}>分享这趟（不含准确位置）</label>` : ''}<div class="act"><button data-a="edittrip" data-v="${t.id}">修改</button><button class="bad" data-a="deltrip" data-v="${t.id}">删除</button></div>`;
    },
    card(s) { return head('精彩瞬间') + `<img class="card" alt="渔获分享图" src="${s.src}"><p>长按图片保存，再发出去。图上只写水域名字，没有准确钓点。</p><div class="act"><button data-a="trip" data-v="${s.trip}">返回</button></div>`; },
    lure() {
      const l = S.draft.data, ex = S.lures.some((x) => x.id === l.id);
      return head(ex ? '改这个饵' : '加一个饵') + photoBlock(l.photo, 'lure') + `<div class="g2"><label>名字<input id="u-n" data-f="name" maxlength="24" value="${esc(l.name)}"></label><label>种类<select id="u-b" data-f="bait">${opts(R.BAITS, l.bait)}</select></label><label>重量（克）<input id="u-g" data-f="g" data-num inputmode="decimal" value="${esc(l.g ?? '')}"></label><label>长度（厘米）<input id="u-c" data-f="cm" data-num inputmode="decimal" value="${esc(l.cm ?? '')}"></label></div>
        <h3>沉降速度</h3><label class="ck"><input type="checkbox" id="u-f" data-f="floats" data-re${l.floats ? ' checked' : ''}>是浮水饵，不会沉</label>${l.floats ? '' : `<p>找个透明水桶，量出水深。松着线放饵，入水按开始，到底按停。多测几次更准。</p><label style="max-width:180px">水深（厘米）<input id="u-d" data-f="depthCm" data-num inputmode="decimal" value="${esc(l.depthCm ?? '')}"></label>
        <div class="row" style="margin:12px 0"><button class="pri" data-a="sw">${swStart ? '到底了，停' : '入水，开始'}</button><span class="num" id="swt">${swStart ? '计时中' : ''}</span></div>${l.secs.length ? `<div class="row">${l.secs.map((x, i) => `<button data-a="rmsec" data-v="${i}" aria-label="去掉 ${x} 秒">${x.toFixed(2)} 秒 ×</button>`).join('')}</div>` : ''}<div id="u-v">${sinkText(l)}</div>`}
        ${sheet.err ? `<p class="err" role="alert">${esc(sheet.err)}</p>` : ''}<div class="act"><button class="pri" data-a="savelure">保存</button>${ex ? `<button class="bad" data-a="dellure" data-v="${l.id}">删除</button>` : ''}</div>`;
    },
    reshare() { const n = S.trips.filter((t) => t.shared).length, m = S.surveys.filter((s) => s.shared).length; return head('以前分享过的怎么办？') + `<p>收回之前，你分享过 ${n} 趟出钓和 ${m} 次勘探。</p><div class="act"><button class="pri" data-a="reshare" data-v="1">重新公开</button><button data-a="reshare" data-v="">不公开，从头来</button></div>`; },
    surveys() { return head('我的勘探') + (S.surveys.length ? `<ul class="list">${[...S.surveys].sort((a, b) => (a.date < b.date ? 1 : -1)).map((s) => `<li class="row sp"><span><b>${day(s.date)}，${s.cells.length} 格</b><br><small>${esc([...new Set(s.cells.map((c) => geo.section(geo.CELLS.get(c.cell).section).name))].join('、'))}</small></span><span>${s.shared ? `<button data-a="unshare" data-v="${s.id}">收回</button>` : '<span class="tag">只在本机</span>'} <button class="bad" data-a="delsurvey" data-v="${s.id}">删除</button></span></li>`).join('')}</ul><p class="s">收回后，这次勘探的积分也会扣掉。</p>` : '<p>还没有。去地图上点“模拟勘探”。</p>'); },
    export() { return head('导出备份') + `<p>把下面整段文字存到备忘录里。里面有你的准确钓点，别发给别人。</p><textarea id="ex" readonly rows="8">${esc(JSON.stringify({ ...S, live: null, draft: null, ui: {} }))}</textarea><div class="act"><button class="pri" data-a="copyex">复制</button></div>`; },
    import(s) { return head('恢复备份') + `<p>粘贴以前导出的文字。会换掉这台设备上现在的全部记录。</p><textarea id="im" rows="8"></textarea>${s.err ? `<p class="err" role="alert">${esc(s.err)}</p>` : ''}<div class="act"><button class="pri" data-a="doimport">换成备份</button></div>`; },
  };
  const sinkText = (l) => { const v = R.sinkSpeed(l.depthCm, l.secs); return v ? `<p><b>每秒沉 ${v.cms.toFixed(1)} 厘米</b>${v.sd != null ? `，${v.n} 次之间差 ±${v.sd.toFixed(1)}` : '，只测了 1 次'}</p>` : l.secs.length ? '<p>填上水深就能算。</p>' : ''; };
  const spotLine = (d) => `<p class="s" style="margin:8px 0">${d.spot ? `准确位置 ${esc(d.spot)}，只有你能看。` : '没有标准确位置。'}<button class="text" data-a="pick">在地图上${d.spot ? '重选' : '选'}</button></p>`;
  function rigFields(d, p, s) {
    const id = p.replace('.', '');
    return `${S.lures.length ? `<label>饵库里的饵<select id="${id}-l" data-f="${p}.lureId">${opts(S.lures.map((l) => [l.id, l.name]), s.lureId, '不用饵库')}</select></label>` : ''}<div class="g2" style="grid-template-columns:repeat(3,minmax(0,1fr))"><label>饵<select id="${id}-b" data-f="${p}.bait">${opts(R.BAITS, s.bait)}</select></label><label>水层<select id="${id}-y" data-f="${p}.layer">${opts(R.LAYERS, s.layer)}</select></label><label>钓法<select id="${id}-m" data-f="${p}.method">${opts(R.METHODS, s.method)}</select></label></div>`;
  }
  const aiBlock = (f, i = '') => (ai && store.getPhoto(f.photo) ? `<div class="row" style="margin-top:8px"><button data-a="ai" data-v="${i}"${aiBusy ? ' disabled' : ''}>${aiBusy ? '正在看照片' : '让 AI 认鱼'}</button><span class="s">照片会发给 Claude 看一次</span></div>` : '');

  // ---- 草稿 ----
  const USUAL = { 商品饵: '台钓', 红虫: '台钓', 蚯蚓: '底钓', 玉米: '底钓', 软饵: '路亚', 米诺: '路亚', 亮片: '路亚', VIB: '路亚' }; // 选饵时顺手带出常见钓法，可以再改
  const newSeg = () => { const t = [...S.trips].sort((a, b) => (a.date < b.date ? 1 : -1))[0], s = t && t.segs[t.segs.length - 1]; return { bait: s ? s.bait : '商品饵', layer: s ? s.layer : '底层', method: s ? s.method : '台钓', lureId: s && S.lures.some((l) => l.id === s.lureId) ? s.lureId : null, hours: null }; };
  const newTrip = (cell) => ({ id: store.uid(), who: ME, date: today(), section: cell ? geo.CELLS.get(cell).section : '', spot: cell || null, tod: R.todOf(new Date().getHours()), weather: '晴', segs: [newSeg()], fish: [], shared: false, note: '' });
  const newFish = (seg) => ({ id: store.uid(), species: '', cm: null, seg, released: false, measured: false, time: '', photo: null });
  const model = () => (sheet.kind === 'trip' || sheet.kind === 'lure' ? S.draft.data : sheet.data);
  function setPath(o, p, v) { const k = p.split('.'); while (k.length > 1) o = o[k.shift()]; o[k[0]] = v; }
  const hhmm = () => { const d = new Date(); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

  // ---- 出钓计时 ----
  const segMs = (s, on) => (s.ms || 0) + (on ? Math.max(0, Date.now() - S.live.since) : 0);
  const liveMs = () => S.live.segs.reduce((a, s, i) => a + segMs(s, S.live.since && i === S.live.segs.length - 1), 0);
  function clock() { const s = Math.floor(liveMs() / 1000); return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((n) => String(n).padStart(2, '0')).join(':'); }
  function settle() { const L = S.live; if (L.since) { const s = L.segs[L.segs.length - 1]; s.ms = segMs(s, true); L.since = Date.now(); } }
  setInterval(() => { if (S.live && $('clock')) $('clock').textContent = clock(); if (swStart && $('swt')) $('swt').textContent = ((performance.now() - swStart) / 1000).toFixed(1) + ' 秒'; }, 200);

  // ---- 动作 ----
  const ui = (k) => (v) => { S.ui[k] = v; commit(); render(true); };
  const startDraft = (kind, data) => { S.draft = { kind, data }; commit(); openSheet({ kind }); };
  const A = {
    tab(v) { mode = null; map.drawMode(false); if (sheet) { sheet = null; $('sheet').close(); } tab = v; try { history.replaceState(null, '', '#' + v); } catch { /* 框架里可能不让改 */ } render(); },
    layer: ui('layer'), recs: ui('recs'), type: ui('type'), per: ui('per'), track: ui('track'), rtype: ui('rtype'),
    zin: () => map.zoom(1.6), zout: () => map.zoom(1 / 1.6), close: closeSheet, undo() { const f = toastFn; toastFn = null; $('toast').hidePopover(); if (f) f(); },
    survey() { mode = 'draw'; map.drawMode(true); renderMap(); }, drawoff() { mode = null; map.drawMode(false); renderMap(); },
    redraw() { sheet = null; $('sheet').close(); mode = 'draw'; map.drawMode(true); renderMap(); },
    savetrack(v) {
      const s = { ...sheet.data, shared: !!v }, before = myPts().points; S.surveys.push(s); commit(); closeSheet();
      const g = myPts().points - before; toast(v ? `记下了，加 ${g} 分` : '存在本机了', () => { S.surveys = S.surveys.filter((x) => x.id !== s.id); commit(); render(true); });
    },
    goto(v) { A.tab('map'); S.ui.layer = 'survey'; map.center(v, 40); openSheet({ kind: 'cell', id: v }); },
    // 出钓
    golive(v) { const d = newTrip(geo.CELLS.has(v) ? v : null); tab = 'trips'; openSheet({ kind: 'golive', data: d }); render(); },
    startlive() { const d = sheet.data; if (!geo.section(d.section)) { sheet.err = '先选水域'; return drawSheet(); } S.live = { ...d, date: today(), tod: R.todOf(new Date().getHours()), segs: [{ ...d.segs[0], ms: 0 }], since: Date.now() }; S.ui.recs = '记录'; commit(); closeSheet(); },
    livepause() { const L = S.live; if (L.since) { settle(); L.since = 0; } else L.since = Date.now(); commit(); render(true); },
    liverig() { const s = S.live.segs[S.live.segs.length - 1]; openSheet({ kind: 'rig', data: { segs: [{ bait: s.bait, layer: s.layer, method: s.method, lureId: s.lureId }] } }); },
    applyrig() { settle(); S.live.segs.push({ ...sheet.data.segs[0], ms: 0 }); commit(); closeSheet(); },
    livefish() { openSheet({ kind: 'fish', data: { ...newFish(S.live.segs.length - 1), time: hhmm() } }); },
    addfish() { const f = sheet.data; if (!f.species) sheet.err = '选一下品种'; else if (!(f.cm >= 2 && f.cm <= 250)) sheet.err = '长度要在 2 到 250 厘米之间'; else { S.live.fish.push(f); commit(); closeSheet(); return toast('记下了，' + f.species + ' ' + f.cm + ' 厘米'); } drawSheet(); },
    livestop() {
      if (S.draft) return toast('先把没写完的那份存好或丢掉');
      settle(); const L = S.live, { since, ...d } = L;
      d.segs = L.segs.map(({ ms, ...s }) => ({ ...s, hours: Math.max(1, Math.round(ms / 1000)) / 3600 }));
      S.live = null; startDraft('trip', d); toast('看一眼时间对不对，再保存');
    },
    newtrip(v) { if (S.draft) { tab = 'trips'; closeSheet(); return toast('先把没写完的那份存好或丢掉'); } tab = 'trips'; startDraft('trip', newTrip(geo.CELLS.has(v) ? v : null)); render(); },
    edittrip(v) { if (S.draft) { closeSheet(); return toast('先把没写完的那份存好或丢掉'); } startDraft('trip', JSON.parse(JSON.stringify(S.trips.find((t) => t.id === v)))); },
    resume() { openSheet({ kind: S.draft.kind }); }, dropdraft() { const d = S.draft; S.draft = null; commit(); render(true); toast('丢掉了', () => { S.draft = d; commit(); render(true); }); },
    addseg() { S.draft.data.segs.push({ ...newSeg(), hours: null }); commit(); drawSheet(); },
    rmseg(v) { const d = S.draft.data, i = +v; d.segs.splice(i, 1); for (const f of d.fish) if (f.seg >= i) f.seg = f.seg === i ? 0 : f.seg - 1; commit(); drawSheet(); toast('去掉了，请核对每条鱼用的饵'); },
    plusfish() { const d = S.draft.data; d.fish.push(newFish(d.segs.length - 1)); commit(); drawSheet(); }, rmfish(v) { S.draft.data.fish.splice(+v, 1); commit(); drawSheet(); },
    savetrip() {
      const d = S.draft.data, e = R.checkTrip(d, today()); if (e) { sheet.err = e; return drawSheet(); }
      const i = S.trips.findIndex((x) => x.id === d.id), was = i >= 0 && S.trips[i].shared;
      // 草稿里记的“已分享”可能过时了，一律先不分享，要公开就重新问
      const t = { ...store.cleanTrip(d), demo: false, shared: false };
      if (i >= 0) S.trips[i] = t; else S.trips.push(t);
      S.draft = null; commit();
      if (S.sharing && (i < 0 || was)) openSheet({ kind: 'ask', id: t.id }); else { closeSheet(); toast('存好了'); }
      render(true);
    },
    share(v) { S.trips.find((t) => t.id === sheet.id).shared = !!v; commit(); closeSheet(); toast(v ? '分享了，准确钓点没有带出去' : '只留给自己'); },
    trip(v) { openSheet({ kind: 'view', id: v }); },
    deltrip(v) { const t = S.trips.find((x) => x.id === v); S.trips = S.trips.filter((x) => x !== t); commit(); closeSheet(); toast('删了', () => { S.trips.push(t); commit(); render(true); }); },
    pick() { mode = 'pick'; pickBack = sheet; sheet = null; $('sheet').close(); tab = 'map'; map.drawMode(false); render(); }, pickoff() { back(null); },
    async card(v) { const id = sheet.id, t = S.trips.find((x) => x.id === id), src = await makeCard(t, t.fish[+v]); openSheet({ kind: 'card', src, trip: id }); },
    // 饵库
    lure(v) { if (S.draft) return toast('先把没写完的那份存好或丢掉'); startDraft('lure', JSON.parse(JSON.stringify(S.lures.find((l) => l.id === v)))); },
    newlure() { if (S.draft) return toast('先把没写完的那份存好或丢掉'); startDraft('lure', { id: store.uid(), name: '', bait: '米诺', g: null, cm: null, floats: false, depthCm: null, secs: [], photo: null }); },
    sw() { if (swStart) { const t = Math.round((performance.now() - swStart) / 10) / 100; swStart = 0; if (t >= 0.05) S.draft.data.secs.push(t); commit(); } else swStart = performance.now(); drawSheet(); },
    rmsec(v) { S.draft.data.secs.splice(+v, 1); commit(); drawSheet(); },
    savelure() {
      const d = S.draft.data;
      sheet.err = !String(d.name || '').trim() ? '给它起个名字' : d.g != null && !(d.g > 0 && d.g <= 2000) ? '重量不对' : d.cm != null && !(d.cm > 0 && d.cm <= 100) ? '长度不对' : d.depthCm != null && !(d.depthCm >= 1 && d.depthCm <= 2000) ? '水深不对' : '';
      if (sheet.err) return drawSheet();
      const l = { ...store.cleanLure({ ...d, name: d.name.trim() }), demo: false }, i = S.lures.findIndex((x) => x.id === l.id); if (i >= 0) S.lures[i] = l; else S.lures.push(l);
      S.draft = null; S.ui.recs = '饵库'; commit(); closeSheet(); toast('存好了');
    },
    dellure(v) { const l = S.lures.find((x) => x.id === v); S.lures = S.lures.filter((x) => x !== l); S.draft = null; commit(); closeSheet(); toast('删了', () => { S.lures.push(l); commit(); render(true); }); },
    // 我的
    reshare(v) { if (!v) for (const x of [...S.trips, ...S.surveys]) x.shared = false; S.sharing = true; commit(); closeSheet(); toast(v ? '以前分享的又公开了' : '开始参与分享，以前的都不公开'); },
    demoday() { S.demoDay = today(); commit(); render(true); toast('钓友的演示数据挪到今天了'); },
    surveys() { openSheet({ kind: 'surveys' }); }, unshare(v) { S.surveys.find((s) => s.id === v).shared = false; commit(); drawSheet(); render(true); },
    delsurvey(v) { const s = S.surveys.find((x) => x.id === v); S.surveys = S.surveys.filter((x) => x !== s); commit(); closeSheet(); toast('删了', () => { S.surveys.push(s); commit(); render(true); }); },
    cleardemo() { const o = [S.trips, S.surveys, S.lures], f = (a) => a.filter((x) => !x.demo); [S.trips, S.surveys, S.lures] = o.map(f); commit(); render(true); toast('清掉了', () => { [S.trips, S.surveys, S.lures] = o; commit(); render(true); }); },
    export() { openSheet({ kind: 'export' }); }, import() { openSheet({ kind: 'import' }); },
    async copyex() { const e = $('ex'); try { await navigator.clipboard.writeText(e.value); toast('复制好了'); } catch { e.focus(); e.select(); toast('自动复制不行，已经选中，请手动复制'); } },
    doimport() { let s = null, lost = 0; try { const j = JSON.parse($('im').value); s = store.clean(j, today()); if (s) lost = j.trips.length + j.surveys.length + j.lures.length - s.trips.length - s.surveys.length - s.lures.length; } catch { /* 下面统一提示 */ } if (!s) { sheet.err = '这段文字不是 OpenSonar 的备份'; return drawSheet(); } const o = S; s.ui = S.ui; s.live = S.live; s.draft = S.draft; s.demoDay = s.demoDay || S.demoDay; S = s; commit(); closeSheet(); toast(`恢复了 ${S.trips.length} 趟${lost > 0 ? `，有 ${lost} 条内容不对，没要` : ''}`, () => { S = o; commit(); render(); }); },
    async ai(v) { await askAI(v === '' ? sheet.data : S.draft.data.fish[+v]); },
    rmphoto(v) { photoTarget(v).photo = null; commit(); drawSheet(); },
  };
  let pickBack = null;
  function back(cell) { const s = pickBack; pickBack = null; mode = null; tab = 'trips'; if (cell) { const d = s.data || S.draft.data; d.spot = cell; d.section = geo.CELLS.get(cell).section; commit(); } openSheet(s); render(); }

  // ---- 照片、AI、分享图 ----
  const photoTarget = (k) => (k === 'fish' ? sheet.data : k === 'lure' ? S.draft.data : S.draft.data.fish[+k.slice(4)]);
  const load = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
  async function takePhoto(file, k) {
    const target = photoTarget(k), url = URL.createObjectURL(file);
    try {
      const im = await load(url), z = Math.min(1, 800 / Math.max(im.width, im.height)), c = document.createElement('canvas');
      c.width = Math.round(im.width * z); c.height = Math.round(im.height * z); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); // 重画一遍，照片自带的定位信息就没了
      const id = store.uid(); if (!store.setPhoto(id, c.toDataURL('image/jpeg', 0.72))) toast('照片存不下，关掉页面就没了');
      target.photo = id; commit(); if (sheet) drawSheet();
    } catch { toast('这张照片打不开，换一张 JPG 试试'); } finally { URL.revokeObjectURL(url); }
  }
  async function askAI(f) {
    aiBusy = true; drawSheet();
    try {
      const b = atob(store.getPhoto(f.photo).split(',')[1]), u = Uint8Array.from(b, (c) => c.charCodeAt(0));
      const r = await ai.json(`看这张钓鱼照片，认出主要的那条鱼。只回 JSON：{"species": 从这些里选一个 ${JSON.stringify(R.SPECIES)}，看不清或没有鱼就写 null, "cm": 只有照片里有能看清刻度的尺子才写整数厘米，否则 null, "sure": true 或 false}`, { images: [new Blob([u], { type: 'image/jpeg' })] });
      const sp = r && R.SPECIES.includes(r.species) ? r.species : null;
      if (sp) f.species = sp;
      if (r && typeof r.cm === 'number' && r.cm >= 2 && r.cm <= 250) f.cm = Math.round(r.cm);
      commit(); toast(sp ? `AI 看着${r.sure ? '是' : '像'}${sp}，请你核对` : 'AI 没认出来，请自己选');
    } catch (e) { if (e && e.code === 'not_granted') ai = null; toast(e && e.code === 'rate_limited' ? 'AI 用得太频繁，过会儿再试' : 'AI 这次没用上，请自己选'); }
    aiBusy = false; if (sheet) drawSheet();
  }
  async function makeCard(t, f) {
    const c = document.createElement('canvas'), W = (c.width = 1080), H = (c.height = 1440), x = c.getContext('2d'), F = getComputedStyle(document.documentElement).getPropertyValue('--font');
    const ph = store.getPhoto(f.photo), top = 940;
    x.fillStyle = '#10383d'; x.fillRect(0, 0, W, H);
    let im = null; if (ph) try { im = await load(ph); } catch { /* 用画的鱼代替 */ }
    if (im) { const z = Math.max(W / im.width, top / im.height); x.save(); x.beginPath(); x.rect(0, 0, W, top); x.clip(); x.drawImage(im, (W - im.width * z) / 2, (top - im.height * z) / 2, im.width * z, im.height * z); x.restore(); }
    else {
      const g = x.createLinearGradient(0, 0, 0, top); g.addColorStop(0, '#f3cb4d'); g.addColorStop(0.42, '#ec8741'); g.addColorStop(0.421, '#2b6c70'); g.addColorStop(1, '#10383d'); x.fillStyle = g; x.fillRect(0, 0, W, top);
      x.fillStyle = '#fff3cf'; x.beginPath(); x.arc(760, 300, 92, 0, 7); x.fill(); x.fillStyle = '#10383d';
      x.save(); x.translate(170, 420); x.scale(6, 6); x.fillStyle = '#e8efe0'; x.fill(new Path2D(/d="([^"]+)"/.exec(FISH)[1])); x.fillStyle = '#10383d'; x.beginPath(); x.arc(24, 35, 2.6, 0, 7); x.fill(); x.restore();
    }
    const T = (s, px, y, w = 700, col = '#fff', X = 72) => { x.font = `${w} ${px}px ${F}`; x.fillStyle = col; x.fillText(s, X, y); };
    T(f.cm + ' 厘米', 150, 1100); T(f.species + (f.released ? '，已放流' : ''), 64, 1192);
    T(`${t.date.replace(/-0?/g, '.')}，${geo.section(t.section).name}，${t.segs[f.seg].bait}`, 40, 1270, 400, '#d3e2e0'); T('OpenSonar' + (t.demo ? '，演示记录' : ''), 34, 1372, 400, '#d3e2e0');
    return c.toDataURL('image/jpeg', 0.9);
  }

  // ---- 事件 ----
  document.addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (!b || b.disabled || !A[b.dataset.a]) return; const { a, v } = b.dataset; sync(); A[a](v); });
  addEventListener('storage', () => sync()); document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
  document.addEventListener('input', (e) => {
    const t = e.target, p = t.dataset.f; if (!p || !sheet) return;
    if (store.changedElsewhere()) { toast('另一个页面改过数据，已换成最新的，请再填一次'); return sync(); }
    const v = t.type === 'checkbox' ? t.checked : 'num' in t.dataset ? (t.value.trim() === '' ? null : Number.isFinite(+t.value) ? +t.value : NaN) : t.value, m = model();
    setPath(m, p, /lureId$/.test(p) ? v || null : v);
    if (p === 'section' && m.spot && geo.CELLS.get(m.spot).section !== v) { m.spot = null; drawSheet(); }
    if (/lureId$/.test(p) && v) { const l = S.lures.find((x) => x.id === v), s = p.split('.').slice(0, -1).reduce((o, k) => o[k], m); s.bait = l.bait; if (USUAL[l.bait]) s.method = USUAL[l.bait]; drawSheet(); }
    if (/\.bait$/.test(p)) { const s = p.split('.').slice(0, -1).reduce((o, k) => o[k], m), l = S.lures.find((x) => x.id === s.lureId); if (l && l.bait !== v) s.lureId = null; if (USUAL[v]) s.method = USUAL[v]; drawSheet(); }
    if (p === 'depthCm') $('u-v').innerHTML = sinkText(m); // 不整页重画，否则紧接着点的按钮会失灵
    if (sheet.kind === 'trip' || sheet.kind === 'lure') persist();
  });
  document.addEventListener('change', (e) => {
    const t = e.target, d = t.dataset;
    if (store.changedElsewhere()) { toast('另一个页面改过数据，已换成最新的，请再选一次'); return sync(); }
    if ('photo' in d && t.files[0]) takePhoto(t.files[0], d.photo);
    else if ('ui' in d) { S.ui[d.ui] = d.ui === 'rh' ? +t.value : t.value; commit(); render(true); }
    else if ('nick' in d) { S.nick = t.value.trim().slice(0, 12) || '我'; commit(); $('view').querySelector('h2').textContent = S.nick; }
    else if ('sharing' in d) {
      if (t.checked && [...S.trips, ...S.surveys].some((x) => x.shared)) { t.checked = false; return openSheet({ kind: 'reshare' }); }
      S.sharing = t.checked; commit(); render(true); toast(S.sharing ? '开始参与分享' : '你的记录都收回了');
    }
    else if ('tshare' in d) { S.trips.find((x) => x.id === d.tshare).shared = t.checked; commit(); render(true); }
    else if ('re' in d) drawSheet();
  });
  $('sheet').addEventListener('cancel', (e) => { e.preventDefault(); closeSheet(); });
  $('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) closeSheet(); });

  map = OS.map.create($('map'), {
    onTap(id) {
      const c = geo.CELLS.get(id);
      if (mode === 'pick') { if (!c) return toast('点在水面上'); if (geo.section(c.section).banned) return toast('这里是禁捕水域'); return back(id); }
      if (c) openSheet({ kind: 'cell', id });
    },
    onTrack(tr) {
      const cells = geo.trackGrades(tr); if (!cells.length) { map.clearTrack(); return toast('没划到能测的水面，再试一次'); }
      openSheet({ kind: 'track', len: tr.reduce((n, t, i) => (i ? n + Math.hypot(t[0] - tr[i - 1][0], t[1] - tr[i - 1][1]) : 0), 0), data: { id: store.uid(), who: ME, date: today(), cells, shared: false } });
    },
  });
  const fromHash = () => { const h = location.hash.slice(1); return TABS.some(([k]) => k === h) ? h : null; };
  addEventListener('hashchange', () => { const h = fromHash(); if (h && h !== tab) A.tab(h); });
  tab = fromHash() || 'map'; store.sweepPhotos(S); persist(); render();
  if (S.draft) openSheet({ kind: S.draft.kind });
  if (root.claude && root.claude.use) root.claude.use('sample').then(async (s) => { if (s && (await s.limits()).images) { ai = s; if (sheet) drawSheet(); } }).catch(() => { /* 没有 AI 就手填 */ });
})(globalThis);
