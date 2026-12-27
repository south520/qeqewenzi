/* 文字切切 · Core 模块（v4.6）
 * 只做底座：命令总线、事件总线、全局协议常量、基础工具。
 * 页面脚本和其余模块都通过 window.WW.* 访问，不反向依赖 DOM。
 */
(function (g) {
  'use strict';
  const WW = g.WW = g.WW || {};
  const VERSION = '4.6.0';
  const SCHEMA = { name: 'wwq.block', version: 3, backup: 1, rules: 1, sync: 2 };

  /* ---------- 命令总线：所有可回放/可测试的编辑动作从这里走 ---------- */
  const handlers = new Map();
  const log = [];
  const LOG_MAX = 400;

  function register(name, fn, meta) {
    if (!name || typeof fn !== 'function') throw new Error('WW.Core.register: bad command');
    handlers.set(String(name), { fn: fn, meta: meta || {} });
    return function unregister() { handlers.delete(String(name)); };
  }

  function has(name) { return handlers.has(String(name)); }

  function run(name, payload) {
    const key = String(name);
    const h = handlers.get(key);
    const t0 = (g.performance && performance.now) ? performance.now() : Date.now();
    if (!h) {
      const rec = { name: key, ok: false, error: 'unknown command', at: Date.now() };
      pushLog(rec);
      throw new Error('WW.Core.run: unknown command ' + key);
    }
    try {
      const value = h.fn(payload);
      const rec = { name: key, ok: true, ms: roundMs(t0), at: Date.now() };
      pushLog(rec);
      emit('command:done', { name: key, payload: payload, ms: rec.ms });
      return value;
    } catch (e) {
      const rec = { name: key, ok: false, error: String((e && e.message) || e), ms: roundMs(t0), at: Date.now() };
      pushLog(rec);
      emit('command:error', { name: key, error: rec.error });
      throw e;
    }
  }

  function roundMs(t0) {
    const now = (g.performance && performance.now) ? performance.now() : Date.now();
    return Math.round((now - t0) * 100) / 100;
  }
  function pushLog(rec) {
    log.push(rec);
    if (log.length > LOG_MAX) log.splice(0, log.length - LOG_MAX);
  }
  function commandLog() { return log.slice(); }
  function list() { return Array.from(handlers.keys()); }

  /* ---------- 事件总线（模块间解耦，不接触 DOM 事件对象） ---------- */
  const bus = new Map();
  function on(evt, fn) {
    const k = String(evt);
    if (!bus.has(k)) bus.set(k, new Set());
    bus.get(k).add(fn);
    return function off() { const s = bus.get(k); if (s) s.delete(fn); };
  }
  function emit(evt, data) {
    const s = bus.get(String(evt));
    if (!s) return 0;
    let n = 0;
    s.forEach(function (fn) {
      try { fn(data); n++; } catch (e) { try { console.error('[WW.Core] listener', evt, e); } catch (e2) {} }
    });
    return n;
  }

  /* ---------- 基础工具 ---------- */
  function clone(v) {
    if (v === undefined) return undefined;
    try { return JSON.parse(JSON.stringify(v)); } catch (e) { return null; }
  }
  function nowIso() { return new Date().toISOString(); }
  function safeJsonParse(txt, fallback) {
    try { const v = JSON.parse(String(txt)); return v == null ? fallback : v; } catch (e) { return fallback; }
  }
  function versionAtLeast(a, b) {
    const pa = String(a || '').replace(/^v/i, '').split(/[.\-_\s]/).map(function (x) { return parseInt(x, 10) || 0; });
    const pb = String(b || '').replace(/^v/i, '').split(/[.\-_\s]/).map(function (x) { return parseInt(x, 10) || 0; });
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const x = pa[i] || 0, y = pb[i] || 0;
      if (x !== y) return x > y;
    }
    return true;
  }

  WW.Core = {
    VERSION: VERSION,
    SCHEMA: SCHEMA,
    register: register, has: has, run: run,
    commandLog: commandLog, list: list,
    on: on, emit: emit,
    clone: clone, nowIso: nowIso, safeJsonParse: safeJsonParse, versionAtLeast: versionAtLeast,
    modules: []
  };
  WW.Core.modules.push('core');
})(window);