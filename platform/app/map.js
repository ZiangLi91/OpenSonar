// 地图画布：拖动、双指缩放、点格子、划勘探轨迹
(function (root) {
  const OS = (root.OS = root.OS || {});
  const { geo, rules } = OS;
  function create(canvas, hooks) {
    const ctx = canvas.getContext('2d');
    let W = 0, H = 0, dpr = 1, S = 10, ox = 0, oy = 0, min = 10, ready = false;
    let data = { last: {}, none: '没人测过', idx: new Map(), layer: 'survey', rates: {}, spots: [], sel: null, today: '' };
    let track = null, drawing = false;
    const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

    function resize() {
      const r = canvas.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const cx = ready ? (W / 2 - ox) / S : 19.5, cy = ready ? (H / 2 - oy) / S : 0;
      dpr = Math.min(3, devicePixelRatio || 1); W = r.width; H = r.height;
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr);
      const first = !ready, old = min; min = Math.max(W / geo.COLS, H / geo.ROWS);
      S = ready ? Math.max(min, (S * min) / old) : min; ready = true;
      ox = W / 2 - cx * S; oy = first ? 34 : H / 2 - cy * S; clamp(); draw();
    }
    function clamp() {
      S = Math.min(64, Math.max(min, S));
      ox = Math.min(0, Math.max(W - geo.COLS * S, ox)); oy = Math.min(34, Math.max(H - 96 - geo.ROWS * S, oy)); // 上下多留一点，按钮和图例不挡水面
    }
    function zoom(k, x = W / 2, y = H / 2) {
      const wx = (x - ox) / S, wy = (y - oy) / S;
      S = Math.min(64, Math.max(min, S * k)); ox = x - wx * S; oy = y - wy * S; clamp(); draw();
    }
    function path(poly) { ctx.beginPath(); poly.forEach(([x, y], i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, ox + x * S, oy + y * S)); ctx.closePath(); }

    function draw() {
      if (!ready) return;
      const C = { land: css('--land'), land2: css('--land2'), ink: css('--ink'), halo: css('--halo'), ban: css('--ban'), me: css('--accent'), shore: css('--shore'),
        lv: [0, 1, 2, 3, 4].map((i) => css('--l' + i)), rt: [1, 2, 3, 4].map((i) => css('--r' + i)), none: css('--rnone') };
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = C.land; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = C.land2; // 几块田，只是让岸上不空
      for (const [x, y, w, h, a] of [[2, 15, 7, 5, -0.12], [24, 17, 5, 3.4, 0.1], [2, 29, 8, 6, 0.08], [34, 30, 7, 4, -0.1], [20, 46, 6, 5, 0.05], [1, 40, 6, 6, 0.1], [26, 1, 9, 3.4, 0.06], [23, 28, 4.6, 5, 0.1]]) {
        ctx.save(); ctx.translate(ox + x * S, oy + y * S); ctx.rotate(a);
        for (let i = 0; i < 4; i++) ctx.fillRect(0, (i * h * S) / 4, w * S, (h * S) / 4 - Math.max(1.5, S * 0.12));
        ctx.restore();
      }
      for (const k of ['he', 'jiang', 'liu', 'qiao']) {
        const poly = geo.SHAPES[k];
        ctx.save(); path(poly); ctx.clip();
        for (const g of geo.CELLS.values()) {
          const x = ox + g.c * S, y = oy + g.r * S;
          if (x > W || y > H || x + S < 0 || y + S < 0) continue;
          const sec = geo.section(g.section), o = data.idx.get(g.id);
          if (sec.banned) ctx.fillStyle = C.ban;
          else if (data.layer === 'rate') { const v = data.rates[g.section]; ctx.fillStyle = v == null ? C.none : C.rt[v < 0.2 ? 0 : v < 0.35 ? 1 : v < 0.5 ? 2 : 3]; }
          else ctx.fillStyle = C.lv[o ? o.level : 0];
          ctx.fillRect(x, y, S + 0.6, S + 0.6);
          const stale = !sec.banned && data.layer === 'survey' && o && rules.daysBetween(o.last, data.today) > rules.R.staleDays;
          if (stale || sec.banned) { // 斜线 = 旧数据；灰底斜线 = 禁捕
            ctx.strokeStyle = C.ink; ctx.globalAlpha = sec.banned ? 0.25 : 0.42; ctx.lineWidth = Math.max(1, S * 0.05);
            ctx.beginPath(); ctx.moveTo(x, y + S); ctx.lineTo(x + S, y); ctx.stroke(); ctx.globalAlpha = 1;
          }
        }
        if (S >= 17) {
          ctx.strokeStyle = C.halo; ctx.globalAlpha = 0.35; ctx.lineWidth = 1; ctx.beginPath();
          for (let c = 0; c <= geo.COLS; c++) { ctx.moveTo(ox + c * S, 0); ctx.lineTo(ox + c * S, H); }
          for (let r = 0; r <= geo.ROWS; r++) { ctx.moveTo(0, oy + r * S); ctx.lineTo(W, oy + r * S); }
          ctx.stroke(); ctx.globalAlpha = 1;
        }
        ctx.restore();
        if (k !== 'he') { path(poly); ctx.strokeStyle = C.shore; ctx.lineWidth = Math.max(1.5, S * 0.09); ctx.stroke(); }
      }
      const font = (n, w = 600) => { ctx.font = w + ' ' + n + 'px ' + css('--font'); };
      const text = (t, x, y) => { ctx.lineJoin = 'round'; ctx.strokeStyle = C.halo; ctx.lineWidth = 4; ctx.strokeText(t, x, y); ctx.fillStyle = C.ink; ctx.fillText(t, x, y); };
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      if (S >= 38 && data.layer === 'survey') { // 放大后每格写上次勘探的年月
        font(13);
        for (const g of geo.CELLS.values()) {
          const o = data.idx.get(g.id), x = ox + (g.c + 0.5) * S, y = oy + (g.r + 0.5) * S;
          if (o && x > 0 && x < W && y > 0 && y < H && !geo.section(g.section).banned) text(o.last.slice(2, 4) + '/' + +o.last.slice(5, 7), x, y);
        }
      } else for (const s of geo.SECTIONS) {
        const x = Math.min(W - 48, Math.max(48, ox + s.label[0] * S)), y = oy + s.label[1] * S;
        if (Math.abs(x - (ox + s.label[0] * S)) > S * 7) continue;
        font(15, 700); text(s.name, x, y - 9); font(13);
        text(s.banned ? '禁捕，不勘探' : data.layer === 'rate' ? (data.rates[s.id] == null ? '数据不够' : data.rates[s.id].toFixed(2) + ' 条/小时') : data.last[s.id] ? '上次 ' + data.last[s.id].slice(2).replace(/-0?/g, '/') : data.none, x, y + 9);
      }
      for (const p of data.spots) {
        const [c, r] = geo.parseCell(p), x = ox + (c + 0.5) * S, y = oy + (r + 0.5) * S, q = Math.max(5, Math.min(10, S * 0.3));
        ctx.beginPath(); ctx.arc(x, y, q, 0, 7); ctx.fillStyle = C.me; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = C.halo; ctx.stroke();
      }
      if (data.sel) { const [c, r] = geo.parseCell(data.sel); ctx.strokeStyle = C.ink; ctx.lineWidth = 3; ctx.strokeRect(ox + c * S, oy + r * S, S, S); }
      if (track && track.length > 1) {
        for (const [w, c] of [[8, C.halo], [4.5, C.me]]) {
          ctx.beginPath(); track.forEach(([x, y], i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, ox + x * S, oy + y * S));
          ctx.strokeStyle = c; ctx.lineWidth = w; ctx.lineCap = ctx.lineJoin = 'round'; ctx.stroke();
        }
      }
    }

    const ptr = new Map(); let moved = 0, pinch = 0;
    const at = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    canvas.addEventListener('pointerdown', (e) => {
      try { canvas.setPointerCapture(e.pointerId); } catch { /* 指针已经离开 */ }
      const p = at(e); ptr.set(e.pointerId, p);
      if (ptr.size === 1) moved = 0;
      if (drawing && ptr.size === 1) track = [[(p[0] - ox) / S, (p[1] - oy) / S]];
      if (ptr.size === 2) { const [a, b] = [...ptr.values()]; pinch = Math.hypot(a[0] - b[0], a[1] - b[1]); track = null; moved = 99; }
    });
    canvas.addEventListener('pointermove', (e) => {
      const o = ptr.get(e.pointerId); if (!o) return;
      const p = at(e); ptr.set(e.pointerId, p);
      if (ptr.size === 2) {
        const [a, b] = [...ptr.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (pinch) zoom(d / pinch, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
        pinch = d; return;
      }
      moved += Math.hypot(p[0] - o[0], p[1] - o[1]);
      if (drawing) {
        if (!track) return;
        const q = [(p[0] - ox) / S, (p[1] - oy) / S], l = track[track.length - 1];
        const len = track.reduce((n, t, i) => (i ? n + Math.hypot(t[0] - track[i - 1][0], t[1] - track[i - 1][1]) : 0), 0);
        if (len < 40 && Math.hypot(q[0] - l[0], q[1] - l[1]) > 0.08) { track.push(q); draw(); }
      } else if (moved > 5) { ox += p[0] - o[0]; oy += p[1] - o[1]; clamp(); draw(); }
    });
    const up = (e) => {
      if (!ptr.has(e.pointerId)) return;
      const [x, y] = at(e); ptr.delete(e.pointerId); pinch = 0;
      if (e.type === 'pointercancel') { track = null; draw(); return; }
      if (drawing) { if (!ptr.size && track) hooks.onTrack(track); return; }
      if (moved <= 8 && !ptr.size) hooks.onTap(geo.cellId(Math.floor((x - ox) / S), Math.floor((y - oy) / S)));
    };
    canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', (e) => { e.preventDefault(); const [x, y] = at(e); zoom(Math.exp(-e.deltaY * 0.002), x, y); }, { passive: false });
    const obs = new ResizeObserver(resize); obs.observe(canvas);
    new MutationObserver(draw).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', draw);
    return {
      set(d) { data = { ...data, ...d }; draw(); }, zoom, draw,
      drawMode(on) { drawing = on; track = null; draw(); },
      clearTrack() { track = null; draw(); },
      center(cell, scale) { const [c, r] = geo.parseCell(cell); S = scale || S; clamp(); ox = W / 2 - (c + 0.5) * S; oy = H / 2.6 - (r + 0.5) * S; clamp(); draw(); },
    };
  }
  OS.map = { create };
})(globalThis);
