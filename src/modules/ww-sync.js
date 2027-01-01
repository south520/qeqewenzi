/* 文字切切 · 提词同步协议模块（v4.6）
 * 信封：{ app:'文字切切', kind:'wwq.prompt.sync', v:2, seq, docId, docTitle, scope, segs }
 * 向后兼容：v1 只有 {segs, scope}，提词窗口仍能直接读 data.segs / data.scope。
 */
(function (g) {
  'use strict';
  const WW = g.WW = g.WW || {};
  const KIND = 'wwq.prompt.sync';
  const VERSION = 2;
  let seq = 0;

  function build(meta, segs, scope) {
    seq = (seq + 1) % 1000000;
    const m = meta || {};
    const out = {
      app: '文字切切', kind: KIND, v: VERSION, seq: seq,
      docId: String(m.docId || ''), docTitle: String(m.docTitle || ''),
      sentAt: Date.now(),
      scope: String(scope == null ? '全篇' : scope),
      segs: Array.isArray(segs) ? segs : []
    };
    /* v5.1：可选附加字段（离线语音朗读配置）；旧版提词窗口/同步校验会忽略不认识的字段 */
    if (m.tts && typeof m.tts === 'object') out.tts = m.tts;
    /* v6.28：可选外观同步（整体配色预设 / 提词器口播字体），旧版提词窗口忽略 */
    if (m.style && typeof m.style === 'object') out.style = m.style;
    return out;
  }

  function validate(raw) {
    let o = raw;
    if (typeof raw === 'string') {
      try { o = JSON.parse(raw); } catch (e) { return { ok: false, error: '不是合法 JSON' }; }
    }
    if (!o || typeof o !== 'object') return { ok: false, error: '同步包不是对象' };
    if (o.kind && o.kind !== KIND) return { ok: false, error: '同步协议不匹配：' + o.kind };
    if (o.v != null && Number(o.v) > VERSION) return { ok: false, error: '同步协议版本过新：v' + o.v };
    if (!Array.isArray(o.segs)) return { ok: false, error: '同步包缺少 segs 数组' };
    return { ok: true, data: o, v: Number(o.v || 1) };
  }

  /* 指数退避：1s、2s、4s，封顶 8s；成功后由调用方清零。 */
  function retryDelay(attempt) {
    const n = Math.max(0, Number(attempt) | 0);
    return Math.min(8000, 1000 * Math.pow(2, Math.min(3, n)));
  }

  WW.Sync = {
    KIND: KIND, VERSION: VERSION, build: build, validate: validate, retryDelay: retryDelay,
    currentSeq: function () { return seq; }
  };
  (WW.Core.modules = WW.Core.modules || []).push('sync');
})(window);