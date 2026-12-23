const test = require('node:test'), assert = require('node:assert/strict');
const { geo, rules: R } = require('./load.js');

const T0 = '2026-12-23';
const seg = (hours = 2, bait = '蚯蚓') => ({ bait, layer: '底层', method: '底钓', hours });
const fish = (cm = 40, measured = true, released = false) => ({ species: '鲤鱼', cm, seg: 0, measured, released });
const rawTrip = (o = {}) => ({
  id: 'a1', who: 'me', date: T0, section: 't1', spot: 'G32-24', tod: '上午', weather: '晴', note: '',
  shared: true,
  segs: [seg(2)],
  fish: [fish(40, true, true)],
  ...o,
});
const share = (o = {}) => R.publicTrip(rawTrip(o));
const state = (o = {}) => ({ sharing: true, trips: [], surveys: [], ...o });

test('isDate：闰年、平年、世纪年、非法月末、00 月和非字符串', () => {
  assert.equal(R.isDate('2024-02-29'), true);
  assert.equal(R.isDate('2026-02-29'), false);
  assert.equal(R.isDate('2000-02-29'), true);
  assert.equal(R.isDate('2100-02-29'), false);
  assert.equal(R.isDate('2026-04-31'), false);
  assert.equal(R.isDate('2026-00-10'), false);
  for (const v of [null, undefined, 20260229, {}, new Date()]) assert.equal(R.isDate(v), false);
});

test('addDays/daysBetween：跨月末、季末、年末、闰日和负数天', () => {
  assert.equal(R.addDays('2026-01-31', 1), '2026-02-01');
  assert.equal(R.addDays('2026-03-31', 1), '2026-04-01');
  assert.equal(R.addDays('2026-06-30', 1), '2026-07-01');
  assert.equal(R.addDays('2026-09-30', 1), '2026-10-01');
  assert.equal(R.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(R.addDays('2024-02-28', 1), '2024-02-29');
  assert.equal(R.addDays('2024-02-29', 1), '2024-03-01');
  assert.equal(R.addDays('2026-03-01', -1), '2026-02-28');
  assert.equal(R.addDays('2026-01-01', -1), '2025-12-31');
  assert.equal(R.daysBetween('2026-01-31', '2026-02-01'), 1);
  assert.equal(R.daysBetween('2024-02-28', '2024-03-01'), 2);
  assert.equal(R.daysBetween('2026-12-31', '2027-01-01'), 1);
  assert.equal(R.daysBetween('2026-03-01', '2026-02-28'), -1);
});

test('seasonOf：12 个月逐月归属春、夏、秋、冬', () => {
  const got = Array.from({ length: 12 }, (_, i) => R.seasonOf(`2026-${String(i + 1).padStart(2, '0')}-15`));
  assert.deepEqual(got, ['冬', '冬', '春', '春', '春', '夏', '夏', '夏', '秋', '秋', '秋', '冬']);
});

test('period 本季：每个季度的最后一天和下一天都归对季度', () => {
  const cases = [
    ['2026-03-31', '2026-01-01', '2026-03-31', '2026 年第 1 季度'],
    ['2026-04-01', '2026-04-01', '2026-06-30', '2026 年第 2 季度'],
    ['2026-06-30', '2026-04-01', '2026-06-30', '2026 年第 2 季度'],
    ['2026-07-01', '2026-07-01', '2026-09-30', '2026 年第 3 季度'],
    ['2026-09-30', '2026-07-01', '2026-09-30', '2026 年第 3 季度'],
    ['2026-10-01', '2026-10-01', '2026-12-31', '2026 年第 4 季度'],
    ['2026-12-31', '2026-10-01', '2026-12-31', '2026 年第 4 季度'],
    ['2027-01-01', '2027-01-01', '2027-03-31', '2027 年第 1 季度'],
  ];
  for (const [today, from, to, name] of cases) {
    assert.deepEqual(R.period('本季', today), { from, to, name });
  }
});

test('period 本月/本季/今年：1 月往回、13 个月、5 个季度及名称', () => {
  assert.deepEqual(R.period('本月', '2027-01-15', 1), { from: '2026-12-01', to: '2026-12-31', name: '2026 年 12 月' });
  assert.deepEqual(R.period('本季', '2027-01-15', 1), { from: '2026-10-01', to: '2026-12-31', name: '2026 年第 4 季度' });
  assert.deepEqual(R.period('本月', '2026-12-15', 13), { from: '2025-11-01', to: '2025-11-30', name: '2025 年 11 月' });
  assert.deepEqual(R.period('本季', '2026-10-15', 5), { from: '2025-07-01', to: '2025-09-30', name: '2025 年第 3 季度' });
  assert.deepEqual(R.period('本月', '2027-02-10'), { from: '2027-02-01', to: '2027-02-28', name: '2027 年 2 月' });
  assert.deepEqual(R.period('今年', '2026-06-15'), { from: '2026-01-01', to: '2026-12-31', name: '2026 年' });
  assert.deepEqual(R.period('今年', '2026-06-15', 1), { from: '2025-01-01', to: '2025-12-31', name: '2025 年' });
});

test('period：相邻的本月、本季、今年首尾相接没有空隙', () => {
  for (const kind of ['本月', '本季', '今年']) {
    for (let back = 0; back < 3; back++) {
      const newer = R.period(kind, '2027-01-15', back);
      const older = R.period(kind, '2027-01-15', back + 1);
      assert.equal(R.addDays(older.to, 1), newer.from, `${kind} back=${back + 1}`);
    }
  }
});

test('排名：period 两端当天算在内，前后一天不算', () => {
  const p = R.period('本月', '2026-12-15');
  const mk = (who, date) => share({ who, date, fish: [fish(30)] });
  const trips = [
    mk('前', '2026-11-30'),
    mk('首', '2026-12-01'),
    mk('尾', '2026-12-31'),
    mk('后', '2027-01-01'),
  ];
  assert.deepEqual(R.ranking(trips, '塘', p, 'total').map((o) => [o.angler, o.value]), [['首', 1], ['尾', 1]]);
  assert.deepEqual(R.ranking(trips, '塘', p, 'big').map((o) => [o.angler, o.value]), [['首', 30], ['尾', 30]]);
});

test('排名：big 和 total 完全并列时先按日期再按名字，rank 连续', () => {
  const p = R.period('本月', '2026-12-15');
  const totalTrips = [
    share({ who: 'A', date: '2026-12-10', fish: [fish(20), fish(21)] }),
    share({ who: 'B', date: '2026-12-05', fish: [fish(20), fish(21)] }),
    share({ who: 'C', date: '2026-12-05', fish: [fish(20), fish(21)] }),
  ];
  const total = R.ranking(totalTrips, '塘', p, 'total');
  assert.deepEqual(total.map((o) => [o.angler, o.rank, o.value]), [['B', 1, 2], ['C', 2, 2], ['A', 3, 2]]);

  const bigTrips = [
    share({ who: 'A', date: '2026-12-10', fish: [fish(50)] }),
    share({ who: 'B', date: '2026-12-05', fish: [fish(50)] }),
    share({ who: 'C', date: '2026-12-05', fish: [fish(50)] }),
  ];
  const big = R.ranking(bigTrips, '塘', p, 'big');
  assert.deepEqual(big.map((o) => [o.angler, o.rank, o.value]), [['B', 1, 50], ['C', 2, 50], ['A', 3, 50]]);
});

test('排名：没鱼的人不上榜，只有未量过鱼的人不进 big', () => {
  const p = R.period('本月', '2026-12-15');
  const trips = [
    share({ who: '空手', date: '2026-12-02', fish: [] }),
    share({ who: '未量', date: '2026-12-03', fish: [fish(99, false, false)] }),
    share({ who: '量过', date: '2026-12-04', fish: [fish(30, true, false)] }),
  ];
  assert.deepEqual(R.ranking(trips, '塘', p, 'total').map((o) => [o.angler, o.value]), [['未量', 1], ['量过', 1]]);
  assert.deepEqual(R.ranking(trips, '塘', p, 'big').map((o) => [o.angler, o.value]), [['量过', 30]]);
});

test('排名：同一人多次出钓合并成一行', () => {
  const p = R.period('本月', '2026-12-15');
  const trips = [
    share({ who: '钓手', date: '2026-12-03', fish: [fish(30, true, true), fish(40, true, false)] }),
    share({ who: '钓手', date: '2026-12-08', fish: [fish(55, true, false), fish(20, false, true)] }),
  ];
  const total = R.ranking(trips, '塘', p, 'total');
  assert.equal(total.length, 1);
  assert.equal(total[0].angler, '钓手');
  assert.equal(total[0].total, 4);
  assert.equal(total[0].released, 2);
  assert.equal(total[0].value, 4);

  const big = R.ranking(trips, '塘', p, 'big');
  assert.equal(big.length, 1);
  assert.equal(big[0].big, 55);
  assert.equal(big[0].value, 55);
  assert.equal(big[0].species, '鲤鱼');
});

test('空列表：所有列表入口都返回空结果', () => {
  const zeroRate = { trips: 0, hours: 0, fish: 0, anglers: 0, enough: false, perHour: null, last: null };
  assert.deepEqual(R.rate([]), zeroRate);
  assert.deepEqual(R.rate([], true), zeroRate);
  assert.deepEqual(R.baitRates([]), []);
  assert.deepEqual(R.baitRates([], true), []);

  const emptySeasons = R.SEASONS.map((season) => ({ season, ...zeroRate }));
  assert.deepEqual(R.seasonRates([]), emptySeasons);
  assert.deepEqual(R.seasonRates([], true), emptySeasons);

  const p = R.period('本月', T0);
  assert.deepEqual(R.ranking([], '塘', p, 'total'), []);
  assert.deepEqual(R.ranking([], '塘', p, 'big'), []);
  assert.deepEqual(R.surveyPoints([]), []);

  const emptyIdx = R.surveyIndex([]);
  assert.ok(emptyIdx instanceof Map);
  const t1Total = [...geo.CELLS.values()].filter((g) => g.section === 't1').length;
  assert.deepEqual(R.sectionSurvey(emptyIdx, 't1', T0), { total: t1Total, done: 0, stale: 0, last: null });

  const bs = R.badges([], null);
  assert.equal(bs.length, R.BADGES.length);
  assert.ok(bs.every((b) => b.have === 0 && b.got === false));

  assert.equal(R.canSeeOthers(state(), T0), false);
  assert.equal(R.canSeeOthers(state({ sharing: false }), T0), false);
});

test('记录检查：hours 的 0、负数、24、24.01、Infinity、NaN', () => {
  const one = (h) => rawTrip({ segs: [seg(h)] });
  const missing = '每种饵都要写用了多久，没钓到也要写';
  assert.equal(R.checkTrip(one(0), T0), missing);
  assert.equal(R.checkTrip(one(-1), T0), missing);
  assert.equal(R.checkTrip(one(NaN), T0), missing);
  assert.equal(R.checkTrip(one(24), T0), '');
  assert.equal(R.checkTrip(one(24.01), T0), '一种饵不能超过 24 小时');
  assert.equal(R.checkTrip(one(Infinity), T0), '一种饵不能超过 24 小时');
});

test('记录检查：总时长恰好 72 小时合法，超过 72 不合法', () => {
  const multi = (hs) => rawTrip({ segs: hs.map((h) => seg(h)) });
  assert.equal(R.checkTrip(multi([24, 24, 12, 12]), T0), '');
  assert.equal(R.checkTrip(multi([24, 24, 12, 12.01]), T0), '总时间太长，请分几次记');
});

test('记录检查：鱼长边界、NaN 和 seg 为 -1 或等于段数', () => {
  const f = (cm, segIndex = 0) => ({ species: '鲤鱼', cm, seg: segIndex });
  const withFish = (list) => rawTrip({ fish: list });
  const cmErr = '鱼长要在 2 到 250 厘米之间';
  const segErr = '有一条鱼没选用的是哪种饵';

  assert.equal(R.checkTrip(withFish([f(2)]), T0), '');
  assert.equal(R.checkTrip(withFish([f(250)]), T0), '');
  for (const cm of [1.99, 250.01, NaN]) assert.equal(R.checkTrip(withFish([f(cm)]), T0), cmErr);

  assert.equal(R.checkTrip(withFish([f(30, -1)]), T0), segErr);
  assert.equal(R.checkTrip(withFish([f(30, 1)]), T0), segErr);
});

test('levelOf：每个门槛上和门槛下', () => {
  const cases = [
    [-1, 0], [0, 0],
    [0.01, 1], [0.009999, 0],
    [1, 2], [0.999999, 1],
    [2, 3], [1.999999, 2],
    [3.5, 4], [3.499999, 3],
  ];
  for (const [effort, level] of cases) assert.equal(R.levelOf(effort), level, String(effort));
});

test('refreshPoints：0、29、30、59、60、419、420、100000 和负数', () => {
  const cases = [[0, 0], [29, 0], [30, 1], [59, 1], [60, 2], [419, 7], [420, 8], [100000, 8], [-1, 0], [-30, 0]];
  for (const [age, pts] of cases) assert.equal(R.refreshPoints(age), pts, String(age));
});

test('sinkSpeed：混入 0 和负数时只统计正数计时', () => {
  assert.deepEqual(R.sinkSpeed(60, [2, 0, -1, 2]), { cms: 30, sd: 0, n: 2 });
  assert.equal(R.sinkSpeed(60, [0, -2]), null);
});

test('上鱼率门槛：正好 3 人 20 小时公开，人数或时长差一点不公开', () => {
  const mk = (who, h, n, date) => share({
    who, date, segs: [seg(h)], fish: Array.from({ length: n }, () => fish(20)),
  });

  const exact = R.rate([
    mk('甲', 7, 2, '2026-12-01'),
    mk('乙', 7, 1, '2026-12-02'),
    mk('丙', 6, 1, '2026-12-03'),
  ]);
  assert.equal(exact.anglers, 3);
  assert.equal(exact.hours, 20);
  assert.equal(exact.enough, true);
  assert.equal(exact.perHour, 0.2);
  assert.equal(exact.last, '2026-12-03');

  const fewPeople = R.rate([
    mk('甲', 10, 1, '2026-12-01'),
    mk('乙', 10, 1, '2026-12-02'),
  ]);
  assert.equal(fewPeople.anglers, 2);
  assert.equal(fewPeople.hours, 20);
  assert.equal(fewPeople.enough, false);
  assert.equal(fewPeople.perHour, null);
  assert.equal(fewPeople.last, null);

  const shortHours = R.rate([
    mk('甲', 7, 1, '2026-12-01'),
    mk('乙', 7, 1, '2026-12-02'),
    mk('丙', 5.99, 1, '2026-12-03'),
  ]);
  assert.equal(shortHours.anglers, 3);
  assert.ok(shortHours.hours < 20);
  assert.equal(shortHours.enough, false);
  assert.equal(shortHours.perHour, null);
  assert.equal(shortHours.last, null);
});

test('canSeeOthers：正好 90 天可看，91 天和未来日期不可看', () => {
  const item = (date) => ({ shared: true, date });
  assert.equal(R.canSeeOthers(state({ trips: [item(R.addDays(T0, -90))] }), T0), true);
  assert.equal(R.canSeeOthers(state({ trips: [item(R.addDays(T0, -91))] }), T0), false);
  assert.equal(R.canSeeOthers(state({ trips: [item(R.addDays(T0, 1))] }), T0), false);
  assert.equal(R.canSeeOthers(state({ surveys: [item(R.addDays(T0, -90))] }), T0), true);
  assert.equal(R.canSeeOthers(state({ surveys: [item(R.addDays(T0, 1))] }), T0), false);
});
