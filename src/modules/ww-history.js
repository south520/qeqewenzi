/* 文字切切 · 历史/快照模块（v4.6）
 * 快照只保存纯数据，不接触 DOM；单条删除、备份导出、备份恢复都在这里。
 */
(function (g) {
  'use strict';
  const WW = g.WW = g.WW || {};
  const MAX_SNAP_BACKUP = 200;

  function pack(name, blocks, ts, fav) {
    const src = Array.isArray(blocks) ? blocks : [];
    let json = '[]';
    try { json = JSON.stringify(src); } catch (e) { json = '[]'; }
    const top = [];
    for (let i = 0; i < src.length && i < 9; i++) {
      const b = src[i] || {};
      top.push({ sp: b.sp, no: b.no || 0 });
    }
    return {
      name: String(name == null ? '快照' : name),
      json: json, n: src.length, top: top,
      ts: ts || Date.now(), fav: !!fav
    };
  }

  function normalize(s) {
    if (!s || typeof s !== 'object') return null;
    if (typeof s.json === 'string') {
      let arr;
      try { arr = JSON.parse(s.json); } catch (e) { return null; }
      if (!Array.isArray(arr)) return null;
      return pack(s.name, arr, s.ts, s.fav);
    }
    if (Array.isArray(s.blocks)) return pack(s.name, s.blocks, s.ts, s.fav);
    return null;
  }

  /* 单条删除：返回 {removed, index}；不改动收藏标记，由调用方二次确认。 */
  function deleteOne(list, idx) {
    if (!Array.isArray(list)) return null;
    const i = Number(idx);
    if (!isFinite(i) || i < 0 || i >= list.length) return null;
    const removed = list.splice(i, 1)[0];
    return { removed: removed, index: i };
  }

  function exportList(list) {
    const out = [];
    (list || []).slice(-MAX_SNAP_BACKUP).forEach(function (s) {
      const n = normalize(s);
      if (n) out.push(n);
    });
    return out;
  }

  function importList(raw) {
    if (!Array.isArray(raw)) return [];
    const out = [], seen = {};
    raw.slice(-MAX_SNAP_BACKUP).forEach(function (s) {
      const n = normalize(s);
      if (!n) return;
      const key = n.ts + '|' + n.name + '|' + n.n;
      if (seen[key]) return;
      seen[key] = 1;
      out.push(n);
    });
    out.sort(function (a, b) { return (a.ts || 0) - (b.ts || 0); });
    return out;
  }

  function snapshotBytes(list) {
    let n = 0;
    (list || []).forEach(function (s) { n += String(s && s.json || '').length; });
    return n;
  }

  WW.History = {
    pack: pack, normalize: normalize, deleteOne: deleteOne,
    exportList: exportList, importList: importList, snapshotBytes: snapshotBytes,
    MAX_BACKUP: MAX_SNAP_BACKUP
  };
  (WW.Core.modules = WW.Core.modules || []).push('history');
})(window);