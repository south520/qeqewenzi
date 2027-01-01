/* ==========================================================================
 * 文字切切 · 文档对比（v6.26）
 * 对比软件内已导入 / 已打开的标签：2–3 份逐行对齐、相同文字高亮、差异定位、
 * 三档对齐同步滚动、冻结窗口、导出 HTML / Word / TXT、复制对照表、正文字号滑块。
 * v6.26 增强：仅看差异 + 已核对进度、忽略规则、行内红绿增删、跨栏搜索、
 *   句子/段落粒度与手动对齐校正、导出增强、源稿变更提醒、分阶段可取消计算、
 *   带锁手动编辑（回写原标签，保留冻结块/标签/结构，支持撤销与冲突拦截）。
 * 设计口径：
 *   · 默认只读对比；只有明确解锁“编辑锁”并保存时才写回标签正文；
 *   · 对比文本按「导出文本」口径（不含冻结块，保留 分节标题 / 发言人标签 / 正文）；
 *   · 算法逻辑参考「文档对比工具 v7」，界面按文字切切深色风格重新设计；
 *   · 稳定性：分阶段异步计算 + 可取消、超长文稿 content-visibility 按需渲染、差异条按需抽样。
 * ========================================================================== */
(function (g) {
  'use strict';

  var VERSION = '6.26';
  var HUGE_CHARS = 1500000;
  var PREFS_KEY = 'wallww.compare.v1';
  var REVIEW_KEY = 'wallww.compare.review.v1';
  var MAX_MINI_MARKS = 480;
  var CMP_POLL_MS = 1800;
  /* v6.26：文档对比专业增强 + 带锁手动编辑 */
  /* v6.25：随宿主升级测试版版本号，对比界面与字号偏好逻辑保持不变 */
  var CMP_FS_MIN = 12, CMP_FS_MAX = 24, CMP_FS_DEFAULT = 14;
  var UNIT_MODES = [
    { k: 'line', name: '按行' },
    { k: 'sentence', name: '按句' },
    { k: 'paragraph', name: '按段' }
  ];

  function host() { return g.WWCompareHost || {}; }
  function byId(id) { return document.getElementById(id); }
  function nowMs() { return (g.performance && g.performance.now) ? g.performance.now() : Date.now(); }
  function trim(s) { return String(s == null ? '' : s).replace(/^\s+|\s+$/g, ''); }
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function escAttr(s) {
    return escHtml(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function stampNow() {
    var d = new Date();
    return d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '_' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
  }
  function safeFileBase(s) {
    return String(s == null ? '' : s).replace(/[\\\/:*?"<>|\r\n]+/g, '_').replace(/^\.+|\.+$/g, '').slice(0, 60) || '标签';
  }
  function toast(msg, kind) {
    var h = host();
    if (h.toast) { try { h.toast(msg, kind); return; } catch (e) {} }
    if (g.console) g.console.log('[compare] ' + msg);
  }

  /* ======================================================================
   * 一、纯算法（可在 Node 下直接 require 测试）
   * ====================================================================== */

  /* Myers O(ND) 最短编辑脚本；返回 [{t:'del'|'ins', ai, bi}]（ai/bi 为编辑前位置），
     超过 maxD 返回 null（由调用方降级处理，避免超长/完全不同文本拖死界面）。 */
  function myersOps(a, b, maxD) {
    var N = a.length, M = b.length;
    if (!N && !M) return [];
    var max = N + M;
    var limit = Math.max(0, Math.min(max, maxD == null ? max : maxD));
    var trace = [];
    var D = -1;
    for (var d = 0; d <= limit; d++) {
      var cur = new Int32Array(d + 1);
      var prev = d > 0 ? trace[d - 1] : null;
      var done = false;
      for (var j = 0; j <= d; j++) {
        var k = 2 * j - d;
        var x;
        if (d === 0) x = 0;
        else if (j === 0) x = prev[0];
        else if (j === d) x = prev[d - 1] + 1;
        else x = (prev[j - 1] < prev[j]) ? prev[j] : (prev[j - 1] + 1);
        var y = x - k;
        while (x < N && y < M && a[x] === b[y]) { x++; y++; }
        cur[j] = x;
        if (x >= N && y >= M) { D = d; done = true; break; }
      }
      trace.push(cur);
      if (done) break;
    }
    if (D < 0) return null;
    var ops = [];
    var bx = N, by = M;
    for (var dd = D; dd > 0; dd--) {
      var pv = trace[dd - 1];
      var kk = bx - by;
      var jj = (kk + dd) / 2;
      var prevK;
      if (jj === 0) prevK = kk + 1;
      else if (jj === dd) prevK = kk - 1;
      else prevK = (pv[jj - 1] < pv[jj]) ? (kk + 1) : (kk - 1);
      var prevJ = (prevK + (dd - 1)) / 2;
      var prevX = pv[prevJ];
      var prevY = prevX - prevK;
      while (bx > prevX && by > prevY) { bx--; by--; }
      if (bx === prevX) {
        ops.push({ t: 'ins', ai: prevX, bi: prevY });
        by = prevY;
      } else {
        ops.push({ t: 'del', ai: prevX, bi: prevY });
        bx = prevX;
      }
    }
    ops.reverse();
    return ops;
  }

  function mergeBlocks(blocks) {
    if (!blocks.length) return blocks;
    blocks.sort(function (x, y) { return x.a - y.a || x.bOffset - y.bOffset; });
    var out = [blocks[0]];
    for (var i = 1; i < blocks.length; i++) {
      var p = out[out.length - 1], c = blocks[i];
      if (p.bOffset === c.bOffset && p.a + p.size === c.a) p.size += c.size;
      else out.push({ a: c.a, size: c.size, bOffset: c.bOffset });
    }
    return out;
  }

  /* 字符级公共块：优先精确 Myers（带公共前后缀裁剪与步数上限），
     超限时退化为公共前后缀，仍保证高亮单调不越界。 */
  function charMatchBlocks(a, b) {
    a = String(a == null ? '' : a);
    b = String(b == null ? '' : b);
    var N = a.length, M = b.length;
    if (!N || !M) return [];
    if (a === b) return [{ a: 0, size: N, bOffset: 0 }];
    var pre = 0;
    while (pre < N && pre < M && a[pre] === b[pre]) pre++;
    var suf = 0;
    while (suf < N - pre && suf < M - pre && a[N - 1 - suf] === b[M - 1 - suf]) suf++;
    var midA = a.slice(pre, N - suf), midB = b.slice(pre, M - suf);
    var blocks = [];
    if (pre > 0) blocks.push({ a: 0, size: pre, bOffset: 0 });
    if (midA.length || midB.length) {
      var maxD = Math.min(2000, Math.max(40, Math.floor(240000 / Math.max(1, Math.max(midA.length, midB.length)))));
      var ops = myersOps(midA, midB, maxD);
      if (ops) {
        var ai = 0, bi = 0;
        for (var i = 0; i < ops.length; i++) {
          var op = ops[i];
          var len = op.ai - ai;
          if (len > 0) blocks.push({ a: pre + ai, size: len, bOffset: bi - ai });
          if (op.t === 'del') { ai = op.ai + 1; bi = op.bi; }
          else { ai = op.ai; bi = op.bi + 1; }
        }
        var rest = Math.min(midA.length - ai, midB.length - bi);
        if (rest > 0) blocks.push({ a: pre + ai, size: rest, bOffset: bi - ai });
      }
    }
    if (suf > 0) blocks.push({ a: N - suf, size: suf, bOffset: M - N });
    return mergeBlocks(blocks);
  }

  /* 同参考工具：返回 [base_start, size, offText1(, offText2)] */
  function charCommonBlocks(texts) {
    var base = texts[0];
    if (texts.length === 2) {
      return charMatchBlocks(base, texts[1]).map(function (m) { return [m.a, m.size, m.bOffset]; });
    }
    var ab = charMatchBlocks(base, texts[1]).map(function (m) { return [m.a, m.a + m.size, m.bOffset]; });
    var ac = charMatchBlocks(base, texts[2]).map(function (m) { return [m.a, m.a + m.size, m.bOffset]; });
    var result = [];
    for (var i = 0; i < ab.length; i++) {
      var s1 = ab[i][0], e1 = ab[i][1], off1 = ab[i][2];
      for (var j = 0; j < ac.length; j++) {
        var st = Math.max(s1, ac[j][0]);
        var en = Math.min(e1, ac[j][1]);
        if (st < en) result.push([st, en - st, off1, ac[j][2]]);
      }
    }
    result.sort(function (x, y) { return x[0] - y[0] || x[1] - y[1]; });
    return result;
  }

  function quickRatio(a, b) {
    if (!a.length || !b.length) return 0;
    var cnt = new Map(), matched = 0;
    for (var i = 0; i < a.length; i++) {
      var ca = a[i];
      cnt.set(ca, (cnt.get(ca) || 0) + 1);
    }
    for (var j = 0; j < b.length; j++) {
      var cb = b[j], n = cnt.get(cb) || 0;
      if (n > 0) { matched++; cnt.set(cb, n - 1); }
    }
    return 2 * matched / (a.length + b.length);
  }

  function lineSim(a, b, threshold) {
    var sa = trim(a), sb = trim(b);
    if (sa === sb) return 1;
    if (!sa || !sb) return 0;
    a = String(a); b = String(b);
    if (quickRatio(a, b) < threshold) return 0;
    var blocks = charMatchBlocks(a, b), m = 0;
    for (var i = 0; i < blocks.length; i++) m += blocks[i].size;
    return 2 * m / Math.max(1, a.length + b.length);
  }

  function lineOpcodes(aLines, bLines) {
    var N = aLines.length, M = bLines.length;
    if (!N && !M) return [];
    if (!N) return [{ tag: 'insert', i1: 0, i2: 0, j1: 0, j2: M }];
    if (!M) return [{ tag: 'delete', i1: 0, i2: N, j1: 0, j2: 0 }];
    var ops = myersOps(aLines, bLines, 1500);
    /* 两份稿子几乎完全无关时，整段交给 pairBlock 按位置 + 相似度配对，仍然可读 */
    if (!ops) return [{ tag: 'replace', i1: 0, i2: N, j1: 0, j2: M }];
    var raw = [], ai = 0, bi = 0;
    for (var i = 0; i < ops.length; i++) {
      var op = ops[i];
      if (op.ai > ai) raw.push({ tag: 'equal', i1: ai, i2: op.ai, j1: bi, j2: op.bi });
      if (op.t === 'del') {
        raw.push({ tag: 'delete', i1: op.ai, i2: op.ai + 1, j1: op.bi, j2: op.bi });
        ai = op.ai + 1; bi = op.bi;
      } else {
        raw.push({ tag: 'insert', i1: op.ai, i2: op.ai, j1: op.bi, j2: op.bi + 1 });
        ai = op.ai; bi = op.bi + 1;
      }
    }
    if (ai < N || bi < M) raw.push({ tag: 'equal', i1: ai, i2: N, j1: bi, j2: M });
    var out = [];
    for (var k = 0; k < raw.length; k++) {
      var cur = raw[k], nx = raw[k + 1];
      if (nx) {
        if (cur.tag === 'delete' && nx.tag === 'insert') {
          out.push({ tag: 'replace', i1: cur.i1, i2: cur.i2, j1: nx.j1, j2: nx.j2 });
          k++; continue;
        }
        if (cur.tag === 'insert' && nx.tag === 'delete') {
          out.push({ tag: 'replace', i1: nx.i1, i2: nx.i2, j1: cur.j1, j2: cur.j2 });
          k++; continue;
        }
      }
      if (cur.tag === 'equal') {
        if (cur.i2 > cur.i1) out.push(cur);
      } else if (cur.tag === 'delete' || cur.tag === 'insert') {
        if (cur.i2 > cur.i1 || cur.j2 > cur.j1) out.push(cur);
      } else {
        out.push(cur);
      }
    }
    return out;
  }

  function pairBlock(aLines, bLines, i1, i2, j1, j2, fuzzy, threshold) {
    var nA = i2 - i1, nB = j2 - j1;
    var rows = [], x, y, k;
    if (nA === 0) { for (y = j1; y < j2; y++) rows.push([null, y]); return rows; }
    if (nB === 0) { for (x = i1; x < i2; x++) rows.push([x, null]); return rows; }
    var pmap = {}, usedB = {};
    if (fuzzy) {
      var cands = [];
      for (x = i1; x < i2; x++) {
        var pos = nA > 1 ? (x - i1) / (nA - 1) : 0;
        var center = j1 + Math.round(pos * (nB - 1));
        var lo = Math.max(j1, center - 4), hi = Math.min(j2 - 1, center + 4);
        var best = null;
        for (y = lo; y <= hi; y++) {
          var score = lineSim(aLines[x], bLines[y], threshold);
          if (score >= threshold && (!best || score > best[0])) best = [score, y];
        }
        if (best) cands.push([best[0], x, best[1]]);
      }
      cands.sort(function (p, q) { return q[0] - p[0] || q[1] - p[1] || q[2] - p[2]; });
      for (k = 0; k < cands.length; k++) {
        var cx = cands[k][1], cy = cands[k][2];
        if (pmap[cx] !== undefined || usedB[cy]) continue;
        pmap[cx] = cy; usedB[cy] = 1;
      }
    }
    var leftA = [], leftB = [];
    for (x = i1; x < i2; x++) if (pmap[x] === undefined) leftA.push(x);
    for (y = j1; y < j2; y++) if (!usedB[y]) leftB.push(y);
    for (k = 0; k < Math.min(leftA.length, leftB.length); k++) { pmap[leftA[k]] = leftB[k]; usedB[leftB[k]] = 1; }
    var emitted = {};
    for (x = i1; x < i2; x++) {
      if (pmap[x] !== undefined) {
        y = pmap[x];
        for (var yy = j1; yy < y; yy++) {
          if (!usedB[yy] && !emitted[yy]) { rows.push([null, yy]); emitted[yy] = 1; }
        }
        rows.push([x, y]); emitted[y] = 1;
      } else {
        rows.push([x, null]);
      }
    }
    for (y = j1; y < j2; y++) if (!emitted[y]) rows.push([null, y]);
    return rows;
  }

  function alignTwo(aLines, bLines, fuzzy, threshold) {
    var rows = [];
    var ops = lineOpcodes(aLines, bLines);
    for (var oi = 0; oi < ops.length; oi++) {
      var op = ops[oi], t, x, y;
      if (op.tag === 'equal') {
        for (t = 0; t < op.i2 - op.i1; t++) rows.push([op.i1 + t, op.j1 + t]);
      } else if (op.tag === 'delete') {
        for (x = op.i1; x < op.i2; x++) rows.push([x, null]);
      } else if (op.tag === 'insert') {
        for (y = op.j1; y < op.j2; y++) rows.push([null, y]);
      } else {
        rows = rows.concat(pairBlock(aLines, bLines, op.i1, op.i2, op.j1, op.j2, fuzzy, threshold));
      }
    }
    return rows;
  }

  function alignThree(la, lb, lc, fuzzy, threshold) {
    var rows2 = alignTwo(la, lb, fuzzy, threshold);
    var keys = [];
    for (var i = 0; i < rows2.length; i++) {
      var a = rows2[i][0], b = rows2[i][1];
      keys.push(a !== null ? la[a] : lb[b]);
    }
    var rows3 = alignTwo(keys, lc, fuzzy, threshold);
    var final = [];
    for (var j = 0; j < rows3.length; j++) {
      var ri = rows3[j][0], ci = rows3[j][1];
      if (ri === null) final.push([null, null, ci]);
      else final.push([rows2[ri][0], rows2[ri][1], ci]);
    }
    return final;
  }

  function buildRows(texts, fuzzy, threshold) {
    var lines = texts.map(function (t) { return String(t).split('\n'); });
    return buildRowsFromLines(lines, fuzzy, threshold, null, null).rows;
  }

  /* v6.26：按句 / 按段切分显示行（只影响对比视图与导出，不回写原标签） */
  function splitDisplayText(text, mode) {
    var s = String(text == null ? '' : text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (mode === 'paragraph') {
      var ps = s.split(/\n[ \t\u3000]*\n+/).map(function (p) {
        return trim(p.replace(/\n/g, ' '));
      });
      if (!ps.length) return [''];
      return ps;
    }
    if (mode === 'sentence') {
      var out = [], cur = '';
      function flush() { var t = trim(cur.replace(/\n/g, ' ')); if (t) out.push(t); cur = ''; }
      for (var i = 0; i < s.length; i++) {
        var ch = s[i];
        if (ch === '\n') { flush(); continue; }
        cur += ch;
        if ('。！？!?；;'.indexOf(ch) >= 0) {
          var nx = s[i + 1] || '';
          if (nx && '。！？!?；;”’」』）)】》"'.indexOf(nx) >= 0) continue;
          flush();
        }
      }
      flush();
      return out.length ? out : [''];
    }
    return s.split('\n');
  }
  function splitDisplayLines(texts, mode) {
    return (texts || []).map(function (t) { return splitDisplayText(t, mode || 'line'); });
  }

  var IGNORE_KEYS = ['ws', 'punct', 'case', 'width', 'labels'];
  function defaultIgnore() { return { ws: false, punct: false, case: false, width: false, labels: false }; }
  function normalizeWidth(s) {
    return String(s == null ? '' : s).replace(/[\uFF01-\uFF5E]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
    }).replace(/\u3000/g, ' ');
  }
  function stripLineNoise(s) {
    s = String(s == null ? '' : s);
    /* 行首时间码：[00:12] / 00:12:03,500 等 */
    s = s.replace(/^\s*(?:\[\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?\]|\d{1,2}:\d{2}(?::\d{2})?(?:[.,]\d+)?(?=\s))\s*/, '');
    /* 行首序号：1. / 2、/ （3）/ 一、 等（最多四位，避免误吃年份/金额） */
    s = s.replace(/^\s*(?:[（(]?\d{1,4}[.、．)）]|[一二三四五六七八九十百]{1,4}[、.．)）])\s*/, '');
    /* 行首发言人 / 原稿标签：【主持人】 / [嘉宾] / 主持人： / 嘉宾: */
    s = s.replace(/^\s*(?:【[^】\r\n]{1,16}】|\[[^\]\r\n]{1,16}\]|[^\s：:\r\n]{1,12}[：:])\s*/, '');
    return s;
  }
  /* v6.26：忽略规则只作用于“比较键”，界面仍显示原文 */
  function buildCompareKey(line, ignore) {
    var ign = ignore || defaultIgnore();
    var s = String(line == null ? '' : line);
    if (ign.labels) s = stripLineNoise(s);
    if (ign.width) s = normalizeWidth(s);
    if (ign.ws) s = s.replace(/[\s\u3000\u00a0]+/g, '');
    if (ign.punct) s = s.replace(/[，。！？；：、,.!?;:"'“”‘’（）()《》【】\[\]{}<>…—–\-_\/\\|~`·•]/g, '');
    if (ign.case) s = s.toLowerCase();
    return trim(s);
  }
  function rowsDifferKey(row) {
    if (!row) return false;
    var first = row[0];
    for (var i = 0; i < row.length; i++) {
      if (row[i] === null) return true;
      if (row[i] !== first) return true;
    }
    return false;
  }

  function alignSegmentLines(seg, fuzzy, threshold) {
    if (seg.length < 2) return [];
    if (seg.length === 2) return alignTwo(seg[0], seg[1], fuzzy, threshold);
    return alignThree(seg[0], seg[1], seg[2], fuzzy, threshold);
  }
  function validAnchors(anchors, lines) {
    if (!anchors || !anchors.length) return [];
    var prev = lines.map(function () { return -1; });
    var list = [];
    for (var i = 0; i < anchors.length; i++) {
      var a = anchors[i];
      if (!a || !Array.isArray(a.lines) || a.lines.length !== lines.length) return null;
      var cur = [];
      for (var p = 0; p < lines.length; p++) {
        var idx = a.lines[p];
        if (typeof idx !== 'number' || idx !== Math.floor(idx) || idx < 0 || idx >= lines[p].length || idx <= prev[p]) return null;
        cur.push(idx);
      }
      list.push({ lines: cur });
      prev = cur;
    }
    return list;
  }
  /* v6.26：手动对齐校正——把用户指定的若干行强制排到同一行，再对分段区间做常规对齐 */
  function alignWithAnchors(lines, anchors, fuzzy, threshold) {
    var valid = validAnchors(anchors, lines);
    if (!valid) return null;
    if (!valid.length) return alignSegmentLines(lines, fuzzy, threshold).map(function (r) { return r.slice(); });
    var rows = [], starts = lines.map(function () { return 0; });
    function emitSegment(ends) {
      var seg = lines.map(function (arr, p) { return arr.slice(starts[p], ends[p]); });
      var maxLen = 0;
      for (var p = 0; p < seg.length; p++) if (seg[p].length > maxLen) maxLen = seg[p].length;
      if (!maxLen) return;
      var rws = alignSegmentLines(seg, fuzzy, threshold);
      for (var i = 0; i < rws.length; i++) {
        rows.push(rws[i].map(function (idx, p) { return idx === null ? null : starts[p] + idx; }));
      }
    }
    for (var a = 0; a < valid.length; a++) {
      var al = valid[a].lines;
      emitSegment(al);
      rows.push(al.slice());
      starts = al.map(function (v) { return v + 1; });
    }
    emitSegment(lines.map(function (arr) { return arr.length; }));
    return rows;
  }

  function buildRowsFromLines(displayLines, fuzzy, threshold, ignore, anchors, cmpLinesOverride) {
    var disp = displayLines.map(function (a) { return a.map(function (x) { return String(x == null ? '' : x); }); });
    var cmp = cmpLinesOverride || disp.map(function (arr) {
      return arr.map(function (line) { return buildCompareKey(line, ignore); });
    });
    var idxRows = null, usedAnchors = [];
    if (anchors && anchors.length) {
      idxRows = alignWithAnchors(cmp, anchors, fuzzy, threshold);
      if (idxRows) usedAnchors = validAnchors(anchors, cmp) || [];
    }
    if (!idxRows) {
      if (cmp.length === 2) idxRows = alignTwo(cmp[0], cmp[1], fuzzy, threshold);
      else idxRows = alignThree(cmp[0], cmp[1], cmp[2], fuzzy, threshold);
    }
    var rows = idxRows.map(function (row) {
      return row.map(function (i, p) { return i === null ? null : disp[p][i]; });
    });
    var cmpRows = idxRows.map(function (row) {
      return row.map(function (i, p) { return i === null ? null : cmp[p][i]; });
    });
    return { rows: rows, cmpRows: cmpRows, lines: disp, cmpLines: cmp, usedAnchors: usedAnchors };
  }

  function buildRowsEx(texts, fuzzy, threshold, ignore, anchors, unitMode) {
    var lines = texts.map(function (t) { return splitDisplayText(t, unitMode || 'line'); });
    return buildRowsFromLines(lines, fuzzy, threshold, ignore, anchors);
  }

  function rowLineMap(rows, paneCount) {
    var mapping = [], counters = [];
    for (var p = 0; p < paneCount; p++) { mapping.push(new Array(rows.length)); counters.push(0); }
    for (var r = 0; r < rows.length; r++) {
      for (var q = 0; q < paneCount; q++) {
        mapping[q][r] = counters[q];
        if (rows[r][q] !== null) counters[q]++;
      }
    }
    return mapping;
  }

  function rowDifferent(row) {
    if (!row) return false;
    var first = row[0], hasNull = false, diff = false;
    for (var i = 0; i < row.length; i++) {
      if (row[i] === null) { hasNull = true; break; }
      if (row[i] !== first) diff = true;
    }
    return hasNull || diff;
  }
  function rowDifferentKeys(row) { return rowDifferent(row); }

  function paneHighlights(rows, mapping, paneCount, keyRows) {
    var ranges = [];
    for (var p = 0; p < paneCount; p++) ranges.push([]);
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r], keys = keyRows ? keyRows[r] : rows[r];
      var anyNull = false, allSame = true;
      for (var q = 0; q < paneCount; q++) {
        if (row[q] === null || keys[q] === null) { anyNull = true; break; }
        if (keys[q] !== keys[0]) allSame = false;
      }
      if (anyNull) continue;
      if (allSame) {
        for (p = 0; p < paneCount; p++) ranges[p].push([mapping[p][r], 0, row[p].length]);
        continue;
      }
      var blocks = charCommonBlocks(row);
      for (var b = 0; b < blocks.length; b++) {
        var blk = blocks[b];
        for (p = 0; p < paneCount; p++) {
          var off = p === 0 ? 0 : blk[p + 1];
          if (off === undefined) off = 0;
          ranges[p].push([mapping[p][r], blk[0] + off, blk[1]]);
        }
      }
    }
    return ranges;
  }

  function findHunks(rows, keyRows) {
    var hunks = [], start = null;
    for (var r = 0; r < rows.length; r++) {
      var different = keyRows ? rowDifferentKeys(keyRows[r]) : rowDifferent(rows[r]);
      if (different && start === null) start = r;
      else if (!different && start !== null) { hunks.push([start, r - 1]); start = null; }
    }
    if (start !== null) hunks.push([start, rows.length - 1]);
    return hunks;
  }

  function complementRanges(text, sameRanges) {
    var len = String(text == null ? '' : text).length, out = [], pos = 0;
    (sameRanges || []).forEach(function (rg) {
      var s = Math.max(pos, rg[0]), e = Math.min(len, rg[1]);
      if (e <= s) return;
      if (s > pos) out.push([pos, s]);
      if (e > pos) pos = e;
    });
    if (pos < len) out.push([pos, len]);
    return out;
  }
  /* v6.26：行内红绿增删——按栏补齐“相同块”的补集，A 红 / B 绿 / C 蓝 */
  function inlineDiffMarks(rows, keyRows, mapping, activeCols) {
    var out = {};
    activeCols.forEach(function (col) { out[col] = {}; });
    var clsOf = activeCols.length >= 3 ? ['cmp-del', 'cmp-add', 'cmp-alt'] : ['cmp-del', 'cmp-add'];
    for (var r = 0; r < rows.length; r++) {
      if (!keyRows || !rowDifferentKeys(keyRows[r])) continue;
      var row = rows[r], present = [];
      for (var p = 0; p < row.length; p++) if (row[p] !== null) present.push(p);
      if (!present.length) continue;
      var vals = present.map(function (pi) { return String(row[pi]); });
      var blocks = vals.length > 1 ? charCommonBlocks(vals) : [];
      for (var vi = 0; vi < present.length; vi++) {
        var pi = present[vi], col = activeCols[pi], text = vals[vi], same = [];
        for (var b = 0; b < blocks.length; b++) {
          var off = vi === 0 ? 0 : blocks[b][vi + 1];
          if (off === undefined) off = 0;
          var st = blocks[b][0] + off;
          if (blocks[b][1] > 0) same.push([st, st + blocks[b][1]]);
        }
        var li = mapping[pi][r];
        if (li < 0) continue;
        out[col][li] = { ranges: complementRanges(text, same), cls: clsOf[Math.min(pi, clsOf.length - 1)] };
      }
    }
    return out;
  }

  function normKey(text) { return String(text).replace(/[\s\u3000\u00a0]+/g, ''); }

  function buildLineIndex(lines) {
    var exact = new Map(), norm = new Map();
    for (var i = 0; i < lines.length; i++) {
      var stripped = trim(lines[i]);
      if (!stripped) continue;
      var arr = exact.get(stripped);
      if (arr) arr.push(i + 1); else exact.set(stripped, [i + 1]);
      var nk = normKey(stripped);
      if (nk) {
        var arr2 = norm.get(nk);
        if (arr2) arr2.push(i + 1); else norm.set(nk, [i + 1]);
      }
    }
    return { exact: exact, norm: norm };
  }

  function pickNearest(cands, hint) {
    var best = cands[0], bd = Math.abs(cands[0] - hint);
    for (var i = 1; i < cands.length; i++) {
      var d = Math.abs(cands[i] - hint);
      if (d < bd) { best = cands[i]; bd = d; }
    }
    return best;
  }

  function mergeAdjacentRanges(ranges) {
    if (!ranges || !ranges.length) return ranges;
    var out = [ranges[0]];
    for (var i = 1; i < ranges.length; i++) {
      var p = out[out.length - 1], c = ranges[i];
      if (c[0] <= p[1]) { if (c[1] > p[1]) p[1] = c[1]; }
      else out.push([c[0], c[1]]);
    }
    return out;
  }

  /* ---------- 导出：TXT / HTML / Word ---------- */
  function buildExportTxt(rows, names, opts) {
    opts = opts || {};
    var no = !!opts.lineNo;
    var out = [(no ? ['行'].concat(names) : names).join('\t')];
    for (var r = 0; r < rows.length; r++) {
      var cells = rows[r].map(function (t) { return t === null ? '' : t; });
      if (no) cells.unshift(String(r + 1));
      out.push(cells.join('\t'));
    }
    return out.join('\n');
  }

  function htmlHighlight(text, ranges, color) {
    text = String(text == null ? '' : text);
    if (!ranges || !ranges.length) return escHtml(text) || '&nbsp;';
    var parts = [], pos = 0;
    for (var i = 0; i < ranges.length; i++) {
      var s = Math.max(pos, ranges[i][0]), e = Math.min(text.length, ranges[i][1]);
      if (e <= s) continue;
      parts.push(escHtml(text.slice(pos, s)));
      parts.push('<span style="background:' + color + ';border-radius:2px">' + escHtml(text.slice(s, e)) + '</span>');
      pos = e;
    }
    parts.push(escHtml(text.slice(pos)));
    return parts.join('') || '&nbsp;';
  }

  function buildExportHtml(rows, names, sameColor, diffColor, opts) {
    sameColor = sameColor || '#FFF1A3';
    diffColor = diffColor || '#FFE2B8';
    opts = opts || {};
    var fs = parseInt(opts.fontSize, 10);
    if (!isFinite(fs)) fs = 13;
    fs = Math.max(12, Math.min(24, fs));
    var no = !!opts.lineNo;
    var out = [
      '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width,initial-scale=1">',
      '<title>文档对比结果</title><style>',
      'body{font-family:"Microsoft YaHei","PingFang SC",system-ui,sans-serif;margin:0;padding:24px;background:#f5f7fa;color:#1f2937}',
      'h3{margin:0 0 6px;font-size:18px}p.note{margin:0 0 16px;color:#64748b;font-size:12px}',
      'table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:' + fs + 'px;background:#fff}',
      'th{background:#1f2937;color:#f8fafc;padding:8px 10px;border:1px solid #334155;text-align:left;font-weight:600}',
      'td{vertical-align:top;padding:5px 10px;border:1px solid #e2e8f0;white-space:pre-wrap;word-break:break-word;line-height:1.55}',
      'td.ln{width:48px;text-align:right;color:#64748b;font-variant-numeric:tabular-nums;background:#f8fafc}',
      'td.diff{background:' + diffColor + ';color:#7c2d12}',
      'tr.same td{background:#fff}',
      '.tag{display:inline-block;font-size:11px;color:#64748b;margin-left:6px;font-weight:400}',
      '@media print{body{background:#fff;padding:0}th{-webkit-print-color-adjust:exact;print-color-adjust:exact}td{-webkit-print-color-adjust:exact;print-color-adjust:exact}}',
      '</style></head><body>',
      '<h3>文档对比结果</h3><p class="note">按标签导出文本口径生成（不含冻结块）；只读对比，原标签内容未被修改。相同文字以底色高亮，差异行淡色标注。</p>',
      '<table><tr>'
    ];
    if (no) out.push('<th>行</th>');
    for (var h = 0; h < names.length; h++) out.push('<th>' + escHtml(names[h]) + '</th>');
    out.push('</tr>');
    var total = names.length;
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var presentAll = true, diffRow = false;
      for (var p = 0; p < total; p++) if (row[p] === null) { presentAll = false; break; }
      if (presentAll) {
        for (var q = 1; q < total; q++) if (row[q] !== row[0]) { diffRow = true; break; }
      } else diffRow = true;
      out.push('<tr' + (diffRow ? '' : ' class="same"') + '>');
      if (no) out.push('<td class="ln">' + (r + 1) + '</td>');
      var hl = [];
      if (presentAll && diffRow) {
        var blks = charCommonBlocks(row);
        for (var b = 0; b < blks.length; b++) {
          for (var c = 0; c < total; c++) {
            var off = c === 0 ? 0 : blks[b][c + 1];
            if (off === undefined) off = 0;
            if (!hl[c]) hl[c] = [];
            var st = blks[b][0] + off;
            hl[c].push([st, st + blks[b][1]]);
          }
        }
      }
      for (var t = 0; t < total; t++) {
        var text = row[t];
        if (text === null) { out.push('<td class="diff"></td>'); continue; }
        var ranges;
        if (presentAll) ranges = diffRow ? (hl[t] || []) : [[0, text.length]];
        else ranges = [];
        out.push('<td' + (diffRow ? ' class="diff"' : '') + '>' + htmlHighlight(text, ranges, sameColor) + '</td>');
      }
      out.push('</tr>');
    }
    out.push('</table></body></html>');
    return out.join('\n');
  }

  function xesc(s) {
    return String(s == null ? '' : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function docxRun(text, bold, color, fontPx) {
    var sz = 17;
    if (fontPx) sz = Math.max(14, Math.min(48, Math.round(parseInt(fontPx, 10) * 1.5) || 21));
    return String(text).split('\n').map(function (seg, i) {
      return (i ? '<w:r><w:br/></w:r>' : '') +
        '<w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:hAnsi="Microsoft YaHei" w:eastAsia="宋体"/>' +
        (bold ? '<w:b/>' : '') + (color ? '<w:color w:val="' + color + '"/>' : '') +
        '<w:sz w:val="' + sz + '"/><w:szCs w:val="' + sz + '"/></w:rPr>' +
        '<w:t xml:space="preserve">' + xesc(seg) + '</w:t></w:r>';
    }).join('');
  }

  /* 生成 WordprocessingML 表格文档：横向 A4、等宽分栏、表头深色并重复表头、差异行按当前配色标注 */
  function buildCompareDocxXml(rows, names, opts) {
    opts = opts || {};
    var lineNo = !!opts.lineNo;
    var fontPx = parseInt(opts.fontSize, 10);
    if (!isFinite(fontPx)) fontPx = 14;
    var diffFill = String(opts.diffFill || 'FFF3E6').replace('#', '');
    var diffText = String(opts.diffText || '7C2D12').replace('#', '');
    var n = names.length + (lineNo ? 1 : 0);
    var cellPct = Math.floor(5000 / Math.max(1, n));
    var border = '<w:tblBorders><w:top w:val="single" w:sz="4" w:color="CBD5E1"/><w:left w:val="single" w:sz="4" w:color="CBD5E1"/><w:bottom w:val="single" w:sz="4" w:color="CBD5E1"/><w:right w:val="single" w:sz="4" w:color="CBD5E1"/><w:insideH w:val="single" w:sz="4" w:color="E2E8F0"/><w:insideV w:val="single" w:sz="4" w:color="E2E8F0"/></w:tblBorders>';
    var out = [];
    out.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
    out.push('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>');
    out.push('<w:p><w:pPr><w:spacing w:after="120"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr><w:t>文档对比结果</w:t></w:r></w:p>');
    out.push('<w:p><w:pPr><w:spacing w:after="160"/></w:pPr>' + docxRun('按标签导出文本口径生成（不含冻结块）；只读对比，原标签内容未被修改。', false, '64748B') + '</w:p>');
    out.push('<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/>' + border + '<w:tblLayout w:type="fixed"/></w:tblPr>');
    out.push('<w:tr><w:trPr><w:tblHeader/></w:trPr>');
    if (lineNo) {
      out.push('<w:tc><w:tcPr><w:tcW w:w="' + cellPct + '" w:type="pct"/><w:shd w:val="clear" w:color="auto" w:fill="1F2937"/></w:tcPr>' +
        '<w:p><w:pPr><w:spacing w:before="40" w:after="40"/></w:pPr>' + docxRun('行', true, 'FFFFFF') + '</w:p></w:tc>');
    }
    for (var h = 0; h < names.length; h++) {
      out.push('<w:tc><w:tcPr><w:tcW w:w="' + cellPct + '" w:type="pct"/><w:shd w:val="clear" w:color="auto" w:fill="1F2937"/></w:tcPr>' +
        '<w:p><w:pPr><w:spacing w:before="40" w:after="40"/></w:pPr>' + docxRun(names[h], true, 'FFFFFF') + '</w:p></w:tc>');
    }
    out.push('</w:tr>');
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r], presentAll = true, diffRow = false;
      for (var p = 0; p < names.length; p++) if (row[p] === null) { presentAll = false; break; }
      if (presentAll) {
        for (var q = 1; q < names.length; q++) if (row[q] !== row[0]) { diffRow = true; break; }
      } else diffRow = true;
      var fill = diffRow ? diffFill : 'FFFFFF';
      out.push('<w:tr>');
      if (lineNo) {
        out.push('<w:tc><w:tcPr><w:tcW w:w="' + cellPct + '" w:type="pct"/><w:shd w:val="clear" w:color="auto" w:fill="' + fill + '"/></w:tcPr>' +
          '<w:p><w:pPr><w:spacing w:before="20" w:after="20" w:line="240" w:lineRule="auto"/></w:pPr>' + docxRun(String(r + 1), false, diffRow ? diffText : '64748B', fontPx) + '</w:p></w:tc>');
      }
      for (var c = 0; c < names.length; c++) {
        var text = row[c] === null ? '' : String(row[c]);
        out.push('<w:tc><w:tcPr><w:tcW w:w="' + cellPct + '" w:type="pct"/><w:shd w:val="clear" w:color="auto" w:fill="' + fill + '"/></w:tcPr>' +
          '<w:p><w:pPr><w:spacing w:before="20" w:after="20" w:line="240" w:lineRule="auto"/></w:pPr>' + docxRun(text, false, diffRow ? diffText : '1F2937', fontPx) + '</w:p></w:tc>');
      }
      out.push('</w:tr>');
    }
    out.push('</w:tbl>');
    out.push('<w:p><w:pPr><w:spacing w:before="160"/></w:pPr>' + docxRun('共 ' + rows.length + ' 行对照 · 由文字切切 v6.26 文档对比生成', false, '94A3B8') + '</w:p>');
    out.push('<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720" w:header="400" w:footer="400" w:gutter="0"/></w:sectPr>');
    out.push('</w:body></w:document>');
    return out.join('');
  }

  function buildCompareDocxParts(rows, names, opts) {
    var doc = buildCompareDocxXml(rows, names, opts);
    var ct = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>';
    var rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>';
    return [
      { name: '[Content_Types].xml', data: ct },
      { name: '_rels/.rels', data: rels },
      { name: 'word/document.xml', data: doc }
    ];
  }

  /* ======================================================================
   * 二、常量 / 主题 / 状态
   * ====================================================================== */
  var ALIGN_MODES = [
    { k: 'first', name: '第一行对齐', hint: '以窗口第一行文字为准，在其它栏找同一行对齐（默认，最直观）' },
    { k: 'diff', name: '差异行对齐', hint: '优先把窗口里最近的一处差异行对齐到相同位置；没差异时退回第一行对齐' },
    { k: 'whole', name: '整篇文档对齐', hint: '按整篇逐行对齐表换算对应行，适合两稿行数差很多（大段插入/删除）' }
  ];
  var THRESHOLDS = [
    { k: '0.35', name: '宽松 0.35' },
    { k: '0.5', name: '标准 0.50' },
    { k: '0.7', name: '严格 0.70' }
  ];
  /* 深色界面配色（背景用低饱和半透明，文字保持高对比） */
  var SAME_COLORS = [
    { k: 'yellow', name: '金黄', bg: 'rgba(250,204,21,.26)', hex: '#FFF1A3' },
    { k: 'green', name: '薄荷', bg: 'rgba(74,222,128,.24)', hex: '#C9F5C0' },
    { k: 'blue', name: '天蓝', bg: 'rgba(96,165,250,.26)', hex: '#CFE8FF' },
    { k: 'pink', name: '樱粉', bg: 'rgba(244,114,182,.25)', hex: '#FFD8E6' },
    { k: 'violet', name: '淡紫', bg: 'rgba(167,139,250,.26)', hex: '#DDD0FF' },
    { k: 'gray', name: '雾灰', bg: 'rgba(148,163,184,.24)', hex: '#E8E8E8' }
  ];
  var CUR_COLORS = [
    { k: 'orange', name: '橙色', soft: 'rgba(249,115,22,.115)', bg: 'rgba(249,115,22,.36)', line: '#fb923c', fg: '#fff5e6', hex: '#FFC46B' },
    { k: 'sky', name: '天蓝', soft: 'rgba(56,189,248,.11)', bg: 'rgba(56,189,248,.34)', line: '#38bdf8', fg: '#e8f8ff', hex: '#7FD8FF' },
    { k: 'violet', name: '紫色', soft: 'rgba(167,139,250,.12)', bg: 'rgba(167,139,250,.36)', line: '#a78bfa', fg: '#f3edff', hex: '#D9C2FF' },
    { k: 'rose', name: '玫红', soft: 'rgba(251,113,133,.11)', bg: 'rgba(251,113,133,.35)', line: '#fb7185', fg: '#ffe9ed', hex: '#FFA3B5' },
    { k: 'grass', name: '草绿', soft: 'rgba(74,222,128,.10)', bg: 'rgba(74,222,128,.32)', line: '#4ade80', fg: '#eafff0', hex: '#A9E7A0' },
    { k: 'gold', name: '亮黄', soft: 'rgba(250,204,21,.10)', bg: 'rgba(250,204,21,.30)', line: '#facc15', fg: '#fffbe6', hex: '#FFD84D' }
  ];

  function defaultPrefs() {
    return {
      sources: ['', '', ''], showThird: false, frozen: [false, false, false],
      diffHl: true, sync: false, wrap: true, align: 'first', threshold: '0.5',
      sameColor: 'yellow', curColor: 'orange', fontSize: CMP_FS_DEFAULT,
      onlyDiff: false, ignore: defaultIgnore(), unitMode: 'line',
      exportOnlyDiff: false, exportLineNo: false
    };
  }
  function loadPrefs() {
    var p = defaultPrefs();
    try {
      var raw = JSON.parse(g.localStorage.getItem(PREFS_KEY) || 'null');
      if (!raw || typeof raw !== 'object') return p;
      if (Array.isArray(raw.sources)) p.sources = [String(raw.sources[0] || ''), String(raw.sources[1] || ''), String(raw.sources[2] || '')];
      if (Array.isArray(raw.frozen)) p.frozen = [!!raw.frozen[0], !!raw.frozen[1], !!raw.frozen[2]];
      p.showThird = !!raw.showThird;
      p.diffHl = raw.diffHl !== false;
      p.sync = !!raw.sync;
      p.wrap = raw.wrap !== false;
      p.onlyDiff = !!raw.onlyDiff;
      p.exportOnlyDiff = !!raw.exportOnlyDiff;
      p.exportLineNo = !!raw.exportLineNo;
      if (raw.align === 'first' || raw.align === 'diff' || raw.align === 'whole') p.align = raw.align;
      if (raw.threshold === '0.35' || raw.threshold === '0.5' || raw.threshold === '0.7') p.threshold = raw.threshold;
      if (raw.unitMode === 'line' || raw.unitMode === 'sentence' || raw.unitMode === 'paragraph') p.unitMode = raw.unitMode;
      if (raw.ignore && typeof raw.ignore === 'object') {
        IGNORE_KEYS.forEach(function (k) { if (raw.ignore[k] === true) p.ignore[k] = true; });
      }
      if (SAME_COLORS.some(function (c) { return c.k === raw.sameColor; })) p.sameColor = raw.sameColor;
      if (CUR_COLORS.some(function (c) { return c.k === raw.curColor; })) p.curColor = raw.curColor;
      var fs = parseInt(raw.fontSize, 10);
      if (isFinite(fs)) p.fontSize = Math.max(CMP_FS_MIN, Math.min(CMP_FS_MAX, fs));
    } catch (e) {}
    return p;
  }
  function savePrefs() {
    try {
      g.localStorage.setItem(PREFS_KEY, JSON.stringify({
        sources: ST.sources, showThird: ST.showThird, frozen: ST.frozen,
        diffHl: ST.diffHl, sync: ST.sync, wrap: ST.wrap,
        align: ST.align, threshold: ST.threshold, sameColor: ST.sameColor, curColor: ST.curColor,
        fontSize: ST.fontSize, onlyDiff: !!ST.onlyDiff,
        ignore: ST.ignore || defaultIgnore(), unitMode: ST.unitMode || 'line',
        exportOnlyDiff: !!ST.exportOnlyDiff, exportLineNo: !!ST.exportLineNo
      }));
    } catch (e) {}
  }
  function colorOf(list, key) {
    for (var i = 0; i < list.length; i++) if (list[i].k === key) return list[i];
    return list[0];
  }

  var ST = {
    inited: false, open: false, dom: null,
    prefs: loadPrefs(),
    sources: ['', '', ''], showThird: false, frozen: [false, false, false],
    diffHl: true, sync: false, wrap: true,
    align: 'first', threshold: '0.5',
    sameColor: 'yellow', curColor: 'orange', fontSize: CMP_FS_DEFAULT,
    onlyDiff: false, ignore: defaultIgnore(), unitMode: 'line',
    exportOnlyDiff: false, exportLineNo: false,
    docs: [], docMap: {}, currentId: '',
    result: null, plan: null, busy: false, dirty: false,
    focusHunk: -1, windowHunks: [], focusEls: [], focusMarkers: [],
    anchor: null, syncing: false, syncTimer: 0, winTimer: 0, suppressUntil: 0,
    lastTop: {}, pop: '', importPoll: 0, importDeadline: 0, gen: 0,
    reviewed: {}, reviewSig: '', reviewStore: null,
    anchors: [], alignPick: null, alignPickEls: [], manualAlign: false,
    editCol: -1, editState: null, editDirty: false,
    stale: false, staleInfo: '', sourceSnaps: {}, srcPoll: 0,
    progress: { running: false, pct: 0, text: '' },
    search: { q: '', matches: [], idx: -1 },
    searchEls: [], onlyCardEls: {}
  };

  function setPrefsToState() {
    var p = ST.prefs;
    ST.sources = ['', '', ''];
    for (var i = 0; i < 3; i++) ST.sources[i] = p.sources[i] || '';
    ST.showThird = !!p.showThird;
    ST.frozen = [!!p.frozen[0], !!p.frozen[1], !!p.frozen[2]];
    ST.diffHl = p.diffHl; ST.sync = p.sync; ST.wrap = p.wrap;
    ST.align = p.align; ST.threshold = p.threshold;
    ST.sameColor = p.sameColor; ST.curColor = p.curColor;
    ST.fontSize = p.fontSize;
    ST.onlyDiff = !!p.onlyDiff;
    ST.ignore = defaultIgnore();
    IGNORE_KEYS.forEach(function (k) { ST.ignore[k] = !!(p.ignore && p.ignore[k]); });
    ST.unitMode = p.unitMode || 'line';
    ST.exportOnlyDiff = !!p.exportOnlyDiff;
    ST.exportLineNo = !!p.exportLineNo;
  }

  /* ======================================================================
   * 三、样式
   * ====================================================================== */
  /* v6.29：文档对比主题配色（默认青岚夜沿用原样式；body.ui-themed 存在时才生效） */
  var CMP_THEME_CSS = [
    'body.ui-themed .cmp-mask{background:var(--t-glass);}',
    'body.ui-themed .cmp-shell{background:linear-gradient(180deg,var(--t-modal-1),var(--t-modal-2));border-color:var(--t-border-strong);box-shadow:0 30px 70px -30px var(--t-paper-shadow),0 0 0 1px var(--t-hair);color:var(--t-text);}',
    'html[data-ui-theme="paper"] body.ui-themed .cmp-shell,html[data-ui-theme="sage"] body.ui-themed .cmp-shell{--cmp-same:rgba(234,179,8,.26);--cmp-cur-soft:rgba(234,88,12,.085);--cmp-cur:rgba(234,88,12,.22);--cmp-cur-line:#ea580c;--cmp-cur-fg:#431407;}',
    'body.ui-themed .cmp-top{background:linear-gradient(90deg,var(--t-header-1) 0%,var(--t-header-2) 65%,var(--t-side-2) 100%);border-bottom-color:var(--t-line);}',
    'body.ui-themed .cmp-logo{background:linear-gradient(135deg,rgba(var(--t-accent-rgb),.22),rgba(var(--t-accent2-rgb),.12));border-color:rgba(var(--t-accent-rgb),.35);color:var(--t-accent-text);}',
    'body.ui-themed .cmp-brand b{color:var(--t-text);}',
    'body.ui-themed .cmp-brand small{color:var(--t-dim);}',
    'body.ui-themed .cmp-ghost{border-color:var(--t-line);background:var(--t-btn-2);color:var(--t-text-2);}',
    'body.ui-themed .cmp-ghost:hover{border-color:var(--t-border-btn-h);background:var(--t-btn-h2);color:var(--t-text);}',
    'body.ui-themed .cmp-close{border-color:var(--t-err-bd);background:var(--t-err-bg);color:var(--t-err-fg);}',
    'body.ui-themed .cmp-close:hover{background:var(--t-err-bd);border-color:var(--t-err-fg);color:var(--t-text);}',
    'body.ui-themed .cmp-setup{background:var(--t-panel2);border-bottom-color:var(--t-line);}',
    'body.ui-themed .cmp-src{border-color:var(--t-line);background:linear-gradient(180deg,var(--t-card-soft),var(--t-input));}',
    'body.ui-themed .cmp-src:hover{border-color:var(--t-border-strong);}',
    'body.ui-themed .cmp-src.frozen{border-color:var(--t-warn-bd);background:linear-gradient(180deg,var(--t-panel2),var(--t-input));}',
    'body.ui-themed .cmp-badge{color:var(--t-toast-ico-ink);}',
    'body.ui-themed .cmp-badge.a{background:linear-gradient(135deg,var(--t-accent),var(--t-accent2));}',
    'body.ui-themed .cmp-badge.b{background:linear-gradient(135deg,var(--t-accent2),var(--t-third));}',
    'body.ui-themed .cmp-badge.c{background:linear-gradient(135deg,var(--t-third),var(--t-accent));}',
    'body.ui-themed .cmp-sel{background:var(--t-input);color:var(--t-text);border-color:var(--t-line);}',
    'body.ui-themed .cmp-sel:focus{border-color:var(--t-accent);box-shadow:0 0 0 2px rgba(var(--t-accent-rgb),.15);}',
    'body.ui-themed .cmp-src-meta{color:var(--t-dim);}',
    'body.ui-themed .cmp-src-x{border-color:var(--t-line);color:var(--t-dim);background:var(--t-btn-2);}',
    'body.ui-themed .cmp-src-x:hover{background:var(--t-err-bg);border-color:var(--t-err-bd);color:var(--t-err-fg);}',
    'body.ui-themed .cmp-add3{border-color:rgba(var(--t-accent-rgb),.5);background:rgba(var(--t-accent-rgb),.05);color:var(--t-accent-text);}',
    'body.ui-themed .cmp-add3:hover{background:rgba(var(--t-accent-rgb),.1);border-color:var(--t-accent);}',
    'body.ui-themed .cmp-primary{border-color:var(--t-accent);background:linear-gradient(135deg,var(--t-accent),var(--t-accent2));color:var(--t-toast-ico-ink);box-shadow:0 4px 14px -4px rgba(var(--t-accent-rgb),.45);}',
    'body.ui-themed .cmp-primary.dirty{background:linear-gradient(135deg,#d97706,#b45309);border-color:#d97706;color:#fff;box-shadow:0 4px 14px -4px rgba(217,119,6,.35);}',
    /* v6.33：比较弹窗主按钮 hover 必须保留主题渐变，否则被通用按钮 hover 覆盖成浅底白字 */
    'html[data-ui-theme] body button.cmp-primary:hover:not(:disabled){background:linear-gradient(135deg,var(--t-accent),var(--t-accent2));border-color:var(--t-accent);color:var(--t-toast-ico-ink);filter:brightness(1.08);box-shadow:0 6px 18px -6px rgba(var(--t-accent-rgb),.55);}',
    'html[data-ui-theme="paper"] body button.cmp-primary:hover:not(:disabled),html[data-ui-theme="sage"] body button.cmp-primary:hover:not(:disabled){background:linear-gradient(135deg,var(--t-accent),var(--t-accent-text));border-color:var(--t-accent);color:#fff;filter:brightness(1.03);box-shadow:0 6px 18px -6px rgba(var(--t-accent-rgb),.55);}',
    'html[data-ui-theme] body button.cmp-primary.dirty:hover:not(:disabled){background:linear-gradient(135deg,#d97706,#b45309);border-color:#d97706;color:#fff;filter:brightness(1.06);box-shadow:0 6px 18px -6px rgba(217,119,6,.45);}',
    'body.ui-themed .cmp-toolbar{background:var(--t-side-2);border-bottom-color:var(--t-line);}',
    'body.ui-themed .cmp-btn{border-color:var(--t-line);background:var(--t-btn-2);color:var(--t-text-2);}',
    'body.ui-themed .cmp-btn:hover:not(:disabled){border-color:var(--t-border-btn-h);background:var(--t-btn-h2);color:var(--t-text);}',
    'body.ui-themed .cmp-btn.accent{border-color:rgba(var(--t-accent-rgb),.4);color:var(--t-accent-text);background:rgba(var(--t-accent-rgb),.07);}',
    'body.ui-themed .cmp-btn.accent:hover:not(:disabled){background:rgba(var(--t-accent-rgb),.16);}',
    'body.ui-themed .cmp-toggle{border-color:var(--t-line);background:var(--t-input);color:var(--t-dim);}',
    'body.ui-themed .cmp-toggle.on{border-color:rgba(var(--t-accent-rgb),.5);background:rgba(var(--t-accent-rgb),.12);color:var(--t-accent-text);}',
    'body.ui-themed .cmp-lab{color:var(--t-dim);}',
    'body.ui-themed .cmp-fs-val{color:var(--t-text-2);}',
    'body.ui-themed .cmp-mini-sel{background:var(--t-input);color:var(--t-text);border-color:var(--t-line);}',
    'body.ui-themed .cmp-mini-sel:focus{border-color:var(--t-accent);}',
    'body.ui-themed .cmp-pill{border-color:var(--t-line);background:var(--t-input);color:var(--t-text-2);}',
    'body.ui-themed .cmp-pill.dim{color:var(--t-dim);border-color:var(--t-line);}',
    'body.ui-themed .cmp-pill.ok{border-color:var(--t-ok-bd);color:var(--t-ok-fg);background:var(--t-ok-bg);}',
    'body.ui-themed .cmp-pill.warn{border-color:var(--t-warn-bd);color:var(--t-warn-fg);background:var(--t-warn-bg);}',
    'body.ui-themed .cmp-stage{background:var(--t-canvas);}',
    'body.ui-themed .cmp-panes{background:var(--t-line);}',
    'body.ui-themed .cmp-pane{background:var(--t-panel);}',
    'body.ui-themed .cmp-pane.cmp-frozen{background:var(--t-panel2);}',
    'body.ui-themed .cmp-pane-hd{background:linear-gradient(180deg,var(--t-header-1),var(--t-header-2));border-bottom-color:var(--t-line);}',
    'body.ui-themed .cmp-pane-hd .cmp-name{color:var(--t-text);}',
    'body.ui-themed .cmp-pane-meta{color:var(--t-dim);}',
    'body.ui-themed .cmp-lock{border-color:var(--t-line);background:var(--t-btn-2);color:var(--t-text-2);}',
    'body.ui-themed .cmp-lock:hover{border-color:var(--t-border-btn-h);color:var(--t-text);}',
    'body.ui-themed .cmp-lock.on{border-color:var(--t-err-bd);background:var(--t-err-bg);color:var(--t-err-fg);}',
    'body.ui-themed .cmp-pane-body{scrollbar-color:var(--t-scroll) var(--t-bg);}',
    'body.ui-themed .cmp-pane-body::-webkit-scrollbar-track{background:var(--t-bg);}',
    'body.ui-themed .cmp-pane-body::-webkit-scrollbar-thumb{background:var(--t-scroll);border-color:var(--t-bg);}',
    'body.ui-themed .cmp-pane-body::-webkit-scrollbar-thumb:hover{background:var(--t-scroll-h);}',
    'body.ui-themed .cmp-ln{color:var(--t-faint);}',
    'body.ui-themed .cmp-tx{color:var(--t-text);}',
    'body.ui-themed .cmp-hl-off .cmp-line.cmp-diff .cmp-tx{color:var(--t-text);}',
    'body.ui-themed .cmp-hl-off .cmp-line.cmp-focus .cmp-tx{color:var(--t-text);}',
    'body.ui-themed .cmp-mk.cur{background:var(--t-text);}',
    'body.ui-themed .cmp-empty{color:var(--t-dim);background:radial-gradient(ellipse at 50% 42%,rgba(var(--t-accent-rgb),.07),transparent 62%),var(--t-bg);}',
    'body.ui-themed .cmp-empty .ico{background:var(--t-input);border-color:var(--t-line);color:var(--t-accent-text);}',
    'body.ui-themed .cmp-empty h5{color:var(--t-text);}',
    'body.ui-themed .cmp-empty p{color:var(--t-dim);}',
    'body.ui-themed .cmp-spin{border-color:var(--t-line);border-top-color:var(--t-accent);}',
    'body.ui-themed .cmp-status{background:var(--t-side-2);border-top-color:var(--t-line);color:var(--t-dim);}',
    'body.ui-themed .cmp-status .keys{color:var(--t-faint);}',
    'body.ui-themed .cmp-pop{border-color:var(--t-border-strong);background:var(--t-modal-1);box-shadow:0 18px 48px -18px var(--t-paper-shadow);}',
    'body.ui-themed .cmp-pop-t{color:var(--t-dim);border-bottom-color:var(--t-line);}',
    'body.ui-themed .cmp-pop-t small{color:var(--t-faint);}',
    'body.ui-themed .cmp-pop button.pop-item{color:var(--t-text-2);background:transparent;border-color:transparent;}',
    'body.ui-themed .cmp-pop button.pop-item:hover{background:rgba(var(--t-accent-rgb),.1);border-color:var(--t-line);color:var(--t-text);}',
    'body.ui-themed .cmp-pop button.pop-item small{color:var(--t-dim);}',
    'body.ui-themed .cmp-pop .pop-note{color:var(--t-faint);}',
    'body.ui-themed .cmp-color-grp .gl{color:var(--t-dim);}',
    'body.ui-themed .cmp-swatch{border-color:var(--t-line);background:var(--t-input);color:var(--t-text-2);}',
    'body.ui-themed .cmp-swatch:hover{border-color:var(--t-border-btn-h);color:var(--t-text);}',
    'body.ui-themed .cmp-swatch.on{border-color:var(--t-accent);background:rgba(var(--t-accent-rgb),.12);color:var(--t-accent-text);}',
    'body.ui-themed .cmp-help-pop h6{color:var(--t-text);}',
    'body.ui-themed .cmp-help-pop p{color:var(--t-dim);}',
    'body.ui-themed .cmp-help-pop kbd{border-color:var(--t-line);background:var(--t-input);color:var(--t-text-2);}',
    'body.ui-themed .cmp-diffrange.cmp-del{background:var(--t-del-strong);color:var(--t-del-strong-fg);}',
    'body.ui-themed .cmp-diffrange.cmp-add{background:var(--t-add-strong);color:var(--t-add-strong-fg);}',
    'body.ui-themed .cmp-diffrange.cmp-alt{background:var(--t-alt-strong);color:var(--t-alt-strong-fg);}',
    'body.ui-themed .cmp-search{background:var(--t-input);color:var(--t-text);border-color:var(--t-line);}',
    'body.ui-themed .cmp-search:focus{border-color:var(--t-accent);box-shadow:0 0 0 2px rgba(var(--t-accent-rgb),.15);}',
    'body.ui-themed .cmp-search-cnt{color:var(--t-dim);}',
    'body.ui-themed .cmp-line.cmp-search-hit .cmp-tx{box-shadow:inset 0 -2px 0 var(--t-find-line);}',
    'body.ui-themed .cmp-line.cmp-search-cur .cmp-tx{background:var(--t-find-bg)!important;color:var(--t-find-fg)!important;box-shadow:inset 3px 0 0 var(--t-find-line)!important;}',
    'body.ui-themed .cmp-line.cmp-pick .cmp-tx{background:var(--t-pick-bg)!important;color:var(--t-text)!important;box-shadow:inset 3px 0 0 var(--t-pick-line)!important;}',
    'body.ui-themed .cmp-line.cmp-anchor .cmp-tx{box-shadow:inset 3px 0 0 var(--t-ok-fg);}',
    'body.ui-themed .cmp-ign-row{color:var(--t-text-2);}',
    'body.ui-themed .cmp-ign-row:hover{background:var(--t-hover);}',
    'body.ui-themed .cmp-ign-row small{color:var(--t-dim);}',
    'body.ui-themed .cmp-stale{background:var(--t-warn-bg);border-bottom-color:var(--t-warn-bd);color:var(--t-warn-fg);}',
    'body.ui-themed .cmp-prog{background:var(--t-glass);}',
    'body.ui-themed .cmp-prog-box{border-color:var(--t-border-strong);background:var(--t-modal-1);box-shadow:0 22px 60px -22px var(--t-paper-shadow);}',
    'body.ui-themed .cmp-prog-t{color:var(--t-text);}',
    'body.ui-themed .cmp-prog-bar{background:var(--t-panel2);}',
    'body.ui-themed .cmp-prog-bar i{background:linear-gradient(90deg,var(--t-accent),var(--t-accent2));}',
    'body.ui-themed .cmp-prog-row{color:var(--t-dim);}',
    'body.ui-themed .cmp-prog-row button{border-color:var(--t-err-bd);background:var(--t-err-bg);color:var(--t-err-fg);}',
    'body.ui-themed .cmp-only{background:var(--t-bg);}',
    'body.ui-themed .cmp-only-head{color:var(--t-dim);}',
    'body.ui-themed .cmp-only-head b{color:var(--t-text);}',
    'body.ui-themed .cmp-only-prog{border-color:var(--t-line);background:var(--t-input);color:var(--t-accent-text);}',
    'body.ui-themed .cmp-ocard{border-color:var(--t-line);background:var(--t-card-soft);}',
    'body.ui-themed .cmp-ocard.cur{border-color:var(--t-warn-bd);box-shadow:0 0 0 1px var(--t-warn-bg);}',
    'body.ui-themed .cmp-ocard-hd{background:var(--t-panel2);border-bottom-color:var(--t-line);color:var(--t-dim);}',
    'body.ui-themed .cmp-ocard-hd .idx{color:var(--t-warn-fg);}',
    'body.ui-themed .cmp-ocard-hd label{color:var(--t-ok-fg);}',
    'body.ui-themed .cmp-ocard-hd button{border-color:var(--t-line);background:var(--t-btn-2);color:var(--t-text-2);}',
    'body.ui-themed .cmp-ocard-grid{background:var(--t-line);}',
    'body.ui-themed .cmp-ocard-col{background:var(--t-panel);}',
    'body.ui-themed .cmp-ocard-col .cn{color:var(--t-faint);}',
    'body.ui-themed .cmp-ocard-line{color:var(--t-text);}',
    'body.ui-themed .cmp-ocard-line.none{color:var(--t-faint);}',
    'body.ui-themed .cmp-editlock{border-color:var(--t-line);background:var(--t-btn-2);color:var(--t-text-2);}',
    'body.ui-themed .cmp-editlock:hover{border-color:var(--t-border-btn-h);color:var(--t-text);}',
    'body.ui-themed .cmp-editlock.unlocked{border-color:var(--t-warn-bd);background:var(--t-warn-bg);color:var(--t-warn-fg);}',
    'body.ui-themed .cmp-pane.cmp-editing{box-shadow:inset 0 0 0 1px var(--t-warn-bd);}',
    'body.ui-themed .cmp-editbar{background:var(--t-warn-bg);border-bottom-color:var(--t-warn-bd);color:var(--t-warn-fg);}',
    'body.ui-themed .cmp-editbar button{border-color:var(--t-line);background:var(--t-btn-2);color:var(--t-text-2);}',
    'body.ui-themed .cmp-editbar button.save{border-color:rgba(var(--t-accent-rgb),.55);background:rgba(var(--t-accent-rgb),.14);color:var(--t-accent-text);}',
    'body.ui-themed .cmp-editunit{border-color:var(--t-line);background:var(--t-card-soft);}',
    'body.ui-themed .cmp-editunit.del{border-color:var(--t-err-bd);}',
    'body.ui-themed .cmp-editunit.add{border-color:rgba(var(--t-accent-rgb),.45);background:rgba(var(--t-accent-rgb),.05);}',
    'body.ui-themed .cmp-editunit-hd{color:var(--t-dim);}',
    'body.ui-themed .cmp-editunit-hd b{color:var(--t-text);}',
    'body.ui-themed .cmp-editunit-hd button{border-color:var(--t-line);background:var(--t-btn-2);color:var(--t-text-2);}',
    'body.ui-themed .cmp-editunit-hd button.delb{border-color:var(--t-err-bd);color:var(--t-err-fg);}',
    'body.ui-themed .cmp-editunit textarea{background:var(--t-input);color:var(--t-text);border-color:var(--t-line);}',
    'body.ui-themed .cmp-editunit textarea:focus{border-color:var(--t-accent);box-shadow:0 0 0 2px rgba(var(--t-accent-rgb),.14);}',
    'body.ui-themed .cmp-editunit.del textarea{color:var(--t-faint);}',
    'body.ui-themed .cmp-edit-add{border-color:rgba(var(--t-accent-rgb),.5);background:rgba(var(--t-accent-rgb),.05);color:var(--t-accent-text);}',
    'body.ui-themed .cmp-edit-add:hover{background:rgba(var(--t-accent-rgb),.12);}',
    'body.ui-themed .cmp-edit-note{color:var(--t-dim);}'
  ].join('\n');
  var CSS_TEXT = [
    '.cmp-mask{position:fixed;inset:0;z-index:420;display:none;align-items:center;justify-content:center;background:rgba(3,7,12,.72);backdrop-filter:blur(5px);-webkit-backdrop-filter:blur(5px);padding:12px;box-sizing:border-box;font-family:"Microsoft YaHei UI","Microsoft YaHei","PingFang SC",system-ui,sans-serif;}',
    '.cmp-mask.on{display:flex;}',
    '.cmp-shell{position:relative;display:flex;flex-direction:column;width:100%;height:100%;max-width:1880px;max-height:100%;background:linear-gradient(180deg,#101822 0%,#0b1118 100%);border:1px solid #26384a;border-radius:16px;box-shadow:0 30px 90px rgba(0,0,0,.62),0 0 0 1px rgba(45,212,191,.05);color:#e6edf5;overflow:hidden;font-size:12.5px;--cmp-same:rgba(250,204,21,.26);--cmp-cur-soft:rgba(249,115,22,.115);--cmp-cur:rgba(249,115,22,.36);--cmp-cur-line:#fb923c;--cmp-cur-fg:#fff5e6;}',
    '.cmp-top{display:flex;align-items:center;gap:12px;padding:11px 16px;background:linear-gradient(90deg,#132030 0%,#0f1924 65%,#0d1620 100%);border-bottom:1px solid #1f3040;flex:0 0 auto;}',
    '.cmp-brand{display:flex;align-items:center;gap:10px;min-width:0;}',
    '.cmp-logo{width:34px;height:34px;border-radius:10px;display:grid;place-items:center;background:linear-gradient(135deg,rgba(45,212,191,.22),rgba(56,189,248,.12));border:1px solid rgba(45,212,191,.35);color:#5eead4;font-size:17px;font-weight:700;flex:0 0 auto;}',
    '.cmp-brand b{display:block;font-size:15px;letter-spacing:.4px;color:#f1f5fb;line-height:1.2;}',
    '.cmp-brand small{display:block;font-size:11px;color:#7d92a8;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.cmp-top-sp{flex:1 1 auto;}',
    '.cmp-ghost{padding:5px 10px;border-radius:8px;border:1px solid #2a3d50;background:#131f2b;color:#a9bccf;font-size:12px;cursor:pointer;transition:.15s;line-height:1.4;}',
    '.cmp-ghost:hover{border-color:#3d5a72;color:#e6f2fb;background:#182838;}',
    '.cmp-close{width:30px;height:30px;padding:0;border-radius:9px;border:1px solid #3a2c32;background:rgba(248,113,113,.08);color:#fca5a5;font-size:13px;cursor:pointer;}',
    '.cmp-close:hover{background:rgba(248,113,113,.2);border-color:rgba(248,113,113,.5);color:#fff;}',
    '.cmp-setup{display:flex;gap:10px;align-items:stretch;padding:10px 14px;background:#0d151e;border-bottom:1px solid #1c2b3a;flex:0 0 auto;}',
    '.cmp-src-row{display:flex;gap:8px;flex:1 1 auto;min-width:0;align-items:stretch;flex-wrap:wrap;}',
    '.cmp-src{position:relative;display:flex;align-items:center;gap:8px;min-width:230px;flex:1 1 260px;max-width:520px;padding:6px 9px;border-radius:10px;border:1px solid #243648;background:linear-gradient(180deg,#111c27,#0e1721);transition:.15s;}',
    '.cmp-src:hover{border-color:#365068;}',
    '.cmp-src.frozen{border-color:#4a3438;background:linear-gradient(180deg,#1b1418,#120f13);}',
    '.cmp-badge{flex:0 0 auto;width:22px;height:22px;border-radius:7px;display:grid;place-items:center;font-size:11px;font-weight:800;color:#04121a;letter-spacing:0;}',
    '.cmp-badge.a{background:linear-gradient(135deg,#2dd4bf,#14b8a6);}',
    '.cmp-badge.b{background:linear-gradient(135deg,#60a5fa,#3b82f6);}',
    '.cmp-badge.c{background:linear-gradient(135deg,#c084fc,#a855f7);}',
    '.cmp-src-main{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1 1 auto;}',
    '.cmp-sel{width:100%;min-width:0;background:#0a121a;color:#e6edf5;border:1px solid #2a3f53;border-radius:7px;padding:4px 7px;font-size:12px;outline:none;cursor:pointer;}',
    '.cmp-sel:focus{border-color:#2dd4bf;box-shadow:0 0 0 2px rgba(45,212,191,.15);}',
    '.cmp-src-meta{font-size:10.5px;color:#71879d;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-left:2px;min-height:14px;}',
    '.cmp-src-x{flex:0 0 auto;width:22px;height:22px;border-radius:6px;border:1px solid #3d3038;background:transparent;color:#d6a4ad;cursor:pointer;font-size:11px;padding:0;}',
    '.cmp-src-x:hover{background:rgba(248,113,113,.15);color:#fff;}',
    '.cmp-add3{display:flex;align-items:center;gap:6px;padding:0 12px;border-radius:10px;border:1px dashed #31506a;background:rgba(45,212,191,.04);color:#7dd3c8;font-size:12px;cursor:pointer;white-space:nowrap;}',
    '.cmp-add3:hover{background:rgba(45,212,191,.1);border-color:#2dd4bf;}',
    '.cmp-add3:disabled{opacity:.42;cursor:not-allowed;}',
    '.cmp-setup-side{display:flex;flex-direction:column;gap:6px;flex:0 0 auto;justify-content:center;min-width:118px;}',
    '.cmp-primary{padding:8px 14px;border-radius:9px;border:1px solid rgba(45,212,191,.6);background:linear-gradient(135deg,#14b8a6,#0d9488);color:#fff;font-size:13px;font-weight:700;cursor:pointer;box-shadow:0 4px 14px rgba(20,184,166,.24);transition:.15s;white-space:nowrap;}',
    '.cmp-primary:hover{filter:brightness(1.08);}',
    '.cmp-primary:disabled{opacity:.55;cursor:wait;filter:none;}',
    '.cmp-primary.dirty{background:linear-gradient(135deg,#f59e0b,#d97706);border-color:rgba(245,158,11,.65);box-shadow:0 4px 14px rgba(245,158,11,.22);}',
    '.cmp-toolbar{display:flex;align-items:center;gap:8px;padding:7px 14px;background:#0c141d;border-bottom:1px solid #1b2a38;flex-wrap:wrap;flex:0 0 auto;min-height:40px;box-sizing:border-box;position:relative;z-index:3;}',
    '.cmp-tg{display:flex;align-items:center;gap:6px;flex-wrap:wrap;}',
    '.cmp-sp{flex:1 1 auto;min-width:4px;}',
    '.cmp-btn{padding:4px 10px;border-radius:8px;border:1px solid #2b3f53;background:#111c27;color:#cfe0ee;font-size:12px;cursor:pointer;transition:.15s;white-space:nowrap;line-height:1.35;}',
    '.cmp-btn:hover:not(:disabled){border-color:#43617c;background:#162636;color:#fff;}',
    '.cmp-btn:disabled{opacity:.4;cursor:not-allowed;}',
    '.cmp-btn.accent{border-color:rgba(45,212,191,.4);color:#5eead4;background:rgba(45,212,191,.07);}',
    '.cmp-btn.accent:hover:not(:disabled){background:rgba(45,212,191,.16);}',
    '.cmp-toggle{padding:4px 9px;border-radius:8px;border:1px solid #2a3d50;background:#101a24;color:#8da3b8;font-size:11.5px;cursor:pointer;white-space:nowrap;line-height:1.35;}',
    '.cmp-toggle.on{border-color:rgba(45,212,191,.5);background:rgba(45,212,191,.12);color:#7de8dc;}',
    '.cmp-toggle:disabled{opacity:.4;cursor:not-allowed;}',
    '.cmp-lab{font-size:11px;color:#70869c;margin-left:2px;}',
    '.cmp-fsgrp{align-items:center;gap:5px;white-space:nowrap;}',
    '.cmp-fs-range{width:84px;height:16px;margin:0;accent-color:#2dd4bf;cursor:pointer;}',
    '.cmp-fs-val{min-width:34px;text-align:right;font-size:11px;color:#d7e6f2;font-variant-numeric:tabular-nums;}',
    '.cmp-mini-sel{background:#0b131b;color:#cfe0ee;border:1px solid #2a3f53;border-radius:7px;padding:4px 5px;font-size:11.5px;outline:none;cursor:pointer;max-width:112px;}',
    '.cmp-mini-sel:focus{border-color:#2dd4bf;}',
    '.cmp-pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:99px;border:1px solid #24384b;background:#0d1822;color:#b8cbdc;font-size:11.5px;white-space:nowrap;line-height:1.5;}',
    '.cmp-pill.dim{color:#7c93a9;border-color:#1d2f40;}',
    '.cmp-pill.ok{border-color:rgba(52,211,153,.4);color:#6ee7b7;background:rgba(52,211,153,.08);}',
    '.cmp-pill.warn{border-color:rgba(251,191,36,.4);color:#fcd34d;background:rgba(251,191,36,.08);}',
    '.cmp-stage{position:relative;flex:1 1 auto;min-height:0;display:flex;background:#0a1017;overflow:hidden;}',
    '.cmp-panes{display:grid;gap:1px;width:100%;height:100%;background:#1a2836;min-height:0;}',
    '.cmp-pane{position:relative;display:flex;flex-direction:column;min-width:0;min-height:0;background:#0b121a;}',
    '.cmp-pane.cmp-frozen{background:#0e1014;}',
    '.cmp-pane-hd{display:flex;align-items:center;gap:7px;padding:6px 10px;background:linear-gradient(180deg,#111d29,#0d1721);border-bottom:1px solid #1d2e3f;flex:0 0 auto;min-height:30px;box-sizing:border-box;}',
    '.cmp-pane-hd .cmp-name{font-size:12px;font-weight:600;color:#e2edf7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:46%;}',
    '.cmp-pane-meta{font-size:10.5px;color:#70869c;white-space:nowrap;}',
    '.cmp-pane-sp{flex:1 1 auto;}',
    '.cmp-lock{display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:7px;border:1px solid #2a3f53;background:#101b26;color:#93a9be;font-size:11px;cursor:pointer;white-space:nowrap;}',
    '.cmp-lock:hover{border-color:#46647f;color:#e6f2fb;}',
    '.cmp-lock.on{border-color:rgba(248,113,113,.5);background:rgba(248,113,113,.14);color:#fecaca;}',
    '.cmp-pane-body{position:relative;flex:1 1 auto;min-height:0;overflow:auto;padding:6px 22px 24px 6px;scrollbar-color:#2a4054 #0a1118;scrollbar-width:thin;outline:none;}',
    '.cmp-pane-body::-webkit-scrollbar{width:10px;height:10px;}',
    '.cmp-pane-body::-webkit-scrollbar-track{background:#0a1118;}',
    '.cmp-pane-body::-webkit-scrollbar-thumb{background:#263b4f;border-radius:6px;border:2px solid #0a1118;}',
    '.cmp-pane-body::-webkit-scrollbar-thumb:hover{background:#365370;}',
    '.cmp-lines{position:relative;min-width:max-content;font-family:"Cascadia Mono","Consolas","Microsoft YaHei UI",monospace;font-size:var(--cmp-fs,14px);line-height:1.62;}',
    '.cmp-line{display:flex;align-items:flex-start;min-height:20px;border-radius:4px;}',
    '.cmp-ln{flex:0 0 42px;text-align:right;padding-right:9px;color:#3f556b;user-select:none;-webkit-user-select:none;font-size:calc(var(--cmp-fs,14px) - 2px);line-height:1.8;font-variant-numeric:tabular-nums;}',
    '.cmp-tx{flex:1 1 auto;min-width:0;white-space:pre;color:#d6e2ee;padding:0 4px;border-radius:3px;}',
    '.cmp-wrap-on .cmp-tx{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;}',
    '.cmp-wrap-on .cmp-lines{min-width:0;width:100%;}',
    '.cmp-same{background:var(--cmp-same);border-radius:2px;}',
    '.cmp-line.cmp-diff .cmp-tx{background:var(--cmp-cur-soft);}',
    '.cmp-line.cmp-focus .cmp-tx{background:var(--cmp-cur);color:var(--cmp-cur-fg);text-decoration:underline;text-decoration-color:var(--cmp-cur-line);text-decoration-thickness:2px;text-underline-offset:3px;box-shadow:inset 3px 0 0 var(--cmp-cur-line);}',
    '.cmp-hl-off .cmp-line.cmp-diff .cmp-tx{background:transparent;box-shadow:none;text-decoration:none;color:#d6e2ee;}',
    '.cmp-hl-off .cmp-line.cmp-focus .cmp-tx{background:transparent;color:#fff;box-shadow:inset 3px 0 0 var(--cmp-cur-line);text-decoration:none;}',
    '.cmp-frozen .cmp-lines{opacity:.74;}',
    '.cmp-mini{position:absolute;top:42px;right:4px;bottom:10px;width:8px;pointer-events:none;z-index:2;}',
    '.cmp-mk{position:absolute;left:0;width:8px;height:4px;min-height:3px;border:0;border-radius:3px;padding:0;background:var(--cmp-cur-line);opacity:.72;cursor:pointer;pointer-events:auto;transition:opacity .12s,transform .12s;}',
    '.cmp-mk:hover{opacity:1;transform:scaleX(1.25);}',
    '.cmp-mk.cur{background:#fff;opacity:1;height:6px;box-shadow:0 0 0 1px var(--cmp-cur-line),0 0 8px var(--cmp-cur-line);}',
    '.cmp-empty{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:30px;text-align:center;color:#8fa5ba;background:radial-gradient(ellipse at 50% 42%,rgba(45,212,191,.07),transparent 62%),#0a1017;}',
    '.cmp-empty .ico{width:54px;height:54px;border-radius:16px;display:grid;place-items:center;font-size:25px;background:#101c27;border:1px solid #243a4e;color:#5eead4;}',
    '.cmp-empty h5{margin:2px 0 0;font-size:15px;color:#dce8f4;font-weight:600;}',
    '.cmp-empty p{margin:0;font-size:12px;color:#7e94aa;max-width:520px;line-height:1.65;}',
    '.cmp-empty .acts{display:flex;gap:8px;margin-top:4px;}',
    '.cmp-spin{width:20px;height:20px;border-radius:50%;border:2px solid #264257;border-top-color:#2dd4bf;animation:cmpSpin .75s linear infinite;}',
    '@keyframes cmpSpin{to{transform:rotate(360deg)}}',
    '.cmp-status{display:flex;align-items:center;gap:12px;padding:6px 14px;background:#0c141d;border-top:1px solid #1b2a38;font-size:11.5px;color:#8ea5ba;flex:0 0 auto;min-height:28px;box-sizing:border-box;}',
    '.cmp-status .txt{flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
    '.cmp-status .keys{flex:0 0 auto;color:#5f768c;font-size:10.5px;white-space:nowrap;}',
    '.cmp-pop{position:absolute;z-index:20;display:none;flex-direction:column;gap:4px;min-width:210px;padding:8px;border-radius:11px;border:1px solid #2c4257;background:#101b26;box-shadow:0 18px 48px rgba(0,0,0,.55);}',
    '.cmp-pop.on{display:flex;}',
    '.cmp-pop-t{font-size:11px;color:#7e95ab;padding:2px 6px 5px;border-bottom:1px solid #1e3041;margin-bottom:2px;}',
    '.cmp-pop-t small{color:#5d7389;margin-left:4px;}',
    '.cmp-pop button.pop-item{display:flex;flex-direction:column;align-items:flex-start;gap:1px;padding:7px 8px;border-radius:7px;border:1px solid transparent;background:transparent;color:#d8e5f1;font-size:12px;cursor:pointer;text-align:left;}',
    '.cmp-pop button.pop-item:hover{background:#172838;border-color:#2c465d;}',
    '.cmp-pop button.pop-item small{font-size:10.5px;color:#7a91a7;}',
    '.cmp-pop .pop-note{font-size:10.5px;color:#6f869b;padding:4px 6px;line-height:1.5;}',
    '#wcmpExportPop{right:14px;top:calc(100% + 4px);width:270px;}',
    '.cmp-toolbar .cmp-export-wrap{position:relative;}',
    '#wcmpColorPop{right:170px;top:calc(100% + 4px);width:252px;}',
    '.cmp-color-grp{margin-bottom:4px;}',
    '.cmp-color-grp .gl{font-size:11px;color:#7e95ab;margin:3px 4px 4px;}',
    '.cmp-swatches{display:grid;grid-template-columns:repeat(3,1fr);gap:5px;}',
    '.cmp-swatch{display:flex;align-items:center;gap:5px;padding:4px 6px;border-radius:7px;border:1px solid #263b4e;background:#0c151e;color:#c7d8e8;font-size:11px;cursor:pointer;}',
    '.cmp-swatch:hover{border-color:#45647f;}',
    '.cmp-swatch.on{border-color:#2dd4bf;background:rgba(45,212,191,.12);color:#e9fffb;}',
    '.cmp-swatch i{width:11px;height:11px;border-radius:3px;display:block;flex:0 0 auto;border:1px solid rgba(255,255,255,.2);}',
    '.cmp-help-pop{right:52px;top:calc(100% + 4px);width:410px;max-height:74vh;overflow:auto;}',
    '.cmp-help-pop h6{margin:4px 6px 3px;font-size:12px;color:#cfe3f4;}',
    '.cmp-help-pop p{margin:0 6px 5px;font-size:11px;color:#8097ad;line-height:1.65;}',
    '.cmp-help-pop kbd{display:inline-block;padding:0 5px;border-radius:4px;border:1px solid #33495f;background:#0b141d;color:#bcd2e5;font-size:10px;font-family:Consolas,monospace;}',
    /* v6.26 新增：行内红绿增删 / 搜索 / 仅看差异 / 忽略 / 手动对齐 / 编辑锁 / 进度 */
    '.cmp-diffrange{border-radius:2px;padding:0 1px;}',
    '.cmp-diffrange.cmp-del{background:rgba(248,113,113,.42);color:#fff1f1;text-decoration:line-through;text-decoration-color:rgba(248,113,113,.8);}',
    '.cmp-diffrange.cmp-add{background:rgba(74,222,128,.36);color:#effff2;}',
    '.cmp-diffrange.cmp-alt{background:rgba(96,165,250,.38);color:#eff8ff;}',
    '.cmp-hl-off .cmp-diffrange{background:transparent;color:inherit;text-decoration:none;}',
    '.cmp-searchgrp{gap:4px;}',
    '.cmp-search{width:132px;background:#0a121a;color:#e6edf5;border:1px solid #2a3f53;border-radius:7px;padding:4px 7px;font-size:11.5px;outline:none;}',
    '.cmp-search:focus{border-color:#2dd4bf;box-shadow:0 0 0 2px rgba(45,212,191,.15);}',
    '.cmp-search-cnt{font-size:10.5px;color:#8ea5ba;min-width:38px;text-align:center;font-variant-numeric:tabular-nums;}',
    '.cmp-line.cmp-search-hit .cmp-tx{box-shadow:inset 0 -2px 0 rgba(250,204,21,.55);}',
    '.cmp-line.cmp-search-cur .cmp-tx{background:rgba(250,204,21,.32)!important;color:#fffbe6!important;box-shadow:inset 3px 0 0 #facc15!important;}',
    '.cmp-line.cmp-pick .cmp-tx{background:rgba(96,165,250,.26)!important;box-shadow:inset 3px 0 0 #60a5fa!important;}',
    '.cmp-line.cmp-anchor .cmp-tx{box-shadow:inset 3px 0 0 #34d399;}',
    '.cmp-manual .cmp-line{cursor:pointer;}',
    '.cmp-ignore-wrap{position:relative;}',
    '.cmp-ignore-pop{left:0;right:auto;top:calc(100% + 4px);width:250px;}',
    '.cmp-ign-row{display:flex;align-items:flex-start;gap:7px;padding:5px 6px;border-radius:6px;font-size:11.5px;color:#cfe0ee;cursor:pointer;}',
    '.cmp-ign-row:hover{background:#172838;}',
    '.cmp-ign-row input{margin-top:1px;accent-color:#2dd4bf;}',
    '.cmp-ign-row small{display:block;font-size:10px;color:#71879d;line-height:1.4;}',
    '.cmp-stale{display:none;align-items:center;gap:10px;padding:7px 14px;background:rgba(251,191,36,.13);border-bottom:1px solid rgba(251,191,36,.36);color:#fde68a;font-size:12px;flex:0 0 auto;}',
    '.cmp-stale.on{display:flex;}',
    '.cmp-stale .txt{flex:1 1 auto;min-width:0;}',
    '.cmp-prog{position:absolute;inset:0;z-index:15;display:none;align-items:center;justify-content:center;background:rgba(6,11,17,.72);backdrop-filter:blur(2px);}',
    '.cmp-prog.on{display:flex;}',
    '.cmp-prog-box{width:min(420px,86vw);padding:18px 20px;border-radius:14px;border:1px solid #2b4359;background:#0f1a25;box-shadow:0 22px 60px rgba(0,0,0,.55);}',
    '.cmp-prog-t{font-size:13px;color:#e2edf7;margin-bottom:10px;}',
    '.cmp-prog-bar{height:7px;border-radius:99px;background:#172838;overflow:hidden;}',
    '.cmp-prog-bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,#14b8a6,#38bdf8);transition:width .15s;}',
    '.cmp-prog-row{display:flex;align-items:center;justify-content:space-between;margin-top:10px;font-size:11.5px;color:#8ea5ba;}',
    '.cmp-prog-row button{padding:4px 12px;border-radius:7px;border:1px solid #3a3038;background:rgba(248,113,113,.1);color:#fecaca;cursor:pointer;font-size:11.5px;}',
    '.cmp-only{display:none;flex:1 1 auto;min-height:0;overflow:auto;padding:12px 16px 24px;box-sizing:border-box;background:#0a1017;}',
    '.cmp-only.on{display:block;}',
    '.cmp-only-head{display:flex;align-items:center;gap:12px;margin-bottom:10px;color:#93a9be;font-size:12px;}',
    '.cmp-only-head b{color:#e2edf7;}',
    '.cmp-only-prog{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:99px;border:1px solid #2a4358;background:#0e1924;color:#7dd3c8;font-size:11.5px;}',
    '.cmp-ocard{border:1px solid #223447;border-radius:11px;background:#0d1721;margin:0 0 10px;overflow:hidden;}',
    '.cmp-ocard.cur{border-color:rgba(250,204,21,.55);box-shadow:0 0 0 1px rgba(250,204,21,.22);}',
    '.cmp-ocard-hd{display:flex;align-items:center;gap:9px;padding:7px 10px;background:#111d29;border-bottom:1px solid #1d2e3f;font-size:11.5px;color:#9fb4c8;}',
    '.cmp-ocard-hd .idx{color:#fcd34d;font-weight:700;}',
    '.cmp-ocard-hd .sp{flex:1 1 auto;}',
    '.cmp-ocard-hd label{display:inline-flex;align-items:center;gap:4px;cursor:pointer;color:#9fe8d8;}',
    '.cmp-ocard-hd button{padding:3px 8px;border-radius:6px;border:1px solid #2b4054;background:#0d1822;color:#b8cbdc;font-size:11px;cursor:pointer;}',
    '.cmp-ocard-grid{display:grid;gap:1px;background:#1a2836;}',
    '.cmp-ocard-grid.g2{grid-template-columns:repeat(2,minmax(0,1fr));}',
    '.cmp-ocard-grid.g3{grid-template-columns:repeat(3,minmax(0,1fr));}',
    '.cmp-ocard-col{background:#0b121a;padding:7px 9px;min-width:0;}',
    '.cmp-ocard-col .cn{display:flex;align-items:center;gap:5px;font-size:10.5px;color:#7f95aa;margin-bottom:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.cmp-ocard-line{font-family:"Cascadia Mono","Consolas","Microsoft YaHei UI",monospace;font-size:var(--cmp-fs,14px);line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere;color:#d6e2ee;padding:1px 0;}',
    '.cmp-ocard-line.diff{background:var(--cmp-cur-soft);border-radius:3px;padding:1px 3px;}',
    '.cmp-ocard-line.none{color:#5f768c;font-style:italic;}',
    '.cmp-editlock{display:inline-flex;align-items:center;gap:4px;padding:3px 8px;border-radius:7px;border:1px solid #2a3f53;background:#101b26;color:#93a9be;font-size:11px;cursor:pointer;white-space:nowrap;}',
    '.cmp-editlock:hover{border-color:#46647f;color:#e6f2fb;}',
    '.cmp-editlock.unlocked{border-color:rgba(251,191,36,.55);background:rgba(251,191,36,.14);color:#fde68a;}',
    '.cmp-editlock:disabled{opacity:.4;cursor:not-allowed;}',
    '.cmp-pane.cmp-editing{box-shadow:inset 0 0 0 1px rgba(251,191,36,.45);}',
    '.cmp-editbar{display:flex;align-items:center;gap:8px;padding:6px 10px;background:rgba(251,191,36,.10);border-bottom:1px solid rgba(251,191,36,.3);font-size:11.5px;color:#fde68a;flex:0 0 auto;flex-wrap:wrap;}',
    '.cmp-editbar .sp{flex:1 1 auto;}',
    '.cmp-editbar button{padding:4px 10px;border-radius:7px;border:1px solid #2b4054;background:#101c27;color:#cfe0ee;font-size:11.5px;cursor:pointer;}',
    '.cmp-editbar button.save{border-color:rgba(45,212,191,.55);background:rgba(45,212,191,.16);color:#99f6e4;font-weight:700;}',
    '.cmp-editbar button:disabled{opacity:.45;cursor:not-allowed;}',
    '.cmp-editlist{padding:8px 10px 22px;display:flex;flex-direction:column;gap:9px;}',
    '.cmp-editunit{border:1px solid #24384b;border-radius:9px;background:#0d1822;padding:8px 9px;}',
    '.cmp-editunit.del{opacity:.55;border-color:#4a3038;}',
    '.cmp-editunit.add{border-color:rgba(45,212,191,.45);background:rgba(45,212,191,.05);}',
    '.cmp-editunit-hd{display:flex;align-items:center;gap:7px;margin-bottom:6px;font-size:11px;color:#8ea5ba;flex-wrap:wrap;}',
    '.cmp-editunit-hd b{color:#dbe9f6;font-weight:600;}',
    '.cmp-editunit-hd .sp{flex:1 1 auto;}',
    '.cmp-editunit-hd button{padding:2px 7px;border-radius:6px;border:1px solid #2b4054;background:#0d151e;color:#a9bccf;font-size:10.5px;cursor:pointer;}',
    '.cmp-editunit-hd button.delb{border-color:#4a3038;color:#fca5a5;}',
    '.cmp-editunit textarea{width:100%;box-sizing:border-box;min-height:44px;resize:vertical;background:#081018;color:#e6edf5;border:1px solid #263b4e;border-radius:7px;padding:6px 8px;font-family:"Cascadia Mono","Consolas","Microsoft YaHei UI",monospace;font-size:var(--cmp-fs,14px);line-height:1.55;outline:none;}',
    '.cmp-editunit textarea:focus{border-color:#2dd4bf;box-shadow:0 0 0 2px rgba(45,212,191,.14);}',
    '.cmp-editunit.del textarea{text-decoration:line-through;color:#94a3b8;}',
    '.cmp-edit-add{align-self:flex-start;padding:5px 11px;border-radius:8px;border:1px dashed #31506a;background:rgba(45,212,191,.05);color:#7dd3c8;font-size:11.5px;cursor:pointer;}',
    '.cmp-edit-add:hover{background:rgba(45,212,191,.12);}',
    '.cmp-edit-note{font-size:10.5px;color:#7e94aa;line-height:1.55;padding:2px 2px 0;}',
    '.cmp-lines.cmp-virt .cmp-line{content-visibility:auto;contain-intrinsic-size:auto 24px;}',
    '@media (max-width: 980px){.cmp-src{min-width:180px;}.cmp-help-pop{width:330px;}#wcmpColorPop{right:12px;}.cmp-search{width:104px;}}'
  ].join('\n');

  function ensureCss() {
    if (byId('wcmpCss')) return;
    var st = document.createElement('style');
    st.id = 'wcmpCss';
    st.textContent = CSS_TEXT + '\n' + CMP_THEME_CSS;
    document.head.appendChild(st);
  }

  /* ======================================================================
   * 四、DOM 构建与静态绑定
   * ====================================================================== */
  function buildDom() {
    var mask = document.createElement('div');
    mask.className = 'cmp-mask';
    mask.id = 'wcmpMask';
    var alignOpts = ALIGN_MODES.map(function (m) { return '<option value="' + m.k + '">' + escHtml(m.name) + '</option>'; }).join('');
    var thrOpts = THRESHOLDS.map(function (m) { return '<option value="' + m.k + '">' + escHtml(m.name) + '</option>'; }).join('');
    mask.innerHTML =
      '<div class="cmp-shell" id="wcmpShell" role="dialog" aria-modal="true" aria-label="文档对比">' +
        '<div class="cmp-top">' +
          '<div class="cmp-brand"><span class="cmp-logo">⇄</span><div><b>文档对比</b><small>默认只读对比 · 解锁编辑锁后才可修改原稿 · 数据只在本机处理</small></div></div>' +
          '<div class="cmp-top-sp"></div>' +
          '<button type="button" class="cmp-ghost" id="wcmpHelpBtn" title="快捷键与使用说明 (F1)">? 使用说明</button>' +
          '<button type="button" class="cmp-close" id="wcmpCloseBtn" title="关闭 (Esc)">✕</button>' +
        '</div>' +
        '<div class="cmp-setup">' +
          '<div class="cmp-src-row" id="wcmpSrcRow"></div>' +
          '<div class="cmp-setup-side">' +
            '<button type="button" class="cmp-primary" id="wcmpRunBtn">开始对比</button>' +
            '<button type="button" class="cmp-ghost" id="wcmpSwapBtn" title="交换 A 栏与 B 栏">⇅ 交换 A/B</button>' +
          '</div>' +
        '</div>' +
        '<div class="cmp-stale" id="wcmpStale"><span>⚠</span><span class="txt" id="wcmpStaleTxt">检测到源稿已变化</span><button type="button" class="cmp-btn" id="wcmpStaleReload">重新对比</button></div>' +
        '<div class="cmp-toolbar" id="wcmpToolbar">' +
          '<div class="cmp-tg">' +
            '<button type="button" class="cmp-btn" id="wcmpPrev" title="上一处差异 (Shift+F3)" disabled>◀ 上一处</button>' +
            '<button type="button" class="cmp-btn" id="wcmpNext" title="下一处差异 (F3)" disabled>下一处 ▶</button>' +
            '<span class="cmp-pill" id="wcmpCnt">尚未对比</span>' +
            '<span class="cmp-pill dim" id="wcmpStat"></span>' +
            '<button type="button" class="cmp-toggle" id="wcmpOnlyDiff" title="只显示差异卡片，可逐条勾选已核对；F3 仍可跳转">仅看差异</button>' +
            '<span class="cmp-pill dim" id="wcmpReviewProg" title="已核对的差异数 / 全部差异数">已核对 0/0</span>' +
            '<button type="button" class="cmp-btn" id="wcmpCopyHunk" title="复制当前定位的这一处差异" disabled>复制当前差异</button>' +
          '</div>' +
          '<div class="cmp-tg cmp-searchgrp">' +
            '<input type="search" class="cmp-search" id="wcmpSearch" placeholder="搜索 Ctrl+F" autocomplete="off" spellcheck="false" aria-label="在对比各栏中搜索文字">' +
            '<span class="cmp-search-cnt" id="wcmpSearchCnt">0/0</span>' +
            '<button type="button" class="cmp-btn" id="wcmpSearchPrev" title="上一处搜索结果 (Shift+Enter)" disabled>◀</button>' +
            '<button type="button" class="cmp-btn" id="wcmpSearchNext" title="下一处搜索结果 (Enter)" disabled>▶</button>' +
          '</div>' +
          '<div class="cmp-sp"></div>' +
          '<div class="cmp-tg">' +
            '<button type="button" class="cmp-toggle on" id="wcmpDiffHl" title="切换差异底色；关闭后仍可用上一处/下一处定位">差异高亮</button>' +
            '<button type="button" class="cmp-toggle" id="wcmpSync" title="开启后滚动任一栏，其它栏按对齐基准跟随" disabled>同步滚动</button>' +
            '<button type="button" class="cmp-toggle on" id="wcmpWrap" title="长行自动折行；关闭后横向滚动查看">自动换行</button>' +
            '<div class="cmp-tg cmp-ignore-wrap">' +
              '<button type="button" class="cmp-toggle" id="wcmpIgnoreBtn" title="忽略空白 / 标点 / 大小写 / 全半角 / 行首标签，只影响比较判断，不改原文">忽略规则 ▾</button>' +
              '<div class="cmp-pop cmp-ignore-pop" id="wcmpIgnorePop">' +
                '<div class="cmp-pop-t">忽略规则 <small>只影响是否算差异，显示仍保留原文</small></div>' +
                '<label class="cmp-ign-row"><input type="checkbox" data-ign="ws"><span>忽略空白<small>空格 / 制表符 / 全角空格</small></span></label>' +
                '<label class="cmp-ign-row"><input type="checkbox" data-ign="punct"><span>忽略标点<small>中英文标点符号</small></span></label>' +
                '<label class="cmp-ign-row"><input type="checkbox" data-ign="case"><span>忽略大小写<small>英文 A/a 视为相同</small></span></label>' +
                '<label class="cmp-ign-row"><input type="checkbox" data-ign="width"><span>忽略全半角<small>Ａ/Ａ、１/1 等</small></span></label>' +
                '<label class="cmp-ign-row"><input type="checkbox" data-ign="labels"><span>忽略行首标签 / 时间码 / 序号<small>如【主持人】、主持人：、[00:12]、1.</small></span></label>' +
                '<div class="pop-note">修改后自动重新对比；勾选“忽略”的项目不再计为差异。</div>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="cmp-tg cmp-fsgrp">' +
            '<label class="cmp-lab" for="wcmpFontSize" title="调整对比正文与行号字号（12–24px），自动记住">字号</label>' +
            '<input type="range" class="cmp-fs-range" id="wcmpFontSize" min="12" max="24" step="1" value="14" aria-label="文档对比正文字号" title="拖动调整对比正文字号（12–24px），自动记住">' +
            '<b class="cmp-fs-val" id="wcmpFontSizeVal">14px</b>' +
          '</div>' +
          '<div class="cmp-tg">' +
            '<label class="cmp-lab" for="wcmpAlign">同步对齐</label>' +
            '<select class="cmp-mini-sel" id="wcmpAlign" title="同步滚动的对齐基准">' + alignOpts + '</select>' +
            '<label class="cmp-lab" for="wcmpThr">相似度</label>' +
            '<select class="cmp-mini-sel" id="wcmpThr" title="行与行是否算同一行的门槛；修改后自动重新对比">' + thrOpts + '</select>' +
            '<label class="cmp-lab" for="wcmpUnit">粒度</label>' +
            '<select class="cmp-mini-sel" id="wcmpUnit" title="按行 / 按句 / 按段切分对比单元；只影响对比视图与导出">' +
              '<option value="line">按行</option><option value="sentence">按句</option><option value="paragraph">按段</option>' +
            '</select>' +
            '<button type="button" class="cmp-toggle" id="wcmpManualBtn" title="手动对齐校正：在各栏各点一行，再点「锁定所选」强制排到同一行">手动对齐</button>' +
            '<button type="button" class="cmp-btn" id="wcmpAnchorLock" title="把当前各栏选中的行强制对齐到同一行" disabled>锁定所选</button>' +
            '<button type="button" class="cmp-btn" id="wcmpClearAnchors" title="清除全部手动对齐锚点" disabled>清除对齐</button>' +
            '<button type="button" class="cmp-btn" id="wcmpColorBtn" title="相同 / 差异配色">🎨 配色</button>' +
          '</div>' +
          '<div class="cmp-tg cmp-export-wrap">' +
            '<button type="button" class="cmp-btn accent" id="wcmpExportBtn" title="导出对照结果（不会改动标签）" disabled>导出 ▾</button>' +
            '<div class="cmp-pop" id="wcmpExportPop">' +
              '<div class="cmp-pop-t">导出对照结果 <small>导出不会修改原标签</small></div>' +
              '<label class="cmp-ign-row"><input type="checkbox" id="wcmpExpOnlyDiff"><span>仅导出差异行<small>只包含当前对比中的差异行</small></span></label>' +
              '<label class="cmp-ign-row"><input type="checkbox" id="wcmpExpLineNo"><span>带行号<small>HTML / Word / TXT 增加行号列</small></span></label>' +
              '<button type="button" class="pop-item" data-exp="html">网页对照表（.html）<small>保留当前字号、配色与高亮，适合分享或打印</small></button>' +
              '<button type="button" class="pop-item" data-exp="docx">Word 对照表（.docx）<small>横向表格，重复表头，按当前配色标差异</small></button>' +
              '<button type="button" class="pop-item" data-exp="txt">纯文本对照表（.txt）<small>制表符分隔，可再加工</small></button>' +
              '<button type="button" class="pop-item" data-exp="copy">复制对照表到剪贴板<small>按当前导出选项复制</small></button>' +
              '<div class="pop-note" id="wcmpExpNote"></div>' +
            '</div>' +
          '</div>' +
          '<div class="cmp-pop" id="wcmpColorPop">' +
            '<div class="cmp-color-grp"><div class="gl">相同文字高亮</div><div class="cmp-swatches" id="wcmpSameSw"></div></div>' +
            '<div class="cmp-color-grp"><div class="gl">差异段落 / 当前差异</div><div class="cmp-swatches" id="wcmpCurSw"></div></div>' +
          '</div>' +
          '<div class="cmp-pop cmp-help-pop" id="wcmpHelpPop">' +
            '<div class="cmp-pop-t">使用说明与快捷键</div>' +
            '<h6>快速上手</h6>' +
            '<p>① 在「文件 → 文档对比」打开本窗口；A、B 两栏必选，点「+ 加入第三份」可三栏对比。<br>② 打开后会自动开始对比；修改选择或相似度后按「开始对比」。</p>' +
            '<h6>看差异</h6>' +
            '<p><kbd>F3</kbd> 下一处 · <kbd>Shift+F3</kbd> 上一处 · <kbd>Ctrl+F</kbd> 搜索；右栏色条是全文差异分布，点任意色条可直接跳转。<br>「仅看差异」只显示差异卡片，可逐条勾选“已核对”，进度自动保存。<br>行内红色为 A 栏删改 / 旧文，绿色为 B 栏新增 / 新文，三栏时 C 栏为蓝色。</p>' +
            '<h6>忽略规则 · 粒度 · 手动对齐</h6>' +
            '<p>「忽略规则」可忽略空白、标点、大小写、全半角、行首发言人/时间码/序号；只影响比较判断。<br>「粒度」可按行 / 按句 / 按段对齐；「手动对齐」后在各栏各点一行，再点「锁定所选」可强制对齐错位的行。</p>' +
            '<h6>同步滚动 · 三档对齐基准</h6>' +
            '<p><b>第一行对齐</b>：以窗口第一行文字为准找同一行（默认）。<br><b>差异行对齐</b>：优先把窗口里最近的一处差异对齐到相同位置，适合逐条核对。<br><b>整篇文档对齐</b>：按整篇对齐表换算对应行，适合行数差很多的稿子。</p>' +
            '<h6>冻结窗口与编辑锁（v6.26 新增）</h6>' +
            '<p>「冻结」只让该栏保留显示、不参与对比；「编辑锁」默认锁定，点 🔒 解锁后可逐段修改正文、删除或在段后插入新段；点「保存修改」才会写回原标签。保存保留发言人、分节标题、原稿标签与冻结块，活动标签可用主界面撤销；若源稿在对比期间变化会拦截保存并提示重新对比。</p>' +
            '<h6>字号与导出</h6>' +
            '<p>字号滑块 12–24px 即时生效并记住。导出支持仅导出差异行、带行号、保留当前字号与配色；Word 表头自动跨页重复。</p>' +
          '</div>' +
        '</div>' +
        '<div class="cmp-stage" id="wcmpStage">' +
          '<div class="cmp-empty" id="wcmpEmpty"></div>' +
          '<div class="cmp-only" id="wcmpOnly"></div>' +
          '<div class="cmp-panes" id="wcmpPanes" style="display:none"></div>' +
          '<div class="cmp-prog" id="wcmpProg"><div class="cmp-prog-box"><div class="cmp-prog-t" id="wcmpProgTxt">正在准备对比…</div><div class="cmp-prog-bar"><i id="wcmpProgBar"></i></div><div class="cmp-prog-row"><span id="wcmpProgPct">0%</span><button type="button" id="wcmpCancel">取消对比</button></div></div></div>' +
        '</div>' +
        '<div class="cmp-status">' +
          '<span class="txt" id="wcmpStatusTxt">就绪：选择两个标签后点击「开始对比」</span>' +
          '<span class="keys">F3 下一处 · Shift+F3 上一处 · Ctrl+F 搜索 · Esc 关闭</span>' +
        '</div>' +
      '</div>';
    document.body.appendChild(mask);
    ST.dom = {
      mask: mask,
      shell: byId('wcmpShell'), srcRow: byId('wcmpSrcRow'), runBtn: byId('wcmpRunBtn'), swapBtn: byId('wcmpSwapBtn'),
      prev: byId('wcmpPrev'), next: byId('wcmpNext'), cnt: byId('wcmpCnt'), stat: byId('wcmpStat'),
      onlyDiff: byId('wcmpOnlyDiff'), reviewProg: byId('wcmpReviewProg'), copyHunk: byId('wcmpCopyHunk'),
      search: byId('wcmpSearch'), searchCnt: byId('wcmpSearchCnt'), searchPrev: byId('wcmpSearchPrev'), searchNext: byId('wcmpSearchNext'),
      diffHl: byId('wcmpDiffHl'), syncBtn: byId('wcmpSync'), wrapBtn: byId('wcmpWrap'),
      ignoreBtn: byId('wcmpIgnoreBtn'), ignorePop: byId('wcmpIgnorePop'),
      fsRange: byId('wcmpFontSize'), fsVal: byId('wcmpFontSizeVal'),
      align: byId('wcmpAlign'), thr: byId('wcmpThr'), unit: byId('wcmpUnit'),
      manualBtn: byId('wcmpManualBtn'), anchorLock: byId('wcmpAnchorLock'), clearAnchors: byId('wcmpClearAnchors'),
      colorBtn: byId('wcmpColorBtn'), colorPop: byId('wcmpColorPop'),
      sameSw: byId('wcmpSameSw'), curSw: byId('wcmpCurSw'),
      exportBtn: byId('wcmpExportBtn'), exportPop: byId('wcmpExportPop'), expNote: byId('wcmpExpNote'),
      expOnlyDiff: byId('wcmpExpOnlyDiff'), expLineNo: byId('wcmpExpLineNo'),
      stale: byId('wcmpStale'), staleTxt: byId('wcmpStaleTxt'), staleReload: byId('wcmpStaleReload'),
      helpBtn: byId('wcmpHelpBtn'), helpPop: byId('wcmpHelpPop'), closeBtn: byId('wcmpCloseBtn'),
      stage: byId('wcmpStage'), empty: byId('wcmpEmpty'), only: byId('wcmpOnly'), panes: byId('wcmpPanes'), status: byId('wcmpStatusTxt'),
      prog: byId('wcmpProg'), progTxt: byId('wcmpProgTxt'), progBar: byId('wcmpProgBar'), progPct: byId('wcmpProgPct'), cancelBtn: byId('wcmpCancel')
    };
    bindStaticEvents();
    buildColorSwatches();
  }

  function bindStaticEvents() {
    var d = ST.dom;
    d.closeBtn.addEventListener('click', function () { if (ST.editCol >= 0) requestExitEdit(); else close(); });
    d.runBtn.addEventListener('click', function () { startCompare(); });
    d.swapBtn.addEventListener('click', function () {
      if (ST.editCol >= 0) { toast('请先保存或取消编辑，再交换 A/B 栏', 'warn'); return; }
      var t = ST.sources[0]; ST.sources[0] = ST.sources[1]; ST.sources[1] = t;
      var f = ST.frozen[0]; ST.frozen[0] = ST.frozen[1]; ST.frozen[1] = f;
      savePrefs(); clearResult(); renderSources(); renderEmpty(); updateRunBtn();
      var ok = collectPlan();
      if (ok) startCompare();
    });
    d.prev.addEventListener('click', function () { jump(-1); });
    d.next.addEventListener('click', function () { jump(1); });
    d.diffHl.addEventListener('click', toggleDiffHl);
    d.syncBtn.addEventListener('click', toggleSync);
    d.wrapBtn.addEventListener('click', toggleWrap);
    if (d.onlyDiff) d.onlyDiff.addEventListener('click', toggleOnlyDiff);
    if (d.copyHunk) d.copyHunk.addEventListener('click', copyCurrentHunk);
    if (d.search) {
      d.search.addEventListener('input', function () { doSearch(d.search.value, false); });
      d.search.addEventListener('keydown', function (ev) {
        if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); jumpSearch(ev.shiftKey ? -1 : 1); }
        else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); if (ST.search.q) { d.search.value = ''; doSearch('', false); } }
      });
    }
    if (d.searchPrev) d.searchPrev.addEventListener('click', function () { jumpSearch(-1); });
    if (d.searchNext) d.searchNext.addEventListener('click', function () { jumpSearch(1); });
    if (d.ignoreBtn) d.ignoreBtn.addEventListener('click', function (ev) { ev.stopPropagation(); togglePop('ignore'); });
    if (d.ignorePop) {
      d.ignorePop.addEventListener('click', function (ev) { ev.stopPropagation(); });
      d.ignorePop.addEventListener('change', function (ev) {
        var cb = ev.target;
        if (!cb || !cb.getAttribute || !cb.getAttribute('data-ign')) return;
        var key = cb.getAttribute('data-ign');
        if (IGNORE_KEYS.indexOf(key) < 0) return;
        if (ST.editCol >= 0) {
          cb.checked = !!(ST.ignore && ST.ignore[key]);
          onCompareOptionChanged('忽略规则未生效');
          return;
        }
        ST.ignore[key] = !!cb.checked;
        savePrefs();
        onCompareOptionChanged('忽略规则已更新');
      });
    }
    if (d.unit) d.unit.addEventListener('change', function () {
      if (ST.editCol >= 0) {
        d.unit.value = ST.unitMode || 'line';
        onCompareOptionChanged('对齐粒度未生效');
        return;
      }
      ST.unitMode = d.unit.value === 'sentence' || d.unit.value === 'paragraph' ? d.unit.value : 'line';
      ST.anchors = []; ST.alignPick = null;
      savePrefs();
      onCompareOptionChanged('对齐粒度已设为「' + unitName(ST.unitMode) + '」');
    });
    if (d.manualBtn) d.manualBtn.addEventListener('click', toggleManualAlign);
    if (d.anchorLock) d.anchorLock.addEventListener('click', lockAnchor);
    if (d.clearAnchors) d.clearAnchors.addEventListener('click', clearAnchors);
    if (d.staleReload) d.staleReload.addEventListener('click', reloadAfterStale);
    if (d.cancelBtn) d.cancelBtn.addEventListener('click', cancelCompare);
    if (d.expOnlyDiff) d.expOnlyDiff.addEventListener('change', function () { ST.exportOnlyDiff = !!d.expOnlyDiff.checked; savePrefs(); updateExportOptionsUI(); });
    if (d.expLineNo) d.expLineNo.addEventListener('change', function () { ST.exportLineNo = !!d.expLineNo.checked; savePrefs(); });
    if (d.fsRange) {
      d.fsRange.addEventListener('input', function () { setFontSize(d.fsRange.value); });
      d.fsRange.addEventListener('change', function () { setFontSize(d.fsRange.value); });
    }
    d.align.addEventListener('change', function () { ST.align = d.align.value; savePrefs(); onAlignChanged(); });
    d.thr.addEventListener('change', function () {
      if (ST.editCol >= 0) {
        d.thr.value = ST.threshold;
        onCompareOptionChanged('相似度门槛未生效');
        return;
      }
      ST.threshold = d.thr.value; savePrefs();
      onCompareOptionChanged('相似度门槛已更改');
    });
    d.colorBtn.addEventListener('click', function (ev) { ev.stopPropagation(); togglePop('color'); });
    d.exportBtn.addEventListener('click', function (ev) { ev.stopPropagation(); togglePop('export'); });
    d.helpBtn.addEventListener('click', function (ev) { ev.stopPropagation(); togglePop('help'); });
    d.colorPop.addEventListener('click', function (ev) {
      ev.stopPropagation();
      var b = ev.target.closest ? ev.target.closest('button[data-ck]') : null;
      if (!b) return;
      var grp = b.getAttribute('data-g'), ck = b.getAttribute('data-ck');
      if (grp === 'same') ST.sameColor = ck; else ST.curColor = ck;
      applyColors(); buildColorSwatches(); savePrefs();
    });
    d.exportPop.addEventListener('click', function (ev) {
      ev.stopPropagation();
      var b = ev.target.closest ? ev.target.closest('button[data-exp]') : null;
      if (!b) return;
      var mode = b.getAttribute('data-exp');
      togglePop('');
      if (mode === 'copy') copyCompareTxt(); else exportCompare(mode);
    });
    d.srcRow.addEventListener('change', function (ev) {
      var sel = ev.target;
      if (!sel || sel.tagName !== 'SELECT' || !sel.getAttribute('data-slot')) return;
      var slot = parseInt(sel.getAttribute('data-slot'), 10);
      setSource(slot, sel.value);
    });
    d.srcRow.addEventListener('click', function (ev) {
      var t = ev.target;
      var rm = t.closest ? t.closest('button[data-rm]') : null;
      if (rm) { setSource(2, ''); ST.showThird = false; savePrefs(); clearResult(); renderSources(); renderEmpty(); return; }
      var add = t.closest ? t.closest('button[data-add3]') : null;
      if (add) {
        ST.showThird = true; savePrefs(); clearResult(); renderSources(); renderEmpty();
        setTimeout(function () { var s = d.srcRow.querySelector('select[data-slot="2"]'); if (s) s.focus(); }, 20);
        return;
      }
      var imp = t.closest ? t.closest('button[data-act="import"]') : null;
      if (imp) { importMore(); return; }
      var go = t.closest ? t.closest('button[data-act="run"]') : null;
      if (go) startCompare();
    });
    if (d.only) {
      d.only.addEventListener('change', function (ev) {
        var cb = ev.target;
        if (!cb || !cb.getAttribute || !cb.hasAttribute('data-rev')) return;
        var hi = parseInt(cb.getAttribute('data-rev'), 10);
        if (!isFinite(hi)) return;
        setReviewed(hi, !!cb.checked);
        var card = cb.closest ? cb.closest('.cmp-ocard') : null;
        if (card) card.classList.toggle('reviewed', !!cb.checked);
        updateReviewUI();
      });
      d.only.addEventListener('click', function (ev) {
        var t = ev.target;
        if (!t || !t.closest) return;
        var cp = t.closest('button[data-copy-hi]');
        if (cp) {
          ev.stopPropagation();
          var chi = parseInt(cp.getAttribute('data-copy-hi'), 10);
          if (isFinite(chi)) copyHunkByIndex(chi);
          return;
        }
        var card = t.closest('.cmp-ocard[data-hi]');
        if (card && !t.closest('label,input,button')) {
          var hi = parseInt(card.getAttribute('data-hi'), 10);
          if (isFinite(hi)) focusHunkAt(hi, true);
        }
      });
    }
    d.empty.addEventListener('click', function (ev) {
      var t = ev.target;
      var imp = t.closest ? t.closest('button[data-act="import"]') : null;
      if (imp) { importMore(); return; }
      var go = t.closest ? t.closest('button[data-act="run"]') : null;
      if (go) startCompare();
    });
    /* 点击弹层外面时关闭配色 / 导出 / 帮助 / 忽略弹层 */
    document.addEventListener('click', function (ev) {
      if (!ST.open || !ST.pop) return;
      var shell = ST.dom && ST.dom.shell;
      if (!shell || !shell.contains(ev.target)) return;
      var d0 = ST.dom;
      var inPop = d0.colorPop.contains(ev.target) || d0.exportPop.contains(ev.target) || d0.helpPop.contains(ev.target) ||
        (d0.ignorePop && d0.ignorePop.contains(ev.target));
      var onBtn = ev.target === d0.colorBtn || ev.target === d0.exportBtn || ev.target === d0.helpBtn ||
        (d0.ignoreBtn && (ev.target === d0.ignoreBtn || (d0.ignoreBtn.contains && d0.ignoreBtn.contains(ev.target)))) ||
        (d0.exportBtn.contains && d0.exportBtn.contains(ev.target));
      if (!inPop && !onBtn) togglePop('');
    });
    /* 全局快捷键（仅本窗口打开时接管，捕获阶段先于主界面） */
    g.addEventListener('keydown', function (ev) {
      if (!ST.open) return;
      var tag = (ev.target && ev.target.tagName) || '';
      var typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (ev.target && ev.target.isContentEditable);
      if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && String(ev.key || '').toLowerCase() === 'f') {
        ev.preventDefault(); ev.stopPropagation();
        if (ST.dom && ST.dom.search) { try { ST.dom.search.focus(); ST.dom.search.select(); } catch (e) {} }
        return;
      }
      if (ev.key === 'Escape') {
        if (ST.pop) { ev.preventDefault(); ev.stopPropagation(); togglePop(''); return; }
        if (ST.editCol >= 0) { ev.preventDefault(); ev.stopPropagation(); requestExitEdit(); return; }
        ev.preventDefault(); ev.stopPropagation(); close(); return;
      }
      if (typing) return;
      if (ev.key === 'F3') { ev.preventDefault(); ev.stopPropagation(); jump(ev.shiftKey ? -1 : 1); return; }
      if (ev.key === 'F1') { ev.preventDefault(); ev.stopPropagation(); togglePop('help'); return; }
    }, true);
  }

  function buildColorSwatches() {
    var d = ST.dom;
    if (!d) return;
    var sh = '', ch = '';
    SAME_COLORS.forEach(function (c) {
      sh += '<button type="button" class="cmp-swatch' + (c.k === ST.sameColor ? ' on' : '') + '" data-g="same" data-ck="' + c.k + '"><i style="background:' + c.bg + '"></i>' + escHtml(c.name) + '</button>';
    });
    CUR_COLORS.forEach(function (c) {
      ch += '<button type="button" class="cmp-swatch' + (c.k === ST.curColor ? ' on' : '') + '" data-g="cur" data-ck="' + c.k + '"><i style="background:' + c.bg + '"></i>' + escHtml(c.name) + '</button>';
    });
    d.sameSw.innerHTML = sh;
    d.curSw.innerHTML = ch;
  }

  function togglePop(name) {
    if (!ST.dom) return;
    ST.pop = (ST.pop === name) ? '' : name;
    ST.dom.colorPop.classList.toggle('on', ST.pop === 'color');
    ST.dom.exportPop.classList.toggle('on', ST.pop === 'export');
    ST.dom.helpPop.classList.toggle('on', ST.pop === 'help');
    if (ST.dom.ignorePop) ST.dom.ignorePop.classList.toggle('on', ST.pop === 'ignore');
  }

  function setStatus(msg) {
    if (ST.dom && ST.dom.status) ST.dom.status.textContent = msg || '';
  }

  /* ======================================================================
   * 五、数据准备 / 来源选择
   * ====================================================================== */
  function refreshDocs() {
    var h = host();
    var list = [];
    try { list = h.getDocs ? (h.getDocs() || []) : []; } catch (e) { list = []; }
    ST.docs = list;
    ST.docMap = {};
    for (var i = 0; i < list.length; i++) ST.docMap[list[i].id] = list[i];
    try { ST.currentId = h.getCurrentId ? (h.getCurrentId() || '') : ''; } catch (e) { ST.currentId = ''; }
  }

  function pickFirstUnused(fromSlot) {
    var used = {};
    for (var i = 0; i < 3; i++) if (i !== fromSlot && ST.sources[i]) used[ST.sources[i]] = 1;
    for (var j = 0; j < 2; j++) if (j !== fromSlot && ST.sources[j]) used[ST.sources[j]] = 1;
    for (var k = 0; k < ST.docs.length; k++) if (!used[ST.docs[k].id]) return ST.docs[k].id;
    return '';
  }

  /* 打开时把上次选择与当前标签对齐；失效的清掉，空位补上默认标签 */
  function reconcileSources(firstOpen) {
    refreshDocs();
    var ids = {};
    ST.docs.forEach(function (x) { ids[x.id] = 1; });
    for (var i = 0; i < 3; i++) if (ST.sources[i] && !ids[ST.sources[i]]) ST.sources[i] = '';
    if (ST.docs.length < 3) { ST.showThird = false; ST.sources[2] = ''; ST.frozen[2] = false; }
    if (firstOpen) {
      if (!ST.sources[0]) ST.sources[0] = (ST.currentId && ids[ST.currentId]) ? ST.currentId : (ST.docs[0] ? ST.docs[0].id : '');
      if (!ST.sources[1]) {
        /* 默认第二栏优先取当前标签相邻的下一份（再取上一份），比直接拿列表第一份更符合直觉 */
        var ai = -1;
        for (var q = 0; q < ST.docs.length; q++) if (ST.docs[q].id === ST.sources[0]) { ai = q; break; }
        if (ai >= 0 && ST.docs.length > 1) {
          for (var d = 1; d < ST.docs.length; d++) {
            var cand = ST.docs[(ai + d) % ST.docs.length];
            if (cand && cand.id !== ST.sources[0]) { ST.sources[1] = cand.id; break; }
          }
        }
        if (!ST.sources[1]) ST.sources[1] = pickFirstUnused(1);
      }
      /* 如果 A/B 之间只缺一个，补齐 */
      if (!ST.sources[0]) ST.sources[0] = pickFirstUnused(0);
      if (ST.sources[0] && ST.sources[1] && ST.sources[0] === ST.sources[1]) ST.sources[1] = pickFirstUnused(1);
    } else {
      if (!ST.sources[0]) ST.sources[0] = pickFirstUnused(0);
      if (!ST.sources[1]) ST.sources[1] = pickFirstUnused(1);
    }
    for (var f = 0; f < 3; f++) if (f >= (ST.showThird ? 3 : 2)) ST.frozen[f] = false;
  }

  function setSource(slot, val) {
    if (ST.editCol >= 0) {
      toast('请先保存或取消编辑，再更换对比标签', 'warn');
      renderSources();
      return;
    }
    ST.sources[slot] = String(val || '');
    if (slot === 2) {
      ST.showThird = !!ST.sources[2];
      if (!ST.sources[2]) ST.frozen[2] = false;
    }
    if (slot < 2) ST.frozen[slot] = false; /* 换了标签，冻结状态归零 */
    savePrefs();
    clearResult();
    renderSources();
    renderEmpty();
    updateRunBtn();
  }

  function renderSources() {
    var d = ST.dom;
    if (!d) return;
    var docs = ST.docs || [];
    var hasDocs = docs.length > 0;
    var html = '';
    if (!hasDocs) {
      html += '<div class="cmp-src" style="max-width:none;flex:1 1 100%;border-style:dashed;justify-content:center;gap:10px;">' +
        '<span style="color:var(--t-dim,#8ea5ba);font-size:12px;">还没有可对比的标签</span>' +
        '<button type="button" class="cmp-btn accent" data-act="import">导入文档…</button></div>';
    } else {
      var slotCount = ST.showThird ? 3 : 2;
      for (var slot = 0; slot < slotCount; slot++) {
        var letter = slot === 0 ? 'A' : (slot === 1 ? 'B' : 'C');
        var cls = slot === 0 ? 'a' : (slot === 1 ? 'b' : 'c');
        var cur = ST.sources[slot];
        var opts = '<option value="">选择标签…</option>';
        docs.forEach(function (doc) {
          var label = doc.name || '未命名标签';
          if (doc.id === ST.currentId) label = '[当前] ' + label;
          opts += '<option value="' + escAttr(doc.id) + '"' + (doc.id === cur ? ' selected' : '') + '>' + escHtml(label) + '（' + (doc.words || 0) + ' 字）</option>';
        });
        var meta = '未选择标签';
        if (cur && ST.docMap[cur]) {
          var dm = ST.docMap[cur];
          meta = (dm.words || 0) + ' 字 · ' + (dm.blocks || 0) + ' 块';
        }
        var frozen = !!ST.frozen[slot] && !!cur;
        if (frozen) meta += ' · 已冻结（不参与对比）';
        html += '<div class="cmp-src' + (frozen ? ' frozen' : '') + '" data-src="' + slot + '">' +
          '<span class="cmp-badge ' + cls + '">' + letter + '</span>' +
          '<div class="cmp-src-main"><select class="cmp-sel" data-slot="' + slot + '"' + (hasDocs ? '' : ' disabled') + '>' + opts + '</select>' +
          '<span class="cmp-src-meta" title="' + escAttr(meta) + '">' + escHtml(meta) + '</span></div>' +
          (slot === 2 ? '<button type="button" class="cmp-src-x" data-rm="1" title="移除第三份">✕</button>' : '') +
          '</div>';
      }
      if (!ST.showThird) {
        var dis = docs.length < 3 ? ' disabled title="至少需要 3 个标签"' : ' title="需要三方对比时再加入第三份"';
        html += '<button type="button" class="cmp-add3" data-add3="1"' + dis + '>＋ 加入第三份</button>';
      }
      html += '<button type="button" class="cmp-add3" data-act="import" title="从文件导入新标签：每个文件成为一个标签">＋ 导入文档</button>';
    }
    d.srcRow.innerHTML = html;
  }

  /* 从宿主取标签文本；返回 [{slot, id, name, text}]（按 slot 0..2） */
  function gatherTexts() {
    var h = host();
    var out = [];
    var slots = [0, 1];
    if (ST.showThird && ST.sources[2]) slots.push(2);
    for (var i = 0; i < slots.length; i++) {
      var slot = slots[i], id = ST.sources[slot];
      if (!id) continue;
      var info = null;
      try { info = h.getDocText ? h.getDocText(id) : null; } catch (e) { info = null; }
      if (!info) { toast('取不到标签文字：' + id, 'warn'); return null; }
      out.push({ slot: slot, id: id, name: info.name || '未命名标签', text: String(info.text == null ? '' : info.text).replace(/\r\n/g, '\n').replace(/\r/g, '\n') });
    }
    return out;
  }

  /* 校验并返回对比计划；失败时 toast 并返回 null */
  function collectPlan(quiet) {
    /* 槽位 0/1 必须都有值；第三槽仅在加入第三份且已选时才参与 */
    var need = ST.showThird && ST.sources[2] ? 3 : 2;
    if (!ST.sources[0] || !ST.sources[1]) {
      if (!quiet) toast('请先选择 A、B 两个标签', 'warn');
      return null;
    }
    if (need === 3 && !ST.sources[2]) {
      if (!quiet) toast('已加入第三份，请选择 C 标签或点 ✕ 移除', 'warn');
      return null;
    }
    var ids = [ST.sources[0], ST.sources[1]];
    if (need === 3) ids.push(ST.sources[2]);
    if (ids[0] === ids[1] || (need === 3 && (ids[2] === ids[0] || ids[2] === ids[1]))) {
      if (!quiet) toast('同一个标签不能选两次，请更换其中一个', 'warn');
      return null;
    }
    var gathered = gatherTexts();
    if (!gathered) return null;
    var bySlot = {};
    gathered.forEach(function (x) { bySlot[x.slot] = x; });
    var cols = [];
    for (var s = 0; s < need; s++) {
      if (!bySlot[s]) { if (!quiet) toast('请选择第 ' + (s + 1) + ' 个标签', 'warn'); return null; }
      if (!trim(bySlot[s].text)) {
        if (!quiet) toast('「' + bySlot[s].name + '」没有可对比的文字（冻结块不计入对比）', 'warn');
        return null;
      }
      cols.push(s);
    }
    var texts = {}, names = {}, idsMap = {}, total = 0;
    cols.forEach(function (slot) {
      texts[slot] = bySlot[slot].text;
      names[slot] = bySlot[slot].name;
      idsMap[slot] = bySlot[slot].id;
      total += texts[slot].length;
    });
    return { cols: cols, texts: texts, names: names, ids: idsMap, total: total };
  }

  function totalChars() {
    if (ST.plan) return ST.plan.total;
    var t = 0;
    for (var i = 0; i < 3; i++) {
      var id = ST.sources[i]; if (!id || !ST.docMap[id]) continue;
      t += (ST.docMap[id].words || 0);
    }
    return t;
  }

  function applyFontSize() {
    if (!ST.dom) return;
    var n = parseInt(ST.fontSize, 10);
    if (!isFinite(n)) n = CMP_FS_DEFAULT;
    n = Math.max(CMP_FS_MIN, Math.min(CMP_FS_MAX, n));
    var fs = n + 'px';
    ST.dom.shell.style.setProperty('--cmp-fs', fs);
    if (ST.dom.fsRange) {
      ST.dom.fsRange.value = String(n);
      ST.dom.fsRange.setAttribute('aria-valuetext', fs);
    }
    if (ST.dom.fsVal) ST.dom.fsVal.textContent = fs;
  }
  function setFontSize(v) {
    var n = parseInt(v, 10);
    if (!isFinite(n)) n = ST.fontSize;
    n = Math.max(CMP_FS_MIN, Math.min(CMP_FS_MAX, n));
    ST.fontSize = n;
    applyFontSize();
    savePrefs();
    return n;
  }
  function applyColors() {
    if (!ST.dom) return;
    var same = colorOf(SAME_COLORS, ST.sameColor), cur = colorOf(CUR_COLORS, ST.curColor);
    var sh = ST.dom.shell.style;
    sh.setProperty('--cmp-same', same.bg);
    sh.setProperty('--cmp-cur-soft', cur.soft);
    sh.setProperty('--cmp-cur', cur.bg);
    sh.setProperty('--cmp-cur-line', cur.line);
    sh.setProperty('--cmp-cur-fg', cur.fg);
  }

  function applyOptionControls() {
    var d = ST.dom; if (!d) return;
    d.align.value = ST.align;
    d.thr.value = ST.threshold;
    if (d.unit) d.unit.value = ST.unitMode || 'line';
    d.diffHl.classList.toggle('on', !!ST.diffHl);
    d.syncBtn.classList.toggle('on', !!ST.sync);
    d.wrapBtn.classList.toggle('on', !!ST.wrap);
    if (d.onlyDiff) d.onlyDiff.classList.toggle('on', !!ST.onlyDiff);
    if (d.ignorePop) {
      var cbs = d.ignorePop.querySelectorAll('input[data-ign]');
      for (var i = 0; i < cbs.length; i++) {
        var k = cbs[i].getAttribute('data-ign');
        cbs[i].checked = !!(ST.ignore && ST.ignore[k]);
      }
    }
    if (d.manualBtn) d.manualBtn.classList.toggle('on', !!ST.manualAlign);
    d.shell.classList.toggle('cmp-hl-off', !ST.diffHl);
    d.shell.classList.toggle('cmp-wrap-on', !!ST.wrap);
    d.shell.classList.toggle('cmp-manual', !!ST.manualAlign);
    d.shell.classList.toggle('cmp-max', false);
    applyFontSize();
    applyColors();
    updateExportOptionsUI();
    updateAnchorButtons();
    updateRunBtn();
  }
  function updateExportOptionsUI() {
    var d = ST.dom; if (!d) return;
    if (d.expOnlyDiff) d.expOnlyDiff.checked = !!ST.exportOnlyDiff;
    if (d.expLineNo) d.expLineNo.checked = !!ST.exportLineNo;
  }
  function updateAnchorButtons() {
    var d = ST.dom; if (!d) return;
    if (d.clearAnchors) d.clearAnchors.disabled = !(ST.anchors && ST.anchors.length);
    if (d.anchorLock) {
      var active = ST.result ? ST.result.activeCols : (ST.plan ? ST.plan.cols.filter(function (c) { return !ST.frozen[c]; }) : []);
      var ready = !!(ST.manualAlign && active.length >= 2 && ST.alignPick && active.every(function (c) { return typeof ST.alignPick[c] === 'number'; }));
      d.anchorLock.disabled = !ready;
    }
    if (d.manualBtn) d.manualBtn.classList.toggle('on', !!ST.manualAlign);
  }
  function unitName(k) {
    for (var i = 0; i < UNIT_MODES.length; i++) if (UNIT_MODES[i].k === k) return UNIT_MODES[i].name;
    return '按行';
  }
  function onCompareOptionChanged(prefix) {
    if (ST.editCol >= 0) {
      ST.dirty = true; updateRunBtn();
      setStatus(prefix + '：当前正在编辑原稿，请先保存或取消编辑后再重新对比');
      return;
    }
    if (!ST.result) { setStatus(prefix + '；点击「开始对比」后生效'); updateRunBtn(); return; }
    if (totalChars() > HUGE_CHARS) {
      ST.dirty = true; updateRunBtn();
      setStatus(prefix + '；文稿较大，请手动点「开始对比」重新计算');
    } else {
      scheduleRerun();
      setStatus(prefix + '，正在重新对比…');
    }
  }

  function updateRunBtn() {
    var d = ST.dom; if (!d) return;
    var busy = ST.busy;
    d.runBtn.disabled = !!busy;
    d.runBtn.textContent = busy ? '正在对比…' : (ST.dirty ? '开始对比 ●' : (ST.result ? '重新对比' : '开始对比'));
    d.runBtn.classList.toggle('dirty', !!ST.dirty && !busy);
    var hasRes = !!ST.result && !busy;
    d.prev.disabled = !hasRes || !ST.result.hunks.length;
    d.next.disabled = !hasRes || !ST.result.hunks.length;
    d.syncBtn.disabled = !hasRes;
    d.exportBtn.disabled = !hasRes;
    if (d.copyHunk) d.copyHunk.disabled = !hasRes || !ST.result.hunks.length;
    if (d.searchPrev) d.searchPrev.disabled = !hasRes || !ST.search.matches.length;
    if (d.searchNext) d.searchNext.disabled = !hasRes || !ST.search.matches.length;
    if (d.exportPop && ST.result) {
      d.expNote.textContent = '将导出参与对比的 ' + ST.result.activeCols.length + ' 栏：' + ST.result.activeCols.map(function (c) { return ST.result.namesByCol[c]; }).join(' / ');
    }
  }

  /* ======================================================================
   * 六、对比计算与渲染
   * ====================================================================== */
function clearResult() {
    ST.gen++; /* 让还在排队的旧计算失效，避免换稿后又被旧结果覆盖 */
    ST.result = null; ST.plan = null; ST.focusHunk = -1; ST.windowHunks = []; ST.focusEls = []; ST.focusMarkers = [];
    ST.lastTop = {}; ST.dirty = false; ST.busy = false;
    ST.editCol = -1; ST.editState = null; ST.editDirty = false;
    ST.alignPick = null; ST.alignPickEls = []; ST.anchors = [];
    ST.stale = false; ST.staleInfo = ''; ST.reviewSig = '';
    hideStale();
    ST.search = { q: '', matches: [], idx: -1 }; ST.searchEls = [];
    ST.anchors = []; ST.onlyCardEls = {};
    ST.progress = { running: false, pct: 0, text: '' };
    if (ST.dom) {
      ST.dom.panes.innerHTML = '';
      ST.dom.panes.style.display = 'none';
      if (ST.dom.only) { ST.dom.only.innerHTML = ''; ST.dom.only.classList.remove('on'); }
      ST.dom.empty.style.display = '';
      hideProgress();
      if (ST.dom.search) ST.dom.search.value = '';
      updateSearchUI();
    }
    ST.syncing = false;
    updateReviewUI();
    updateCounter(); updateRunBtn();
  }

  function scheduleRerun() {
    if (ST.busy) return;
    ST.dirty = true; updateRunBtn();
    if (ST._rerunTimer) clearTimeout(ST._rerunTimer);
    ST._rerunTimer = setTimeout(function () { ST._rerunTimer = 0; startCompare(false, true); }, 160);
  }

  function normSourceText(s) {
    return String(s == null ? '' : s).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  }
  function captureSourceSnaps(plan) {
    ST.sourceSnaps = {};
    if (!plan || !plan.ids) return;
    plan.cols.forEach(function (col) {
      var id = plan.ids[col];
      if (id) ST.sourceSnaps[id] = normSourceText(plan.texts[col]);
    });
    ST.stale = false; ST.staleInfo = '';
    hideStale();
  }
  function hideStale() {
    if (ST.dom && ST.dom.stale) ST.dom.stale.classList.remove('on');
  }
  function showStale(changed) {
    if (!ST.dom || !ST.dom.stale) return;
    var names = (changed || []).join('、');
    if (ST.dom.staleTxt) ST.dom.staleTxt.textContent = '检测到源稿已变化：' + names + '（当前对比结果可能已过期）';
    ST.dom.stale.classList.add('on');
  }
  /* v6.26：源稿变更提醒——轮询当前参与对比的标签文字，发生变化时显示警告条并可一键重新对比 */
  function checkSources() {
    if (!ST.open || !ST.plan || !ST.plan.ids || !ST.sourceSnaps) return false;
    var h = host(), changed = [];
    ST.plan.cols.forEach(function (col) {
      var id = ST.plan.ids[col]; if (!id) return;
      var snap = ST.sourceSnaps[id]; if (snap == null) return;
      var info = null;
      try { info = h.getDocText ? h.getDocText(id) : null; } catch (e) { info = null; }
      if (!info) return;
      if (normSourceText(info.text) !== snap) {
        var nm = ST.plan.names[col] || '未命名标签';
        if (changed.indexOf(nm) < 0) changed.push(nm);
      }
    });
    if (changed.length) {
      ST.stale = true; ST.staleInfo = changed.join('、');
      showStale(changed);
      setStatus('源稿已变化（' + ST.staleInfo + '）：当前结果可能已过期，请点「重新对比」刷新后再编辑');
    } else if (ST.stale) {
      ST.stale = false; ST.staleInfo = ''; hideStale();
    }
    return changed.length > 0;
  }
  function startSourcePoll() {
    stopSourcePoll();
    if (!g.setInterval) return;
    ST.srcPoll = g.setInterval(function () {
      if (!ST.open) return;
      try { checkSources(); } catch (e) {}
    }, CMP_POLL_MS);
  }
  function stopSourcePoll() {
    if (ST.srcPoll) { try { g.clearInterval(ST.srcPoll); } catch (e) {} ST.srcPoll = 0; }
  }
  function reloadAfterStale() {
    if (ST.busy) return;
    if (ST.editCol >= 0) { toast('正在编辑原稿：请先保存修改或取消并上锁，再重新对比', 'warn'); return; }
    ST.anchors = []; ST.alignPick = null;
    refreshDocs();
    renderSources();
    var plan = collectPlan(true);
    ST.stale = false; ST.staleInfo = ''; hideStale();
    clearResult();
    if (!plan) { renderEmpty(); updateRunBtn(); return; }
    startCompare(true, true);
  }

  /* force=true 跳过大文稿确认（用于刚确认过 / 自动重算） */
  function startCompare(force, fromRerun) {
    if (ST.busy) return;
    if (ST.editCol >= 0) { toast('请先保存或取消编辑，再重新对比', 'warn'); return; }
    var plan = collectPlan();
    if (!plan) { clearResult(); renderEmpty(); return; }
    var activeCount = plan.cols.filter(function (c) { return !ST.frozen[c]; }).length;
    if (activeCount < 2) {
      ST.plan = plan; ST.result = null; ST.dirty = false;
      renderEmpty('frozen'); updateRunBtn(); updateCounter();
      return;
    }
    if (plan.total > HUGE_CHARS && !force) {
      var h = host();
      var msg = '参与对比的文字共约 ' + Math.round(plan.total / 10000) + ' 万字，逐行对齐与高亮可能需要几秒。计算已分阶段执行并支持随时取消，超长文稿按需渲染可见行。是否继续？';
      if (h.confirm) {
        Promise.resolve(h.confirm({ title: '文稿较大，继续对比？', msg: msg, ok: '继续对比', cancel: '取消' })).then(function (ok) {
          if (ok) startCompare(true, fromRerun);
        });
        return;
      }
      if (g.confirm && !g.confirm(msg)) return;
    }
    var gen = ++ST.gen;
    ST.plan = plan; ST.busy = true; ST.dirty = false; ST.pop = '';
    captureSourceSnaps(plan);
    if (ST.dom) {
      ST.dom.panes.style.display = 'none';
      if (ST.dom.only) ST.dom.only.classList.remove('on');
      ST.dom.empty.style.display = '';
      togglePop('');
      renderEmpty('busy');
      setProgress(2, '准备对比文本…');
    }
    updateRunBtn();
    setStatus('正在分阶段对齐并计算差异…可随时点「取消对比」');
    setTimeout(function () { computePlan(plan, gen); }, fromRerun ? 20 : 35);
  }

  function yieldUI() {
    return new Promise(function (resolve) { setTimeout(resolve, 0); });
  }
  function setProgress(pct, text) {
    var n = Math.max(0, Math.min(100, Math.round(pct)));
    ST.progress = { running: true, pct: n, text: text || '' };
    if (!ST.dom || !ST.dom.prog) return;
    ST.dom.prog.classList.add('on');
    if (ST.dom.progTxt) ST.dom.progTxt.textContent = text || '正在对比…';
    if (ST.dom.progBar) ST.dom.progBar.style.width = n + '%';
    if (ST.dom.progPct) ST.dom.progPct.textContent = n + '%';
  }
  function hideProgress() {
    if (ST.dom && ST.dom.prog) ST.dom.prog.classList.remove('on');
    if (ST.progress) ST.progress.running = false;
  }
  function cancelCompare() {
    if (!ST.busy) return;
    ST.gen++;
    ST.busy = false;
    hideProgress();
    ST.progress = { running: false, pct: 0, text: '' };
    ST.result = null; ST.dirty = true;
    renderEmpty('cancelled');
    updateCounter(); updateRunBtn();
    setStatus('已取消本次对比（原标签未改动）；可调整选项后重新点「开始对比」');
  }

  async function computePlan(plan, gen) {
    if (gen !== ST.gen) return;
    try {
      var activeCols = plan.cols.filter(function (c) { return !ST.frozen[c]; });
      if (activeCols.length < 2) {
        ST.busy = false; ST.result = null; hideProgress(); renderEmpty('frozen'); updateRunBtn(); return;
      }
      var activeTexts = activeCols.map(function (c) { return plan.texts[c]; });
      var threshold = parseFloat(ST.threshold) || 0.5;
      var ignore = ST.ignore || defaultIgnore();
      var unitMode = ST.unitMode || 'line';
      setProgress(8, '切分文本（' + unitName(unitMode) + '）…');
      await yieldUI();
      if (gen !== ST.gen) return;
      var displayLines = splitDisplayLines(activeTexts, unitMode);
      setProgress(18, '对齐 ' + activeCols.length + ' 栏文字…');
      await yieldUI();
      if (gen !== ST.gen) return;
      var anchorsIn = (ST.anchors && ST.anchors.length) ? ST.anchors : null;
      var built = buildRowsFromLines(displayLines, true, threshold, ignore, anchorsIn);
      var rows = built.rows, cmpRows = built.cmpRows;
      if (anchorsIn && !(built.usedAnchors && built.usedAnchors.length)) {
        ST.anchors = []; ST.alignPick = null;
        setStatus('手动对齐锚点与当前行数/粒度不匹配，已自动清除锚点');
      } else if (built.usedAnchors) {
        ST.anchors = built.usedAnchors;
      }
      setProgress(44, '计算相同高亮与差异段落…');
      await yieldUI();
      if (gen !== ST.gen) return;
      var mapping = rowLineMap(rows, activeCols.length);
      var hl = paneHighlights(rows, mapping, activeCols.length, cmpRows);
      var hunks = findHunks(rows, cmpRows);
      var inlineDiff = inlineDiffMarks(rows, cmpRows, mapping, activeCols);
      var linesByCol = {}, lineRows = {}, index = {};
      plan.cols.forEach(function (col) {
        var a = activeCols.indexOf(col);
        linesByCol[col] = a >= 0 ? displayLines[a] : splitDisplayText(plan.texts[col], 'line');
        if (a >= 0) {
          var table = new Array(linesByCol[col].length);
          for (var z = 0; z < table.length; z++) table[z] = -1;
          for (var r = 0; r < rows.length; r++) {
            if (rows[r][a] !== null) {
              var li = mapping[a][r];
              if (li >= 0 && li < table.length) table[li] = r;
            }
          }
          lineRows[col] = table;
          index[col] = buildLineIndex(linesByCol[col]);
        } else {
          lineRows[col] = null; index[col] = null;
        }
      });
      setProgress(62, '整理差异定位与逐处索引…');
      await yieldUI();
      if (gen !== ST.gen) return;
      var hunkSpans = {};
      plan.cols.forEach(function (col) {
        var a = activeCols.indexOf(col);
        var spans = new Array(hunks.length).fill(null);
        if (a >= 0) {
          for (var hi = 0; hi < hunks.length; hi++) {
            var r0 = hunks[hi][0], r1 = hunks[hi][1], first = -1, last = -1;
            for (var rr = r0; rr <= r1; rr++) {
              if (rows[rr][a] !== null) {
                var ln = mapping[a][rr];
                if (first < 0) first = ln;
                last = ln;
              }
            }
            spans[hi] = first >= 0 ? [first + 1, last + 1] : null;
          }
        }
        hunkSpans[col] = spans;
      });
      /* 统计相同字（按第一栏高亮区间按行合并后的总字符数） */
      var sameChars = 0;
      if (hl.length) {
        var byLine = {};
        hl[0].forEach(function (rg) {
          var arr = byLine[rg[0]];
          if (!arr) arr = byLine[rg[0]] = [];
          arr.push([rg[1], rg[1] + rg[2]]);
        });
        Object.keys(byLine).forEach(function (k) {
          var arr = byLine[k].sort(function (p, q) { return p[0] - q[0]; });
          var cur = arr[0];
          for (var q = 1; q < arr.length; q++) {
            if (arr[q][0] <= cur[1]) { if (arr[q][1] > cur[1]) cur[1] = arr[q][1]; }
            else { sameChars += cur[1] - cur[0]; cur = arr[q]; }
          }
          sameChars += cur[1] - cur[0];
        });
      }
      var baseLen = activeTexts[0].length || 1;
      var samePct = Math.round(Math.min(100, sameChars / baseLen * 100));
      var docSig = activeCols.map(function (c) {
        return hashStr((plan.ids && plan.ids[c] ? plan.ids[c] : '') + '|' + plan.texts[c]);
      }).join('_') + '|' + unitMode + '|' + hashStr(JSON.stringify(ignore)) + '|' + hashStr(JSON.stringify(ST.anchors && ST.anchors.length ? ST.anchors : []));
      var resObj = {
        cols: plan.cols, activeCols: activeCols, activeTexts: activeTexts,
        textsByCol: plan.texts, namesByCol: plan.names, idsByCol: plan.ids || {},
        linesByCol: linesByCol,
        rows: rows, cmpRows: cmpRows, mapping: mapping, highlights: hl, hunks: hunks,
        diffByLine: inlineDiff, hunkSpans: hunkSpans, lineRows: lineRows, index: index,
        threshold: threshold, alignMode: ST.align, sig: docSig,
        ignore: JSON.parse(JSON.stringify(ignore)), unitMode: unitMode,
        anchorsUsed: (built.usedAnchors || []).slice(),
        isLarge: (rows.length > 1500 || (activeTexts[0] || '').length + (activeTexts[1] || '').length > 300000),
        lineHtmlByCol: {},
        stats: { sameChars: sameChars, samePct: samePct, rows: rows.length, diffRows: hunks.reduce(function (s, h) { return s + (h[1] - h[0] + 1); }, 0) },
        view: {}, markerByHunk: {}
      };
      if (gen !== ST.gen) return; /* 计算期间选择/冻结已变化，丢弃旧结果 */
      setProgress(82, '渲染对比视图…');
      await yieldUI();
      if (gen !== ST.gen) return;
      ST.result = resObj;
      initReviewForResult();
      ST.busy = false; ST.focusHunk = -1; ST.windowHunks = []; ST.focusEls = []; ST.focusMarkers = [];
      ST.lastTop = {}; ST.anchor = null;
      renderPanes(plan, ST.result);
      applyViewMode();
      refreshSearchAfterResult();
      hideProgress();
      ST.progress = { running: false, pct: 100, text: '对比完成' };
      updateRunBtn();
      var res = ST.result;
      var names = res.activeCols.map(function (c) { return res.namesByCol[c]; });
      if (!res.hunks.length) {
        setStatus('对比完成：' + names.join(' / ') + ' 的文字内容完全一致，没有差异（原标签未改动）');
        toast('对比完成：所选标签文字完全一致，没有差异');
      } else {
        setStatus('对比完成：' + res.activeCols.length + ' 栏参与（' + unitName(unitMode) + '）· 共 ' + res.stats.rows + ' 对齐行 · 全文 ' + res.hunks.length + ' 处差异 · 相同文字 ' + res.stats.sameChars + ' 字（' + res.stats.samePct + '%） · 原标签未改动');
      }
      updateCounter();
      setTimeout(function () { if (gen === ST.gen && ST.open) { try { checkSources(); } catch (e) {} } }, 140);
    } catch (e) {
      if (gen !== ST.gen) return;
      ST.busy = false; ST.result = null; ST.dirty = true;
      hideProgress();
      ST.progress = { running: false, pct: 0, text: '' };
      renderEmpty('error');
      setStatus('对比失败：' + ((e && e.message) || e));
      toast('对比失败：' + ((e && e.message) || e), 'err');
      if (g.console) g.console.error('[ww-compare] compute failed', e);
      updateRunBtn();
    }
  }

  function rangesByLineFor(ranges, lines) {
    var out = {};
    for (var i = 0; i < ranges.length; i++) {
      var li = ranges[i][0], off = ranges[i][1], len = ranges[i][2];
      if (len <= 0 || li < 0 || li >= lines.length) continue;
      var max = lines[li].length;
      if (!max) continue;
      var s = Math.max(0, off), e = Math.min(max, off + len);
      if (e <= s) continue;
      if (!out[li]) out[li] = [];
      out[li].push([s, e]);
    }
    Object.keys(out).forEach(function (k) {
      out[k].sort(function (p, q) { return p[0] - q[0]; });
      out[k] = mergeAdjacentRanges(out[k]);
    });
    return out;
  }

function lineTextHtml(text, ranges, diffRange, diffCls) {
    text = String(text == null ? '' : text);
    var marks = [], i;
    if (ranges && ranges.length) {
      for (i = 0; i < ranges.length; i++) {
        var s = Math.max(0, ranges[i][0]), e = Math.min(text.length, ranges[i][1]);
        if (e > s) marks.push({ s: s, e: e, cls: 'cmp-same' });
      }
    }
    if (diffRange && diffRange.ranges && diffRange.ranges.length) {
      var dc = 'cmp-diffrange ' + (diffCls || diffRange.cls || 'cmp-add');
      for (i = 0; i < diffRange.ranges.length; i++) {
        var ds = Math.max(0, diffRange.ranges[i][0]), de = Math.min(text.length, diffRange.ranges[i][1]);
        if (de > ds) marks.push({ s: ds, e: de, cls: dc });
      }
    }
    if (!marks.length) return escHtml(text);
    var pts = [0, text.length];
    marks.forEach(function (m) { pts.push(m.s); pts.push(m.e); });
    pts.sort(function (a, b) { return a - b; });
    var out = [], pos = 0;
    for (var k = 1; k < pts.length; k++) {
      var a = pts[k - 1], b = pts[k];
      if (b <= pos || b <= a) continue;
      a = Math.max(a, pos);
      var cls = null;
      for (var q = 0; q < marks.length; q++) {
        if (marks[q].s <= a && marks[q].e >= b) {
          if (!cls) cls = marks[q].cls;
          else if (marks[q].cls.indexOf('cmp-diffrange') >= 0 && cls.indexOf('cmp-diffrange') < 0) cls = marks[q].cls;
        }
      }
      var seg = escHtml(text.slice(a, b));
      out.push(cls ? ('<span class="' + cls + '">' + seg + '</span>') : seg);
      pos = b;
    }
    if (pos < text.length) out.push(escHtml(text.slice(pos)));
    return out.join('');
  }

  function renderPanes(plan, res) {
    var hostEl = ST.dom.panes;
    var cols = res.cols;
    hostEl.innerHTML = '';
    hostEl.style.display = 'grid';
    hostEl.style.gridTemplateColumns = cols.length === 3 ? 'repeat(3,minmax(0,1fr))' : 'repeat(2,minmax(0,1fr))';
    ST.dom.empty.style.display = 'none';
    res.view = {}; res.markerByHunk = {}; res.lineHtmlByCol = {};
    ST.onlyCardEls = {};
    cols.forEach(function (col) {
      var a = res.activeCols.indexOf(col);
      var lines = res.linesByCol[col];
      var frozen = a < 0;
      var letter = col === 0 ? 'A' : (col === 1 ? 'B' : 'C');
      var cls = letter.toLowerCase();
      var name = res.namesByCol[col] || '未命名标签';
      var editing = (ST.editCol === col && ST.editState && ST.editState.col === col && !frozen);
      var editBtnHtml = '<button type="button" class="cmp-editlock' + (editing ? ' unlocked' : '') + '" data-editlock="' + col + '" title="' +
        (frozen ? '冻结栏不可编辑；请先取消冻结' : (editing ? '点击上锁并退出编辑（未保存修改会提示确认）' : '编辑锁：解锁后可修改该标签正文，保存才会写回原稿')) + '"' +
        (frozen ? ' disabled' : '') + '>' + (editing ? '🔓 编辑中' : '🔒 编辑锁') + '</button>';
      var freezeBtnHtml = '<button type="button" class="cmp-lock' + (frozen ? ' on' : '') + '" data-lock="' + col + '" title="' +
        (frozen ? '取消冻结：恢复参与对比' : '冻结该栏：保留显示，但不参与对比、同步与高亮') + '"' + (editing ? ' disabled' : '') + '>' +
        (frozen ? '🔒 已冻结' : '🔓 冻结') + '</button>';
      var metaTxt = editing ? ('编辑中 · ' + res.textsByCol[col].length + ' 字') : (lines.length + ' 行 · ' + res.textsByCol[col].length + ' 字');
      var headerHtml = '<div class="cmp-pane-hd">' +
          '<span class="cmp-badge ' + cls + '">' + letter + '</span>' +
          '<span class="cmp-name" title="' + escAttr(name) + '">' + escHtml(name) + '</span>' +
          '<span class="cmp-pane-meta">' + metaTxt + '</span>' +
          '<span class="cmp-pane-sp"></span>' +
          editBtnHtml + freezeBtnHtml +
        '</div>';
      var pane = document.createElement('div');
      pane.className = 'cmp-pane' + (frozen ? ' cmp-frozen' : '') + (editing ? ' cmp-editing' : '');
      pane.setAttribute('data-col', String(col));
      if (editing) {
        pane.innerHTML = headerHtml + '<div class="cmp-pane-body cmp-editbody" tabindex="0"></div>';
        hostEl.appendChild(pane);
        var ebody = pane.querySelector('.cmp-pane-body');
        renderEditPanel(col, ebody);
        res.view[col] = {
          col: col, a: a, frozen: false, name: name, text: res.textsByCol[col],
          lines: lines, pane: pane, body: ebody, linesEl: null, lineEls: [], mini: null,
          lineRows: a >= 0 ? res.lineRows[col] : null,
          exact: a >= 0 ? res.index[col].exact : null,
          norm: a >= 0 ? res.index[col].norm : null,
          markers: [], markerByHunk: {}
        };
        bindPaneHeaderButtons(pane, col);
        return;
      }
      var rangesByLine = a >= 0 ? rangesByLineFor(res.highlights[a], lines) : null;
      var diffMark = null;
      if (a >= 0) {
        diffMark = {};
        var spans = res.hunkSpans[col];
        for (var hi = 0; hi < spans.length; hi++) {
          var sp = spans[hi];
          if (!sp) continue;
          for (var ln = sp[0]; ln <= sp[1]; ln++) diffMark[ln - 1] = 1;
        }
      }
      var parts = new Array(lines.length), txHtmlArr = new Array(lines.length);
      for (var i = 0; i < lines.length; i++) {
        var t = lines[i];
        var dm = (a >= 0 && res.diffByLine && res.diffByLine[col]) ? res.diffByLine[col][i] : null;
        var tx = lineTextHtml(t, rangesByLine ? rangesByLine[i] : null, dm);
        txHtmlArr[i] = tx;
        parts[i] = '<div class="cmp-line' + (diffMark && diffMark[i] ? ' cmp-diff' : '') + '" data-col="' + col + '" data-li="' + i + '">' +
          '<span class="cmp-ln">' + (i + 1) + '</span>' +
          '<span class="cmp-tx">' + tx + '</span></div>';
      }
      res.lineHtmlByCol[col] = txHtmlArr;
      pane.innerHTML = headerHtml +
        '<div class="cmp-pane-body" tabindex="0"><div class="cmp-lines' + (res.isLarge ? ' cmp-virt' : '') + '">' + parts.join('') + '</div></div>' +
        '<div class="cmp-mini" title="全文差异分布：点击色条跳转到对应差异"></div>';
      hostEl.appendChild(pane);
      var body = pane.querySelector('.cmp-pane-body');
      var linesEl = pane.querySelector('.cmp-lines');
      var mini = pane.querySelector('.cmp-mini');
      var lineEls = Array.prototype.slice.call(linesEl.children);
      var view = {
        col: col, a: a, frozen: frozen, name: name, text: res.textsByCol[col],
        lines: lines, pane: pane, body: body, linesEl: linesEl, lineEls: lineEls, mini: mini,
        lineRows: a >= 0 ? res.lineRows[col] : null,
        exact: a >= 0 ? res.index[col].exact : null,
        norm: a >= 0 ? res.index[col].norm : null,
        markers: [], markerByHunk: {}
      };
      res.view[col] = view;
      /* eslint-disable no-loop-func */
      (function (c, b) {
        b.addEventListener('scroll', function () { onPaneScroll(c); }, { passive: true });
        b.addEventListener('click', function (ev) {
          if (!ST.manualAlign) return;
          var lineEl = ev.target.closest ? ev.target.closest('.cmp-line[data-li]') : null;
          if (!lineEl) return;
          var li = parseInt(lineEl.getAttribute('data-li'), 10);
          if (isFinite(li)) pickAlignLine(c, li, lineEl);
        });
      })(col, body);
      bindPaneHeaderButtons(pane, col);
      mini.addEventListener('click', function (ev) {
        var mk = ev.target.closest ? ev.target.closest('button[data-hunk]') : null;
        if (!mk) return;
        var hi = parseInt(mk.getAttribute('data-hunk'), 10);
        if (hi >= 0 && ST.result && hi < ST.result.hunks.length) { focusHunkAt(hi); }
      });
    });
    buildMiniMarks(res);
    if (ST.align === 'whole') { /* 对齐基准切换无需重算 */ }
    requestAnimationFrame(function () {
      if (!ST.result) return;
      resetSyncBase();
      refreshWindowDiff();
      if (ST.sync) doSync();
    });
  }

  function bindPaneHeaderButtons(pane, col) {
    var lockBtn = pane.querySelector('.cmp-lock');
    if (lockBtn) lockBtn.addEventListener('click', function () { toggleFreeze(col); });
    var editBtn = pane.querySelector('.cmp-editlock');
    if (editBtn) editBtn.addEventListener('click', function () {
      if (ST.editCol === col) requestExitEdit();
      else unlockEdit(col);
    });
  }

  function buildMiniMarks(res) {
    var total = res.hunks.length;
    if (!total) return;
    var step = total > MAX_MINI_MARKS ? Math.ceil(total / MAX_MINI_MARKS) : 1;
    res.markerByHunk = {};
    res.activeCols.forEach(function (col) {
      var v = res.view[col]; if (!v || !v.mini || !v.lineEls || !v.lineEls.length) return;
      var nLines = v.lines.length || 1;
      var frag = document.createDocumentFragment();
      v.markers = []; v.markerByHunk = {};
      for (var hi = 0; hi < total; hi += step) {
        var sp = res.hunkSpans[col][hi];
        var line = sp ? sp[0] : lineForRow(col, res.hunks[hi][0]);
        var top = Math.max(0, Math.min(100, ((line - 1) / nLines) * 100));
        var b = document.createElement('button');
        b.type = 'button'; b.className = 'cmp-mk'; b.style.top = top.toFixed(2) + '%';
        b.setAttribute('data-hunk', String(hi));
        b.title = '第 ' + (hi + 1) + ' 处差异 · 第 ' + line + ' 行' + (step > 1 ? '（色条按 ' + step + ' 处抽样显示）' : '');
        frag.appendChild(b);
        v.markers.push(b); v.markerByHunk[hi] = b;
      }
      v.mini.innerHTML = '';
      v.mini.appendChild(frag);
    });
  }

  /* 空状态 / 加载中 / 错误提示 */
  function renderEmpty(reason) {
    var d = ST.dom; if (!d) return;
    if (ST.result) { d.empty.style.display = 'none'; applyViewMode(); return; }
    d.panes.style.display = 'none';
    if (d.only) d.only.classList.remove('on');
    d.empty.style.display = '';
    var docs = ST.docs || [];
    var html = '';
    if (reason === 'cancelled') {
      html = '<div class="ico">⏹</div><h5>已取消本次对比</h5><p>原标签没有任何修改。可以调整忽略规则、粒度或相似度后重新开始。</p><div class="acts"><button type="button" class="cmp-btn accent" data-act="run">重新对比</button></div>';
    } else if (ST.busy || reason === 'busy') {
      html = '<div class="cmp-spin"></div><h5>正在逐行对齐并计算差异…</h5><p>' + (ST.plan ? '共 ' + ST.plan.total + ' 字，大文稿需要一点时间，请稍候' : '请稍候') + '</p>';
    } else if (reason === 'error') {
      html = '<div class="ico">!</div><h5>对比没有完成</h5><p>可能是文稿结构异常或内存不足。可以尝试减少一栏、关闭部分标签后重试。</p><div class="acts"><button type="button" class="cmp-btn accent" data-act="run">重新对比</button></div>';
    } else if (docs.length < 2) {
      html = '<div class="ico">⇄</div><h5>至少需要 2 个标签才能对比</h5><p>先在主界面导入文档，每个文件会成为一个标签；导入完成后再回来打开「文档对比」。<br>如果只需要核对两份稿子，同一个文件导入两次也可以分别修改后再对比。</p>' +
        '<div class="acts"><button type="button" class="cmp-btn accent" data-act="import">导入文档…</button></div>';
    } else if (reason === 'frozen') {
      var frozenCount = 0;
      for (var i = 0; i < 3; i++) if (ST.frozen[i]) frozenCount++;
      html = '<div class="ico">🔒</div><h5>参与对比的栏不足 2 个</h5><p>当前有 ' + frozenCount + ' 栏被冻结。点栏头的「取消冻结」或按「开始对比」前先解冻，至少保留 2 栏参与对比。</p><div class="acts"><button type="button" class="cmp-btn accent" data-act="run">重新对比</button></div>';
    } else if (!ST.sources[0] || !ST.sources[1]) {
      html = '<div class="ico">⇄</div><h5>选择要对比的两个标签</h5><p>在上方 A、B 两栏各选一个标签；需要三方核对时点「＋ 加入第三份」。<br>对比只读，不会改动标签内容。</p>';
    } else {
      html = '<div class="ico">⇄</div><h5>已选好标签，可以开始对比</h5><p>' + escHtml((ST.docMap[ST.sources[0]] || {}).name || 'A') + '  ↔  ' + escHtml((ST.docMap[ST.sources[1]] || {}).name || 'B') + (ST.showThird && ST.sources[2] ? '  ↔  ' + escHtml((ST.docMap[ST.sources[2]] || {}).name || 'C') : '') + '<br>点击「开始对比」生成逐行对照与差异高亮。</p><div class="acts"><button type="button" class="cmp-btn accent" data-act="run">开始对比</button></div>';
    }
    d.empty.innerHTML = html;
  }

  /* ======================================================================
   * 七、滚动同步 / 窗口差异 / 差异跳转
   * ====================================================================== */
  function getTopLine(col) {
    var res = ST.result; if (!res) return 1;
    var v = res.view[col]; if (!v) return 1;
    var els = v.lineEls; if (!els.length) return 1;
    var st = v.body.scrollTop + 1;
    var lo = 0, hi = els.length - 1, ans = els.length - 1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (els[mid].offsetTop + els[mid].offsetHeight > st) { ans = mid; hi = mid - 1; }
      else lo = mid + 1;
    }
    return ans + 1;
  }

  function getBottomLine(col) {
    var res = ST.result; if (!res) return 1;
    var v = res.view[col]; if (!v) return 1;
    var els = v.lineEls; if (!els.length) return 1;
    var bottomPoint = v.body.scrollTop + Math.max(1, v.body.clientHeight) - 2;
    var lo = 0, hi = els.length - 1, ans = 0;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (els[mid].offsetTop < bottomPoint) { ans = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    return Math.max(1, ans + 1);
  }

  function scrollToLine(col, line1, mode) {
    var res = ST.result; if (!res) return;
    var v = res.view[col]; if (!v || !v.lineEls.length) return;
    var idx = Math.max(0, Math.min(v.lineEls.length - 1, Math.round(line1) - 1));
    var el = v.lineEls[idx];
    var target = el.offsetTop;
    if (mode === 'center') target = el.offsetTop - Math.round(v.body.clientHeight * 0.24);
    else target = el.offsetTop;
    var max = Math.max(0, v.body.scrollHeight - v.body.clientHeight);
    v.body.scrollTop = Math.max(0, Math.min(max, target));
  }

  function rowForLine(col, line1) {
    var res = ST.result; if (!res) return -1;
    var table = res.lineRows[col]; if (!table || !table.length) return -1;
    var ln = Math.max(1, Math.min(table.length, line1));
    var r = table[ln - 1];
    if (r >= 0) return r;
    for (var k = ln; k < Math.min(table.length, ln + 20); k++) if (table[k] >= 0) return table[k];
    for (var k2 = ln - 2; k2 >= Math.max(0, ln - 20); k2--) if (table[k2] >= 0) return table[k2];
    return -1;
  }

  /* 对齐行 row 在该栏对应第几行（该栏没有这行时取上下最近的一行），1 基 */
  function lineForRow(col, row) {
    var res = ST.result; if (!res) return 1;
    var a = res.activeCols.indexOf(col); if (a < 0) return 1;
    var n = res.rows.length;
    if (!n) return 1;
    row = Math.max(0, Math.min(n - 1, row));
    if (res.rows[row][a] !== null) return res.mapping[a][row] + 1;
    for (var r = row + 1; r < Math.min(n, row + 50); r++) if (res.rows[r][a] !== null) return res.mapping[a][r] + 1;
    for (var r2 = row - 1; r2 >= Math.max(0, row - 50); r2--) if (res.rows[r2][a] !== null) return res.mapping[a][r2] + 1;
    return res.mapping[a][row] + 1;
  }

  function resetSyncBase() {
    ST.lastTop = {};
    if (!ST.result) return;
    ST.result.activeCols.forEach(function (col) { ST.lastTop[col] = getTopLine(col); });
  }

  function anchorKey(col, top) {
    var v = ST.result.view[col];
    var lines = v.lines, n = lines.length;
    for (var ln = top; ln <= Math.min(n, top + 5); ln++) {
      var t = trim(lines[ln - 1]);
      if (t) return { key: t, line: ln };
    }
    return { key: '', line: top };
  }

  function matchTarget(col, key, hint, offset, delta) {
    var v = ST.result.view[col];
    var n = v.lines.length || 1;
    function clamp(x) { return Math.max(1, Math.min(n, x)); }
    if (key) {
      var cand = v.exact.get(key);
      if (cand) return clamp(pickNearest(cand, hint) - offset);
      var nk = normKey(key);
      if (nk) {
        var cand2 = v.norm.get(nk);
        if (cand2) return clamp(pickNearest(cand2, hint) - offset);
      }
      if (key.length >= 6) {
        var best = null;
        var lo = Math.max(1, hint - 25), hi = Math.min(n, hint + 25);
        for (var ln = lo; ln <= hi; ln++) {
          var s = trim(v.lines[ln - 1]);
          if (!s) continue;
          if (Math.abs(s.length - key.length) > Math.max(8, Math.floor(key.length / 2))) continue;
          if (quickRatio(key, s) < 0.8) continue;
          var r = lineSim(key, s, 0.8);
          if (r >= 0.8 && (!best || r > best[0])) best = [r, ln];
        }
        if (best) return clamp(best[1] - offset);
      }
    }
    return clamp(hint + delta);
  }

  function nearDiffLine(col, top, bottom) {
    var res = ST.result; if (!res) return null;
    var spans = res.hunkSpans[col]; if (!spans || !spans.length) return null;
    var best = null;
    for (var i = 0; i < spans.length; i++) {
      var sp = spans[i];
      var pos;
      if (!sp) {
        var a = res.activeCols.indexOf(col);
        if (a < 0) continue;
        pos = res.mapping[a][res.hunks[i][0]] + 1;
      } else {
        if (sp[0] > bottom) break;
        pos = Math.max(sp[0], top);
      }
      if (top <= pos && pos <= bottom) {
        if (best === null || Math.abs(pos - top) < Math.abs(best - top)) best = pos;
      }
    }
    return best;
  }

  function doSync() {
    if (!ST.sync || ST.syncing || !ST.result) return;
    var res = ST.result;
    var anchor = ST.anchor;
    if (anchor === null || !res.view[anchor] || res.view[anchor].a < 0 || ST.frozen[anchor]) return;
    ST.syncing = true;
    try {
      var top = getTopLine(anchor), bottom = getBottomLine(anchor);
      var prevTop = ST.lastTop[anchor] || top;
      var delta = top - prevTop;
      ST.lastTop[anchor] = top;
      var anchorLine = null, how = 'text';
      if (ST.align === 'whole') { anchorLine = top; how = 'row'; }
      else if (ST.align === 'diff') {
        var dl = nearDiffLine(anchor, top, bottom);
        if (dl !== null) { anchorLine = dl; how = 'row'; }
      }
      var row = null, key = '', offset = 0;
      if (how === 'row') {
        row = rowForLine(anchor, anchorLine);
        if (row < 0) how = 'text'; else offset = anchorLine - top;
      }
      if (how === 'text') {
        var ak = anchorKey(anchor, top);
        key = ak.key; offset = ak.line - top;
      }
      for (var i = 0; i < res.activeCols.length; i++) {
        var col = res.activeCols[i];
        if (col === anchor) continue;
        var target;
        if (how === 'row') target = lineForRow(col, row) - offset;
        else target = matchTarget(col, key, ST.lastTop[col] || 1, offset, delta);
        var n = res.linesByCol[col].length;
        target = Math.max(1, Math.min(n, target));
        ST.lastTop[col] = target;
        scrollToLine(col, target, 'top');
      }
      ST.suppressUntil = nowMs() + 110;
    } finally {
      ST.syncing = false;
    }
  }

  function onPaneScroll(col) {
    if (!ST.open || !ST.result || ST.syncing) return;
    var v = ST.result.view[col]; if (!v) return;
    if (nowMs() < ST.suppressUntil) {
      if (!ST.winTimer) ST.winTimer = setTimeout(function () { ST.winTimer = 0; refreshWindowDiff(); }, 130);
      return;
    }
    ST.anchor = col;
    if (ST.sync && v.a >= 0 && !ST.frozen[col]) {
      if (!ST.syncTimer) ST.syncTimer = setTimeout(function () { ST.syncTimer = 0; doSync(); }, 16);
    }
    if (!ST.winTimer) ST.winTimer = setTimeout(function () { ST.winTimer = 0; refreshWindowDiff(); }, 130);
  }

  function refreshWindowDiff() {
    var res = ST.result; if (!res) { ST.windowHunks = []; updateCounter(); return; }
    if (!res.hunks.length) { ST.windowHunks = []; updateCounter(); return; }
    var picked = {};
    for (var i = 0; i < res.activeCols.length; i++) {
      var col = res.activeCols[i], v = res.view[col];
      if (!v || !v.lineRows || !v.lineRows.length) continue;
      var top = getTopLine(col), bottom = getBottomLine(col);
      var table = v.lineRows;
      top = Math.max(1, Math.min(table.length, top));
      bottom = Math.max(1, Math.min(table.length, bottom));
      var topRow = table[top - 1], botRow = table[bottom - 1];
      if (topRow < 0) { for (var k = top; k < Math.min(table.length, top + 20); k++) if (table[k] >= 0) { topRow = table[k]; break; } }
      if (botRow < 0) { for (var k2 = bottom - 2; k2 >= Math.max(0, bottom - 20); k2--) if (table[k2] >= 0) { botRow = table[k2]; break; } }
      if (topRow < 0 || botRow < 0) continue;
      var lo = Math.min(topRow, botRow), hi = Math.max(topRow, botRow);
      for (var h = 0; h < res.hunks.length; h++) {
        var hk = res.hunks[h];
        if (hk[0] > hi) break;
        if (hk[1] >= lo) picked[h] = 1;
      }
    }
    ST.windowHunks = Object.keys(picked).map(Number).sort(function (a, b) { return a - b; });
    updateCounter();
  }

  function updateCounter() {
    var d = ST.dom; if (!d) return;
    updateReviewUI();
    var res = ST.result;
    if (!res) {
      d.cnt.textContent = ST.busy ? '正在对比…' : '尚未对比';
      d.cnt.className = 'cmp-pill';
      d.stat.textContent = '';
      return;
    }
    if (!res.hunks.length) {
      d.cnt.textContent = '✓ 完全一致 · 0 处差异';
      d.cnt.className = 'cmp-pill ok';
      d.stat.textContent = '相同 ' + res.stats.sameChars + ' 字 · ' + res.stats.samePct + '%';
      return;
    }
    var pieces = [];
    pieces.push(ST.windowHunks.length ? ('本窗口 ' + ST.windowHunks.length + ' 处差异') : '本窗口无差异');
    pieces.push('全文 ' + res.hunks.length + ' 处');
    if (ST.focusHunk >= 0) pieces.push('当前第 ' + (ST.focusHunk + 1) + ' 处');
    d.cnt.textContent = pieces.join(' · ');
    d.cnt.className = 'cmp-pill' + (ST.windowHunks.length ? '' : ' warn');
    d.stat.textContent = '相同 ' + res.stats.sameChars + ' 字 · ' + res.stats.samePct + '%';
  }

  function clearFocusMarks() {
    for (var i = 0; i < ST.focusEls.length; i++) {
      try { ST.focusEls[i].classList.remove('cmp-focus'); } catch (e) {}
    }
    for (var j = 0; j < ST.focusMarkers.length; j++) {
      try { ST.focusMarkers[j].classList.remove('cur'); } catch (e) {}
    }
    ST.focusEls = []; ST.focusMarkers = [];
  }

  function applyFocus() {
    clearFocusMarks();
    var res = ST.result; if (!res || ST.focusHunk < 0 || ST.focusHunk >= res.hunks.length) return;
    var g = ST.focusHunk;
    res.activeCols.forEach(function (col) {
      var v = res.view[col]; if (!v) return;
      var sp = res.hunkSpans[col][g];
      var els = [];
      if (sp) {
        for (var ln = sp[0]; ln <= sp[1]; ln++) if (v.lineEls[ln - 1]) els.push(v.lineEls[ln - 1]);
      } else {
        var one = lineForRow(col, res.hunks[g][0]);
        if (v.lineEls[one - 1]) els.push(v.lineEls[one - 1]);
      }
      for (var i = 0; i < els.length; i++) { els[i].classList.add('cmp-focus'); ST.focusEls.push(els[i]); }
      var mk = v.markerByHunk && v.markerByHunk[g];
      if (mk) { mk.classList.add('cur'); ST.focusMarkers.push(mk); }
    });
  }

  function describeFocus() {
    var res = ST.result; if (!res || ST.focusHunk < 0) return;
    var g = ST.focusHunk, h = res.hunks[g], parts = [];
    res.activeCols.forEach(function (col) {
      var sp = res.hunkSpans[col][g];
      var letter = col === 0 ? 'A' : (col === 1 ? 'B' : 'C');
      if (sp) parts.push(letter + ' 第 ' + sp[0] + (sp[1] > sp[0] ? '–' + sp[1] : '') + ' 行');
      else parts.push(letter + ' 此处为新增/删除');
    });
    var sample = '';
    for (var q = 0; q < res.hunks[g].length; q++) {
      var idx = res.hunks[g][q];
      for (var p = 0; p < res.rows[idx].length; p++) {
        var t = res.rows[idx][p];
        if (t && trim(t)) { sample = trim(t); break; }
      }
      if (sample) break;
    }
    if (sample.length > 46) sample = sample.slice(0, 46) + '…';
    setStatus('当前第 ' + (g + 1) + ' / ' + res.hunks.length + ' 处差异 · ' + parts.join(' ｜ ') + ' ｜ ' + (sample || '（空行）'));
  }

  function focusHunkAt(index, fromScroll) {
    var res = ST.result; if (!res || !res.hunks.length) return;
    ST.focusHunk = Math.max(0, Math.min(res.hunks.length - 1, index));
    /* 滚到该差异处（居中偏上）；仅看差异模式下滚动差异卡片 */
    var onlyMode = !!(ST.onlyDiff && ST.editCol < 0 && !ST.manualAlign && ST.dom && ST.dom.only && ST.dom.only.classList.contains('on'));
    ST.syncing = true;
    try {
      if (!onlyMode) {
        res.activeCols.forEach(function (col) {
          var sp = res.hunkSpans[col][ST.focusHunk];
          var line = sp ? sp[0] : lineForRow(col, res.hunks[ST.focusHunk][0]);
          scrollToLine(col, Math.max(1, line - 1), 'center');
          ST.lastTop[col] = getTopLine(col);
        });
      }
      ST.suppressUntil = nowMs() + 130;
    } finally { ST.syncing = false; }
    applyFocus();
    refreshWindowDiff();
    updateCounter();
    describeFocus();
    syncOnlyFocus();
    if (onlyMode) return;
    if (!fromScroll) {
      try {
        var v = res.view[res.activeCols[0]];
        if (v && v.body) v.body.focus({ preventScroll: true });
      } catch (e) {}
    }
  }

  function jump(delta) {
    var res = ST.result;
    if (!res || !res.hunks.length) { toast('当前没有差异可定位', 'warn'); return; }
    var H = res.hunks.length;
    if (ST.focusHunk < 0) {
      if (ST.windowHunks.length) {
        ST.focusHunk = delta >= 0 ? ST.windowHunks[0] : ST.windowHunks[ST.windowHunks.length - 1];
      } else {
        var col = res.activeCols[0], top = getTopLine(col), pick = -1;
        if (delta >= 0) {
          for (var i = 0; i < H; i++) {
            var sp = res.hunkSpans[col][i];
            var ln = sp ? sp[0] : lineForRow(col, res.hunks[i][0]);
            if (ln >= top) { pick = i; break; }
          }
          if (pick < 0) pick = 0;
        } else {
          for (var j = H - 1; j >= 0; j--) {
            var sp2 = res.hunkSpans[col][j];
            var ln2 = sp2 ? sp2[0] : lineForRow(col, res.hunks[j][0]);
            if (ln2 <= top) { pick = j; break; }
          }
          if (pick < 0) pick = H - 1;
        }
        ST.focusHunk = pick;
      }
    } else {
      ST.focusHunk = (ST.focusHunk + delta + H) % H;
    }
    focusHunkAt(ST.focusHunk);
  }

  /* ======================================================================
   * 八、开关 / 冻结 / 导入
   * ====================================================================== */
/* ======================================================================
   * 六B、v6.26 专业增强：核对进度 / 仅看差异 / 搜索 / 手动对齐 / 导出 / 编辑锁
   * ====================================================================== */
  function hashStr(s) {
    var h = 2166136261, str = String(s == null ? '' : s);
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul ? Math.imul(h, 16777619) : ((h * 16777619) | 0);
    }
    return (h >>> 0).toString(16);
  }
  function loadReviewStore() {
    if (ST.reviewStore && typeof ST.reviewStore === 'object') return ST.reviewStore;
    try {
      var raw = JSON.parse(g.localStorage.getItem(REVIEW_KEY) || '{}');
      ST.reviewStore = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    } catch (e) { ST.reviewStore = {}; }
    return ST.reviewStore;
  }
  function reviewMap(create) {
    var store = loadReviewStore(), sig = ST.reviewSig || '';
    if (!sig) return {};
    if (!store[sig] && create) store[sig] = {};
    return store[sig] || {};
  }
  function initReviewForResult() {
    loadReviewStore();
    ST.reviewSig = ST.result ? (ST.result.sig || '') : '';
    ST.reviewed = reviewMap(false);
    updateReviewUI();
  }
  function hunkKey(res, hi) {
    if (!res || !res.hunks || !res.hunks[hi]) return '';
    var h = res.hunks[hi], parts = [];
    for (var r = h[0]; r <= h[1]; r++) {
      var row = (res.cmpRows && res.cmpRows[r]) ? res.cmpRows[r] : res.rows[r];
      parts.push(JSON.stringify(row));
    }
    return hashStr((res.activeCols ? res.activeCols.length : 0) + '|' + parts.join('\n'));
  }
  function isReviewed(hi) {
    if (!ST.result) return false;
    return !!reviewMap(false)[hunkKey(ST.result, hi)];
  }
  function setReviewed(hi, on) {
    if (!ST.result) return;
    var m = reviewMap(true);
    var k = hunkKey(ST.result, hi);
    if (on) m[k] = 1; else delete m[k];
    var store = loadReviewStore();
    var keys = Object.keys(store);
    if (keys.length > 40) {
      keys.sort();
      while (keys.length > 40) delete store[keys.shift()];
    }
    try { g.localStorage.setItem(REVIEW_KEY, JSON.stringify(store)); } catch (e) {}
    ST.reviewed = m;
    updateReviewUI();
  }
  function reviewedCount() {
    if (!ST.result) return 0;
    var m = reviewMap(false), n = 0, hunks = ST.result.hunks || [];
    for (var hi = 0; hi < hunks.length; hi++) if (m[hunkKey(ST.result, hi)]) n++;
    return n;
  }
  function updateReviewUI() {
    var d = ST.dom; if (!d || !d.reviewProg) return;
    var total = ST.result ? ST.result.hunks.length : 0;
    var n = ST.result ? reviewedCount() : 0;
    d.reviewProg.textContent = '已核对 ' + n + '/' + total;
    d.reviewProg.className = 'cmp-pill ' + (total > 0 && n >= total ? 'ok' : 'dim');
    var onlyProg = byId('wcmpOnlyProg');
    if (onlyProg) onlyProg.textContent = '已核对 ' + n + ' / ' + total;
  }

  function renderOnlyDiff() {
    var d = ST.dom; if (!d || !d.only) return;
    var res = ST.result;
    if (!res) { d.only.innerHTML = ''; d.only.classList.remove('on'); return; }
    var total = res.hunks.length, n = reviewedCount();
    var html = '<div class="cmp-only-head"><b>仅看差异</b><span class="cmp-only-prog" id="wcmpOnlyProg">已核对 ' + n + ' / ' + total + '</span><span>共 ' + total + ' 处差异 · 点击卡片可定位；勾选“已核对”会自动保存进度</span></div>';
    if (!total) {
      html += '<div class="cmp-empty" style="position:static;background:transparent;min-height:220px"><div class="ico">✓</div><h5>没有差异</h5><p>当前忽略规则与对齐设置下，参与对比的栏内容一致。</p></div>';
    } else {
      for (var hi = 0; hi < total; hi++) {
        var h = res.hunks[hi];
        var cardCls = 'cmp-ocard' + (ST.focusHunk === hi ? ' cur' : '') + (isReviewed(hi) ? ' reviewed' : '');
        html += '<div class="' + cardCls + '" data-hi="' + hi + '">' +
          '<div class="cmp-ocard-hd"><span class="idx">差异 ' + (hi + 1) + ' / ' + total + '</span>' +
          '<span>对应定位：A/B 第 ' + (res.hunkSpans[res.activeCols[0]] && res.hunkSpans[res.activeCols[0]][hi] ? res.hunkSpans[res.activeCols[0]][hi][0] + '–' + res.hunkSpans[res.activeCols[0]][hi][1] : '—') + ' 行</span>' +
          '<span class="sp"></span>' +
          '<label><input type="checkbox" data-rev="' + hi + '"' + (isReviewed(hi) ? ' checked' : '') + '> 已核对</label>' +
          '<button type="button" data-copy-hi="' + hi + '">复制此差异</button></div>' +
          '<div class="cmp-ocard-grid g' + (res.activeCols.length === 3 ? '3' : '2') + '">';
        res.activeCols.forEach(function (col) {
          var letter = col === 0 ? 'A' : (col === 1 ? 'B' : 'C');
          var cls = letter.toLowerCase();
          html += '<div class="cmp-ocard-col"><div class="cn"><span class="cmp-badge ' + cls + '" style="width:16px;height:16px;font-size:9px;border-radius:4px">' + letter + '</span>' + escHtml(res.namesByCol[col] || '未命名标签') + '</div>';
          var sp = res.hunkSpans[col] ? res.hunkSpans[col][hi] : null;
          var arr = res.lineHtmlByCol[col] || [];
          if (!sp) {
            html += '<div class="cmp-ocard-line none">（此栏无对应行 · 新增/删除）</div>';
          } else {
            for (var ln = sp[0]; ln <= sp[1]; ln++) {
              var li = ln - 1;
              html += '<div class="cmp-ocard-line diff">' + (arr[li] != null ? arr[li] : escHtml(res.linesByCol[col][li] || '')) + '</div>';
            }
          }
          html += '</div>';
        });
        html += '</div></div>';
      }
    }
    d.only.innerHTML = html;
    updateReviewUI();
  }

  function syncOnlyFocus() {
    if (!ST.result || !ST.dom || !ST.dom.only) return;
    var cards = ST.dom.only.querySelectorAll('.cmp-ocard');
    for (var i = 0; i < cards.length; i++) {
      var on = parseInt(cards[i].getAttribute('data-hi'), 10) === ST.focusHunk;
      cards[i].classList.toggle('cur', on);
      if (on && ST.dom.only.classList.contains('on') && cards[i].scrollIntoView) {
        try { cards[i].scrollIntoView({ block: 'nearest' }); } catch (e) {}
      }
    }
  }

  function applyViewMode() {
    var d = ST.dom; if (!d) return;
    var res = ST.result;
    if (!res) {
      d.empty.style.display = '';
      d.panes.style.display = 'none';
      if (d.only) { d.only.classList.remove('on'); d.only.innerHTML = ''; }
      updateAnchorButtons();
      return;
    }
    d.empty.style.display = 'none';
    var showOnly = !!(ST.onlyDiff && ST.editCol < 0 && !ST.manualAlign);
    if (showOnly) {
      renderOnlyDiff();
      d.only.classList.add('on');
      d.panes.style.display = 'none';
    } else {
      d.only.classList.remove('on');
      d.panes.style.display = 'grid';
    }
    updateAnchorButtons();
  }

  function toggleOnlyDiff() {
    if (ST.editCol >= 0) { toast('请先保存或取消编辑，再切换「仅看差异」', 'warn'); return; }
    if (!ST.result) { toast('请先完成一次对比，再使用「仅看差异」', 'warn'); return; }
    if (ST.manualAlign && !ST.onlyDiff) {
      ST.manualAlign = false; ST.alignPick = null; clearAlignPickMarks();
    }
    ST.onlyDiff = !ST.onlyDiff;
    if (ST.onlyDiff) ST.exportOnlyDiff = true;
    savePrefs();
    if (ST.dom && ST.dom.onlyDiff) ST.dom.onlyDiff.classList.toggle('on', !!ST.onlyDiff);
    if (ST.dom && ST.dom.manualBtn) ST.dom.manualBtn.classList.toggle('on', !!ST.manualAlign);
    if (ST.dom && ST.dom.shell) ST.dom.shell.classList.toggle('cmp-manual', !!ST.manualAlign);
    updateExportOptionsUI();
    applyViewMode();
    if (ST.onlyDiff) setStatus('仅看差异：共 ' + ST.result.hunks.length + ' 处差异，勾选“已核对”自动保存进度');
    else {
      setStatus('已切回对照视图');
      resetSyncBase();
      requestAnimationFrame(function () { if (ST.result && ST.sync) doSync(); refreshWindowDiff(); });
    }
  }

  /* ---------- 跨栏搜索 ---------- */
  function clearSearchMarks() {
    var res = ST.result;
    if (res && res.view) {
      res.activeCols.forEach(function (col) {
        var v = res.view[col]; if (!v || !v.lineEls) return;
        for (var i = 0; i < v.lineEls.length; i++) {
          if (v.lineEls[i] && v.lineEls[i].classList) {
            v.lineEls[i].classList.remove('cmp-search-hit');
            v.lineEls[i].classList.remove('cmp-search-cur');
          }
        }
      });
    }
    ST.searchEls = [];
  }
  function updateSearchUI() {
    var d = ST.dom; if (!d) return;
    var m = ST.search.matches || [], idx = ST.search.idx;
    if (d.searchCnt) d.searchCnt.textContent = m.length ? ((idx >= 0 ? idx + 1 : 0) + '/' + m.length) : '0/0';
    var dis = !m.length;
    if (d.searchPrev) d.searchPrev.disabled = dis;
    if (d.searchNext) d.searchNext.disabled = dis;
  }
  function doSearch(q, keepIdx) {
    clearSearchMarks();
    ST.search.q = String(q == null ? '' : q);
    ST.search.matches = []; ST.search.idx = -1;
    var query = trim(ST.search.q);
    if (query && ST.result) {
      var needle = query.toLowerCase();
      var cols = ST.result.activeCols;
      for (var ci = 0; ci < cols.length; ci++) {
        var col = cols[ci], lines = ST.result.linesByCol[col] || [];
        for (var i = 0; i < lines.length; i++) {
          var hay = String(lines[i]).toLowerCase(), from = 0, at;
          while ((at = hay.indexOf(needle, from)) >= 0) {
            ST.search.matches.push({ col: col, line: i, start: at });
            if (ST.search.matches.length >= 1000) break;
            from = at + Math.max(1, needle.length);
          }
          if (ST.search.matches.length >= 1000) break;
        }
        if (ST.search.matches.length >= 1000) break;
      }
    }
    updateSearchUI();
    if (!ST.search.matches.length) {
      if (trim(ST.search.q)) setStatus('搜索 “' + trim(ST.search.q) + '”：没有找到匹配文字');
      return;
    }
    /* 给所有匹配行加淡黄底线 */
    var res = ST.result;
    var seen = {};
    ST.search.matches.forEach(function (mt) {
      var key = mt.col + ':' + mt.line;
      if (seen[key]) return; seen[key] = 1;
      var v = res.view[mt.col], el = v && v.lineEls && v.lineEls[mt.line];
      if (el) el.classList.add('cmp-search-hit');
    });
    jumpSearch(0, true);
  }
  function jumpSearch(delta, initial) {
    var ms = ST.search.matches || [];
    if (!ms.length) { if (!initial) toast(ST.search.q ? '没有找到匹配文字' : '请先输入搜索内容', 'warn'); return; }
    if (initial) ST.search.idx = (ST.search.idx >= 0 ? ST.search.idx : 0);
    else ST.search.idx = (ST.search.idx + delta + ms.length) % ms.length;
    updateSearchUI();
    applySearchFocus(ms[ST.search.idx]);
  }
  function applySearchFocus(m) {
    if (!m || !ST.result) return;
    clearSearchMarks();
    var res = ST.result;
    /* 重新给所有匹配行加淡黄底线，并给当前行加深 */
    var seen = {};
    ST.search.matches.forEach(function (mt) {
      var key = mt.col + ':' + mt.line;
      if (seen[key]) return; seen[key] = 1;
      var v = res.view[mt.col], el = v && v.lineEls && v.lineEls[mt.line];
      if (el) el.classList.add('cmp-search-hit');
    });
    var onlyMode = !!(ST.onlyDiff && ST.editCol < 0 && !ST.manualAlign && ST.dom.only && ST.dom.only.classList.contains('on'));
    var row = rowForLine(m.col, m.line + 1);
    if (onlyMode) {
      if (row >= 0) {
        for (var hi = 0; hi < res.hunks.length; hi++) {
          if (row >= res.hunks[hi][0] && row <= res.hunks[hi][1]) { focusHunkAt(hi, true); break; }
        }
      }
      setStatus('搜索 “' + trim(ST.search.q) + '”：第 ' + (ST.search.idx + 1) + '/' + ST.search.matches.length + ' 处（' + (m.col === 0 ? 'A' : (m.col === 1 ? 'B' : 'C')) + ' 栏第 ' + (m.line + 1) + ' 行）');
      return;
    }
    if (row < 0) row = 0;
    ST.syncing = true;
    try {
      res.activeCols.forEach(function (col) {
        var target = col === m.col ? (m.line + 1) : lineForRow(col, row);
        scrollToLine(col, target, 'center');
        var v = res.view[col], el = v && v.lineEls && v.lineEls[target - 1];
        if (el) { el.classList.add('cmp-search-cur'); ST.searchEls.push(el); }
        ST.lastTop[col] = getTopLine(col);
      });
      ST.suppressUntil = nowMs() + 160;
    } finally { ST.syncing = false; }
    setStatus('搜索 “' + trim(ST.search.q) + '”：第 ' + (ST.search.idx + 1) + '/' + ST.search.matches.length + ' 处（' + (m.col === 0 ? 'A' : (m.col === 1 ? 'B' : 'C')) + ' 栏第 ' + (m.line + 1) + ' 行）');
  }
  function refreshSearchAfterResult() {
    if (!ST.dom) return;
    var q = ST.dom.search ? ST.dom.search.value : ST.search.q;
    if (trim(q)) doSearch(q, false);
    else { ST.search = { q: '', matches: [], idx: -1 }; clearSearchMarks(); updateSearchUI(); }
  }

  /* ---------- 手动对齐校正 ---------- */
  function clearAlignPickMarks() {
    for (var i = 0; i < ST.alignPickEls.length; i++) {
      try { ST.alignPickEls[i].classList.remove('cmp-pick'); } catch (e) {}
    }
    ST.alignPickEls = [];
    if (!ST.alignPick) ST.alignPick = {};
  }
  function toggleManualAlign() {
    if (!ST.result) { toast('请先完成一次对比，再用手动对齐校正', 'warn'); return; }
    if (ST.editCol >= 0) { toast('请先保存或取消编辑，再手动对齐', 'warn'); return; }
    ST.manualAlign = !ST.manualAlign;
    ST.alignPick = null; clearAlignPickMarks();
    if (ST.dom && ST.dom.manualBtn) ST.dom.manualBtn.classList.toggle('on', !!ST.manualAlign);
    if (ST.dom && ST.dom.shell) ST.dom.shell.classList.toggle('cmp-manual', !!ST.manualAlign);
    applyViewMode();
    if (ST.manualAlign) setStatus('手动对齐：在每一栏各点一行（选中行变蓝），再点「锁定所选」强制排到同一行；点「清除对齐」可撤销全部锚点');
    else setStatus('已退出手动对齐');
    updateAnchorButtons();
  }
  function pickAlignLine(col, li, el) {
    if (!ST.manualAlign || !ST.result) return;
    if (!ST.alignPick) ST.alignPick = {};
    ST.alignPick[col] = li;
    clearAlignPickMarks();
    var res = ST.result;
    res.activeCols.forEach(function (c) {
      if (typeof ST.alignPick[c] !== 'number') return;
      var v = res.view[c], e = v && v.lineEls && v.lineEls[ST.alignPick[c]];
      if (e) { e.classList.add('cmp-pick'); ST.alignPickEls.push(e); }
    });
    var parts = res.activeCols.map(function (c) {
      var L = c === 0 ? 'A' : (c === 1 ? 'B' : 'C');
      return L + (typeof ST.alignPick[c] === 'number' ? (' 第 ' + (ST.alignPick[c] + 1) + ' 行') : ' 未选');
    });
    setStatus('手动对齐：' + parts.join(' ｜ ') + '（各栏都选中后点「锁定所选」）');
    updateAnchorButtons();
  }
  function lockAnchor() {
    var res = ST.result;
    if (!res || !ST.manualAlign || !ST.alignPick) return;
    var active = res.activeCols, linesArr = [];
    for (var i = 0; i < active.length; i++) {
      var c = active[i];
      if (typeof ST.alignPick[c] !== 'number') { toast('请先在每一栏各点选一行', 'warn'); return; }
      linesArr.push(ST.alignPick[c]);
    }
    var cand = (ST.anchors || []).slice();
    cand.push({ lines: linesArr });
    cand.sort(function (a, b) { return a.lines[0] - b.lines[0]; });
    var lineArrs = active.map(function (c) { return res.linesByCol[c] || []; });
    if (!validAnchors(cand, lineArrs)) {
      toast('这些行与已有对齐锚点的先后顺序冲突，请按相同顺序选择或先「清除对齐」', 'warn');
      return;
    }
    ST.anchors = cand;
    ST.alignPick = null; clearAlignPickMarks();
    updateAnchorButtons();
    onCompareOptionChanged('已锁定 ' + cand.length + ' 处手动对齐');
  }
  function clearAnchors() {
    var had = (ST.anchors && ST.anchors.length) || (ST.alignPick && Object.keys(ST.alignPick).length);
    ST.anchors = []; ST.alignPick = null; clearAlignPickMarks();
    updateAnchorButtons();
    if (!had) return;
    if (ST.result) onCompareOptionChanged('已清除全部手动对齐锚点');
    else setStatus('已清除手动对齐锚点');
  }

  /* ---------- 导出增强：仅差异 / 行号 / 复制当前差异 ---------- */
  function exportRowsForCurrent() {
    var res = ST.result; if (!res) return [];
    if (!ST.exportOnlyDiff) return res.rows;
    var out = [];
    for (var i = 0; i < res.rows.length; i++) {
      if (rowDifferentKeys(res.cmpRows ? res.cmpRows[i] : res.rows[i])) out.push(res.rows[i]);
    }
    return out;
  }
  function buildHunkText(hi) {
    var res = ST.result; if (!res || !res.hunks.length) return '';
    hi = Math.max(0, Math.min(res.hunks.length - 1, hi));
    var h = res.hunks[hi];
    var out = ['差异 ' + (hi + 1) + ' / ' + res.hunks.length + ' · ' + res.activeCols.map(function (c) { return res.namesByCol[c]; }).join(' vs ')];
    for (var r = h[0]; r <= h[1]; r++) {
      for (var ai = 0; ai < res.activeCols.length; ai++) {
        var col = res.activeCols[ai], letter = col === 0 ? 'A' : (col === 1 ? 'B' : 'C');
        var t = res.rows[r][ai];
        out.push(letter + '[' + res.namesByCol[col] + '] ' + (t === null ? '（此栏无对应行）' : String(t)));
      }
    }
    return out.join('\n');
  }
  function copyHunkByIndex(hi) {
    var res = ST.result;
    if (!res || !res.hunks.length) { toast('当前没有差异可复制', 'warn'); return; }
    var txt = buildHunkText(hi);
    copyText(txt).then(function (ok) {
      if (ok) toast('已复制第 ' + (Math.max(0, Math.min(res.hunks.length - 1, hi)) + 1) + ' 处差异到剪贴板');
      else toast('复制失败：当前环境不允许访问剪贴板', 'warn');
    });
  }
  function copyCurrentHunk() {
    var res = ST.result;
    if (!res || !res.hunks.length) { toast('当前没有差异可复制', 'warn'); return; }
    copyHunkByIndex(ST.focusHunk >= 0 ? ST.focusHunk : 0);
  }

  /* ---------- 带锁手动编辑（v6.26） ---------- */
  function exitEditSilent() {
    var had = ST.editCol >= 0;
    ST.editCol = -1; ST.editState = null; ST.editDirty = false;
    if (had && ST.result && ST.plan && ST.dom) {
      renderPanes(ST.plan, ST.result);
      applyViewMode();
      requestAnimationFrame(function () {
        if (!ST.result) return;
        resetSyncBase();
        if (ST.sync && !ST.manualAlign && !ST.onlyDiff) doSync();
        refreshWindowDiff();
      });
    }
    updateRunBtn();
  }
  function computeEditDirty() {
    var st = ST.editState; if (!st) return false;
    for (var i = 0; i < st.units.length; i++) {
      var u = st.units[i];
      if (u.isNew) { if (trim(u.text)) return true; }
      else if (u.deleted || String(u.text) !== String(u.orig)) return true;
    }
    return false;
  }
  function requestExitEdit() {
    if (ST.editCol < 0) return;
    if (!ST.editDirty) {
      exitEditSilent();
      setStatus('已重新上锁：原标签未改动');
      return;
    }
    var h = host(), msg = '放弃未保存的修改并重新上锁？';
    function done(ok) {
      if (!ok) return;
      exitEditSilent();
      setStatus('已放弃未保存的修改并重新上锁');
    }
    if (h.confirm) {
      Promise.resolve(h.confirm({ title: '放弃未保存的修改？', msg: msg, ok: '放弃并上锁', cancel: '继续编辑', danger: true })).then(done);
    } else if (g.confirm && g.confirm(msg)) done(true);
  }
  function unlockEdit(col) {
    if (ST.busy) { toast('正在对比计算，请稍后再解锁编辑', 'warn'); return; }
    if (!ST.result) { toast('请先完成一次对比，再解锁编辑', 'warn'); return; }
    var res = ST.result;
    if (ST.frozen[col] || res.activeCols.indexOf(col) < 0) { toast('冻结栏不参与对比，请先取消冻结再编辑', 'warn'); return; }
    if (ST.editCol === col) return;
    if (ST.stale) { toast('源稿已变化：请先点顶部「重新对比」刷新后再编辑', 'warn'); return; }
    var docId = res.idsByCol ? res.idsByCol[col] : (ST.plan && ST.plan.ids ? ST.plan.ids[col] : '');
    if (!docId) { toast('找不到该栏对应的标签', 'warn'); return; }
    var h = host(), info = null;
    try { info = h.getDocText ? h.getDocText(docId) : null; } catch (e) { info = null; }
    if (!info) { toast('读不到标签内容，无法进入编辑', 'warn'); return; }
    if (normSourceText(info.text) !== normSourceText(res.textsByCol[col])) {
      ST.stale = true; ST.staleInfo = res.namesByCol[col] || '未命名标签';
      showStale([ST.staleInfo]);
      toast('源稿已变化：请先点「重新对比」刷新后再编辑', 'warn');
      return;
    }
    var units = Array.isArray(info.units) ? info.units : [];
    var editable = units.filter(function (u) { return !!u.id; });
    if (!editable.length) { toast('这个标签没有可编辑的正文段（可能全部是冻结块）', 'warn'); return; }
    function enter() {
      ST.editCol = col;
      ST.editDirty = false;
      ST.editState = {
        col: col, docId: docId, name: res.namesByCol[col] || info.name || '未命名标签',
        baseText: normSourceText(info.text),
        units: units.map(function (u, idx) {
          return {
            key: 'u' + idx, ordinal: idx + 1, id: String(u.id || ''), ownerId: String(u.ownerId || ''),
            kind: u.kind || 'block', sp: u.sp || '', spName: u.spName || '未命名',
            head: u.head || '', label: u.label || '', labelShown: u.labelShown || '',
            orig: String(u.body == null ? '' : u.body), text: String(u.body == null ? '' : u.body),
            deleted: false, isNew: false, afterId: '', readonly: !u.id
          };
        }),
        nextKey: 1
      };
      ST.manualAlign = false; ST.alignPick = null; clearAlignPickMarks();
      if (ST.dom && ST.dom.manualBtn) ST.dom.manualBtn.classList.remove('on');
      if (ST.dom && ST.dom.shell) ST.dom.shell.classList.remove('cmp-manual');
      renderPanes(ST.plan, ST.result);
      applyViewMode();
      updateRunBtn();
      setStatus('已解锁「' + ST.editState.name + '」编辑：逐段修改正文，点「保存修改」才会写回原标签；Esc 或点编辑锁可退出');
    }
    if (ST.editCol >= 0 && ST.editDirty) {
      Promise.resolve(h.confirm ? h.confirm({ title: '切换编辑栏？', msg: '当前栏有未保存修改，切换后会放弃这些修改。继续？', ok: '放弃并切换', cancel: '继续编辑', danger: true }) : true).then(function (ok) {
        if (ok) { exitEditSilent(); enter(); }
      });
    } else {
      if (ST.editCol >= 0) exitEditSilent();
      enter();
    }
  }
  function renderEditPanel(col, body) {
    var st = ST.editState;
    if (!st || st.col !== col || !body) return;
    var html = '<div class="cmp-editbar"><span id="wcmpEditDirty">✏️ 编辑锁已解锁 · 修改后点「保存修改」才写回原标签</span><span class="sp"></span>' +
      '<button type="button" class="save" data-edit-act="save">保存修改</button>' +
      '<button type="button" data-edit-act="cancel">取消并上锁</button></div>' +
      '<div class="cmp-edit-note">只修改正文；发言人、分节标题、原稿标签、冻结块和块结构保持不变。' +
      (st.units.some(function (u) { return u.readonly; }) ? ' 标记“只读”的段缺少块 ID，本窗口不会改动它。' : '') +
      ' 活动标签保存后可在主界面 Ctrl+Z 撤销。</div><div class="cmp-editlist">';
    st.units.forEach(function (u, idx) {
      var tag = u.isNew ? '新增段' : ('原第 ' + u.ordinal + ' 段');
      html += '<div class="cmp-editunit' + (u.deleted ? ' del' : '') + (u.isNew ? ' add' : '') + '" data-eidx="' + idx + '">' +
        '<div class="cmp-editunit-hd"><b>' + escHtml(u.spName || '未命名') + '</b>' +
        (u.head ? '<span>分节标题：' + escHtml(u.head) + '</span>' : '') +
        (u.labelShown ? '<span>标签：' + escHtml(u.labelShown) + '</span>' : '') +
        '<span>' + tag + (u.readonly ? '（只读）' : '') + '</span><span class="sp"></span>' +
        (u.readonly ? '' : (u.isNew
          ? '<button type="button" class="delb" data-edit-remove="' + idx + '">移除新增</button>'
          : '<button type="button" class="delb" data-edit-del="' + idx + '">' + (u.deleted ? '恢复此段' : '删除此段') + '</button>')) +
        '</div>' +
        '<textarea data-edit-idx="' + idx + '" rows="' + Math.min(8, Math.max(2, String(u.text || '').split('\n').length)) + '"' +
          (u.deleted ? ' disabled' : (u.readonly ? ' readonly' : '')) + '>' + escHtml(u.text) + '</textarea>' +
        '</div>';
      if (!u.isNew && !u.deleted && !u.readonly && u.id) {
        html += '<button type="button" class="cmp-edit-add" data-edit-add="' + idx + '">＋ 在此段后新增一段</button>';
      }
    });
    html += '</div>';
    body.innerHTML = html;
    if (!body.__cmpEditBound) {
      body.__cmpEditBound = true;
      body.addEventListener('input', function (ev) {
        var ta = ev.target;
        if (!ta || !ta.getAttribute || !ta.getAttribute('data-edit-idx')) return;
        var st2 = ST.editState; if (!st2) return;
        var idx = parseInt(ta.getAttribute('data-edit-idx'), 10);
        var u = st2.units[idx]; if (!u) return;
        u.text = ta.value;
        ST.editDirty = computeEditDirty();
        var dirtyEl = byId('wcmpEditDirty');
        if (dirtyEl) dirtyEl.textContent = ST.editDirty ? '✏️ 有未保存修改 · 点「保存修改」写回原标签' : '✏️ 编辑锁已解锁 · 修改后点「保存修改」才写回原标签';
      });
      body.addEventListener('click', function (ev) {
        var t = ev.target;
        if (!t || !t.closest) return;
        var actBtn = t.closest('button[data-edit-act]');
        if (actBtn) {
          ev.preventDefault();
          if (actBtn.getAttribute('data-edit-act') === 'save') saveEdits();
          else requestExitEdit();
          return;
        }
        var delBtn = t.closest('button[data-edit-del]');
        if (delBtn) {
          var st3 = ST.editState; if (!st3) return;
          var di = parseInt(delBtn.getAttribute('data-edit-del'), 10);
          var du = st3.units[di]; if (!du || du.isNew || du.readonly) return;
          du.deleted = !du.deleted;
          if (du.deleted) {
            /* 若新增段原本挂在被删段之后，改挂到它前面最近的未删原段，避免保存时锚点丢失而跑到文末 */
            for (var q = 0; q < st3.units.length; q++) {
              var nu2 = st3.units[q];
              if (!nu2.isNew || nu2.afterId !== du.id) continue;
              var anchor = '';
              for (var k2 = q - 1; k2 >= 0; k2--) {
                var pu = st3.units[k2];
                if (!pu.isNew && !pu.deleted && !pu.readonly && pu.id) { anchor = pu.id; break; }
              }
              nu2.afterId = anchor;
            }
          }
          ST.editDirty = computeEditDirty();
          rerenderEditPanel();
          return;
        }
        var rmBtn = t.closest('button[data-edit-remove]');
        if (rmBtn) {
          var st4 = ST.editState; if (!st4) return;
          var ri = parseInt(rmBtn.getAttribute('data-edit-remove'), 10);
          if (st4.units[ri] && st4.units[ri].isNew) {
            st4.units.splice(ri, 1);
            ST.editDirty = computeEditDirty();
            rerenderEditPanel();
          }
          return;
        }
        var addBtn = t.closest('button[data-edit-add]');
        if (addBtn) {
          var st5 = ST.editState; if (!st5) return;
          var ai = parseInt(addBtn.getAttribute('data-edit-add'), 10);
          addEditAfter(st5, ai);
          return;
        }
      });
    }
  }
  function rerenderEditPanel() {
    var st = ST.editState; if (!st || ST.editCol < 0 || !ST.result) return;
    var v = ST.result.view[ST.editCol]; if (!v || !v.body) return;
    var top = v.body.scrollTop || 0;
    renderEditPanel(ST.editCol, v.body);
    v.body.scrollTop = top;
    updateRunBtn();
  }
  function addEditAfter(st, idx) {
    var prev = st.units[idx]; if (!prev) return;
    /* 新段挂到最近的“原有且未删除”段之后；同一锚点的多个新增段会在保存时反转顺序以保持界面次序 */
    var anchorId = '';
    for (var k = idx; k >= 0; k--) {
      var u = st.units[k];
      if (!u.isNew && !u.deleted && u.id) { anchorId = u.id; break; }
      if (u.isNew && u.afterId) { anchorId = u.afterId; break; }
    }
    var nu = {
      key: 'new' + (st.nextKey++), ordinal: 0, id: '', ownerId: '', kind: prev.kind || 'block',
      sp: prev.sp || '', spName: prev.spName || '未命名', head: '', label: '', labelShown: '',
      orig: '', text: '', deleted: false, isNew: true, afterId: anchorId, readonly: false
    };
    st.units.splice(idx + 1, 0, nu);
    ST.editDirty = computeEditDirty();
    rerenderEditPanel();
    setTimeout(function () {
      var v = ST.result && ST.result.view[ST.editCol];
      if (!v || !v.body) return;
      var ta = v.body.querySelector('textarea[data-edit-idx="' + (idx + 1) + '"]');
      if (ta) { try { ta.focus(); } catch (e) {} }
    }, 20);
  }
  function collectEditPayload() {
    var st = ST.editState; if (!st) return null;
    var replaces = [], deletes = [], insertGroups = {}, insertOrder = [];
    st.units.forEach(function (u) {
      if (u.isNew) {
        var txt = String(u.text == null ? '' : u.text);
        if (!trim(txt)) return;
        var key = u.afterId || '';
        if (!insertGroups[key]) { insertGroups[key] = []; insertOrder.push(key); }
        insertGroups[key].push({ op: 'insert', afterId: key, sp: u.sp || '', kind: u.kind || 'block', text: txt });
        return;
      }
      if (u.readonly || !u.id) return;
      if (u.deleted) { deletes.push({ op: 'delete', id: u.id }); return; }
      if (String(u.text) !== String(u.orig)) replaces.push({ op: 'replace', id: u.id, text: String(u.text) });
    });
    var inserts = [];
    insertOrder.forEach(function (key) {
      var arr = insertGroups[key];
      if (!key) inserts = inserts.concat(arr);
      else inserts = inserts.concat(arr.slice().reverse());
    });
    var edits = replaces.concat(deletes, inserts);
    return {
      edits: edits, replaces: replaces.length, deletes: deletes.length, inserts: inserts.length,
      baseText: st.baseText, docId: st.docId, col: st.col, name: st.name
    };
  }
  function saveEdits() {
    var st = ST.editState; if (!st || ST.editCol < 0) return;
    if (ST.stale) { toast('源稿已变化：请先点顶部「重新对比」刷新后再保存', 'warn'); return; }
    var payload = collectEditPayload();
    if (!payload || !payload.edits.length) { toast('没有需要保存的修改', 'warn'); return; }
    var h = host();
    if (!h.applyDocEdits) { toast('当前环境不支持写回标签（缺少保存桥）', 'warn'); return; }
    var msg = '将修改标签「' + st.name + '」：修改正文 ' + payload.replaces + ' 段' +
      (payload.deletes ? '、删除 ' + payload.deletes + ' 段' : '') +
      (payload.inserts ? '、新增 ' + payload.inserts + ' 段' : '') +
      '。\n\n保存后才会写回原标签；活动标签可在主界面按 Ctrl+Z 撤销这次编辑；冻结块、发言人标签和分块结构保持不变。';
    function apply() {
      var res;
      try { res = h.applyDocEdits(st.docId, { baseText: payload.baseText, edits: payload.edits }); }
      catch (e) { res = { ok: false, msg: '保存失败：' + ((e && e.message) || e) }; }
      Promise.resolve(res).then(function (r) {
        if (!r || !r.ok) {
          if (r && r.conflict) {
            ST.stale = true; ST.staleInfo = st.name;
            showStale([st.name]);
            setStatus('保存被拦截：' + (r.msg || '源稿已变化'));
          }
          toast((r && r.msg) || '保存修改失败', 'warn');
          return;
        }
        /* 保存成功：更新快照、退出编辑、刷新对比（保持与原稿一致） */
        var docId = st.docId, col = st.col;
        var newText = normSourceText(r.text);
        ST.sourceSnaps[docId] = newText;
        if (ST.plan && ST.plan.ids) {
          for (var key in ST.plan.ids) if (ST.plan.ids[key] === docId) ST.plan.texts[key] = newText;
        }
        ST.anchors = []; ST.alignPick = null;
        ST.stale = false; ST.staleInfo = ''; hideStale();
        exitEditSilent();
        refreshDocs();
        renderSources();
        var active = false;
        try { active = (h.getCurrentId && h.getCurrentId() === docId); } catch (e) {}
        toast('已保存修改到「' + st.name + '」（' + (r.changed || payload.edits.length) + ' 处）' + (active ? ' · 可在主界面 Ctrl+Z 撤销' : ''));
        setStatus('修改已写回原标签，正在重新对比…');
        ST.onlyDiff = false;
        if (ST.dom && ST.dom.onlyDiff) ST.dom.onlyDiff.classList.remove('on');
        savePrefs();
        startCompare(true, true);
      }, function (e2) { toast('保存修改失败：' + ((e2 && e2.message) || e2), 'err'); });
    }
    if (h.confirm) {
      Promise.resolve(h.confirm({ title: '保存修改到原标签？', msg: msg, ok: '保存修改', cancel: '继续编辑', danger: false })).then(function (ok) { if (ok) apply(); });
    } else if (g.confirm) {
      if (g.confirm(msg)) apply();
    } else {
      apply();
    }
  }

  function toggleDiffHl() {
    ST.diffHl = !ST.diffHl;
    if (ST.dom) {
      ST.dom.diffHl.classList.toggle('on', ST.diffHl);
      ST.dom.shell.classList.toggle('cmp-hl-off', !ST.diffHl);
    }
    savePrefs();
    if (ST.diffHl) setStatus('差异高亮已开启：差异段落淡色标出，当前定位那处加深 + 下划线');
    else setStatus('差异高亮已关闭：正文按原样显示；上一处 / 下一处仍可定位并滚动到差异处');
    refreshWindowDiff();
  }

  function toggleSync() {
    if (!ST.result) { toast('请先完成一次对比，再开启同步滚动', 'warn'); return; }
    ST.sync = !ST.sync;
    if (ST.dom) ST.dom.syncBtn.classList.toggle('on', ST.sync);
    savePrefs();
    if (ST.sync) {
      resetSyncBase();
      doSync();
      setStatus('已开启同步滚动（' + alignName(ST.align) + '）：滚动任一栏，其它栏按同一基准跟随');
    } else {
      setStatus('已关闭同步滚动：各栏可独立滚动');
    }
  }

  function toggleWrap() {
    ST.wrap = !ST.wrap;
    if (ST.dom) {
      ST.dom.wrapBtn.classList.toggle('on', ST.wrap);
      ST.dom.shell.classList.toggle('cmp-wrap-on', ST.wrap);
    }
    savePrefs();
    requestAnimationFrame(function () {
      if (!ST.result) return;
      resetSyncBase();
      if (ST.sync) doSync();
      refreshWindowDiff();
    });
    setStatus(ST.wrap ? '已开启自动换行：长行在栏内折行显示' : '已关闭自动换行：长行不折行，可横向滚动查看');
  }

  function alignName(k) {
    for (var i = 0; i < ALIGN_MODES.length; i++) if (ALIGN_MODES[i].k === k) return ALIGN_MODES[i].name;
    return ALIGN_MODES[0].name;
  }
  function alignHint(k) {
    for (var i = 0; i < ALIGN_MODES.length; i++) if (ALIGN_MODES[i].k === k) return ALIGN_MODES[i].hint;
    return '';
  }

  function onAlignChanged() {
    if (!ST.result) { setStatus('对齐基准已设为「' + alignName(ST.align) + '」：' + alignHint(ST.align)); return; }
    resetSyncBase();
    if (ST.sync) { doSync(); refreshWindowDiff(); }
    setStatus('对齐基准已切换为「' + alignName(ST.align) + '」：' + alignHint(ST.align));
  }

  function toggleFreeze(col) {
    if (ST.editCol >= 0) { toast('请先保存或取消编辑，再调整冻结栏', 'warn'); return; }
    if (!ST.result && !ST.plan) {
      /* 未对比时也允许先冻结？保持简单：只有已加载栏才能冻结 */
      return;
    }
    ST.frozen[col] = !ST.frozen[col];
    savePrefs();
    var plan = ST.plan || collectPlan(true);
    clearResult();
    renderSources();
    if (ST.frozen[col]) toast('已冻结 ' + (col === 0 ? 'A' : (col === 1 ? 'B' : 'C')) + ' 栏：保留原文显示，不参与对比、同步与高亮');
    else toast('已取消冻结 ' + (col === 0 ? 'A' : (col === 1 ? 'B' : 'C')) + ' 栏');
    if (plan) {
      var activeCount = plan.cols.filter(function (c) { return !ST.frozen[c]; }).length;
      if (activeCount >= 2) startCompare(true, true);
      else { ST.plan = plan; renderEmpty('frozen'); updateRunBtn(); updateCounter(); setStatus('至少需要 2 栏参与对比，请取消某一栏的冻结'); }
    } else {
      renderEmpty(); updateRunBtn(); updateCounter();
    }
  }

  function importMore() {
    if (ST.editCol >= 0) { toast('请先保存或取消编辑，再导入新标签', 'warn'); return; }
    var h = host();
    if (!h.openDocuments) { toast('当前环境不支持导入文档', 'warn'); return; }
    refreshDocs();
    var before = ST.docs.length, beforeIds = {};
    ST.docs.forEach(function (x) { beforeIds[x.id] = 1; });
    try { h.openDocuments(); } catch (e) { toast('打开导入窗口失败', 'warn'); return; }
    if (ST.importPoll) clearInterval(ST.importPoll);
    ST.importDeadline = Date.now() + 25000;
    var notified = false;
    ST.importPoll = setInterval(function () {
      if (!ST.open || Date.now() > ST.importDeadline) { clearInterval(ST.importPoll); ST.importPoll = 0; return; }
      var prevLen = ST.docs.length;
      refreshDocs();
      if (ST.docs.length !== prevLen || ST.docs.some(function (x) { return !beforeIds[x.id]; })) {
        var added = ST.docs.filter(function (x) { return !beforeIds[x.id]; });
        if (!added.length) return;
        added.forEach(function (x) { beforeIds[x.id] = 1; });
        var changed = false;
        if (!ST.sources[0] || !ST.docMap[ST.sources[0]]) { ST.sources[0] = added[0].id; changed = true; }
        if (!ST.sources[1] || !ST.docMap[ST.sources[1]]) { ST.sources[1] = pickFirstUnused(1); if (ST.sources[1]) changed = true; }
        if (!ST.sources[0] || ST.sources[0] === ST.sources[1]) {
          ST.sources[0] = pickFirstUnused(0);
          if (ST.sources[0] && ST.sources[0] !== ST.sources[1]) changed = true;
        }
        var remaining = added.filter(function (x) { return x.id !== ST.sources[0] && x.id !== ST.sources[1]; });
        if (ST.showThird && !ST.sources[2] && remaining.length) { ST.sources[2] = remaining[0].id; changed = true; }
        else if (!ST.showThird && remaining.length && ST.docs.length >= 3) {
          ST.showThird = true; ST.sources[2] = remaining[0].id; changed = true;
        }
        savePrefs();
        if (changed) { clearResult(); renderSources(); renderEmpty(); updateRunBtn(); updateCounter(); }
        else renderSources();
        if (!notified) { notified = true; toast('已导入 ' + added.length + ' 个新标签' + (changed ? '，已自动填入空槽位，点「开始对比」查看结果' : '')); }
      }
    }, 500);
  }

  /* ======================================================================
   * 九、导出 / 复制
   * ====================================================================== */
  function exportNamesRows() {
    var res = ST.result; if (!res) return null;
    var names = res.activeCols.map(function (c) { return res.namesByCol[c]; });
    return { names: names, rows: exportRowsForCurrent(), totalRows: res.rows.length };
  }

  function exportBaseName(ext) {
    var res = ST.result;
    var names = res.activeCols.map(function (c) { return safeFileBase(res.namesByCol[c]); });
    var tag = names.slice(0, 3).join('_vs_');
    if (tag.length > 58) tag = tag.slice(0, 58);
    return '对比结果_' + tag + '_' + stampNow() + '.' + ext;
  }

  function exportCompare(fmt) {
    var res = ST.result;
    if (!res) { toast('请先完成一次对比再导出', 'warn'); return; }
    var nr = exportNamesRows();
    if (ST.exportOnlyDiff && !nr.rows.length) { toast('当前没有差异行可导出（完全一致）', 'warn'); return; }
    var same = colorOf(SAME_COLORS, ST.sameColor), cur = colorOf(CUR_COLORS, ST.curColor);
    var expOpts = { lineNo: !!ST.exportLineNo, fontSize: ST.fontSize, sameColor: same.hex, diffColor: cur.hex };
    try {
      if (fmt === 'html') {
        var html = buildExportHtml(nr.rows, nr.names, same.hex, cur.hex, { lineNo: expOpts.lineNo, fontSize: expOpts.fontSize });
        var name = exportBaseName('html');
        var r = host().saveText ? host().saveText(name, html, 'text/html;charset=utf-8') : 'desk';
        if (r === 'desk') { /* 由宿主自行提示 */ }
        else Promise.resolve(r).then(function (rr) {
          if (rr === true) toast('已导出网页对照表：' + name + '（' + nr.rows.length + ' 行）');
          else if (rr === false) toast('导出已取消', 'warn');
        }, function () { toast('导出网页对照表失败', 'err'); });
      } else if (fmt === 'txt') {
        var txt = buildExportTxt(nr.rows, nr.names, { lineNo: expOpts.lineNo });
        var name2 = exportBaseName('txt');
        var r2 = host().saveText ? host().saveText(name2, txt, 'text/plain;charset=utf-8') : 'desk';
        if (r2 === 'desk') { /* 由宿主自行提示 */ }
        else Promise.resolve(r2).then(function (rr2) {
          if (rr2 === true) toast('已导出纯文本对照表：' + name2 + '（' + nr.rows.length + ' 行）');
          else if (rr2 === false) toast('导出已取消', 'warn');
        }, function () { toast('导出纯文本对照表失败', 'err'); });
      } else if (fmt === 'docx') {
        var h = host();
        if (!h.saveBytes || !h.zipStore || !h.utf8) { toast('当前环境不支持导出 Word', 'warn'); return; }
        var parts = buildCompareDocxParts(nr.rows, nr.names, {
          lineNo: expOpts.lineNo, fontSize: expOpts.fontSize,
          diffFill: cur.hex.replace('#', ''), diffText: '7C2D12'
        });
        var bytes = h.zipStore(parts.map(function (p) { return { name: p.name, data: h.utf8(p.data) }; }));
        var name3 = exportBaseName('docx');
        Promise.resolve(h.saveBytes(name3, bytes, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).then(function (rr) {
          if (rr && rr.ok) toast('已导出 Word 对照表：' + (rr.path || name3) + '（' + nr.rows.length + ' 行）');
          else if (rr && rr.silent) { /* 用户取消，不提示 */ }
          else if (rr && rr.cancelled) { /* 取消 */ }
          else if (rr && rr.msg) toast(rr.msg, 'warn');
        }, function () { toast('保存 Word 对照表失败', 'err'); });
      }
    } catch (e) {
      toast('导出失败：' + ((e && e.message) || e), 'err');
      if (g.console) g.console.error('[ww-compare] export failed', e);
    }
  }

  function copyText(txt) {
    return new Promise(function (resolve) {
      try {
        if (g.navigator && g.navigator.clipboard && g.navigator.clipboard.writeText) {
          g.navigator.clipboard.writeText(txt).then(function () { resolve(true); }, function () { resolve(fallbackCopy(txt)); });
          return;
        }
      } catch (e) {}
      resolve(fallbackCopy(txt));
    });
  }
  function fallbackCopy(txt) {
    try {
      var ta = document.createElement('textarea');
      ta.value = txt; ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0';
      document.body.appendChild(ta); ta.focus(); ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  function copyCompareTxt() {
    var res = ST.result;
    if (!res) { toast('请先完成一次对比', 'warn'); return; }
    var nr = exportNamesRows();
    if (ST.exportOnlyDiff && !nr.rows.length) { toast('当前没有差异行可复制', 'warn'); return; }
    var txt = buildExportTxt(nr.rows, nr.names, { lineNo: !!ST.exportLineNo });
    copyText(txt).then(function (ok) {
      if (ok) toast('已复制对照表（' + nr.rows.length + ' 行 · ' + nr.names.length + ' 栏' + (ST.exportOnlyDiff ? ' · 仅差异' : '') + '）到剪贴板');
      else toast('复制失败：当前环境不允许访问剪贴板', 'warn');
    });
  }

  /* ======================================================================
   * 十、打开 / 关闭
   * ====================================================================== */
  function open() {
    ensureCss();
    if (!ST.dom) {
      buildDom();
      setPrefsToState();
    }
    refreshDocs();
    ST.open = true;
    ST.editCol = -1; ST.editState = null; ST.editDirty = false;
    ST.manualAlign = false; ST.alignPick = null; ST.alignPickEls = [];
    ST.stale = false; ST.staleInfo = ''; ST.sourceSnaps = {};
    ST.reviewStore = null;
    hideStale();
    ST.dom.mask.classList.add('on');
    /* 每次打开重新对齐来源与显示选项：先清旧结果，再按当前标签补齐失效/空槽 */
    clearResult();
    ST.sources = [ST.sources[0] || '', ST.sources[1] || '', ST.sources[2] || ''];
    ST.plan = null;
    reconcileSources(true);
    applyOptionControls();
    renderSources();
    togglePop('');
    renderEmpty();
    updateCounter();
    updateRunBtn();
    setStatus('就绪：选择标签后点击「开始对比」（默认锁定编辑锁；解锁后才会修改原稿）');
    if (ST.importPoll) { clearInterval(ST.importPoll); ST.importPoll = 0; }
    var plan = collectPlan(true);
    if (plan) {
      var activeCount = plan.cols.filter(function (c) { return !ST.frozen[c]; }).length;
      if (activeCount >= 2 && plan.total <= HUGE_CHARS) {
        startCompare(false, true);
      } else if (activeCount >= 2) {
        ST.plan = plan; captureSourceSnaps(plan); updateRunBtn(); renderEmpty();
        setStatus('已选好较大的文稿（约 ' + Math.round(plan.total / 10000) + ' 万字），点击「开始对比」并确认后开始（分阶段计算，可取消）');
      } else {
        ST.plan = plan; captureSourceSnaps(plan); renderEmpty('frozen'); updateRunBtn();
        setStatus('当前冻结了过多栏位：至少需要 2 栏参与对比');
      }
    }
    startSourcePoll();
  }

  function close() {
    if (!ST.open) return;
    ST.open = false;
    if (ST.busy) { ST.gen++; ST.busy = false; }
    hideProgress();
    stopSourcePoll();
    togglePop('');
    if (ST.importPoll) { clearInterval(ST.importPoll); ST.importPoll = 0; }
    if (ST._rerunTimer) { clearTimeout(ST._rerunTimer); ST._rerunTimer = 0; }
    if (ST.syncTimer) { clearTimeout(ST.syncTimer); ST.syncTimer = 0; }
    if (ST.winTimer) { clearTimeout(ST.winTimer); ST.winTimer = 0; }
    ST.editCol = -1; ST.editState = null; ST.editDirty = false;
    ST.manualAlign = false; ST.alignPick = null; ST.alignPickEls = [];
    if (ST.dom && ST.dom.mask) ST.dom.mask.classList.remove('on');
    savePrefs();
  }

  g.WWCompare = {
    version: VERSION,
    open: open,
    close: close,
    isOpen: function () { return ST.open; },
    state: function () { return {
      open: ST.open, busy: ST.busy, dirty: ST.dirty, sources: ST.sources.slice(), showThird: ST.showThird,
      frozen: ST.frozen.slice(), diffHl: ST.diffHl, sync: ST.sync, wrap: ST.wrap, align: ST.align,
      threshold: ST.threshold, fontSize: ST.fontSize, focusHunk: ST.focusHunk, windowHunks: ST.windowHunks.slice(),
      onlyDiff: !!ST.onlyDiff, ignore: JSON.parse(JSON.stringify(ST.ignore || defaultIgnore())),
      unitMode: ST.unitMode || 'line', exportOnlyDiff: !!ST.exportOnlyDiff, exportLineNo: !!ST.exportLineNo,
      reviewed: ST.result ? reviewedCount() : 0, totalHunks: ST.result ? ST.result.hunks.length : 0,
      stale: !!ST.stale, staleInfo: ST.staleInfo || '', manualAlign: !!ST.manualAlign,
      anchors: (ST.anchors || []).length, alignPick: ST.alignPick ? JSON.parse(JSON.stringify(ST.alignPick)) : null,
      editCol: ST.editCol, editDirty: !!ST.editDirty,
      search: { q: ST.search.q, count: ST.search.matches.length, idx: ST.search.idx },
      progress: { running: !!ST.progress.running, pct: ST.progress.pct, text: ST.progress.text },
      result: ST.result ? {
        rows: ST.result.rows.length, hunks: ST.result.hunks.length, stats: ST.result.stats,
        activeCols: ST.result.activeCols.slice(), unitMode: ST.result.unitMode,
        isLarge: !!ST.result.isLarge, sig: ST.result.sig,
        ignore: ST.result.ignore ? JSON.parse(JSON.stringify(ST.result.ignore)) : null,
        anchorsUsed: (ST.result.anchorsUsed || []).length
      } : null,
      editing: ST.editState ? { col: ST.editState.col, docId: ST.editState.docId, name: ST.editState.name, units: ST.editState.units.length } : null
    }; },
    run: function (force) { startCompare(!!force, true); },
    jump: jump,
    focusHunkAt: focusHunkAt,
    exportCompare: exportCompare,
    buildExportTxt: buildExportTxt,
    buildExportHtml: buildExportHtml,
    buildCompareDocxParts: buildCompareDocxParts,
    refreshDocs: refreshDocs,
    checkSources: checkSources,
    cancel: cancelCompare,
    copyCurrentHunk: copyCurrentHunk,
    buildHunkText: buildHunkText,
    _test: {
      myersOps: myersOps, charMatchBlocks: charMatchBlocks, charCommonBlocks: charCommonBlocks,
      lineSim: lineSim, lineOpcodes: lineOpcodes, pairBlock: pairBlock, alignTwo: alignTwo,
      alignThree: alignThree, buildRows: buildRows, buildRowsEx: buildRowsEx, buildRowsFromLines: buildRowsFromLines,
      alignWithAnchors: alignWithAnchors, validAnchors: validAnchors, inlineDiffMarks: inlineDiffMarks,
      complementRanges: complementRanges, buildCompareKey: buildCompareKey, stripLineNoise: stripLineNoise,
      splitDisplayText: splitDisplayText, splitDisplayLines: splitDisplayLines, rowLineMap: rowLineMap,
      paneHighlights: paneHighlights, findHunks: findHunks, buildLineIndex: buildLineIndex,
      rowDifferent: rowDifferent, rowDifferentKeys: rowDifferentKeys,
      normKey: normKey, pickNearest: pickNearest, quickRatio: quickRatio, defaultIgnore: defaultIgnore,
      buildCompareDocxXml: buildCompareDocxXml, mergeAdjacentRanges: mergeAdjacentRanges, hashStr: hashStr
    }
  };
})(typeof window !== 'undefined' ? window : globalThis);