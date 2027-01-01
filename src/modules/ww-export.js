/* 文字切切 · 导出模块（v6.26）
 * 纯导出工具：base64、导出队列的排序/状态/校验，不碰原生保存框。
 * v6.26：随宿主升级测试版版本号，导出逻辑保持不变。
 * v6.24：导出队列统一整篇导出，normalizeEntry 不再保留选区 sel，避免残留选区造成批量导出缺内容。
 */
(function (g) {
  'use strict';
  const WW = g.WW = g.WW || {};
  const FMT_LABEL = { puredocx: 'Word 纯净', docx: 'Word 彩色', txt: 'TXT', md: 'Markdown', json: '工作副本' };
  const FMT_OK = { puredocx: 1, docx: 1, txt: 1, md: 1, json: 1 };

  function bytesToB64(bytes) {
    let bin = '';
    const CH = 8192;
    if (bytes.length > CH) {
      const segs = [];
      for (let o = 0; o < bytes.length; o += CH) {
        const e = Math.min(o + CH, bytes.length);
        const seg = (typeof bytes.subarray === 'function') ? bytes.subarray(o, e) : Array.prototype.slice.call(bytes, o, e);
        segs.push(String.fromCharCode.apply(null, seg));
      }
      bin = segs.join('');
    } else {
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    }
    return btoa(bin);
  }

  function safeBase(s) {
    return String(s == null ? '' : s).replace(/[\\/:*?"<>|\r\n\t]+/g, '_').replace(/^\.+|\.+$/g, '').trim().slice(0, 80) || '未命名';
  }

  /* 队列条目统一形状；老队列里缺字段的补默认值，未知格式拒绝入队。 */
  function normalizeEntry(e) {
    if (!e || typeof e !== 'object') return null;
    const fmt = String(e.fmt || 'txt');
    if (!FMT_OK[fmt]) return null;
    const docId = String(e.docId || '').trim();
    if (!docId) return null;
    return {
      docId: docId,
      base: safeBase(e.base),
      fmt: fmt,
      /* v6.24：导出队列统一整篇导出，不再保存选区，避免批量导出因残留选区缺内容 */
      sel: [],
      addedAt: Number(e.addedAt) || Number(e.at) || Date.now(),
      status: ['pending', 'running', 'ok', 'failed', 'cancel'].indexOf(e.status) > -1 ? e.status : 'pending',
      msg: String(e.msg || '').slice(0, 200)
    };
  }

  function normalizeQueue(arr) {
    const out = [], seen = {};
    (Array.isArray(arr) ? arr : []).forEach(function (x) {
      const e = normalizeEntry(x);
      if (!e) return;
      const k = e.docId + '|' + e.base + '|' + e.fmt;
      if (seen[k]) return;
      seen[k] = 1;
      out.push(e);
    });
    return out;
  }

  function move(list, from, to) {
    if (!Array.isArray(list)) return false;
    const a = Number(from), b = Number(to);
    if (!isFinite(a) || !isFinite(b) || a < 0 || b < 0 || a >= list.length || b >= list.length || a === b) return false;
    const item = list.splice(a, 1)[0];
    list.splice(b, 0, item);
    return true;
  }

  function stats(list) {
    const s = { total: 0, pending: 0, running: 0, ok: 0, failed: 0, cancel: 0 };
    (list || []).forEach(function (e) {
      s.total++;
      const k = (e && e.status) || 'pending';
      if (s[k] != null) s[k]++;
    });
    return s;
  }

  function nameOf(entry) {
    const base = safeBase(entry && entry.base);
    const fmt = (entry && entry.fmt) || 'txt';
    if (fmt === 'puredocx') return base + '-纯净.docx';
    if (fmt === 'docx') return base + '.docx';
    return base + '.' + (fmt === 'txt' || fmt === 'md' || fmt === 'json' ? fmt : 'txt');
  }

  WW.Export = {
    FMT_LABEL: FMT_LABEL, bytesToB64: bytesToB64, safeBase: safeBase,
    normalizeEntry: normalizeEntry, normalizeQueue: normalizeQueue,
    move: move, stats: stats, nameOf: nameOf
  };
  (WW.Core.modules = WW.Core.modules || []).push('export');
})(window);