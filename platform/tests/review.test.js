// Codex 审查（2026-12-23）找到的问题，防止再犯
const test = require('node:test'), assert = require('node:assert/strict');
const { geo, rules: R, reco, demo, store } = require('./load.js');
const T0 = '2026-12-23', C = 'G32-24';
const sv = (angler, grade, date = T0) => ({ angler, date, cells: [{ cell: C, grade }] });
const pts = (L) => Object.fromEntries(R.surveyPoints(L).map((o) => [o.angler, o.points]));

test('公开的勘探格子按编号排，看不出走的顺序', () => {
  const p = R.publicSurvey({ who: 'me', date: T0, cells: ['G20-08', 'G18-09', 'G19-08'].map((cell) => ({ cell, grade: 2 })) });
  assert.deepEqual(p.cells.map((c) => c.cell), ['G18-09', 'G19-08', 'G20-08']);
});
test('擦边不占新区，也挡不住别人', () => {
  assert.deepEqual(pts([sv('甲', 1), sv('甲', 2)]), { 甲: 10 }); assert.deepEqual(pts([sv('甲', 2), sv('甲', 1)]), { 甲: 10 });
  assert.deepEqual(pts([sv('对手', 1), sv('甲', 3)]), { 甲: 10 });
  const one = { date: T0, cells: [{ cell: C, grade: 1 }, { cell: C, grade: 3 }] }; assert.equal(R.scoreSurvey(new Map(), one).points, 10);
});
test('在几米内来回蹭拿不到分，真的穿过一格可以', () => {
  const rub = Array.from({ length: 400 }, (_, i) => [32.4 + (i % 2) * 0.09, 24.5]); assert.ok(geo.trackGrades(rub).every((c) => c.grade < R.R.minGradeForPoints));
  assert.ok(geo.trackGrades([[31.5, 24.5], [33.5, 24.5]]).find((c) => c.cell === C).grade >= 2);
});
test('自查不考没有训练数据的水域', () => {
  const mk = (section, d, i) => ({ angler: '甲乙丙'[i % 3], section, date: R.addDays(T0, -d), tod: '上午', weather: '晴', segs: [{ bait: '蚯蚓', layer: '底层', method: '底钓', hours: 2 }], fish: [{ species: '鲫鱼', cm: 20, seg: 0 }] });
  const river = Array.from({ length: 60 }, (_, i) => mk('h2', 200, i)), pond = Array.from({ length: 30 }, (_, i) => mk('t1', 10, i));
  assert.equal(reco.backtest(river.concat(pond), T0), null);
  assert.equal(reco.backtest(river.concat(pond, pond.map((t) => ({ ...t, section: 'h2' }))), T0).n, 30);
});
test('恢复备份不收未来日期、文字数字和半个饵段；开机读取不因日期丢记录', () => {
  const s = store.fresh(T0), t = s.trips[0], g = t.segs[0], f = t.fish[0];
  const bad = [{ ...t, date: '2027-05-01' }, { ...t, fish: [], segs: [{ ...g, hours: '2' }] }, { ...t, fish: [{ ...f, seg: 0.5 }] }, { ...t, fish: [{ ...f, cm: '30' }] }];
  assert.equal(store.clean({ ...s, trips: bad }, T0).trips.length, 0);
  assert.equal(store.clean({ ...s, surveys: [{ ...s.surveys[0], date: '2027-05-01' }] }, T0).surveys.length, 0);
  assert.equal(store.clean({ ...s, trips: [bad[0]] }).trips.length, 1);
});
test('十趟 0.8 小时算满 8 小时', () => {
  const r = R.rate(Array.from({ length: 10 }, () => ({ angler: 'me', date: T0, fish: [], segs: [{ hours: 0.8 }] })), true);
  assert.equal(r.hours, 8); assert.equal(r.enough, true);
});
test('演示数据的日子固定后，过一夜内容不变', () => {
  const s = store.clean(JSON.parse(JSON.stringify(store.fresh(T0)))); assert.equal(s.demoDay, T0);
  assert.deepEqual(demo.makeSurveys(s.demoDay), demo.makeSurveys(T0));
});
