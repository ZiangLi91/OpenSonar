// 真的在手机大小的浏览器里点一遍。用法：node tests/e2e.js [截图目录]
const { chromium } = require('playwright'), assert = require('node:assert/strict'), path = require('path');
const out = process.argv[2];
(async () => {
  const b = await chromium.launch(), errs = [];
  const c = await b.newContext({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }), p = await c.newPage();
  p.on('pageerror', (e) => errs.push(e.message)); p.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  const shot = (n) => out && p.screenshot({ path: path.join(out, n + '.png') });
  const act = (a, v) => p.click(`[data-a=${a}]${v != null ? `[data-v="${v}"]` : ''}:visible`);
  const state = () => p.evaluate(() => JSON.parse(localStorage.getItem('opensonar.platform.v1')));
  const wide = async (n) => assert.ok(await p.evaluate(() => { const w = innerWidth; return [document.documentElement, document.querySelector('#view'), document.querySelector('#sheet')].every((e) => e.scrollWidth <= Math.max(e.clientWidth, 0) + 1 && e.clientWidth <= w); }), n + ' 横向溢出');
  await p.goto('file://' + path.resolve(__dirname, '../app/index.html')); await p.waitForTimeout(200);
  if (process.env.SHOT_ONLY) { await shot('map'); await b.close(); return; }

  // 勘探：划线 → 预览 → 上传得分
  const pts = async () => parseInt(await p.textContent('#pts'), 10), p0 = await pts();
  await act('survey'); await p.mouse.move(250, 560); await p.mouse.down(); await p.mouse.move(330, 600, { steps: 12 }); await p.mouse.move(270, 640, { steps: 12 }); await p.mouse.up();
  await p.waitForSelector('[data-a=savetrack]'); await shot('survey'); await wide('勘探');
  await act('savetrack', 1); assert.ok((await pts()) > p0, '应该加分');
  const s1 = await state(); assert.deepEqual(Object.keys(s1.surveys.at(-1).cells[0]).sort(), ['cell', 'grade']);

  // 出钓：开始 → 上鱼 → 换饵 → 收竿 → 保存 → 分享
  await act('tab', 'trips'); await act('golive'); await act('startlive'); assert.match(await p.textContent('.err'), /水域/);
  await p.selectOption('#l-sec', 't2'); await act('startlive'); await p.waitForSelector('#clock');
  await act('livefish'); await p.setInputFiles('[data-photo=fish]', { name: 'a.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64') });
  await p.waitForSelector('img.photo'); await p.selectOption('#f-sp', '鲤鱼'); await p.fill('#f-cm', '66'); await p.check('#f-m'); await p.check('#f-r'); await shot('fish'); await act('addfish');
  await act('liverig'); await p.selectOption('#segs0-b', '玉米'); await act('applyrig'); await shot('live');
  await p.reload(); await p.waitForTimeout(150); await act('tab', 'trips'); assert.ok(await p.isVisible('#clock'), '刷新后计时还在');
  await act('livestop'); assert.equal(await p.inputValue('#t-h0'), '0.01'); assert.ok((await state()).draft.data.segs[0].hours < 0.01, '几秒钟不能记成 0.1 小时'); await p.fill('#t-h0', ''); await act('savetrip'); assert.match(await p.textContent('.err'), /多久/);
  await p.fill('#t-h0', '3'); await p.fill('#t-h1', '1.5'); await shot('edit'); await wide('编辑'); await act('savetrip');
  await p.waitForSelector('text=不会公开'); await shot('ask'); await act('share', 1);
  const t = (await state()).trips.at(-1); assert.equal(t.shared, true); assert.equal(t.fish[0].cm, 66); assert.deepEqual(t.segs.map((s) => s.hours), [3, 1.5]);

  // 详情、分享图
  await act('trip', t.id); await act('card', 0); await p.waitForSelector('img.card'); await shot('card'); await act('close');
  // 排行里有我
  await act('tab', 'rank'); await act('type', '塘'); await act('per', '本月'); assert.match(await p.textContent('.list'), /66 厘米/); await shot('rank'); await wide('排行');
  // 补记：在地图上选点、草稿不丢
  await act('tab', 'trips'); await act('newtrip'); await act('pick'); await p.mouse.click(300, 560); await p.waitForSelector('#t-s'); assert.equal(await p.inputValue('#t-s'), 't2');
  await p.fill('#t-n', '草稿备注'); await p.reload(); await p.waitForSelector('#t-n'); assert.equal(await p.inputValue('#t-n'), '草稿备注'); await act('close'); await act('tab', 'trips'); await act('dropdraft');
  // 饵库
  await act('recs', '饵库'); await act('newlure'); await p.fill('#u-n', '<img src=x onerror=alert(1)>'); await p.fill('#u-g', '10'); await p.fill('#u-d', '50'); await act('sw'); await p.waitForTimeout(300); await act('sw'); await shot('lure'); await act('savelure');
  assert.equal((await state()).lures.at(-1).secs.length, 1, '填完水深马上点计时也要算数');
  assert.equal(await p.locator('#view img[src=x]').count(), 0, '名字不能变成代码'); await shot('lures'); await wide('饵库');
  // 不分享：别人的数据全部看不到，自己的照常
  await act('tab', 'me'); await wide('我的'); await p.uncheck('#sharing'); await act('tab', 'rank'); assert.match(await p.textContent('#view'), /分享后才能看排名/);
  await act('tab', 'reco'); assert.match(await p.textContent('#view'), /数据不够/); await act('tab', 'map'); assert.match(await p.textContent('#mapmsg'), /自己的数据/); await shot('private');
  await act('tab', 'me'); await p.click('#sharing'); await p.waitForSelector('text=重新公开'); assert.equal((await state()).sharing, false); await act('reshare', 1); await act('tab', 'reco'); assert.ok((await p.locator('.reco').count()) >= 2); await p.click('summary'); await shot('reco'); await wide('推荐');
  // 旧草稿不能把收回的分享又打开
  await act('tab', 'trips'); await act('recs', '记录'); await act('trip', t.id); await act('edittrip'); await act('close');
  await act('trip', t.id); await p.uncheck('#v-sh'); await act('close'); await act('resume'); await act('savetrip');
  assert.equal((await state()).trips.find((x) => x.id === t.id).shared, false, '收回后又被公开了');
  // 改一趟已分享的，要重新问
  await act('trip', t.id); await p.check('#v-sh'); await act('edittrip'); await act('savetrip'); await p.waitForSelector('text=不会公开'); assert.equal((await state()).trips.find((x) => x.id === t.id).shared, false); await act('share', 1);
  // 两个页面同时开着，不互相盖掉
  const p2 = await c.newPage(); await p2.goto(p.url().split('#')[0] + '#trips'); await p2.click('[data-a=recs][data-v="饵库"]'); await p2.click('[data-a=newlure]'); await p2.fill('#u-n', '第二页加的'); await p2.click('[data-a=savelure]'); await p2.close();
  await act('trip', t.id); await p.uncheck('#v-sh'); await act('close');
  { const s = await state(); assert.ok(s.lures.some((l) => l.name === '第二页加的')); assert.equal(s.trips.find((x) => x.id === t.id).shared, false); }
  // 存不进去时要说实话
  await p.evaluate(() => { Storage.prototype.setItem0 = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new Error('满了'); }; });
  await act('recs', '饵库'); assert.ok(await p.isVisible('#nosave')); await act('newlure'); await p.fill('#u-n', '存不下'); await act('savelure'); assert.match(await p.textContent('#toast'), /没能存进/);
  await p.evaluate(() => { Storage.prototype.setItem = Storage.prototype.setItem0; }); await act('recs', '记录'); assert.equal(await p.isVisible('#nosave'), false);
  // 备份 → 清掉演示 → 恢复
  await act('tab', 'me'); await p.click('text=备份'); await act('export'); const bak = await p.inputValue('#ex'); await act('close');
  await act('cleardemo'); assert.equal((await state()).trips.length, 1); await p.click('text=备份'); await act('import'); await p.fill('#im', '乱写'); await act('doimport'); assert.match(await p.textContent('.err'), /不是/);
  await p.fill('#im', bak); await act('doimport'); assert.equal((await state()).trips.length, 6);
  await p.setViewportSize({ width: 360, height: 640 }); for (const x of ['map', 'trips', 'reco', 'rank', 'me']) { await act('tab', x); await wide('360 ' + x); }
  assert.deepEqual(errs, []); await b.close(); console.log('全部走通');
})().catch((e) => { console.error(e); process.exit(1); });
