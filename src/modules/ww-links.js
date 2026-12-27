/* 文字切切 · 连线模块（v4.6）
 * 纯数据：上游(linkFrom/splitFromId) → 下游，以及连带选中组件。
 */
(function (g) {
  'use strict';
  const WW = g.WW = g.WW || {};

  function buildIndex(blocks) {
    const byId = new Map(), out = new Map(), edges = [];
    (blocks || []).forEach(function (b) { if (b && b.id) byId.set(b.id, b); });
    (blocks || []).forEach(function (b) {
      const up = b && (b.linkFrom || b.splitFromId);
      if (!up || !byId.has(up)) return;
      edges.push({ from: up, to: b.id, kind: b.splitFromId ? 'split' : 'link' });
      if (!out.has(up)) out.set(up, []);
      out.get(up).push(b.id);
      if (g.WW && WW.Core) { /* keep linter quiet about unused */ }
    });
    return { byId: byId, out: out, edges: edges };
  }

  function componentOf(blocks, startId, index) {
    const idx = index && index.byId ? index : buildIndex(blocks);
    if (!idx.byId.has(startId)) return [];
    const seen = new Set(), out = [];
    function walk(id) {
      if (!id || seen.has(id) || !idx.byId.has(id)) return;
      seen.add(id);
      const b = idx.byId.get(id);
      out.push(b);
      if (b.linkFrom) walk(b.linkFrom);
      if (b.splitFromId) walk(b.splitFromId);
      const downs = idx.out.get(id) || [];
      for (let i = 0; i < downs.length; i++) walk(downs[i]);
    }
    walk(startId);
    /* 按正文顺序返回，保证后续选中/预览稳定 */
    const order = new Map();
    (blocks || []).forEach(function (b, i) { order.set(b.id, i); });
    out.sort(function (a, b) { return (order.get(a.id) || 0) - (order.get(b.id) || 0); });
    return out;
  }

  /* v4.9：全览 Canvas 与泳道/串行共用同一套连线规则 ——
     从源卡右缘出、目标卡左缘进；同行直连、相邻行走行缝、隔行走最近且贴边的竖向通道；
     同通道多条线自动分轨。返回的 pts 是轴对齐折线世界坐标。 */
  const G_STUB = 12, G_RAD = 10, G_CLR = 1.5;
  function grClamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function grFreeChannels(obs, lo, hi, clr) {
    const bl = [];
    for (let i = 0; i < obs.length; i++) {
      const r = obs[i];
      if (!r) continue;
      const a = r.x - clr, b = r.x + r.w + clr;
      if (b <= lo || a >= hi) continue;
      bl.push([Math.max(lo, a), Math.min(hi, b)]);
    }
    if (!bl.length) return [[lo, hi]];
    bl.sort(function (p, q) { return p[0] - q[0]; });
    const out = [];
    let cur = lo;
    for (let i = 0; i < bl.length; i++) {
      const s = bl[i][0], e = bl[i][1];
      if (s > cur + 0.5) out.push([cur, s]);
      if (e > cur) cur = e;
    }
    if (cur < hi - 0.5) out.push([cur, hi]);
    return out;
  }
  /* geo: ovGeometry 结果（需有 rect/tw/th/gap/cols/rows/ox）；edges: [{ai,bi,kind}] */
  function routeGrid(geo, edges, totalN) {
    if (!geo || !edges || !edges.length) return [];
    const n = totalN == null ? Infinity : totalN;
    const tw = geo.tw, th = geo.th, gap = geo.gap || 8, cols = Math.max(1, geo.cols || 1);
    const stepX = tw + gap, stepY = th + gap;
    const stub = Math.max(2, Math.min(G_STUB, gap * 0.5));
    const gridW = cols * tw + (cols - 1) * gap;
    const loX = (geo.ox || 0) - 16, hiX = (geo.ox || 0) + gridW + 16;
    const gapMid = function (r1, r2) {
      const y1 = (geo.oy || 0) + r1 * stepY + th;
      const y2 = (geo.oy || 0) + r2 * stepY;
      return (y1 + y2) / 2;
    };
    const out = [];
    for (let ei = 0; ei < edges.length; ei++) {
      const ed = edges[ei];
      const ai = ed.ai, bi = ed.bi;
      if (ai < 0 || bi < 0 || ai === bi) continue;
      const pa = geo.rect(ai), pb = geo.rect(bi);
      const A = { x: pa.x + tw - 2, y: pa.y + th / 2 };
      const B = { x: pb.x + 2, y: pb.y + th / 2 };
      const x1 = A.x + stub, x2 = B.x - stub;
      const si = Math.floor(ai / cols), ti = Math.floor(bi / cols);
      const d = Math.abs(ti - si);
      const R = { from: ed.from, to: ed.to, kind: ed.kind || 'link', ai: ai, bi: bi,
                  A: A, B: B, x1: x1, x2: x2, si: si, ti: ti, d: d,
                  tier: d <= 1 ? 'near' : (d === 2 ? 'gap' : 'lane') };
      if (si === ti) {
        R.kind2 = 'side';
        R.pts = Math.abs(A.y - B.y) < 1 ? [[A.x, A.y], [B.x, B.y]]
          : [[A.x, A.y], [A.x + stub, A.y], [A.x + stub, B.y], [B.x, B.y]];
      } else if (d === 1) {
        R.kind2 = 'adj';
        const gy = si < ti ? gapMid(si, ti) : gapMid(ti, si);
        R.pts = [[A.x, A.y], [x1, A.y], [x1, gy], [x2, gy], [x2, B.y], [B.x, B.y]];
      } else {
        R.kind2 = 'far';
        const gyS = si < ti ? gapMid(si, si + 1) : gapMid(si - 1, si);
        const gyT = si < ti ? gapMid(ti - 1, ti) : gapMid(ti, ti + 1);
        const rA = Math.min(si, ti) + 1, rB = Math.max(si, ti) - 1;
        const obs = [];
        for (let r = rA; r <= rB; r++) {
          for (let c = 0; c < cols; c++) {
            const ii = r * cols + c;
            if (ii >= n) continue;
            const rr = geo.rect(ii);
            obs.push({ x: rr.x, y: rr.y, w: tw, h: th });
          }
        }
        const segs = grFreeChannels(obs, loX, hiX, G_CLR);
        const optLo = Math.min(x1, x2), optHi = Math.max(x1, x2);
        const midX = (loX + hiX) / 2;
        let best = null;
        for (let s = 0; s < segs.length; s++) {
          const lo = segs[s][0], hi = segs[s][1];
          const cand = [grClamp(x1, lo, hi), grClamp(x2, lo, hi), lo, hi];
          const ia = Math.max(lo, optLo), ib = Math.min(hi, optHi);
          if (ia <= ib) cand.push(ia, ib, (ia + ib) / 2);
          const segMid = Math.abs((lo + hi) / 2 - midX);
          for (let c = 0; c < cand.length; c++) {
            const x = cand[c];
            const len = Math.abs(x1 - x) + Math.abs(x - x2);
            const bends = (Math.abs(x - x1) < 0.01 || Math.abs(x - x2) < 0.01) ? 0 : 1;
            const mid = Math.abs(x - (lo + hi) / 2);
            const sc = { lo: lo, hi: hi, x: x, len: len, bends: bends, segMid: segMid, mid: mid };
            const tie = best && Math.abs(sc.len - best.len) <= 0.5;
            const better = !best ||
              (sc.len < best.len - 0.5) ||
              (tie && sc.bends < best.bends) ||
              (tie && sc.bends === best.bends && sc.segMid < best.segMid - 0.5) ||
              (tie && sc.bends === best.bends && Math.abs(sc.segMid - best.segMid) <= 0.5 && sc.mid < best.mid - 0.01);
            if (better) best = sc;
          }
        }
        if (!best) best = { lo: x1, hi: x1, x: x1 };
        R.ch = { lo: best.lo, hi: best.hi, x: best.x, key: Math.round(best.lo * 10) + '|' + Math.round(best.hi * 10) };
        R.gyS = gyS; R.gyT = gyT;
      }
      out.push(R);
    }
    /* 同通道分轨：围绕理想位置居中，轨距不超过通道宽（网格缝较窄时自动压小） */
    const groups = new Map();
    for (let i = 0; i < out.length; i++) {
      const R = out[i];
      if (R.kind2 !== 'far') continue;
      const g = groups.get(R.ch.key);
      if (g) g.push(R); else groups.set(R.ch.key, [R]);
    }
    groups.forEach(function (arr) {
      const lo = arr[0].ch.lo, hi = arr[0].ch.hi, cnt = arr.length;
      const a = lo + 0.8, b = hi - 0.8;
      if (cnt <= 1 || b <= a) { arr.forEach(function (R) { R.ch.tx = grClamp(R.ch.x, lo, hi); }); return; }
      const step = Math.min(11, (b - a) / (cnt - 1));
      const span = step * (cnt - 1);
      arr.sort(function (p, q) { return p.ch.x - q.ch.x; });
      let mean = 0;
      for (let i = 0; i < cnt; i++) mean += arr[i].ch.x;
      mean /= cnt;
      const start = grClamp(mean - span / 2, a, b - span);
      for (let i = 0; i < cnt; i++) arr[i].ch.tx = start + i * step;
    });
    for (let i = 0; i < out.length; i++) {
      const R = out[i];
      if (R.kind2 === 'far') {
        const xc = R.ch.tx;
        R.pts = [[R.A.x, R.A.y], [R.x1, R.A.y], [R.x1, R.gyS], [xc, R.gyS],
                 [xc, R.gyT], [R.x2, R.gyT], [R.x2, R.B.y], [R.B.x, R.B.y]];
      }
    }
    return out;
  }

  const STYLE = {
    ctx: '#2dd4bf', split: '#a78bfa',
    dashCtx: [8, 9], dashSplit: [4, 7],
    width: 2.6, hotWidth: 3.4, under: 5.6, hotUnder: 7.4,
    dot: 3.2, hotDot: 4.4, arrow: 8, arrowHalf: 4.2, corner: 10
  };
  WW.Links = { buildIndex: buildIndex, componentOf: componentOf, routeGrid: routeGrid, STYLE: STYLE };
  (WW.Core.modules = WW.Core.modules || []).push('links');
})(window);