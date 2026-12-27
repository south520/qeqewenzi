/* 文字切切 · 识别规则库模块（v4.6）
 * 协议：{ app:'文字切切', kind:'recog-rules', version:1, rules:[{id,name,re,flags,w,on}] }
 * 自定义规则排在内置规则之前；规则必须至少有一个捕获组（组1=发言人，组2=正文）。
 */
(function (g) {
  'use strict';
  const WW = g.WW = g.WW || {};
  const KIND = 'recog-rules';
  const VERSION = 1;
  const MAX_RULES = 64;
  const MAX_RE_LEN = 400;

  function normFlags(flags) {
    const ok = 'imsu';
    let out = '';
    String(flags || '').split('').forEach(function (c) { if (ok.indexOf(c) > -1 && out.indexOf(c) < 0) out += c; });
    /* g/y 会带 lastIndex 状态，规则匹配每行都复用，禁用 */
    return out || 'u';
  }

  function validateRule(rule, idx) {
    const r = rule || {};
    const rid = String(r.id == null ? '' : r.id).trim();
    const name = String(r.name == null ? '' : r.name).trim() || ('自定义规则 ' + (idx + 1));
    const src = String(r.re == null ? '' : r.re).trim();
    const flags = normFlags(r.flags);
    if (!rid || !/^[A-Za-z0-9_.:-]{1,40}$/.test(rid)) return { ok: false, error: '规则 id 只能是 1–40 位字母/数字/_.:-' };
    if (!src) return { ok: false, error: '正则表达式不能为空' };
    if (src.length > MAX_RE_LEN) return { ok: false, error: '正则表达式过长（上限 ' + MAX_RE_LEN + ' 字符）' };
    let re;
    try { re = new RegExp(src, flags); }
    catch (e) { return { ok: false, error: '正则编译失败：' + ((e && e.message) || e) }; }
    /* 用空串 + 典型样例行探测捕获组数量，不执行用户输入文本 */
    let groups = 0;
    try {
      const probe = new RegExp(src + '|', flags).exec('');
      groups = Math.max(0, (probe ? probe.length : 1) - 1);
    } catch (e2) { groups = 0; }
    if (groups < 1) return { ok: false, error: '规则至少要有一个捕获组：第 1 组是发言人，第 2 组是正文' };
    const w0 = Number(r.w);
    const w = isFinite(w0) ? Math.max(0.1, Math.min(1, w0)) : 0.8;
    const on = r.on !== false;
    const builtin = !!r.builtin;
    return { ok: true, rule: { id: rid, name: name, re: src, flags: flags, w: w, on: on, builtin: builtin } };
  }

  function validateRuleSet(raw) {
    let obj = raw;
    if (typeof raw === 'string') {
      try { obj = JSON.parse(raw); } catch (e) { return { ok: false, error: '规则库文件不是合法 JSON' }; }
    }
    if (!obj || typeof obj !== 'object') return { ok: false, error: '规则库格式不正确' };
    if (obj.kind && obj.kind !== KIND) return { ok: false, error: '不是识别规则库文件（kind=' + obj.kind + '）' };
    if (obj.version != null && Number(obj.version) > VERSION) return { ok: false, error: '规则库版本过新：v' + obj.version };
    const arr = Array.isArray(obj) ? obj : (Array.isArray(obj.rules) ? obj.rules : null);
    if (!arr) return { ok: false, error: '缺少 rules 数组' };
    if (arr.length > MAX_RULES) return { ok: false, error: '规则数量超过上限 ' + MAX_RULES };
    const out = [], seen = {};
    for (let i = 0; i < arr.length; i++) {
      const v = validateRule(arr[i], i);
      if (!v.ok) return { ok: false, error: '第 ' + (i + 1) + ' 条：' + v.error };
      if (seen[v.rule.id]) return { ok: false, error: '规则 id 重复：' + v.rule.id };
      seen[v.rule.id] = 1;
      out.push(v.rule);
    }
    return { ok: true, rules: out };
  }

  function serialize(rules) {
    return JSON.stringify({
      app: '文字切切', kind: KIND, version: VERSION, exportedAt: new Date().toISOString(),
      rules: (rules || []).map(function (r) {
        return { id: r.id, name: r.name || r.id, re: r.re, flags: normFlags(r.flags), w: r.w, on: r.on !== false };
      })
    }, null, 2);
  }

  function compile(rules) {
    const out = [];
    (rules || []).forEach(function (r, i) {
      if (r.on === false) return;
      const v = validateRule(r, i);
      if (!v.ok) return;
      try { out.push({ id: v.rule.id, w: v.rule.w, re: new RegExp(v.rule.re, v.rule.flags), custom: true }); }
      catch (e) {}
    });
    return out;
  }

  WW.Recognizer = {
    KIND: KIND, VERSION: VERSION, MAX_RULES: MAX_RULES,
    validateRule: validateRule, validateRuleSet: validateRuleSet,
    serialize: serialize, compile: compile, normFlags: normFlags
  };
  (WW.Core.modules = WW.Core.modules || []).push('recognizer');
})(window);