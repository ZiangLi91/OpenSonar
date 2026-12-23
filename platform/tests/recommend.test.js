const test = require('node:test'), assert = require('node:assert/strict');
const { geo, rules: R, reco, demo } = require('./load.js');
const T0 = '2026-12-23', trips = demo.makeTrips(T0);
const q = { type: '河', date: T0, tod: '傍晚', weather: '阴', hours: 3 };

test('推荐只出同类水域，不出禁捕水域，概率在 0 和 1 之间并从高到低', () => {
  for (const type of R.TYPES) {
    const r = reco.recommend(trips, { ...q, type }); assert.ok(r.enough);
    r.list.forEach((o, i) => { const s = geo.section(o.section); assert.equal(s.type, type); assert.ok(!s.banned); assert.ok(o.p > 0 && o.p < 1); if (i) assert.ok(o.p <= r.list[i - 1].p); });
  }
});
test('钓得越久，概率越高', () => {
  const p = (hours) => reco.recommend(trips, { ...q, hours }).list[0].p; assert.ok(p(1) < p(3) && p(3) < p(8));
});
test('数据少就不报数字', () => {
  assert.equal(reco.recommend([], q).enough, false);
  assert.equal(reco.recommend(trips.slice(0, 20), q).enough, false);
  assert.equal(reco.recommend(trips.filter((t) => t.angler === '老周' || t.angler === '阿水'), q).enough, false);
});
test('能从数据里学出事先埋好的规律', () => {
  const f = reco.fit(trips).f;
  assert.ok(f.season['春'] > f.season['冬']); assert.ok(f.tod['清晨'] > f.tod['下午']); assert.ok(f.section.h3 > f.section.h2);
});
test('说的概率和后来实际差不多，比只报平均数强', () => {
  let said = 0, was = 0, n = 0, wins = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const b = reco.backtest(demo.makeTrips(T0, 680, seed), T0);
    for (const x of b.bins) { said += x.said * x.n; was += x.was * x.n; n += x.n; }
    if (b.brier < b.baseBrier) wins++;
  }
  assert.ok(Math.abs(said - was) / n < 0.04, `说 ${said / n}，实际 ${was / n}`); assert.ok(wins >= 11, '胜 ' + wins);
});
