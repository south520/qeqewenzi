/* 文字切切 · 全览 Canvas 渲染器（v4.6）
 * 只负责「全览视图」的可见区绘制与指针交互：
 *   · 视口大小的 Canvas 覆盖层，DPR 自适应，只画可见格
 *   · 平移（中键 / 空格+左键拖动）、Ctrl+滚轮缩放、框选、点击/连带选中、双击放大、右键转发旧菜单
 *   · 悬停/选中/连线高亮
 * 旧 DOM 全览完整保留：由页面开关决定是否挂载本渲染器。
 */
(function (g) {
  'use strict';
  const WW = g.WW = g.WW || {};

  function create(deps) {
    if (!deps || !deps.wrap) throw new Error('WW.createOvCanvas: missing wrap');
    const wrap = deps.wrap;
    const cv = document.createElement('canvas');
    cv.id = 'ovCanvas';
    cv.className = 'ovcanvas-el';
    cv.setAttribute('aria-label', '块全览（Canvas 渲染）');
    cv.style.cssText = 'position:absolute;left:0;top:0;z-index:60;display:none;touch-action:none;' +
      'user-select:none;-webkit-user-select:none;outline:none;';
    wrap.appendChild(cv);
    const ctx = cv.getContext('2d', { alpha: true });
    const FONT_UI = '"Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif';

    /* v6.32：全览主题调色板。默认「青岚夜」保持原深色硬编码（PAL_DARK，兼容既有断言）；
       其余五套主题统一从 CSS 变量 --ov-* 读取各自调色板（--ov-mode: dark / light）：
       云纸白 / 松雾绿走浅色纸面，曜石紫 / 深海蓝 / 暖茶棕走各自主题色的深色层次，
       彻底解决暗色预设全览仍套用青绿 PAL_DARK 的串色问题。 */
    const PAL_DARK = {
      key: 'dark', light: false,
      card1: '#0f1c27', card2: '#0f1c27', cardLip: '',
      pressed1: '#183c48', pressed2: '#183c48',
      sel1: '#14333c', sel2: '#14333c',
      disputed1: '#2b2118', disputed2: '#2b2118',
      frozen1: '#0f1c27', frozen2: '#0f1c27',
      border: '#253746', focusBorder: '#2a7d80', hoverBorder: '#5eead4', selBorder: '#2dd4bf',
      disputedBorder: '#f59e0b', frozenBorder: '#4b5b6b',
      name: '#cfe3f1', no: '#647b90', body: '#c5d4e2', bodyFrozen: '#7b8b9b',
      badgeGroup: '#5eead4', badgeFrozen: '#94a3b8', badgeDisputed: '#fbbf24',
      selGlow: 'rgba(45,212,191,.55)', selGlowFocus: 'rgba(45,212,191,.9)',
      hoverRing: 'rgba(94,234,212,.35)', selStroke: 'rgba(45,212,191,.9)', pulse: '#5eead4',
      marqFill: 'rgba(45,212,191,.12)', marqStroke: '#2dd4bf',
      edgeCtx: '#2dd4bf', edgeSplit: '#a78bfa',
      edgeUnder: 'rgba(255,255,255,.46)', edgeUnderHot: 'rgba(255,255,255,.8)',
      edgeGlowCtx: 'rgba(45,212,191,.6)', edgeGlowCtxHot: 'rgba(45,212,191,.95)',
      edgeGlowSplit: 'rgba(167,139,250,.55)', edgeGlowSplitHot: 'rgba(167,139,250,.95)',
      edgeBlur: 5, edgeBlurHot: 9,
      zoomBg: 'rgba(8,17,25,.82)', zoomBd: 'rgba(45,212,191,.4)', zoomInk: '#99f6e4',
      headTint: 0.10, headLine: 'rgba(255,255,255,.08)'
    };
    let palCur = PAL_DARK, palKeyCur = '';
    function parseCol(s) {
      s = String(s == null ? '' : s).trim();
      let m = /^#([0-9a-f]{6})$/i.exec(s);
      if (m) { const v = parseInt(m[1], 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; }
      m = /^#([0-9a-f]{3})$/i.exec(s);
      if (m) return [parseInt(m[1][0] + m[1][0], 16), parseInt(m[1][1] + m[1][1], 16), parseInt(m[1][2] + m[1][2], 16)];
      m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(s);
      if (m) return [Math.round(+m[1]), Math.round(+m[2]), Math.round(+m[3])];
      return null;
    }
    function mixCol(a, b, w) {
      const A = parseCol(a), B = parseCol(b);
      if (!A || !B) return a;
      return 'rgb(' + Math.round(A[0] * (1 - w) + B[0] * w) + ',' +
        Math.round(A[1] * (1 - w) + B[1] * w) + ',' + Math.round(A[2] * (1 - w) + B[2] * w) + ')';
    }
    function rgbaOf(col, a) {
      const A = parseCol(col);
      return A ? 'rgba(' + A[0] + ',' + A[1] + ',' + A[2] + ',' + a + ')' : col;
    }
    function getPal() {
      let key = 'dark';
      try {
        const de = document.documentElement, th = de.getAttribute('data-ui-theme') || '';
        /* teal（默认）继续走旧 PAL_DARK；其余主题按 id 缓存并读取各自 --ov-* 变量 */
        if (th && th !== 'teal') key = th;
      } catch (e) {}
      if (key === palKeyCur && palCur) return palCur;
      palKeyCur = key;
      if (key === 'dark') { palCur = PAL_DARK; return palCur; }
      let cs = null;
      try { cs = getComputedStyle(document.documentElement); } catch (e) {}
      const g = function (n) { try { return cs ? cs.getPropertyValue(n).trim() : ''; } catch (e) { return ''; } };
      const mode = g('--ov-mode');
      if (!cs || (mode !== 'light' && mode !== 'dark')) { palCur = PAL_DARK; return palCur; }
      const P = Object.assign({}, PAL_DARK, { key: key, light: mode === 'light', nameMix: mode === 'light' ? 0.62 : 0 });
      const map = {
        card1: '--ov-card-1', card2: '--ov-card-2', cardLip: '--ov-card-lip',
        pressed1: '--ov-press-1', pressed2: '--ov-press-2', sel1: '--ov-sel-1', sel2: '--ov-sel-2',
        disputed1: '--ov-disputed-1', disputed2: '--ov-disputed-2',
        frozen1: '--ov-frozen-1', frozen2: '--ov-frozen-2',
        border: '--ov-border', focusBorder: '--ov-border-focus', hoverBorder: '--ov-border-hover', selBorder: '--ov-sel-border',
        disputedBorder: '--ov-disputed-border', frozenBorder: '--ov-frozen-border',
        name: '--ov-name', no: '--ov-no', body: '--ov-body', bodyFrozen: '--ov-body-frozen',
        badgeGroup: '--ov-badge-group', badgeFrozen: '--ov-badge-frozen', badgeDisputed: '--ov-badge-disputed',
        selGlow: '--ov-sel-glow', selGlowFocus: '--ov-sel-glow-focus', hoverRing: '--ov-hover-ring', selStroke: '--ov-sel-stroke', pulse: '--ov-pulse',
        marqFill: '--ov-marq-fill', marqStroke: '--ov-marq-stroke',
        edgeCtx: '--ov-edge-ctx', edgeSplit: '--ov-edge-split', edgeUnder: '--ov-edge-under', edgeUnderHot: '--ov-edge-under-hot',
        edgeGlowCtx: '--ov-edge-glow-ctx', edgeGlowCtxHot: '--ov-edge-glow-ctx-hot',
        edgeGlowSplit: '--ov-edge-glow-split', edgeGlowSplitHot: '--ov-edge-glow-split-hot',
        zoomBg: '--ov-zoom-bg', zoomBd: '--ov-zoom-bd', zoomInk: '--ov-zoom-ink', headLine: '--ov-head-line'
      };
      Object.keys(map).forEach(function (k) { const v = g(map[k]); if (v) P[k] = v; });
      const ht = parseFloat(g('--ov-head-tint')); if (!isNaN(ht)) P.headTint = ht;
      const nm = parseFloat(g('--ov-name-mix')); if (!isNaN(nm)) P.nameMix = nm;
      const eb = parseFloat(g('--ov-edge-blur')); if (!isNaN(eb)) P.edgeBlur = eb;
      const ebh = parseFloat(g('--ov-edge-blur-hot')); if (!isNaN(ebh)) P.edgeBlurHot = ebh;
      palCur = P; return palCur;
    }

    let active = false, geo = null, n = 0, dpr = 1, vw = 0, vh = 0;
    let raf = 0, hoverId = '', hoverIdx = -1, spaceDown = false, suppressClickUntil = 0;
    let drag = null, pointerId = null, marqRect = null, dbgLastMarq = null, lastDownAt = 0;
    /* v4.9 游戏感反馈：按下态 / 选中脉冲 / 连线流动，全部只动画受影响卡，结束即停帧 */
    let pressId = '', pressIdx = -1, pressT0 = 0;
    let pulseT0 = 0, pulseIds = [], lastSelSig = '';
    let cancelDrags = 0, lostCaptures = 0;
    let animFrames = 0, animLastMs = 0, animMaxMs = 0;
    const PULSE_MS = 280, PULSE_MAX_IDS = 60;
    const textCache = new Map();
    const stats = { frames: 0, lastMs: 0, avgMs: 0, maxMs: 0, lastDrawAt: 0, totalCards: 0, zoom: 1, linkEdges: 0, focused: 0, clickMs: 0, clickMax: 0, cancelDrags: 0, lostCaptures: 0 };
    const recent = [];

    const E = Math.exp;

    function st() { return deps.getState(); }
    function blocks() { const s = st(); return (s && s.blocks) || []; }

    function roundRect(c, x, y, w, h, r) {
      const rr = Math.max(0, Math.min(r, w / 2, h / 2));
      c.beginPath();
      c.moveTo(x + rr, y);
      c.lineTo(x + w - rr, y);
      c.quadraticCurveTo(x + w, y, x + w, y + rr);
      c.lineTo(x + w, y + h - rr);
      c.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
      c.lineTo(x + rr, y + h);
      c.quadraticCurveTo(x, y + h, x, y + h - rr);
      c.lineTo(x, y + rr);
      c.quadraticCurveTo(x, y, x + rr, y);
      c.closePath();
    }

    function resize() {
      const w = Math.max(1, Math.round(wrap.clientWidth || 1));
      const h = Math.max(1, Math.round(wrap.clientHeight || 1));
      dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1));
      if (w === vw && h === vh && cv.width === Math.round(w * dpr) && cv.height === Math.round(h * dpr)) return;
      vw = w; vh = h;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.width = w + 'px';
      cv.style.height = h + 'px';
    }

    function stick() {
      if (!active) return;
      cv.style.transform = 'translate(' + (wrap.scrollLeft || 0) + 'px,' + (wrap.scrollTop || 0) + 'px)';
    }

    function worldOf(e) {
      const r = wrap.getBoundingClientRect();
      return { x: e.clientX - r.left + (wrap.scrollLeft || 0), y: e.clientY - r.top + (wrap.scrollTop || 0) };
    }

    /* v4.9：高采样指针只取合并事件里的最后一个点，避免一帧里重复做拖拽/悬停计算 */
    function movePoint(e) {
      try {
        if (e && e.getCoalescedEvents) {
          const list = e.getCoalescedEvents();
          if (list && list.length) return list[list.length - 1];
        }
      } catch (err) {}
      return e;
    }

    function hitTest(wx, wy) {
      if (!geo || !n) return -1;
      if (wx < geo.ox || wy < geo.oy) return -1;
      const stepX = geo.tw + geo.gap, stepY = geo.th + geo.gap;
      const c = Math.floor((wx - geo.ox) / stepX), r = Math.floor((wy - geo.oy) / stepY);
      if (c < 0 || r < 0 || c >= geo.cols) return -1;
      const idx = r * geo.cols + c;
      if (idx < 0 || idx >= n) return -1;
      const x = geo.ox + c * stepX, y = geo.oy + r * stepY;
      if (wx > x + geo.tw || wy > y + geo.th) return -1;
      return idx;
    }

    function linkInfo() {
      const s = st();
      if (deps.links) { try { return deps.links(); } catch (e) {} }
      const out = new Map(), edges = [], byId = new Map();
      const bs = blocks();
      bs.forEach(function (b) { byId.set(b.id, b); });
      bs.forEach(function (b) {
        const up = b && (b.linkFrom || b.splitFromId);
        if (!up || !byId.has(up)) return;
        edges.push({ from: up, to: b.id, kind: b.splitFromId ? 'split' : 'link' });
        if (!out.has(up)) out.set(up, []);
        out.get(up).push(b.id);
      });
      return { byId: byId, out: out, edges: edges };
    }

    function activeLinkSets() {
      const s = st();
      const sel = new Set(s.sel || []);
      const focus = new Set();
      let hi = -1;
      if (hoverIdx >= 0 && hoverIdx < blocks().length) hi = blocks()[hoverIdx].id;
      if (hi) {
        if (deps.componentOf) { try { deps.componentOf(hi).forEach(function (b) { focus.add(b.id); }); } catch (e) {} }
        if (!focus.size) focus.add(hi);
        focus.forEach(function (id) { sel.add(id); });
      }
      return { sel: sel, focus: focus, hoverId: hi };
    }

    function bodyText(b) {
      if (deps.textOf) { try { return deps.textOf(b); } catch (e) {} }
      if (b && b.kind === 'container' && b.children) {
        return b.children.map(function (c) { return String(c && c.text || ''); }).join(' ');
      }
      return String((b && b.text) || '');
    }

    function linesFor(b, maxW, maxLines) {
      const txt = String(bodyText(b) || '').replace(/\s+/g, ' ').trim();
      const fs = geo.fs || 10;
      /* v4.9 P1：缓存键补齐字号/缩放/字体，避免换字号或缩放档后命中旧折行 */
      const key = (b.id || '') + '|' + Math.round(maxW) + '|' + maxLines + '|f' + Math.round(fs * 10) +
        '|z' + Math.round((geo.ovZoom || 1) * 100) + '|' + FONT_UI + '|' + txt.length + '|' + txt.slice(0, 28);
      const hit = textCache.get(key);
      if (hit) return hit;
      const lines = [];
      if (!txt) { textCache.set(key, lines); return lines; }
      ctx.font = Math.round(fs) + 'px ' + FONT_UI;
      let line = '', trunc = false;
      for (let i = 0; i < txt.length; i++) {
        const ch = txt.charAt(i);
        const test = line + ch;
        if (ctx.measureText(test).width > maxW && line) {
          lines.push(line);
          line = ch;
          if (lines.length >= maxLines) { trunc = true; break; }
        } else {
          line = test;
        }
      }
      if (line && lines.length < maxLines) lines.push(line);
      else if (line) trunc = true;
      if (trunc && lines.length) {
        let last = lines[lines.length - 1];
        while (last.length > 1 && ctx.measureText(last + '…').width > maxW) last = last.slice(0, -1);
        lines[lines.length - 1] = last + '…';
      }
      if (textCache.size > 5000) textCache.clear();
      textCache.set(key, lines);
      return lines;
    }

    /* v4.9：轴对齐折线 + 圆角（与 DOM SVG orthoD 同一套圆角规则） */
    function tracePoly(c, pts, rad) {
      if (!pts || !pts.length) return;
      const p = [];
      for (let i = 0; i < pts.length; i++) {
        let qx = pts[i][0], qy = pts[i][1];
        const z = p[p.length - 1];
        if (z) {
          if (Math.abs(z[0] - qx) < 1.6) qx = z[0];
          if (Math.abs(z[1] - qy) < 1.6) qy = z[1];
          if (Math.abs(z[0] - qx) < 0.6 && Math.abs(z[1] - qy) < 0.6) continue;
        }
        p.push([qx, qy]);
      }
      if (!p.length) return;
      const s = [p[0]];
      for (let i = 1; i < p.length - 1; i++) {
        const a = s[s.length - 1], b = p[i], cc = p[i + 1];
        const sameX = Math.abs(a[0] - b[0]) < 0.6 && Math.abs(b[0] - cc[0]) < 0.6;
        const sameY = Math.abs(a[1] - b[1]) < 0.6 && Math.abs(b[1] - cc[1]) < 0.6;
        if (sameX || sameY) continue;
        s.push(b);
      }
      if (p.length > 1) s.push(p[p.length - 1]);
      c.moveTo(s[0][0], s[0][1]);
      for (let i = 1; i < s.length - 1; i++) {
        const a = s[i - 1], b = s[i], cc = s[i + 1];
        const v1x = b[0] - a[0], v1y = b[1] - a[1], v2x = cc[0] - b[0], v2y = cc[1] - b[1];
        const l1 = Math.abs(v1x) + Math.abs(v1y), l2 = Math.abs(v2x) + Math.abs(v2y);
        if (l1 < 0.6 || l2 < 0.6) continue;
        const rr = Math.min(rad, l1 / 2, l2 / 2);
        const ax = b[0] - (v1x ? Math.sign(v1x) * rr : 0);
        const ay = b[1] - (v1y ? Math.sign(v1y) * rr : 0);
        const bx = b[0] + (v2x ? Math.sign(v2x) * rr : 0);
        const by = b[1] + (v2y ? Math.sign(v2y) * rr : 0);
        c.lineTo(ax, ay);
        c.quadraticCurveTo(b[0], b[1], bx, by);
      }
      const e = s[s.length - 1];
      c.lineTo(e[0], e[1]);
    }

    function drawEdge(c, R, hot, alpha, dashOffset) {
      if (!geo || !R || !R.pts) return;
      const S = (WW.Links && WW.Links.STYLE) || {
        ctx: '#2dd4bf', split: '#a78bfa', dashCtx: [8, 9], dashSplit: [4, 7],
        width: 2.6, hotWidth: 3.4, under: 5.6, hotUnder: 7.4, dot: 3.2, hotDot: 4.4,
        arrow: 8, arrowHalf: 4.2, corner: 10
      };
      const split = R.kind === 'split';
      const pal = getPal();
      const col = split ? pal.edgeSplit : pal.edgeCtx;
      c.save();
      c.globalAlpha = alpha;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      /* 垫底线：深色底上白线提亮，浅色纸上白线做隔断 */
      c.beginPath();
      tracePoly(c, R.pts, S.corner);
      c.setLineDash([]);
      c.lineWidth = hot ? S.hotUnder : S.under;
      c.strokeStyle = hot ? pal.edgeUnderHot : pal.edgeUnder;
      c.stroke();
      /* 主线：颜色/虚线/发光全部对齐 DOM .wire */
      c.save();
      c.shadowColor = split
        ? (hot ? pal.edgeGlowSplitHot : pal.edgeGlowSplit)
        : (hot ? pal.edgeGlowCtxHot : pal.edgeGlowCtx);
      c.shadowBlur = hot ? pal.edgeBlurHot : pal.edgeBlur;
      c.beginPath();
      tracePoly(c, R.pts, S.corner);
      c.setLineDash(split ? S.dashSplit : S.dashCtx);
      c.lineDashOffset = dashOffset || 0;
      c.strokeStyle = col;
      c.lineWidth = hot ? S.hotWidth : S.width;
      c.stroke();
      c.restore();
      /* 箭头（指向目标块左缘端口） */
      const B = R.B;
      c.fillStyle = col;
      c.beginPath();
      c.moveTo(B.x, B.y);
      c.lineTo(B.x - S.arrow, B.y - S.arrowHalf);
      c.lineTo(B.x - S.arrow, B.y + S.arrowHalf);
      c.closePath();
      c.fill();
      /* 源端口圆点 */
      c.beginPath();
      c.arc(R.A.x, R.A.y, hot ? S.hotDot : S.dot, 0, Math.PI * 2);
      c.fill();
      c.restore();
    }

    function routeAllLinks(li, idxOf) {
      if (!li || !li.edges || !li.edges.length) return [];
      const req = [];
      for (let i = 0; i < li.edges.length; i++) {
        const ed = li.edges[i];
        const ai = idxOf(ed.from), bi = idxOf(ed.to);
        if (ai < 0 || bi < 0) continue;
        req.push({ ai: ai, bi: bi, from: ed.from, to: ed.to, kind: ed.kind });
      }
      if (!req.length) return [];
      let routes = null;
      try { if (WW.Links && WW.Links.routeGrid) routes = WW.Links.routeGrid(geo, req, blocks().length); } catch (e) { routes = null; }
      if (routes) return routes;
      /* 兜底：旧版直线（模块缺失时仍不白屏） */
      return req.map(function (ed) {
        const pa = geo.rect(ed.ai), pb = geo.rect(ed.bi);
        const A = { x: pa.x + geo.tw - 2, y: pa.y + geo.th / 2 };
        const B = { x: pb.x + 2, y: pb.y + geo.th / 2 };
        return { from: ed.from, to: ed.to, kind: ed.kind, A: A, B: B,
          pts: [[A.x, A.y], [B.x, A.y], [B.x, B.y]] };
      });
    }

    function drawNow() {
      raf = 0;
      if (!active || !geo) return;
      const t0 = (window.performance && performance.now) ? performance.now() : Date.now();
      resize();
      stick();
      /* v4.6 修复：Canvas 用 translate 吸在视口上，绘制坐标是世界坐标；
         必须反向平移滚动量，否则滚轮/滚动条一滚就把卡片画到 Canvas 视口之外，整屏空白。 */
      const sx = wrap.scrollLeft || 0, sy = wrap.scrollTop || 0;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, cv.width, cv.height);
      ctx.setTransform(dpr, 0, 0, dpr, -sx * dpr, -sy * dpr);
      const bs = blocks();
      n = bs.length;
      if (!n) { stats.lastMs = 0; return; }

      const stepX = geo.tw + geo.gap, stepY = geo.th + geo.gap;
      const c0 = Math.max(0, Math.floor((sx - geo.ox) / stepX) - 1);
      const c1 = Math.min(geo.cols - 1, Math.ceil((sx + vw - geo.ox) / stepX) + 1);
      const r0 = Math.max(0, Math.floor((sy - geo.oy) / stepY) - 1);
      const r1 = Math.min(geo.rows - 1, Math.ceil((sy + vh - geo.oy) / stepY) + 1);
      stats.totalCards = 0;
      if (c1 < c0 || r1 < r0) { stats.lastMs = round2(nowMs() - t0); return; }

      const s = st();
      const pal = getPal();
      const aset = activeLinkSets();
      const tNow = nowMs();
      let reduceMotion = false;
      try { reduceMotion = document.body.classList.contains('reduce-motion'); } catch (e) {}
      /* v4.8：输出预览点段进入聚焦时，Canvas 里同样把非选中块压暗，只突出选中块 */
      let pvFocus = false;
      try { pvFocus = document.body.classList.contains('pv-focus'); } catch (e) {}
      const partialSet = new Set((s && s.partial) || []);
      const li = linkInfo();
      const idxMap = new Map();
      for (let bi0 = 0; bi0 < bs.length; bi0++) idxMap.set(bs[bi0].id, bi0);
      const idxOf = function (id) { const v = idxMap.get(id); return v == null ? -1 : v; };

      /* v4.9：选区一变就播一次短脉冲（选中/切刀/合并/预览聚焦共用） */
      const selSig = (s.sel || []).join(',');
      if (selSig !== lastSelSig) {
        lastSelSig = selSig;
        if (selSig && !reduceMotion) { pulseT0 = tNow; pulseIds = (s.sel || []).slice(0, PULSE_MAX_IDS); }
        else { pulseT0 = 0; pulseIds = []; }
      }
      const pulseEl = pulseT0 ? (tNow - pulseT0) : -1;
      const pulseActive = pulseEl >= 0 && pulseEl < PULSE_MS && !reduceMotion;
      const pulseSet = pulseActive ? new Set(pulseIds) : null;

      /* v4.9：连线走线与样式对齐 DOM 三视图 —— 全部连线都画，有选中/悬停时其余线压到 0.14 */
      stats.linkEdges = 0; stats.focused = aset.focus.size;
      if (s.showLinks !== false && li && li.edges && li.edges.length) {
        const routes = routeAllLinks(li, idxOf);
        const hotSet = new Set(s.sel || []);
        if (aset.hoverId) hotSet.add(aset.hoverId);
        const hotMode = hotSet.size > 0;
        const dashOffset = pulseActive ? -((pulseEl / 1000) * 28) : 0;
        ctx.save();
        ctx.beginPath(); ctx.rect(sx, sy, vw, vh); ctx.clip();
        for (let k = 0; k < routes.length; k++) {
          const R = routes[k];
          /* 粗略视口裁剪：整条折线完全在视口外就不画 */
          let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
          for (let q = 0; q < R.pts.length; q++) {
            const pt = R.pts[q];
            if (pt[0] < minX) minX = pt[0]; if (pt[0] > maxX) maxX = pt[0];
            if (pt[1] < minY) minY = pt[1]; if (pt[1] > maxY) maxY = pt[1];
          }
          if (maxX < sx - 80 || minX > sx + vw + 80 || maxY < sy - 80 || minY > sy + vh + 80) continue;
          const on = hotSet.has(R.from) || hotSet.has(R.to);
          const alpha = hotMode ? (on ? 1 : 0.14) : 1;
          drawEdge(ctx, R, hotMode && on, alpha, dashOffset);
          stats.linkEdges++;
        }
        ctx.restore();
      }

      const hh = geo.th >= 70 ? Math.round(20 * (geo.ovs || 1)) : Math.max(14, Math.round(geo.th * 0.26));
      const fsName = Math.max(9, Math.round((geo.ovs || 1) * 10.5));
      const fsBody = Math.max(8, Math.round(geo.fs || 10));
      const lineH = Math.max(10, Math.round(fsBody * 1.45));
      const padX = 7;
      const maxW = Math.max(10, geo.tw - padX * 2);
      const isEn = deps.isEn ? !!deps.isEn() : false;

      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const i = r * geo.cols + c;
          if (i < 0 || i >= n) continue;
          const b = bs[i];
          if (!b) continue;
          const x = geo.ox + c * stepX, y = geo.oy + r * stepY;
          const w = geo.tw, h = geo.th;
          const sel = aset.sel.has(b.id);
          const focus = aset.focus.has(b.id);
          const hov = aset.hoverId === b.id;
          const dimmed = pvFocus && !sel && !partialSet.has(b.id);
          const sp = deps.speakerOf ? deps.speakerOf(b.sp) : { name: '未命名', color: '#94a3b8' };
          const col = sp.color || '#94a3b8';
          /* v4.9：按下时轻微内收（0.985）+ 提亮，松手由选区脉冲接住，形成“按压-回弹”手感 */
          const pressed = pressId === b.id && drag && (drag.mode === 'down' || drag.mode === 'hold');
          const pressScale = pressed ? (reduceMotion ? 1 : 0.985) : 1;

          /* 卡片底：浅色主题走纸面渐变 + 发言人头带浅色洗染，深色保持原样 */
          ctx.save();
          ctx.globalAlpha = (dimmed ? 0.24 : 1) * (b.frozen ? 0.62 : 1);
          if (pressScale !== 1) {
            const pcx = x + w / 2, pcy = y + h / 2;
            ctx.translate(pcx, pcy); ctx.scale(pressScale, pressScale); ctx.translate(-pcx, -pcy);
          }
          const cardR = Math.min(8, Math.max(3, w * 0.045));
          if (pal.cardLip) {
            roundRect(ctx, x + 0.5, y + 1.5, w - 1, h - 1, cardR);
            ctx.fillStyle = pal.cardLip;
            ctx.fill();
          }
          roundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, cardR);
          const f1 = pressed ? pal.pressed1 : (sel ? pal.sel1 : (b.disputed ? pal.disputed1 : (b.frozen ? pal.frozen1 : pal.card1)));
          const f2 = pressed ? pal.pressed2 : (sel ? pal.sel2 : (b.disputed ? pal.disputed2 : (b.frozen ? pal.frozen2 : pal.card2)));
          if (f1 === f2) {
            ctx.fillStyle = f1;
          } else {
            const grd = ctx.createLinearGradient(0, y, 0, y + h);
            grd.addColorStop(0, f1); grd.addColorStop(1, f2);
            ctx.fillStyle = grd;
          }
          ctx.fill();
          if (pal.headTint > 0) {
            ctx.save();
            roundRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, cardR);
            ctx.clip();
            ctx.fillStyle = rgbaOf(col, pal.headTint);
            ctx.fillRect(x + 1, y + 1, w - 2, hh);
            ctx.restore();
          }
          /* 边框 */
          ctx.lineWidth = sel || hov ? 2 : 1;
          if (sel) ctx.strokeStyle = pal.selBorder;
          else if (b.disputed) ctx.strokeStyle = pal.disputedBorder;
          else if (hov) ctx.strokeStyle = pal.hoverBorder;
          else if (b.frozen) ctx.strokeStyle = pal.frozenBorder;
          else ctx.strokeStyle = focus ? pal.focusBorder : pal.border;
          ctx.stroke();

          /* 发言人头带：左侧色条 + 名字 + 编号 */
          ctx.fillStyle = col;
          roundRect(ctx, x + 1, y + 1, 3.5, Math.max(10, h - 2), 2);
          ctx.fill();
          if (pal.headLine && pal.headLine !== 'transparent') {
            ctx.save();
            ctx.strokeStyle = pal.headLine; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(x + padX + 2, y + hh + 0.5); ctx.lineTo(x + w - padX, y + hh + 0.5); ctx.stroke();
            ctx.restore();
          }
          const nameCol = pal.nameMix > 0 ? mixCol(col, pal.name, pal.nameMix) : pal.name;
          ctx.save();
          ctx.beginPath(); ctx.rect(x + padX + 2, y + 2, w - padX * 2 - 20, hh - 2); ctx.clip();
          ctx.font = '600 ' + fsName + 'px ' + FONT_UI;
          ctx.textBaseline = 'middle';
          ctx.fillStyle = nameCol;
          ctx.fillText(String(sp.name || '未命名'), x + padX + 3, y + hh / 2 + 0.5);
          ctx.restore();
          if (s.showNo !== false) {
            ctx.font = Math.max(8, fsName - 1.5) + 'px ' + FONT_UI;
            ctx.textAlign = 'right';
            ctx.textBaseline = 'middle';
            ctx.fillStyle = pal.no;
            ctx.fillText('#' + (b.no != null ? b.no : i + 1), x + w - padX, y + hh / 2 + 0.5);
            ctx.textAlign = 'left';
          }
          /* 状态角标：组 / 冻 / 争议 */
          let badge = '';
          if (b.kind === 'container') badge = isEn ? 'GRP' : '组';
          if (b.frozen) badge = isEn ? 'ICE' : '冻';
          if (b.disputed) badge = isEn ? '!' : '议';
          if (badge) {
            ctx.font = '600 ' + Math.max(7.5, fsName - 2) + 'px ' + FONT_UI;
            ctx.fillStyle = b.disputed ? pal.badgeDisputed : (b.frozen ? pal.badgeFrozen : pal.badgeGroup);
            ctx.textAlign = 'right';
            ctx.fillText(badge, x + w - padX - 26, y + hh / 2 + 0.5);
            ctx.textAlign = 'left';
          }

          /* 正文：只画装得下的行 */
          const bodyTop = y + hh + Math.max(3, Math.round((h - hh) * 0.08));
          const room = h - hh - 5;
          if (room >= lineH && w >= 54) {
            const maxLines = Math.max(0, Math.min(16, Math.floor(room / lineH)));
            if (maxLines > 0) {
              ctx.save();
              ctx.beginPath(); ctx.rect(x + padX, bodyTop - 1, maxW, room + 2); ctx.clip();
              ctx.font = fsBody + 'px ' + FONT_UI;
              ctx.textBaseline = 'top';
              ctx.fillStyle = b.frozen ? pal.bodyFrozen : pal.body;
              const lines = linesFor(b, maxW, maxLines);
              for (let L = 0; L < lines.length; L++) {
                ctx.fillText(lines[L], x + padX, bodyTop + L * lineH);
              }
              ctx.restore();
            }
          }
          if (hov || sel) {
            /* 高亮外发光，选中/悬停反馈一眼可见；预览聚焦时选中块再加一圈明显光晕 */
            ctx.save();
            if (sel) {
              ctx.shadowColor = pvFocus ? pal.selGlowFocus : pal.selGlow;
              ctx.shadowBlur = pvFocus ? 16 : 8;
            }
            roundRect(ctx, x + 1, y + 1, w - 2, h - 2, cardR);
            ctx.lineWidth = sel ? (pvFocus ? 2.5 : 1.8) : 1.5;
            ctx.strokeStyle = sel ? pal.selStroke : pal.hoverRing;
            ctx.stroke();
            ctx.restore();
          }
          /* 选中/操作脉冲圈：向外扩一圈再淡出，只画脉冲命中的卡 */
          if (pulseSet && pulseSet.has(b.id)) {
            const k = Math.max(0, Math.min(1, pulseEl / PULSE_MS));
            const grow = 1.5 + k * 7;
            ctx.save();
            ctx.globalAlpha = (1 - k) * 0.62 * (dimmed ? 0.35 : 1);
            ctx.strokeStyle = pal.pulse;
            ctx.lineWidth = 1.8;
            roundRect(ctx, x - grow, y - grow, w + grow * 2, h + grow * 2, Math.min(9, Math.max(3, w * 0.05)));
            ctx.stroke();
            ctx.restore();
          }
          ctx.restore();
          stats.totalCards++;
        }
      }

      /* 框选矩形（marqRect 已是世界坐标，随画布反向平移一起落到视口内） */
      if (marqRect && drag && drag.mode === 'marq') {
        const rx = marqRect.x, ry = marqRect.y, rw = marqRect.w, rh = marqRect.h;
        ctx.save();
        ctx.fillStyle = pal.marqFill;
        ctx.strokeStyle = pal.marqStroke;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 3]);
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeRect(rx + 0.5, ry + 0.5, rw, rh);
        ctx.restore();
      }

      /* 缩放读数 pill：回到屏幕坐标绘制，不随内容滚动 */
      const z = Number(s.ovZoom || 1);
      if (Math.abs(z - 1) > 0.001) {
        const label = (deps.isEn && deps.isEn() ? 'Zoom ' : '缩放 ') + Math.round(z * 100) + '%';
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.save();
        ctx.font = '11px ' + FONT_UI;
        const tw = ctx.measureText(label).width + 16;
        const bx = vw - tw - 12, by = vh - 28;
        roundRect(ctx, bx, by, tw, 20, 9);
        ctx.fillStyle = pal.zoomBg; ctx.fill();
        ctx.strokeStyle = pal.zoomBd; ctx.lineWidth = 1; ctx.stroke();
        ctx.fillStyle = pal.zoomInk; ctx.textBaseline = 'middle';
        ctx.fillText(label, bx + 8, by + 10.5);
        ctx.restore();
      }

      const ms = nowMs() - t0;
      stats.frames++;
      stats.lastMs = round2(ms);
      stats.maxMs = Math.max(stats.maxMs, ms);
      stats.lastDrawAt = Date.now();
      stats.zoom = z;
      recent.push(ms);
      if (recent.length > 120) recent.shift();
      let sum = 0; for (let i = 0; i < recent.length; i++) sum += recent[i];
      stats.avgMs = round2(sum / recent.length);
      /* 只有脉冲/动效还在进行时才续帧；静止后自动停帧，不空转 */
      if (pulseActive && !raf) scheduleDraw();
    }

    function nowMs() { return (window.performance && performance.now) ? performance.now() : Date.now(); }
    function round2(v) { return Math.round(v * 100) / 100; }

    function scheduleDraw() {
      if (!active || raf) return;
      raf = requestAnimationFrame(drawNow);
    }

    function updateHover(e) {
      const p = worldOf(e);
      const hi = hitTest(p.x, p.y);
      const id = hi >= 0 ? (blocks()[hi] && blocks()[hi].id || '') : '';
      if (id !== hoverId || hi !== hoverIdx) {
        hoverId = id; hoverIdx = hi;
        /* v4.6：同一帧内多次悬停只排一帧，避免 120Hz 指针把绘制放大成重复重绘 */
        scheduleDraw();
      }
      cv.style.cursor = spaceDown ? 'grab' : (hi >= 0 ? 'pointer' : 'default');
    }

    function applyMarquee() {
      if (!drag || !marqRect || !geo) return;
      const hitIds = [];
      const bs = blocks();
      const bsLen = bs.length;
      const x0 = marqRect.x, y0 = marqRect.y, x1 = x0 + marqRect.w, y1 = y0 + marqRect.h;
      const stepX = geo.tw + geo.gap, stepY = geo.th + geo.gap;
      const c0 = Math.max(0, Math.floor((x0 - geo.ox) / stepX));
      const c1 = Math.min(geo.cols - 1, Math.floor((x1 - geo.ox) / stepX));
      const r0 = Math.max(0, Math.floor((y0 - geo.oy) / stepY));
      const r1 = Math.min(geo.rows - 1, Math.floor((y1 - geo.oy) / stepY));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const i = r * geo.cols + c;
          if (i < 0 || i >= bs.length) continue;
          const px = geo.ox + c * stepX, py = geo.oy + r * stepY;
          if (px < x1 && px + geo.tw > x0 && py < y1 && py + geo.th > y0 && bs[i]) hitIds.push(bs[i].id);
        }
      }
      if (!deps.selectMany) return;
      try { deps.selectMany(hitIds, !!(drag && drag.add)); } catch (err) {}
      dbgLastMarq = { rect: Object.assign({}, marqRect), hits: hitIds.length, first: hitIds[0] || '', ox: geo.ox, oy: geo.oy, tw: geo.tw, th: geo.th, gap: geo.gap, cols: geo.cols, bsLen: bsLen };
    }

    function onDown(e) {
      if (!active) return;
      const s = st();
      if (!s) return;
      if (e.button === 2) return;
      /* 只认当前活动指针：多指/第二指针不抢拖拽 */
      if (drag && e.pointerId != null && pointerId != null && e.pointerId !== pointerId) return;
      lastDownAt = performance.now();
      pressId = ''; pressIdx = -1;
      if (e.button === 1 || (e.button === 0 && spaceDown)) {
        e.preventDefault();
        drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, sl: wrap.scrollLeft, st: wrap.scrollTop, moved: false, add: false };
        pointerId = e.pointerId;
        try { cv.setPointerCapture(pointerId); } catch (err) {}
        cv.style.cursor = 'grabbing';
        return;
      }
      if (e.button !== 0) return;
      const p = worldOf(e);
      const hi = hitTest(p.x, p.y);
      drag = {
        mode: 'down', sx: e.clientX, sy: e.clientY, wx: p.x, wy: p.y, hit: hi, moved: false,
        add: !!(e.shiftKey || e.ctrlKey || e.metaKey)
      };
      pointerId = e.pointerId;
      try { cv.setPointerCapture(pointerId); } catch (err) {}
      if (hi >= 0 && blocks()[hi]) {
        pressId = blocks()[hi].id;
        pressIdx = hi;
        pressT0 = nowMs();
        cv.style.cursor = 'grabbing';
        scheduleDraw();
      }
    }

    function onMove(e) {
      if (!active) return;
      if (drag && e.pointerId != null && pointerId != null && e.pointerId !== pointerId) return;
      const ev = movePoint(e);
      if (!drag) {
        if (e.pointerType === 'touch') return;
        updateHover(ev);
        return;
      }
      if (drag.mode === 'pan') {
        if (!drag.moved && (Math.abs(ev.clientX - drag.sx) > 3 || Math.abs(ev.clientY - drag.sy) > 3)) drag.moved = true;
        wrap.scrollLeft = drag.sl - (ev.clientX - drag.sx);
        wrap.scrollTop = drag.st - (ev.clientY - drag.sy);
        stick();
        scheduleDraw();
        return;
      }
      const dx = ev.clientX - drag.sx, dy = ev.clientY - drag.sy;
      if (!drag.moved && (Math.abs(dx) > 4 || Math.abs(dy) > 4)) {
        drag.moved = true;
        if (drag.hit < 0) drag.mode = 'marq';
        else drag.mode = 'hold';
        cv.style.cursor = drag.mode === 'marq' ? 'crosshair' : 'grabbing';
        scheduleDraw();
      }
      if (drag.mode === 'marq') {
        const p = worldOf(ev);
        const x = Math.min(p.x, drag.wx), y = Math.min(p.y, drag.wy);
        marqRect = { x: x, y: y, w: Math.abs(p.x - drag.wx), h: Math.abs(p.y - drag.wy) };
        scheduleDraw();
      }
    }

    function endDrag(e, cancelled) {
      if (!drag) return;
      if (e && e.pointerId != null && pointerId != null && e.pointerId !== pointerId) return;
      const d = drag;
      if (cancelled) { cancelDrags++; stats.cancelDrags = cancelDrags; }
      try { if (pointerId != null && cv.hasPointerCapture && cv.hasPointerCapture(pointerId)) cv.releasePointerCapture(pointerId); } catch (err) {}
      pointerId = null;
      if (d.mode === 'pan') {
        drag = null;
        cv.style.cursor = spaceDown ? 'grab' : 'default';
        if (d.moved) suppressClickUntil = Date.now() + 80;
        return;
      }
      if (d.mode === 'marq') {
        if (e && !cancelled) applyMarquee();
        else if (deps.selectMany) { /* 取消：保持原选区 */ }
        drag = null; marqRect = null; suppressClickUntil = Date.now() + 80;
        cv.style.cursor = spaceDown ? 'grab' : 'default';
        drawNow();
        return;
      }
      /* down / hold：不移动的点击交给 click 事件；移动过则吞掉这次 click */
      const releasedId = (!cancelled && d.mode === 'down' && !d.moved) ? pressId : '';
      drag = null;
      pressId = ''; pressIdx = -1;
      cv.style.cursor = spaceDown ? 'grab' : (hoverIdx >= 0 ? 'pointer' : 'default');
      if (d.moved) suppressClickUntil = Date.now() + 80;
      /* 松手回弹：先亮一圈脉冲，紧接着的 click 选中会再由选区脉冲接力 */
      if (releasedId) {
        pulseT0 = nowMs(); pulseIds = [releasedId];
        scheduleDraw();
      } else if (cancelled) {
        scheduleDraw();
      }
    }

    function onClick(e) {
      if (!active || Date.now() < suppressClickUntil) return;
      const p = worldOf(e);
      const hi = hitTest(p.x, p.y);
      if (hi < 0) {
        if (deps.clearSelection) deps.clearSelection();
        hoverId = ''; hoverIdx = -1;
        drawNow();
        return;
      }
      const b = blocks()[hi];
      if (b && deps.onCardClick) deps.onCardClick({ shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey }, b.id);
      drawNow();
      if (lastDownAt) {
        stats.clickMs = Math.round((performance.now() - lastDownAt) * 10) / 10;
        if (stats.clickMs > stats.clickMax) stats.clickMax = stats.clickMs;
        lastDownAt = 0;
      }
    }

    function onDblClick(e) {
      if (!active) return;
      const p = worldOf(e);
      const hi = hitTest(p.x, p.y);
      if (hi < 0) return;
      const b = blocks()[hi];
      if (b && deps.openZoom) deps.openZoom(b);
    }

    function onContext(e) {
      if (!active) return;
      const p = worldOf(e);
      const hi = hitTest(p.x, p.y);
      if (hi < 0) return;
      const b = blocks()[hi];
      if (!b) return;
      e.preventDefault();
      e.stopPropagation();
      try {
        const el = deps.cardEl ? deps.cardEl(b) : null;
        if (el) {
          const ev = new MouseEvent('contextmenu', {
            bubbles: true, cancelable: true, view: window,
            clientX: e.clientX, clientY: e.clientY, button: 2, buttons: 2
          });
          el.dispatchEvent(ev);
        }
      } catch (err) {}
    }

    function onWheel(e) {
      if (!active) return;
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        if (deps.onZoom) deps.onZoom(e.deltaY || 0);
        return;
      }
      if (e.shiftKey && Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        wrap.scrollLeft += e.deltaY;
        stick();
        scheduleDraw();
      }
      /* 普通滚轮交给滚动容器原生滚动，scroll 事件会重绘 */
    }

    function onScroll() {
      if (!active) return;
      stick();
      scheduleDraw();
    }

    function onKeyDown(e) {
      if (e.code !== 'Space' && e.key !== ' ') return;
      /* v4.9 P0：输入法组合期间不把空格当抓手 */
      if (e.isComposing || e.keyCode === 229) return;
      try { if (deps.isComposing && deps.isComposing()) return; } catch (err) {}
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (!active) return;
      spaceDown = true;
      cv.style.cursor = 'grab';
    }
    function onKeyUp(e) {
      if (e.code !== 'Space' && e.key !== ' ') return;
      spaceDown = false;
      if (active) cv.style.cursor = hoverIdx >= 0 ? 'pointer' : 'default';
    }
    function onLeave() {
      if (!drag && (hoverId || hoverIdx >= 0)) {
        hoverId = ''; hoverIdx = -1;
        scheduleDraw();
      }
    }

    wrap.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('blur', function () {
      spaceDown = false;
      if (drag) { endDrag(null, true); return; }
      pressId = ''; pressIdx = -1;
      cv.style.cursor = 'default';
    });
    cv.addEventListener('pointerdown', onDown);
    cv.addEventListener('pointermove', onMove);
    cv.addEventListener('pointerup', function (e) { endDrag(e, false); });
    cv.addEventListener('pointercancel', function (e) { endDrag(e, true); });
    /* v4.9 P0：捕获被系统/焦点切换打断时兜底取消拖拽，避免“按着不放”的粘滞状态 */
    cv.addEventListener('lostpointercapture', function (e) {
      if (!drag) return;   /* 正常松手释放捕获也会触发，此时 drag 已清空，不算异常 */
      lostCaptures++; stats.lostCaptures = lostCaptures;
      endDrag(e, true);
    });
    cv.addEventListener('pointerleave', onLeave);
    cv.addEventListener('click', onClick);
    cv.addEventListener('dblclick', onDblClick);
    cv.addEventListener('contextmenu', onContext);
    cv.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    /* ---------- 对外接口 ---------- */
    function setActive(on) {
      active = !!on;
      cv.style.display = active ? 'block' : 'none';
      if (!active) {
        drag = null; marqRect = null; hoverId = ''; hoverIdx = -1; pressId = ''; pressIdx = -1; pulseT0 = 0; pulseIds = [];
        pointerId = null; raf && cancelAnimationFrame(raf); raf = 0;
      } else {
        resize(); stick();
      }
    }

    /* v4.9 P1：切标签/换文档时清折行缓存并复位瞬态，避免跨文档残留和内存累积 */
    function resetForDoc() {
      textCache.clear();
      drag = null; marqRect = null; pointerId = null; hoverId = ''; hoverIdx = -1;
      pressId = ''; pressIdx = -1; pulseT0 = 0; pulseIds = []; lastSelSig = '';
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
    }

    function setGeometry(nextGeo, totalW, totalH) {
      geo = nextGeo || null;
      n = blocks().length;
      if (!active) return;
      resize();
      stick();
      drawNow();
    }

    function invalidate(clearText) {
      if (clearText) textCache.clear();
      if (!active) return;
      scheduleDraw();
    }

    function resetStats() {
      stats.frames = 0; stats.lastMs = 0; stats.avgMs = 0; stats.maxMs = 0; stats.clickMs = 0; stats.clickMax = 0;
      stats.cancelDrags = cancelDrags; stats.lostCaptures = lostCaptures;
      recent.length = 0;
    }

    function getStats() {
      return {
        active: active, frames: stats.frames, lastMs: stats.lastMs, avgMs: stats.avgMs,
        maxMs: stats.maxMs, lastDrawAt: stats.lastDrawAt, cardsDrawn: stats.totalCards,
        zoom: stats.zoom, dpr: dpr, vw: vw, vh: vh, hoverId: hoverId,
        linkEdges: stats.linkEdges, focused: stats.focused, clickMs: stats.clickMs, clickMax: stats.clickMax,
        cancelDrags: cancelDrags, lostCaptures: lostCaptures, textCache: textCache.size,
        pulse: pulseT0 ? Math.max(0, Math.round(nowMs() - pulseT0)) : -1
      };
    }
    function debug() {
      return { drag: drag ? drag.mode : null, marq: marqRect ? Object.assign({}, marqRect) : null, spaceDown: spaceDown,
               hoverIdx: hoverIdx, lastMarq: dbgLastMarq, suppress: suppressClickUntil - Date.now(),
               pressId: pressId, pulseIds: pulseIds.slice(), textCache: textCache.size };
    }

    /* 测试/自动化用：按世界坐标切换选中，验证低层接口 */
    function hitAt(wx, wy) {
      const i = hitTest(wx, wy);
      return i >= 0 && blocks()[i] ? blocks()[i].id : '';
    }
    function themeInfo() {
      const p = getPal();
      return { key: p.key, light: !!p.light, card1: p.card1, card2: p.card2, border: p.border,
               name: p.name, no: p.no, body: p.body, selBorder: p.selBorder, sel1: p.sel1, sel2: p.sel2,
               marqStroke: p.marqStroke, zoomBg: p.zoomBg, edgeCtx: p.edgeCtx, edgeSplit: p.edgeSplit };
    }

    return {
      canvas: cv, setActive: setActive, setGeometry: setGeometry, drawNow: drawNow,
      invalidate: invalidate, resetStats: resetStats, stats: getStats, hitAt: hitAt,
      debug: debug, isActive: function () { return active; }, resetForDoc: resetForDoc,
      theme: themeInfo,
      clearTextCache: function () { textCache.clear(); }
    };
  }

  WW.createOvCanvas = create;
  (WW.Core.modules = WW.Core.modules || []).push('render-ov');
})(window);