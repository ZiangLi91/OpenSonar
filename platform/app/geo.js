// 虚构的演示水域。单位是格，1 格 = 50 米。真上线时换成已审核的地图服务，这个文件整个丢掉。
(function (root) {
  const OS = (root.OS = root.OS || {});
  const COLS = 40, ROWS = 50, CELL_M = 50;

  // 每个点：x, y, 半宽
  const LINES = {
    jiang: [[-4, 6, 4.2], [8, 9, 4.4], [18, 7.5, 4], [29, 12, 4.6], [44, 10, 4.4]],
    he: [[17, 54, 1.5], [13, 43, 1.6], [19, 33, 1.7], [14.5, 24, 1.9], [20, 11, 2.4]],
  };
  const PONDS = {
    liu: { cx: 32, cy: 24.5, rx: 4.9, ry: 3.9, seed: 1 },
    qiao: { cx: 29.5, cy: 40, rx: 6.6, ry: 5.2, seed: 4 },
  };
  const SECTIONS = [
    { id: 'j1', name: '白沙江上段', type: '江', banned: true, label: [6, 8.6] },
    { id: 'j2', name: '白沙江中段', type: '江', label: [20, 7.4] },
    { id: 'j3', name: '白沙江下段', type: '江', label: [34, 11.6] },
    { id: 'h3', name: '青石河口段', type: '河', label: [15.6, 20] },
    { id: 'h2', name: '青石河中段', type: '河', label: [17.4, 30.5] },
    { id: 'h1', name: '青石河上段', type: '河', label: [15, 39.2] },
    { id: 't1', name: '老柳塘', type: '塘', label: [32, 24.5] },
    { id: 't2', name: '双桥塘', type: '塘', label: [29.5, 40] },
  ];

  function spline(p, n) {
    const out = [];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i - 1] || p[i], b = p[i], c = p[i + 1], d = p[i + 2] || c;
      for (let k = 0; k < n; k++) {
        const t = k / n, t2 = t * t, t3 = t2 * t;
        out.push([0, 1, 2].map((j) => 0.5 * (2 * b[j] + (c[j] - a[j]) * t +
          (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t2 + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * t3)));
      }
    }
    out.push(p[p.length - 1]);
    return out;
  }
  function band(line) {
    const s = spline(line, 14), L = [], R = [];
    s.forEach((q, i) => {
      const a = s[Math.max(0, i - 1)], b = s[Math.min(s.length - 1, i + 1)];
      const dx = b[0] - a[0], dy = b[1] - a[1], m = Math.hypot(dx, dy) || 1;
      const w = q[2] + 0.28 * Math.sin(i * 0.9) + 0.16 * Math.sin(i * 2.3);
      L.push([q[0] - (dy / m) * w, q[1] + (dx / m) * w]);
      R.push([q[0] + (dy / m) * w, q[1] - (dx / m) * w]);
    });
    return L.concat(R.reverse());
  }
  function blob(o) {
    const out = [];
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2;
      const k = 1 + 0.09 * Math.sin(3 * a + o.seed) + 0.06 * Math.sin(5 * a + 2 * o.seed);
      out.push([o.cx + Math.cos(a) * o.rx * k, o.cy + Math.sin(a) * o.ry * k]);
    }
    return out;
  }
  const SHAPES = { jiang: band(LINES.jiang), he: band(LINES.he), liu: blob(PONDS.liu), qiao: blob(PONDS.qiao) };

  function inside(poly, x, y) {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  function sectionAt(x, y) {
    if (inside(SHAPES.jiang, x, y)) return x < 13 ? 'j1' : x < 27 ? 'j2' : 'j3';
    if (inside(SHAPES.he, x, y)) return y > 37 ? 'h1' : y > 24 ? 'h2' : 'h3';
    if (inside(SHAPES.liu, x, y)) return 't1';
    if (inside(SHAPES.qiao, x, y)) return 't2';
    return null;
  }
  const cellId = (c, r) => 'G' + String(c).padStart(2, '0') + '-' + String(r).padStart(2, '0');
  const parseCell = (id) => { const m = /^G(\d\d)-(\d\d)$/.exec(id || ''); return m ? [+m[1], +m[2]] : null; };

  const CELLS = new Map();
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
    const pts = [[0.5, 0.5], [0.12, 0.12], [0.88, 0.12], [0.12, 0.88], [0.88, 0.88]];
    let s = null;
    for (const [a, b] of pts) if ((s = sectionAt(c + a, r + b))) break;
    if (s) CELLS.set(cellId(c, r), { id: cellId(c, r), c, r, section: s });
  }
  const section = (id) => SECTIONS.find((s) => s.id === id);

  // 手指或船走过的轨迹 → 每一格走了多少（1 到 4 档）
  function trackGrades(track) {
    // 每格再分成 5×5 小块，数走过几块。原地来回蹭不会变多
    const hit = new Map();
    for (let i = 1; i < track.length; i++) {
      const [x0, y0] = track[i - 1], [x1, y1] = track[i];
      const d = Math.hypot(x1 - x0, y1 - y0), n = Math.max(1, Math.ceil(d / 0.1));
      for (let k = 0; k < n; k++) {
        const x = x0 + ((x1 - x0) * (k + 0.5)) / n, y = y0 + ((y1 - y0) * (k + 0.5)) / n;
        const id = cellId(Math.floor(x), Math.floor(y)), cell = CELLS.get(id);
        if (!cell || !sectionAt(x, y) || section(cell.section).banned) continue;
        if (!hit.has(id)) hit.set(id, new Set());
        hit.get(id).add(Math.floor((x % 1) * 5) * 5 + Math.floor((y % 1) * 5));
      }
    }
    return [...hit].filter(([, h]) => h.size >= 2)
      .map(([cell, h]) => ({ cell, grade: h.size >= 10 ? 4 : h.size >= 7 ? 3 : h.size >= 4 ? 2 : 1 }));
  }

  OS.geo = { COLS, ROWS, CELL_M, SECTIONS, SHAPES, CELLS, section, sectionAt, cellId, parseCell, trackGrades };
})(globalThis);
