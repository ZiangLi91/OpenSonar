const test = require('node:test'), assert = require('node:assert/strict');
const { geo, rules: R, demo, store } = require('./load.js');
const T0 = '2026-12-23';
const sv = (angler, date, grade = 4, cell = 'G32-24') => ({ kind: 'survey', angler, date, cells: [{ cell, grade }] });
const trip = (o = {}) => ({ id: 'a1', who: 'me', date: T0, section: 't1', spot: 'G32-24', tod: '上午', weather: '晴', note: '秘密备注', shared: true,
  segs: [{ bait: '蚯蚓', layer: '底层', method: '底钓', hours: 2, lureId: 'L9' }],
  fish: [{ id: 'f1', species: '鲤鱼', cm: 40, seg: 0, released: true, measured: true, time: '08:31', photo: 'p1' }], ...o });

test('分享出去的出钓不带准确位置、照片、备注、时刻和饵库编号', () => {
  const p = R.publicTrip({ ...trip(), depth: 3.3, anythingNew: 'x' });
  assert.deepEqual(Object.keys(p).sort(), ['angler', 'date', 'fish', 'kind', 'section', 'segs', 'tod', 'weather']);
  assert.deepEqual(Object.keys(p.segs[0]).sort(), ['bait', 'hours', 'layer', 'method']);
  assert.deepEqual(Object.keys(p.fish[0]).sort(), ['cm', 'measured', 'released', 'seg', 'species']);
  assert.doesNotMatch(JSON.stringify(p), /G32-24|秘密|08:31|p1|L9|3\.3/);
});
test('分享出去的勘探不带水深、底质和路线', () => {
  const p = R.publicSurvey({ who: 'me', date: T0, track: [[1, 2]], underwater: { depth: 2 }, cells: [{ cell: 'G32-24', grade: 2, depth: 2.2, bottom: '偏硬' }] });
  assert.deepEqual(p, { kind: 'survey', angler: 'me', date: T0, cells: [{ cell: 'G32-24', grade: 2 }] });
});
test('颜色：没测是 0 档，反复测才到绿，一天内反复测只算一次', () => {
  assert.equal(R.surveyIndex([]).size, 0);
  assert.equal(R.surveyIndex([sv('甲', T0, 1)]).get('G32-24').level, 1);
  assert.equal(R.surveyIndex(Array(10).fill(sv('甲', T0))).get('G32-24').level, 2);
  assert.equal(R.surveyIndex([0, 1, 2, 3].map((i) => sv('甲', R.addDays(T0, -i)))).get('G32-24').level, 4);
  assert.equal(R.surveyIndex([sv('甲', '2025-01-01'), sv('乙', '2026-03-01'), sv('甲', '2026-02-01')]).get('G32-24').last, '2026-03-01');
});
test('积分：新区 10 分，30 天内 0 分，越旧越多但有上限，擦边不给', () => {
  const s = (d, g = 4) => R.scoreSurvey(R.surveyIndex(d ? [sv('乙', d)] : []), sv('甲', T0, g)).points;
  assert.equal(s(null), 10);
  assert.equal(s(R.addDays(T0, -29)), 0);
  assert.equal(s(R.addDays(T0, -30)), 1);
  assert.equal(s(R.addDays(T0, -120)), 3);
  assert.equal(s(R.addDays(T0, -4000)), 8);
  assert.equal(s(null, 1), 0);
});
test('同一次里重复写同一格不多给分，禁捕和不存在的格子不给分', () => {
  const g = (cell) => ({ cell, grade: 4 });
  const r = R.scoreSurvey(new Map(), { date: T0, cells: [g('G32-24'), g('G32-24'), g('G03-08'), g('G99-99')] });
  assert.equal(geo.CELLS.get('G03-08').section, 'j1');
  assert.equal(r.points, 10); assert.equal(r.none, 2);
});
test('每个人的积分按时间顺序算：先到的拿新区，后到的只拿刷新', () => {
  const p = R.surveyPoints([sv('后', '2026-10-01'), sv('先', '2026-01-01')]);
  assert.deepEqual(p.map((o) => [o.angler, o.points]), [['先', 10], ['后', 5]]);
});
test('上鱼率把没钓到的时间也算进去，饵按用了多久算', () => {
  const mk = (a, h, n, bait) => R.publicTrip(trip({ who: a, segs: [{ bait, layer: '底层', method: '底钓', hours: h }], fish: Array.from({ length: n }, () => ({ species: '鲫鱼', cm: 20, seg: 0 })) }));
  const L = [mk('甲', 10, 5, '蚯蚓'), mk('乙', 10, 0, '蚯蚓'), mk('丙', 10, 1, '蚯蚓'), ...['甲', '乙', '丙'].map((a) => mk(a, 4, 3, '玉米'))];
  assert.equal(R.rate(L.slice(0, 3)).perHour, 0.2);
  const b = R.baitRates(L);
  assert.equal(b[0].bait, '玉米'); assert.equal(b[0].perHour, 0.75); assert.equal(b[1].perHour, 0.2);
});
test('人太少或时间太短就不公开，连上次上鱼日期也不给', () => {
  const two = ['甲', '乙'].map((who) => R.publicTrip(trip({ who, segs: [{ bait: '蚯蚓', layer: '底层', method: '底钓', hours: 20 }] })));
  const r = R.rate(two); assert.equal(r.enough, false); assert.equal(r.perHour, null); assert.equal(r.last, null);
});
test('两条赛道：最大一条只收量过的，总数算上放流的', () => {
  const f = (cm, measured, released) => ({ species: '鲤鱼', cm, seg: 0, measured, released });
  const L = [R.publicTrip(trip({ who: '甲', fish: [f(90, false, false), f(40, true, false)] })), R.publicTrip(trip({ who: '乙', fish: [f(50, true, true), f(10, false, true), f(11, false, true)] }))];
  const p = R.period('本月', T0);
  assert.deepEqual(R.ranking(L, '塘', p, 'big').map((o) => [o.angler, o.value]), [['乙', 50], ['甲', 40]]);
  assert.deepEqual(R.ranking(L, '塘', p, 'total').map((o) => [o.angler, o.value]), [['乙', 3], ['甲', 2]]);
  assert.equal(R.ranking(L, '江', p, 'total').length, 0);
});
test('同样大小，先钓到的排前面', () => {
  const m = (who, date) => R.publicTrip(trip({ who, date }));
  assert.equal(R.ranking([m('甲', '2026-12-20'), m('乙', '2026-12-02')], '塘', R.period('本月', T0), 'big')[0].angler, '乙');
});
test('时间段跨年正确', () => {
  assert.deepEqual([R.period('本月', '2026-01-15', 1).from, R.period('本月', '2026-01-15', 1).to], ['2025-12-01', '2025-12-31']);
  assert.deepEqual([R.period('本季', '2026-01-15', 1).from, R.period('本季', '2026-01-15', 1).to], ['2025-10-01', '2025-12-31']);
  assert.equal(R.period('本月', '2028-02-10').to, '2028-02-29');
  assert.deepEqual(['2026-03-01', '2026-06-01', '2026-09-30', '2026-12-01', '2026-02-28'].map(R.seasonOf), ['春', '夏', '秋', '冬', '冬']);
});
test('不分享就看不到别人的；分享过才行，太久以前的不算', () => {
  const s = (o) => ({ sharing: true, trips: [], surveys: [], ...o });
  assert.equal(R.canSeeOthers(s({ trips: [trip()] }), T0), true);
  assert.equal(R.canSeeOthers(s({ sharing: false, trips: [trip()] }), T0), false);
  assert.equal(R.canSeeOthers(s({ trips: [trip({ shared: false })] }), T0), false);
  assert.equal(R.canSeeOthers(s({ trips: [trip({ date: '2026-01-01' })] }), T0), false);
  assert.equal(R.canSeeOthers(s({ surveys: [{ shared: true, date: T0 }] }), T0), true);
});
test('记录检查：禁捕、未来日期、没写时间、离谱尺寸都拦下，没上鱼可以存', () => {
  assert.equal(R.checkTrip(trip(), T0), ''); assert.equal(R.checkTrip(trip({ fish: [] }), T0), '');
  for (const bad of [{ section: 'j1' }, { section: '' }, { date: '2026-12-24' }, { date: '2026-02-30' }, { segs: [] }, { segs: [{ bait: '蚯蚓', layer: '底层', method: '底钓', hours: null }] },
    { segs: [{ bait: '蚯蚓', layer: '底层', method: '底钓', hours: NaN }] }, { fish: [{ species: '鲤鱼', cm: 999, seg: 0 }] }, { fish: [{ species: '鲤鱼', cm: 30, seg: 4 }] }]) assert.notEqual(R.checkTrip(trip(bad), T0), '', JSON.stringify(bad));
});
test('禁捕水域划不出勘探格子', () => {
  assert.deepEqual(geo.trackGrades([[1, 8], [10, 8.5]]), []);
  assert.ok(geo.trackGrades([[18, 7], [24, 7]]).length >= 5);
});
test('沉降速度', () => {
  assert.equal(R.sinkSpeed(60, [2, 2]).cms, 30); assert.equal(R.sinkSpeed(60, []), null); assert.equal(R.sinkSpeed(null, [2]), null);
});
test('备份能原样读回，坏内容被丢掉', () => {
  const s = store.fresh(T0), back = store.clean(JSON.parse(JSON.stringify(s)), T0);
  assert.equal(back.trips.length, s.trips.length); assert.equal(back.surveys[0].cells.length, s.surveys[0].cells.length); assert.equal(back.lures.length, 3);
  assert.equal(store.clean({ hello: 1 }, T0), null); assert.equal(store.clean(null, T0), null);
  const x = store.clean({ v: 1, trips: [{ id: '"><img>' }, null, { ...trip(), section: 'j1' }, { ...trip(), spot: 'G01-01' }], lures: 'x', surveys: [{ id: 's', date: T0, cells: [{ cell: '<b>', grade: 9 }] }] }, T0);
  assert.equal(x.trips.length, 1); assert.equal(x.trips[0].spot, null); assert.equal(x.surveys.length, 0);
});
test('演示数据：固定、合规、没有禁捕水域', () => {
  const a = demo.makeTrips(T0), b = demo.makeTrips(T0); assert.deepEqual(a, b);
  for (const t of a) assert.equal(R.checkTrip({ ...t }, T0), '');
  for (const s of demo.makeSurveys(T0)) { assert.ok(s.date <= T0); for (const c of s.cells) assert.notEqual(geo.CELLS.get(c.cell).section, 'j1'); }
});
