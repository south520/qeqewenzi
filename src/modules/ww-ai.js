/* 文字切切 v6.26 · AI 助手前端模块
 * 依赖：桌面桥 window.pywebview.api.ai_*（app.py -> ai_service.py）
 *       主界面注入的 WWAiHost（toast / 确认框 / 设置刷新 / 导入 / 规则库 / 文件选择）
 * 约定：所有文稿内容只在本模块与 Python 主进程之间传输，不写入 localStorage，不写日志。
 * v6.10：渠道鉴权方式（Bearer / x-api-key / x-goog-api-key）、拉取模型回退、内置桌面 UA（修 Cloudflare 1010）。
 * v6.11：分批校对断点保留（已完成批次不重跑）、网络中断等待恢复/手动重试、查看已完成部分、可重试次数设置（0–5）。
 * v6.12：批量校对队列（多选文件依次校对 + 内存缓存容器避免重复调用）、校对窗口最大化/最小化/后台胶囊、
 *        二次防退出（关闭/取消二次确认 + beforeunload）、审阅对比窗口人工修改确认（自动放大、校验/恢复 AI 原文）。
 * v6.13：接入 jiajia 提示层插件（进程内注入，设置中心可开关/改种子/恢复内置；连接测试与拉取模型不注入）。
 * v6.14：超长文字优化：审阅列表分段渲染（默认 300 行/段，按需加载）、超长行 diff 快速路径、
 *        拒答报错提示、长文窗口说明；设置页长文说明同步 500 万字符上限。
 * v6.15：拒答自动恢复设置（开关 + 最多拆分次数，关闭时冻结拆分数并提示）；合规重述/按行拆分进度展示；
 *        校对设置弹窗显示拒答恢复状态；调用记录显示拒答命中与恢复行数。
 * v6.16：任务检查点/本地工作区恢复（重启后续跑、缓存与队列不丢）、单稿批次并发 1–3、预检与试校首批、
 *        截断自动拆批、Token 用量展示、缓存条目去重（不再重复保存正文/行数组）、本地 AI 缓存一键清理。
 * v6.17：文档对比标签页接入（对比标签、差异高亮、导出对比稿）。
 * v6.18：渠道级推理强度（自动/关/低/中/高）。
 * v6.19：校对运行状态提示（已用时/当前等待/暂停/等待网络/最小化胶囊/队列状态）。
 * v6.20：行首发言人标签改动由“整行硬拦截”改为“可审阅提示”：高亮警示、标签改动计数、
 *        单行/批量“保留正文恢复原标签”、取消勾选标签改动行；空行/换行/占位符/禁改词仍硬拦截。
 * v6.26：随宿主升级测试版版本号；AI 校对核心逻辑无改动，新增能力集中在文档对比标签页（忽略规则/句段粒度/行内红绿/跨栏搜索/手动对齐/导出增强/源稿变更提醒/大文稿性能/带编辑锁手动编辑）。
 * v6.24：AI 校对后导入设置窗底部移除易误触的「去 AI 设置」按钮（保留「取消」与「开始校对」；无可用渠道时保留主按钮「去添加渠道」）；本版无 AI 校对核心逻辑改动。
 * v6.23：文档对比界面工具栏新增正文字号滑块（12–24px 步进 1，默认 14px，正文与行号同步放大、自动记住字号偏好）；本版无 AI 校对逻辑改动；
 * v6.22：批量校对队列新增「当前打开的标签页」选择列表（每条勾选框 + 全选，只有勾选的标签通过「添加所选」进入队列，空稿/已在队列自动置灰）；修复点暂停队列后点「继续队列」未真正解除暂停导致无法继续的问题；校对审阅界面新增正文字号放大滑块（12–24px 步进 1，默认 14px，同步放大对比行/人工修改/对比原文并记住字号设置）；
 * v6.21：审阅列表人工修改/追问/批量操作后保持滚动位置与当前行可见（不再回到顶部）；
 *        人工修改区新增“对比原文”实时并排差异对比（原稿 vs 当前编辑，显示删/增字数）。
 * 说明：v6.16 起任务检查点/待审阅缓存/队列保存到本机应用数据目录（非 localStorage、不写日志），退出前可二次确认。
 */
(function (g) {
  'use strict';

  var AI_VERSION = '1.8.0';
  var BOOT = null;
  var BOOT_ERR = '';
  var BOOT_PROMISE = null;
  var BOOT_KICK = false;

  var UI = {
    editProvider: null,
    editTemplate: null,
    fetchedModels: null,
    msg: {},
    savingSettings: false
  };

  var REVIEW = null;
  var RULE = null;
  var REVIEW_ROW_PAGE = 300;   /* v6.14：超长文稿审阅列表每段渲染行数 */
  var REVIEW_ALL_CAP = 2000;   /* 超过该行数不提供“显示全部”，避免一次塞入过多 DOM */
  /* v6.22：校对审阅正文字号（12–24px 滑块，默认 14px；仅记住字号数字，不存任何稿件内容） */
  var PROOF_FS_KEY = 'ww_ai_proof_fs';
  var PROOF_FS_MIN = 12, PROOF_FS_MAX = 24, PROOF_FS_DEFAULT = 14;
  var REVIEW_FS = (function () {
    try {
      var v = parseInt(g.localStorage.getItem(PROOF_FS_KEY), 10);
      if (isFinite(v) && v >= PROOF_FS_MIN && v <= PROOF_FS_MAX) return v;
    } catch (e) {}
    return PROOF_FS_DEFAULT;
  })();

  var PROOF_CACHE = {};
  var PROOF_CACHE_ORDER = [];
  var PROOF_CACHE_LIMIT = 24;
  var QUEUE = null;
  var QUEUE_SEQ = 0;
  var QUEUE_TIMER = null;
  /* v6.22：批量队列「当前打开的标签页」选择列表状态（只保存在本次运行内存，不写入队列持久化） */
  var TAB_PICK = { tabs: null, rows: [], sel: {} };
  var LIVE_STATUS_TIMER = null;
  var WORKSPACE_TIMER = null;
  var WORKSPACE_RESTORED = false;
  var WORKSPACE_RESTORING = false;

  function host() { return g.WWAiHost || {}; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '"' ? '&quot;' : '&#39;';
    });
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function sleep(ms) { return new Promise(function (res) { setTimeout(res, ms); }); }
  function trim(s) { return String(s == null ? '' : s).trim(); }
  function parseTerms(s) {
    var seen = {}, out = [];
    String(s || '').split(/[\r\n,，、;；]+/).forEach(function (x) {
      x = trim(x); if (x && !seen[x]) { seen[x] = 1; out.push(x); }
    });
    return out;
  }
  function nowTime(ts) {
    try {
      var d = new Date(ts);
      function p(n) { return (n < 10 ? '0' : '') + n; }
      return (d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
    } catch (e) { return ''; }
  }
  function fmtElapsed(sec) {
    var s = Math.max(0, Math.floor(Number(sec) || 0));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return h > 0 ? (h + ':' + p(m) + ':' + p(r)) : (p(m) + ':' + p(r));
  }
  function proofRunElapsedSec(r) {
    if (!r) return 0;
    if (r.startedAt) return Math.max(0, (Date.now() - r.startedAt) / 1000);
    return Math.max(0, (Number(r.duration_ms) || 0) / 1000);
  }
  function proofRunWaitSec(r) {
    if (!r) return 0;
    if (r.idleBaseAt) return Math.max(0, (Date.now() - r.idleBaseAt) / 1000);
    return Math.max(0, Number(r.idle_seconds) || 0);
  }
  function toast(msg, kind) {
    try { if (typeof host().toast === 'function') host().toast(msg, kind); } catch (e) { /* 忽略 */ }
  }
  function api() {
    try {
      var a = g.pywebview && g.pywebview.api;
      if (a && typeof a.ai_bootstrap === 'function') return a;
    } catch (e) { /* 忽略 */ }
    return null;
  }
  async function waitApi(ms) {
    var t0 = Date.now();
    while (Date.now() - t0 < ms) {
      var a = api(); if (a) return a;
      await sleep(80);
    }
    return null;
  }

  function backendError(r, fallback) {
    return (r && (r.error || r.msg)) || fallback || '操作失败';
  }

  async function ensureBoot(force) {
    if (BOOT && !force) return BOOT;
    if (BOOT_PROMISE && !force) return BOOT_PROMISE;
    BOOT_PROMISE = (async function () {
      var a = await waitApi(5000);
      if (!a) throw new Error('未检测到桌面桥接：AI 功能需要在「文字切切」桌面版中使用');
      var r = await a.ai_bootstrap();
      if (!r || r.ok === false) throw new Error(backendError(r, '读取 AI 配置失败'));
      BOOT = r;
      BOOT_ERR = '';
      if (!WORKSPACE_RESTORED) { try { await restoreWorkspace(a); } catch (e) { /* 工作区恢复失败不阻塞启动 */ } }
      return BOOT;
    })();
    try {
      return await BOOT_PROMISE;
    } catch (e) {
      BOOT_ERR = (e && e.message) || String(e);
      throw e;
    } finally {
      BOOT_PROMISE = null;
    }
  }

  function providerAllowed(p) {
    if (!BOOT) return false;
    if (BOOT.settings && BOOT.settings.local_only) return !!p.local;
    return true;
  }
  function usableProviders() {
    return ((BOOT && BOOT.providers) || []).filter(providerAllowed);
  }
  function defaultProvider(providers) {
    var arr = providers || usableProviders();
    if (!arr.length) return null;
    var dft = BOOT && BOOT.settings && BOOT.settings.default_provider;
    for (var i = 0; i < arr.length; i++) if (arr[i].id === dft) return arr[i];
    return arr[0];
  }
  function findProvider(id) {
    var arr = (BOOT && BOOT.providers) || [];
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i];
    return null;
  }
  function modelOf(p) {
    if (!p) return '';
    return trim(p.model) || ((p.models && p.models[0]) || '');
  }
  function presetOf(id) {
    var arr = (BOOT && BOOT.presets) || [];
    for (var i = 0; i < arr.length; i++) if (arr[i].id === id) return arr[i];
    return null;
  }
  function optionProviders(selId, excludeLocalBlocked) {
    var arr = (BOOT && BOOT.providers) || [];
    var out = '';
    arr.forEach(function (p) {
      var ok = !excludeLocalBlocked || providerAllowed(p);
      if (!ok) return;
      out += '<option value="' + esc(p.id) + '"' + (p.id === selId ? ' selected' : '') + '>' +
        esc(p.name || '未命名渠道') + ' · ' + esc(p.model || '(未填模型)') + (p.local ? ' · 本地' : '') + '</option>';
    });
    return out;
  }
  function datalistModels(id, models) {
    var h = '<datalist id="' + esc(id) + '">';
    (models || []).forEach(function (m) { h += '<option value="' + esc(m) + '"></option>'; });
    return h + '</datalist>';
  }

  /* ================================================================ 样式 */
  /* v6.29：AI 校对/审阅/批量队列/规则 AI 的主题配色（默认青岚夜沿用原样式，不加 body.ui-themed 时不生效） */
  var WAI_THEME_CSS = [
    'body.ui-themed .wai-mask{background:var(--t-glass);}',
    'body.ui-themed .wai-mask .wai-box{background:linear-gradient(180deg,var(--t-modal-1),var(--t-modal-2));border-color:var(--t-border-strong);color:var(--t-text);box-shadow:0 24px 60px -24px var(--t-paper-shadow);}',
    'body.ui-themed .wai-hd{background:linear-gradient(180deg,var(--t-header-1),var(--t-header-2));border-bottom-color:var(--t-line);}',
    'body.ui-themed .wai-hd h4{color:var(--t-text);}',
    'body.ui-themed .wai-hd small{color:var(--t-dim);}',
    'body.ui-themed .wai-ft{background:var(--t-side-2);border-top-color:var(--t-line);}',
    'body.ui-themed .wai-btn{background:var(--t-btn-2);color:var(--t-text-2);border-color:var(--t-border-btn);}',
    'body.ui-themed .wai-btn:hover{border-color:var(--t-border-btn-h);background:var(--t-btn-h2);color:var(--t-text);}',
    'body.ui-themed .wai-btn.primary{background:var(--t-accent);border-color:var(--t-accent);color:var(--t-toast-ico-ink);}',
    'body.ui-themed .wai-btn.primary:hover{background:var(--t-accent);border-color:var(--t-accent);filter:brightness(1.08);}',
    'body.ui-themed .wai-btn.danger{background:var(--t-err-bg);border-color:var(--t-err-bd);color:var(--t-err-fg);}',
    'body.ui-themed .wai-btn.danger:hover{background:var(--t-err-bg);border-color:var(--t-err-fg);}',
    'body.ui-themed .wai-btn.link{background:transparent;border-color:transparent;color:var(--t-accent-text);}',
    'body.ui-themed .wai-btn.link:hover{background:rgba(var(--t-accent-rgb),.1);border-color:transparent;color:var(--t-accent-text);}',
    'body.ui-themed .wai-input,body.ui-themed .wai-sel,body.ui-themed .wai-ta{background:var(--t-input);border-color:var(--t-line);color:var(--t-text);}',
    'body.ui-themed .wai-input:focus,body.ui-themed .wai-sel:focus,body.ui-themed .wai-ta:focus{border-color:var(--t-accent);box-shadow:0 0 0 2px rgba(var(--t-accent-rgb),.14);}',
    'body.ui-themed .wai-input::placeholder,body.ui-themed .wai-ta::placeholder{color:var(--t-faint);}',
    'body.ui-themed .wai-input:disabled{background:var(--t-panel2);border-color:var(--t-line);color:var(--t-faint);opacity:.78;}',
    'body.ui-themed .wai-box input[type=checkbox],body.ui-themed .wai-box input[type=radio],body.ui-themed .wai-box input[type=range]{accent-color:var(--t-accent);}',
    'body.ui-themed .wai-lab{color:var(--t-dim);}',
    'body.ui-themed .wai-chk{color:var(--t-text-2);}',
    'body.ui-themed .wai-note{color:var(--t-dim);}',
    'body.ui-themed .wai-err{color:var(--t-err-fg);}',
    'body.ui-themed .wai-ok{color:var(--t-ok-fg);}',
    'body.ui-themed .wai-warn{color:var(--t-warn-fg);}',
    'body.ui-themed .wai-callout{border-color:var(--t-line);background:var(--t-panel2);color:var(--t-text-2);}',
    'body.ui-themed .wai-callout.warn{border-color:var(--t-warn-bd);background:var(--t-warn-bg);color:var(--t-warn-fg);}',
    'body.ui-themed .wai-callout.err{border-color:var(--t-err-bd);background:var(--t-err-bg);color:var(--t-err-fg);}',
    'body.ui-themed .wai-section-title,body.ui-themed .wai-sec .wai-section-title{color:var(--t-accent-text);}',
    'body.ui-themed .wai-prov-card,body.ui-themed .wai-tpl-card{border-color:var(--t-line);background:var(--t-card-soft);}',
    'body.ui-themed .wai-prov-card.def{border-color:rgba(var(--t-accent-rgb),.55);background:rgba(var(--t-accent-rgb),.08);}',
    'body.ui-themed .wai-prov-main b,body.ui-themed .wai-tpl-main b{color:var(--t-text);}',
    'body.ui-themed .wai-prov-main small,body.ui-themed .wai-tpl-main p{color:var(--t-dim);}',
    'body.ui-themed .wai-tag{background:rgba(var(--t-accent2-rgb),.14);color:var(--t-accent2-text);}',
    'body.ui-themed .wai-tag.green{background:var(--t-ok-bg);color:var(--t-ok-fg);}',
    'body.ui-themed .wai-tag.warn{background:var(--t-warn-bg);color:var(--t-warn-fg);}',
    'body.ui-themed .wai-tag.red{background:var(--t-err-bg);color:var(--t-err-fg);}',
    'body.ui-themed .wai-tag.gray{background:var(--t-input);color:var(--t-dim);}',
    'body.ui-themed .wai-prov-form{border-color:var(--t-line);background:var(--t-panel2);}',
    'body.ui-themed .wai-footmsg{color:var(--t-dim);}',
    'body.ui-themed .wai-hist-item{border-bottom-color:var(--t-hair);color:var(--t-dim);}',
    'body.ui-themed .wai-prog{border-color:var(--t-line);background:var(--t-card-soft);}',
    'body.ui-themed .wai-prog-top{color:var(--t-text-2);}',
    'body.ui-themed .wai-prog-top b{color:var(--t-text);}',
    'body.ui-themed .wai-prog-top span{color:var(--t-faint);}',
    'body.ui-themed .wai-progbar,body.ui-themed .wai-qbar{background:var(--t-panel2);}',
    'body.ui-themed .wai-progbar i,body.ui-themed .wai-qbar i{background:linear-gradient(90deg,var(--t-accent),var(--t-accent2));}',
    'body.ui-themed .wai-prog.busy{border-color:rgba(var(--t-accent-rgb),.5);background:linear-gradient(180deg,rgba(var(--t-accent-rgb),.08),var(--t-card-soft));}',
    'body.ui-themed .wai-prog.busy .wai-progbar i{background-image:linear-gradient(90deg,var(--t-accent),var(--t-accent2),var(--t-accent));}',
    'body.ui-themed .wai-spin{border-color:rgba(var(--t-accent-rgb),.25);border-top-color:var(--t-accent);}',
    'body.ui-themed .wai-proglive{color:var(--t-accent-text);}',
    'body.ui-themed .wai-proglive.wait{color:var(--t-warn-fg);}',
    'body.ui-themed .wai-proglive.wait .wai-spin{border-color:var(--t-warn-bd);border-top-color:var(--t-warn-fg);}',
    'body.ui-themed .wai-runstatus{border-color:rgba(var(--t-accent-rgb),.42);background:rgba(var(--t-accent-rgb),.1);color:var(--t-accent-text);}',
    'body.ui-themed .wai-runstatus.wait{border-color:var(--t-warn-bd);background:var(--t-warn-bg);color:var(--t-warn-fg);}',
    'body.ui-themed .wai-runstatus.wait .wai-spin{border-color:var(--t-warn-bd);border-top-color:var(--t-warn-fg);}',
    'body.ui-themed .wai-runstatus.done{border-color:var(--t-ok-bd);background:var(--t-ok-bg);color:var(--t-ok-fg);}',
    'body.ui-themed .wai-sum{border-color:var(--t-line);background:var(--t-card-soft);}',
    'body.ui-themed .wai-sum b{color:var(--t-text);}',
    'body.ui-themed .wai-sum span{color:var(--t-dim);}',
    'body.ui-themed .wai-runtab{border-color:var(--t-line);background:var(--t-input);color:var(--t-text-2);}',
    'body.ui-themed .wai-runtab.on{border-color:var(--t-accent);background:rgba(var(--t-accent-rgb),.12);color:var(--t-accent-text);}',
    'body.ui-themed .wai-toolrow{border-top-color:var(--t-hair);border-bottom-color:var(--t-hair);}',
    'body.ui-themed .wai-fsctl{color:var(--t-text-2);}',
    'body.ui-themed .wai-fsctl b{color:var(--t-accent-text);}',
    'body.ui-themed .wai-drow{border-color:var(--t-line);background:var(--t-card-soft);}',
    'body.ui-themed .wai-drow.changed{border-color:rgba(var(--t-accent-rgb),.36);background:rgba(var(--t-accent-rgb),.05);}',
    'body.ui-themed .wai-drow.blocked{border-color:var(--t-err-bd);background:var(--t-err-bg);}',
    'body.ui-themed .wai-drow .ln{color:var(--t-faint);}',
    'body.ui-themed .wai-dcol{color:var(--t-text-2);}',
    'body.ui-themed .wai-dcol.new{color:var(--t-text);}',
    'body.ui-themed .wai-dcol del,body.ui-themed .wai-cmp-txt del{background:var(--t-del-bg);color:var(--t-del-fg);}',
    'body.ui-themed .wai-dcol ins,body.ui-themed .wai-cmp-txt ins{background:var(--t-ins-bg);color:var(--t-ins-fg);}',
    'body.ui-themed .wai-dreason{color:var(--t-err-fg);}',
    'body.ui-themed .wai-drow.labelwarn{border-color:var(--t-warn-bd);background:var(--t-warn-bg);}',
    'body.ui-themed .wai-dlabelwarn{color:var(--t-warn-fg);background:var(--t-warn-bg);border-color:var(--t-warn-bd);}',
    'body.ui-themed .wai-dlabelwarn .wai-lbltag,body.ui-themed .wai-dlabelwarn .wai-lblchg{color:var(--t-warn-fg);}',
    'body.ui-themed .wai-refine{border-top-color:var(--t-line);}',
    'body.ui-themed .wai-empty{color:var(--t-faint);}',
    'body.ui-themed .wai-rule-card{border-color:var(--t-line);background:var(--t-card-soft);}',
    'body.ui-themed .wai-rule-card.bad{border-color:var(--t-err-bd);background:var(--t-err-bg);}',
    'body.ui-themed .wai-rule-card .stats{color:var(--t-dim);}',
    'body.ui-themed .wai-rule-card .stats.ok{color:var(--t-ok-fg);}',
    'body.ui-themed .wai-rule-card .stats.bad{color:var(--t-err-fg);}',
    'body.ui-themed .wai-examples{color:var(--t-dim);}',
    'body.ui-themed .wai-wbtn{border-color:var(--t-line);background:var(--t-btn-2);color:var(--t-text-2);}',
    'body.ui-themed .wai-wbtn:hover{border-color:var(--t-border-btn-h);background:var(--t-btn-h2);color:var(--t-text);}',
    'body.ui-themed .wai-wbtn.close:hover{border-color:var(--t-err-bd);background:var(--t-err-bg);color:var(--t-err-fg);}',
    'body.ui-themed .wai-sec{border-color:var(--t-line);background:var(--t-card-soft);}',
    'body.ui-themed .wai-cachebar{border-color:rgba(var(--t-accent-rgb),.4);background:linear-gradient(180deg,rgba(var(--t-accent-rgb),.1),rgba(var(--t-accent-rgb),.04));}',
    'body.ui-themed .wai-cachebar .main{color:var(--t-accent-text);}',
    'body.ui-themed .wai-cachebar .main b{color:var(--t-text);}',
    'body.ui-themed .wai-drow.editing{border-color:var(--t-accent);background:rgba(var(--t-accent-rgb),.08);box-shadow:0 0 0 1px rgba(var(--t-accent-rgb),.22);}',
    'body.ui-themed .wai-cmp{border-color:rgba(var(--t-accent2-rgb),.28);background:rgba(var(--t-accent2-rgb),.04);}',
    'body.ui-themed .wai-cmp-head b{color:var(--t-accent2-text);}',
    'body.ui-themed .wai-cmp-stat{color:var(--t-dim);}',
    'body.ui-themed .wai-cmp-stat .del{color:var(--t-err-fg);}',
    'body.ui-themed .wai-cmp-stat .ins{color:var(--t-ok-fg);}',
    'body.ui-themed .wai-cmp-col{border-color:var(--t-line);background:var(--t-input);}',
    'body.ui-themed .wai-cmp-title{color:var(--t-dim);}',
    'body.ui-themed .wai-cmp-txt{color:var(--t-text-2);}',
    'body.ui-themed .wai-edited-tag{background:var(--t-ok-bg);color:var(--t-ok-fg);}',
    'body.ui-themed .wai-capsule{border-color:rgba(var(--t-accent-rgb),.42);background:linear-gradient(180deg,var(--t-modal-1),var(--t-modal-2));box-shadow:0 10px 30px -12px var(--t-paper-shadow);color:var(--t-text);}',
    'body.ui-themed .wai-capsule:hover{border-color:var(--t-accent);}',
    'body.ui-themed .wai-capsule .dot{background:var(--t-accent);box-shadow:0 0 0 3px rgba(var(--t-accent-rgb),.15);}',
    'body.ui-themed .wai-capsule.paused .dot{background:var(--t-warn-fg);box-shadow:0 0 0 3px var(--t-warn-bg);}',
    'body.ui-themed .wai-capsule.done .dot{background:var(--t-ok-fg);}',
    'body.ui-themed .wai-capsule .txt b{color:var(--t-text);}',
    'body.ui-themed .wai-capsule .txt span{color:var(--t-dim);}',
    'body.ui-themed .wai-capsule .x{color:var(--t-dim);}',
    'body.ui-themed .wai-capsule .x:hover{color:var(--t-err-fg);}',
    'body.ui-themed .wai-qmeta{color:var(--t-dim);}',
    'body.ui-themed .wai-qitem{border-color:var(--t-line);background:var(--t-card-soft);}',
    'body.ui-themed .wai-qitem.running{border-color:rgba(var(--t-accent-rgb),.55);background:rgba(var(--t-accent-rgb),.07);}',
    'body.ui-themed .wai-qitem.cached{border-color:var(--t-ok-bd);background:var(--t-ok-bg);}',
    'body.ui-themed .wai-qitem.error{border-color:var(--t-err-bd);background:var(--t-err-bg);}',
    'body.ui-themed .wai-qitem.waiting_network,body.ui-themed .wai-qitem.paused{border-color:var(--t-warn-bd);background:var(--t-warn-bg);}',
    'body.ui-themed .wai-qidx{color:var(--t-faint);}',
    'body.ui-themed .wai-qtitle{color:var(--t-text);}',
    'body.ui-themed .wai-qtitle .sub{color:var(--t-dim);}',
    'body.ui-themed .wai-qstat{color:var(--t-text-2);}',
    'body.ui-themed .wai-qsub{color:var(--t-dim);}',
    'body.ui-themed .wai-qitem.error .wai-qsub{color:var(--t-err-fg);}',
    'body.ui-themed .wai-qempty{color:var(--t-faint);border-color:var(--t-line);}',
    'body.ui-themed .wai-tabpick{border-color:var(--t-line);background:var(--t-card-soft);}',
    'body.ui-themed .wai-tabpick-hd b{color:var(--t-text);}',
    'body.ui-themed .wai-tabpick-row{border-color:var(--t-line);background:var(--t-input);}',
    'body.ui-themed .wai-tabpick-row:hover{border-color:rgba(var(--t-accent-rgb),.55);}',
    'body.ui-themed .wai-tabpick-row.on{border-color:var(--t-accent);background:rgba(var(--t-accent-rgb),.1);}',
    'body.ui-themed .wai-tabpick-row.disabled:hover{border-color:var(--t-line);}',
    'body.ui-themed .wai-tabpick-row input{accent-color:var(--t-accent);}',
    'body.ui-themed .wai-tabpick-name{color:var(--t-text);}',
    'body.ui-themed .wai-tabpick-meta{color:var(--t-dim);}',
    'body.ui-themed .wai-tabpick-badge{background:rgba(var(--t-accent-rgb),.14);color:var(--t-accent-text);}',
    'body.ui-themed .wai-tabpick-st{background:var(--t-warn-bg);color:var(--t-warn-fg);}',
    'body.ui-themed .wai-tabpick-st.applied{background:var(--t-ok-bg);color:var(--t-ok-fg);}',
    'body.ui-themed .wai-tabpick-empty{color:var(--t-dim);border-color:var(--t-line);}'
  ].join('\n');
  function ensureCss() {
    if (document.getElementById('wwAiCss')) return;
    var st = document.createElement('style');
    st.id = 'wwAiCss';
    st.textContent = [
      '.wai-mask{z-index:350;align-items:center;justify-content:center;}',
      '.wai-mask .wai-box{width:min(1160px,96vw);height:88vh;max-height:94vh;display:flex;flex-direction:column;padding:0;overflow:hidden;border-radius:16px;background:#0c1721;border:1px solid #294357;box-shadow:0 24px 80px rgba(0,0,0,.6);color:#e3eef8;font-size:12px;}',
      '.wai-mask .wai-box.wai-rulebox{width:min(980px,96vw);height:88vh;}',
      '.wai-hd{display:flex;align-items:center;gap:10px;padding:12px 16px;border-bottom:1px solid #1c2e3d;background:linear-gradient(180deg,#102030,#0c1721);flex:0 0 auto;}',
      '.wai-hd h4{margin:0;font-size:14px;letter-spacing:.02em;color:#f0f8ff;}',
      '.wai-hd small{color:#7890a4;font-size:10.5px;line-height:1.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:56%;}',
      '.wai-hd .wai-sp{flex:1;}',
      '.wai-bd{flex:1;min-height:0;overflow:auto;padding:14px 16px;}',
      '.wai-ft{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:10px 16px;border-top:1px solid #1c2e3d;background:#0b1520;flex-wrap:wrap;}',
      '.wai-ft .wai-sp{flex:1;}',
      '.wai-btn{background:#132332;color:#d9e8f5;border:1px solid #284459;border-radius:8px;padding:6px 11px;font-size:11.5px;line-height:1.3;cursor:pointer;font-family:inherit;transition:.15s;}',
      '.wai-btn:hover{border-color:#3d6a86;background:#183044;}',
      '.wai-btn:disabled{opacity:.45;cursor:not-allowed;}',
      '.wai-btn.primary{background:#0f766e;border-color:#14b8a6;color:#f2fffd;font-weight:600;}',
      '.wai-btn.primary:hover{background:#0d8a80;}',
      '.wai-btn.danger{border-color:#7f2d38;color:#fecaca;background:#2a1319;}',
      '.wai-btn.mini{padding:3px 8px;font-size:10.5px;border-radius:6px;}',
      '.wai-btn.link{border:none;background:none;color:#67e8f9;padding:2px 4px;}',
      '.wai-input,.wai-sel,.wai-ta{background:#09131c;border:1px solid #243d50;border-radius:8px;color:#e6f1fa;font-size:12px;padding:6px 8px;font-family:inherit;outline:none;min-width:0;}',
      '.wai-input:focus,.wai-sel:focus,.wai-ta:focus{border-color:#2dd4bf;box-shadow:0 0 0 2px rgba(45,212,191,.12);}',
      '.wai-ta{resize:vertical;line-height:1.6;width:100%;}',
      '.wai-input::placeholder,.wai-ta::placeholder{color:#526a7e;}',
      '.wai-lab{display:flex;flex-direction:column;gap:4px;font-size:10.5px;color:#87a0b5;min-width:0;}',
      '.wai-lab>span{letter-spacing:.02em;}',
      '.wai-chk{display:inline-flex;align-items:center;gap:6px;font-size:11.5px;color:#c7d8e6;cursor:pointer;user-select:none;}',
      '.wai-chk input{accent-color:#2dd4bf;}',
      '.wai-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
      '.wai-grid2{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 12px;}',
      '.wai-grid3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px 12px;}',
      '.wai-note{color:#7890a4;font-size:10.5px;line-height:1.65;}',
      '.wai-err{color:#fca5a5;font-size:11px;line-height:1.5;white-space:pre-wrap;}',
      '.wai-ok{color:#86efac;}',
      '.wai-warn{color:#fcd34d;}',
      '.wai-callout{border:1px solid #2c4c62;background:#0f2231;border-radius:10px;padding:10px 12px;line-height:1.65;color:#b9d2e3;}',
      '.wai-callout.warn{border-color:#6b5520;background:#241d0f;color:#fde68a;}',
      '.wai-callout.err{border-color:#6b2b33;background:#27141a;color:#fecaca;}',
      '.wai-section-title{font-size:11px;color:#7dd3fc;letter-spacing:.05em;margin:14px 0 6px;font-weight:600;}',
      '.wai-section-title:first-child{margin-top:0;}',
      '.wai-prov-card{display:flex;align-items:center;gap:10px;border:1px solid #1f3547;background:#0e1d2a;border-radius:10px;padding:9px 11px;margin-bottom:7px;flex-wrap:wrap;}',
      '.wai-prov-card.def{border-color:#1f7a72;background:#0d2427;}',
      '.wai-prov-main{flex:1;min-width:220px;}',
      '.wai-prov-main b{font-size:12px;color:#e8f4fd;display:flex;align-items:center;gap:6px;flex-wrap:wrap;}',
      '.wai-prov-main small{display:block;color:#72899c;font-size:10px;margin-top:3px;word-break:break-all;line-height:1.5;}',
      '.wai-tag{display:inline-block;font-size:9.5px;padding:0 6px;border-radius:5px;background:#173247;color:#8fd3f4;line-height:17px;font-weight:400;}',
      '.wai-tag.green{background:#123c32;color:#86efac;}','.wai-tag.warn{background:#3e3113;color:#fcd34d;}','.wai-tag.red{background:#401b22;color:#fca5a5;}','.wai-tag.gray{background:#1b2a38;color:#8298ab;}',
      '.wai-pgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 12px;}',
      '.wai-prov-form{border:1px solid #2a4a61;background:#0c1d2b;border-radius:12px;padding:12px;margin-top:9px;}',
      '.wai-form-foot{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:11px;}',
      '.wai-tpl-card{display:flex;gap:10px;align-items:flex-start;border:1px solid #1f3547;border-radius:10px;padding:9px 11px;margin-bottom:7px;background:#0e1d2a;}',
      '.wai-tpl-main{flex:1;min-width:0;}',
      '.wai-tpl-main b{font-size:12px;color:#e8f4fd;}',
      '.wai-tpl-main p{margin:4px 0 0;color:#8ba3b6;font-size:10.5px;line-height:1.65;word-break:break-word;}',
      '.wai-tpl-acts{display:flex;gap:5px;flex:0 0 auto;flex-wrap:wrap;}',
      '.wai-actions{display:flex;gap:8px;flex-wrap:wrap;align-items:center;}',
      '.wai-footmsg{font-size:10.5px;color:#7b93a7;}',
      '.wai-set-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 14px;}',
      '.wai-set-grid .full{grid-column:1/-1;}',
      '.wai-set-row-refusal .wai-lab{margin-bottom:0;}',
      '.wai-input:disabled{opacity:.5;cursor:not-allowed;background:#f3f4f6;}',
      '.wai-setrow{display:flex;align-items:center;gap:8px;flex-wrap:wrap;}',
      '.wai-hist-item{border-bottom:1px dashed #1c2f40;padding:6px 0;font-size:10.5px;color:#8da5b8;display:flex;gap:8px;flex-wrap:wrap;align-items:center;}',
      '.wai-hist-item:last-child{border-bottom:none;}',
      '.wai-prog{margin:9px 0;padding:10px 12px;border:1px solid #1f3547;border-radius:10px;background:#0d1b27;}',
      '.wai-prog-top{display:flex;gap:8px;align-items:center;font-size:11px;color:#c6d9e7;}',
      '.wai-prog-top b{color:#e8f4fd;}','.wai-prog-top span{color:#7d95a9;}','.wai-prog-top .sp{flex:1;}',
      '.wai-progbar{height:5px;background:#122535;border-radius:3px;overflow:hidden;margin-top:7px;}',
      '.wai-progbar i{display:block;height:100%;background:linear-gradient(90deg,#0d9488,#5eead4);transition:width .25s;width:0;}',
      '@keyframes waiSpin{to{transform:rotate(360deg);}}',
      '@keyframes waiShimmer{0%{background-position:200% 0;}100%{background-position:-200% 0;}}',
      '@keyframes waiPulse{0%,100%{box-shadow:0 0 0 3px rgba(45,212,191,.15);opacity:1;}50%{box-shadow:0 0 0 6px rgba(45,212,191,.04);opacity:.55;}}',
      '.wai-prog.busy{border-color:#1f6f67;background:linear-gradient(180deg,#0d2427,#0d1b27);}',
      '.wai-prog.busy .wai-progbar i{background-image:linear-gradient(90deg,#0d9488,#5eead4,#0d9488);background-size:200% 100%;animation:waiShimmer 1.4s linear infinite;}',
      '.wai-spin{display:inline-block;width:10px;height:10px;border-radius:50%;border:2px solid rgba(94,234,212,.25);border-top-color:#5eead4;box-sizing:border-box;flex:0 0 auto;animation:waiSpin .8s linear infinite;}',
      '.wai-proglive{display:inline-flex;align-items:center;gap:6px;margin-top:6px;font-size:10.5px;line-height:1.5;color:#8fe3d8;font-variant-numeric:tabular-nums;}',
      '.wai-proglive.wait{color:#fcd34d;}','.wai-proglive.wait .wai-spin{border-color:rgba(251,191,36,.3);border-top-color:#fbbf24;animation-duration:1.6s;}',
      '.wai-runstatus{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;border:1px solid #1f6f67;background:#0c2528;color:#9ff3e8;font-size:11px;line-height:1.5;white-space:nowrap;font-variant-numeric:tabular-nums;}',
      '.wai-runstatus.wait{border-color:#6b5520;background:#221d10;color:#fcd34d;}','.wai-runstatus.wait .wai-spin{border-color:rgba(251,191,36,.3);border-top-color:#fbbf24;animation-duration:1.6s;}',
      '.wai-runstatus.done{border-color:#2b6a55;background:#0e2321;color:#86efac;}','.wai-runstatus.done .wai-spin{display:none;}',
      '@media (prefers-reduced-motion:reduce){.wai-spin,.wai-prog.busy .wai-progbar i,.wai-capsule .dot{animation:none !important;}}',
      '.wai-sumgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:7px;margin-bottom:10px;}',
      '.wai-sum{border:1px solid #1e3547;background:#0d1c29;border-radius:9px;padding:7px 9px;}',
      '.wai-sum b{display:block;font-size:15px;color:#eaf6ff;line-height:1.25;}',
      '.wai-sum span{display:block;font-size:9.5px;color:#71899d;margin-top:2px;}',
      '.wai-runtabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:9px;}',
      '.wai-runtab{padding:5px 9px;border:1px solid #264257;border-radius:8px;background:#0d1b27;color:#a9c2d5;font-size:10.5px;cursor:pointer;}',
      '.wai-runtab.on{border-color:#2dd4bf;background:#0f2a2c;color:#eafffd;}',
      '.wai-toolrow{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 0;padding:6px 0;border-top:1px solid #172a3a;border-bottom:1px solid #172a3a;}',
      '.wai-fsctl{display:inline-flex;align-items:center;gap:6px;font-size:10.5px;color:#9bb5c8;white-space:nowrap;user-select:none;}',
      '.wai-fsctl input[type=range]{width:96px;accent-color:#2dd4bf;cursor:pointer;height:16px;margin:0;}',
      '.wai-fsctl b{min-width:32px;text-align:right;color:#eafffd;font-size:11px;font-variant-numeric:tabular-nums;}',
      '.wai-difflist{display:flex;flex-direction:column;gap:6px;}',
      '.wai-drow{display:grid;grid-template-columns:24px 42px minmax(0,1fr) minmax(0,1fr) auto;gap:8px;align-items:start;border:1px solid #1e3446;border-radius:9px;padding:7px 8px;background:#0d1b27;}',
      '.wai-drow.changed{border-color:#2b5364;background:#0e202d;}',
      '.wai-drow.blocked{border-color:#6c3038;background:#21151b;}',
      '.wai-drow.rej{opacity:.55;}',
      '.wai-drow.unchanged{opacity:.55;border-style:dashed;}',
      '.wai-drow .ln{font-size:10px;color:#60798e;text-align:right;padding-top:2px;font-variant-numeric:tabular-nums;}',
      '.wai-dcol{font-size:var(--wai-proof-fs,14px);line-height:1.65;word-break:break-word;white-space:pre-wrap;min-width:0;color:#d5e5f2;}',
      '.wai-dcol.new{color:#eafff9;}',
      '.wai-dcol del{background:rgba(248,113,113,.22);color:#fecaca;text-decoration:line-through;border-radius:2px;}',
      '.wai-dcol ins{background:rgba(45,212,191,.22);color:#ccfbf1;text-decoration:none;border-radius:2px;}',
      '.wai-dreason{grid-column:2/-1;font-size:10.5px;color:#fca5a5;line-height:1.5;}',
      '.wai-drow.labelwarn{border-color:#6b5520;background:#1b1810;}',
      '.wai-dlabelwarn{grid-column:2/-1;font-size:10.5px;line-height:1.55;color:#fcd34d;background:rgba(251,191,36,.07);border:1px dashed rgba(251,191,36,.34);border-radius:7px;padding:4px 8px;margin-top:2px;display:flex;gap:6px;align-items:center;flex-wrap:wrap;}',
      '.wai-dlabelwarn .wai-lbltag{font-weight:700;color:#fde68a;}',
      '.wai-dlabelwarn .wai-lblchg{font-family:ui-monospace,Consolas,monospace;color:#fef3c7;}',
      '.wai-refine{grid-column:2/-1;margin-top:6px;border-top:1px dashed #284458;padding-top:7px;display:flex;gap:7px;flex-wrap:wrap;align-items:center;}',
      '.wai-refine .wai-input{flex:1;min-width:180px;}',
      '.wai-empty{color:#6c8499;font-size:11px;padding:18px 6px;text-align:center;}',
      '.wai-rule-card{border:1px solid #234155;border-radius:11px;padding:10px 12px;margin-bottom:9px;background:#0d1c29;}',
      '.wai-rule-card.bad{border-color:#6b3038;background:#20141a;}',
      '.wai-rule-card .top{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:7px;}',
      '.wai-rule-card .stats{font-size:10.5px;color:#8fa9bc;line-height:1.6;margin-top:5px;}',
      '.wai-rule-card .stats.ok{color:#86efac;}','.wai-rule-card .stats.bad{color:#fca5a5;}',
      '.wai-examples{margin:4px 0 0;padding-left:16px;color:#8299ad;font-size:10.5px;line-height:1.6;}',
      '.wai-rule-edit{display:grid;grid-template-columns:minmax(0,1fr) 70px 92px 74px;gap:7px;align-items:end;}',
      '.wai-mask.wai-minimized{display:none !important;}',
      '.wai-mask .wai-box.wai-setupbox{height:auto;max-height:94vh;width:min(1080px,96vw);}',
      '.wai-mask .wai-box.wai-reviewbox{width:min(1320px,96vw);height:92vh;}',
      '.wai-mask .wai-box.wai-batchbox{width:min(1180px,96vw);height:88vh;}',
      '.wai-mask .wai-box.wai-max{width:min(1900px,98vw) !important;height:96vh !important;max-height:97vh !important;border-radius:10px;}',
      '.wai-wbtns{display:flex;align-items:center;gap:5px;flex:0 0 auto;margin-left:4px;}',
      '.wai-wbtn{width:26px;height:24px;display:inline-flex;align-items:center;justify-content:center;border:1px solid #264257;background:#0e1d2b;color:#a9c2d5;border-radius:6px;cursor:pointer;font-size:12px;line-height:1;padding:0;font-family:inherit;}',
      '.wai-wbtn:hover{border-color:#3d6a86;background:#183044;color:#eafffd;}',
      '.wai-wbtn.close:hover{border-color:#7f2d38;background:#2a1319;color:#fecaca;}',
      '.wai-sec{border:1px solid #1b3245;background:#0d1a26;border-radius:12px;padding:11px 13px 12px;margin-top:10px;}',
      '.wai-sec:first-of-type{margin-top:0;}',
      '.wai-sec .wai-section-title{margin:0 0 8px;font-size:11px;color:#7dd3fc;}',
      '.wai-cachebar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;border:1px solid #1f6f67;background:linear-gradient(180deg,#0f2a2b,#0c2025);border-radius:11px;padding:10px 12px;margin-bottom:10px;}',
      '.wai-cachebar .main{flex:1;min-width:220px;line-height:1.65;color:#c7efe8;font-size:11.5px;}',
      '.wai-cachebar .main b{color:#eafffd;}',
      '.wai-cachebar .acts{display:flex;gap:6px;flex-wrap:wrap;}',
      '.wai-drow.editing{border-color:#2dd4bf;background:#0e2630;box-shadow:0 0 0 1px rgba(45,212,191,.25);}',
      '.wai-edit-wrap{grid-column:4/-1;display:flex;flex-direction:column;gap:6px;min-width:0;}',
      '.wai-edit-ta{min-height:92px;font-size:calc(var(--wai-proof-fs,14px) + .5px);line-height:1.7;}',
      '.wai-edit-bar{display:flex;gap:6px;align-items:center;flex-wrap:wrap;}',
'.wai-cmp{margin-top:2px;border:1px solid rgba(56,189,248,.28);border-radius:8px;background:rgba(8,20,30,.55);padding:8px 10px;}',
'.wai-cmp-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;font-size:11.5px;}',
'.wai-cmp-head b{color:#7dd3fc;font-weight:600;}',
'.wai-cmp-stat{color:#9fb6c9;}',
'.wai-cmp-stat .del{color:#fca5a5;}',
'.wai-cmp-stat .ins{color:#5eead4;}',
'.wai-cmp-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;}',
'.wai-cmp-col{min-width:0;border:1px solid rgba(127,127,127,.22);border-radius:6px;padding:6px 8px;background:rgba(255,255,255,.02);}',
'.wai-cmp-title{font-size:11px;color:#8fa6b9;margin-bottom:4px;}',
'.wai-cmp-txt{font-size:var(--wai-proof-fs,14px);line-height:1.65;white-space:pre-wrap;word-break:break-word;color:#d5e5f2;max-height:240px;overflow:auto;}',
'.wai-cmp-txt del{background:rgba(248,113,113,.22);color:#fecaca;text-decoration:line-through;border-radius:2px;}',
'.wai-cmp-txt ins{background:rgba(45,212,191,.22);color:#ccfbf1;text-decoration:none;border-radius:2px;}',
      '.wai-edited-tag{display:inline-block;margin-top:4px;font-size:10px;padding:1px 6px;border-radius:5px;background:#123c32;color:#86efac;}',
      '#waiTaskCapsules{position:fixed;right:18px;bottom:18px;z-index:365;display:flex;flex-direction:column;gap:8px;align-items:flex-end;pointer-events:none;}',
      '.wai-capsule{pointer-events:auto;display:flex;align-items:center;gap:9px;max-width:min(460px,86vw);padding:9px 11px;border-radius:12px;border:1px solid #2c6170;background:linear-gradient(180deg,#102731,#0b1822);box-shadow:0 10px 30px rgba(0,0,0,.55);color:#d9eef7;font-size:11.5px;cursor:pointer;user-select:none;}',
      '.wai-capsule:hover{border-color:#2dd4bf;}',
      '.wai-capsule .dot{width:8px;height:8px;border-radius:50%;background:#2dd4bf;flex:0 0 auto;box-shadow:0 0 0 3px rgba(45,212,191,.15);animation:waiPulse 1.6s ease-in-out infinite;}',
      '.wai-capsule.paused .dot{background:#fbbf24;box-shadow:0 0 0 3px rgba(251,191,36,.15);animation:none;}',
      '.wai-capsule.done .dot{background:#4ade80;animation:none;}',
      '.wai-capsule .txt{flex:1;min-width:0;line-height:1.5;word-break:break-word;}',
      '.wai-capsule .txt b{color:#f0fbff;display:block;font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.wai-capsule .txt span{color:#86a3b8;font-size:10.5px;}',
      '.wai-capsule .x{border:none;background:none;color:#8298ab;font-size:13px;cursor:pointer;padding:2px 4px;line-height:1;}',
      '.wai-capsule .x:hover{color:#fecaca;}',
      '.wai-batchcfg{display:grid;grid-template-columns:1.1fr 1fr 1fr auto;gap:8px 10px;align-items:end;}',
      '.wai-bbatchbar{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:9px 0 4px;}',
      '.wai-qmeta{font-size:10.5px;color:#8fa9bc;line-height:1.6;}',
      '.wai-qlist{display:flex;flex-direction:column;gap:7px;margin-top:8px;}',
      '.wai-qitem{display:flex;gap:10px;align-items:flex-start;border:1px solid #1d3547;background:#0d1b27;border-radius:10px;padding:9px 10px;}',
      '.wai-qitem.running{border-color:#1f7a72;background:#0d2427;}',
      '.wai-qitem.cached{border-color:#2b6a55;background:#0e2321;}',
      '.wai-qitem.error{border-color:#6c3038;background:#21151b;}',
      '.wai-qitem.applied{opacity:.62;}',
      '.wai-qitem.waiting_network{border-color:#6b5520;background:#221d10;}',
      '.wai-qitem.paused{border-color:#6b5520;background:#221d10;}',
      '.wai-qitem.skipped{opacity:.55;}',
      '.wai-qidx{width:22px;flex:0 0 auto;text-align:right;font-size:10.5px;color:#60798e;padding-top:2px;font-variant-numeric:tabular-nums;}',
      '.wai-qmain{flex:1;min-width:0;}',
      '.wai-qtitle{display:flex;gap:7px;align-items:center;flex-wrap:wrap;font-size:12px;color:#e6f2fb;font-weight:600;}',
      '.wai-qtitle .sub{font-weight:400;color:#7890a4;font-size:10.5px;}',
      '.wai-qbar{height:5px;background:#122535;border-radius:3px;overflow:hidden;margin-top:6px;display:none;}',
      '.wai-qitem.running .wai-qbar,.wai-qitem.waiting_network .wai-qbar,.wai-qitem.paused .wai-qbar,.wai-qitem.starting .wai-qbar{display:block;}',
      '.wai-qbar i{display:block;height:100%;background:linear-gradient(90deg,#0d9488,#5eead4);width:0;transition:width .25s;}',
      '.wai-qstat{font-size:11px;color:#9bb5c8;margin-top:4px;line-height:1.55;}',
      '.wai-qsub{font-size:10.5px;color:#7890a4;margin-top:2px;line-height:1.55;white-space:pre-wrap;word-break:break-word;}',
      '.wai-qitem.error .wai-qsub{color:#fca5a5;}',
      '.wai-qacts{display:flex;gap:5px;flex-wrap:wrap;align-items:center;flex:0 0 auto;max-width:270px;justify-content:flex-end;}',
      '.wai-qempty{text-align:center;color:#6c8499;font-size:11.5px;line-height:1.9;padding:26px 10px;border:1px dashed #223a4d;border-radius:11px;margin-top:9px;}',
      '.wai-tabpick{margin:6px 0 2px;border:1px solid #245568;background:#0b1a26;border-radius:11px;padding:9px 10px;}',
      '.wai-tabpick-hd{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:7px;}',
      '.wai-tabpick-hd b{font-size:12px;color:#e6f2fb;}',
      '.wai-tabpick-hd .wai-sp{flex:1;}',
      '.wai-tabpick-all{margin:0 !important;font-size:11px !important;white-space:nowrap;cursor:pointer;}',
      '.wai-tabpick-all.disabled{opacity:.45;cursor:not-allowed;}',
      '.wai-tabpick-list{display:flex;flex-direction:column;gap:5px;max-height:228px;overflow:auto;padding-right:2px;}',
      '.wai-tabpick-row{display:flex;align-items:flex-start;gap:8px;padding:7px 8px;border:1px solid #1b374b;background:#0d1b27;border-radius:8px;cursor:pointer;line-height:1.45;}',
      '.wai-tabpick-row:hover{border-color:#2b6a7c;}',
      '.wai-tabpick-row.on{border-color:#2dd4bf;background:#0d2529;}',
      '.wai-tabpick-row.disabled{opacity:.55;cursor:not-allowed;}',
      '.wai-tabpick-row.disabled:hover{border-color:#1b374b;}',
      '.wai-tabpick-row input{margin:2px 0 0;accent-color:#2dd4bf;flex:0 0 auto;cursor:pointer;}',
      '.wai-tabpick-row.disabled input{cursor:not-allowed;}',
      '.wai-tabpick-main{flex:1;min-width:0;}',
      '.wai-tabpick-name{font-size:12px;color:#e6f2fb;font-weight:600;word-break:break-all;}',
      '.wai-tabpick-meta{font-size:10.5px;color:#86a3b8;margin-top:1px;}',
      '.wai-tabpick-badge{display:inline-block;font-size:9.5px;font-weight:400;padding:1px 5px;border-radius:5px;margin-left:5px;vertical-align:1px;background:#12424a;color:#7fe3d4;}',
      '.wai-tabpick-st{display:inline-block;font-size:9.5px;padding:1px 5px;border-radius:5px;margin-left:5px;vertical-align:1px;background:#3b2a12;color:#fcd34d;font-weight:400;}',
      '.wai-tabpick-st.applied{background:#163a2e;color:#86efac;}',
      '.wai-tabpick-ft{display:flex;align-items:center;gap:8px;margin-top:7px;}',
      '.wai-tabpick-ft .wai-sp{flex:1;}',
      '.wai-tabpick-empty{padding:13px 8px;text-align:center;color:#7f97ab;font-size:11px;border:1px dashed #223a4d;border-radius:8px;}',
      '@media(max-width:900px){.wai-batchcfg{grid-template-columns:1fr 1fr;}.wai-edit-wrap{grid-column:2/-1;}.wai-qacts{max-width:180px;}.wai-cmp-grid{grid-template-columns:1fr;}}',
      '@media(max-width:900px){.wai-grid3{grid-template-columns:1fr;}.wai-pgrid{grid-template-columns:1fr;}.wai-drow{grid-template-columns:22px 34px minmax(0,1fr);}.wai-drow .wai-dcol.new{grid-column:2/-1;}.wai-rule-edit{grid-template-columns:1fr;}}',
      '@media(max-width:680px){.wai-set-grid,.wai-grid2,.wai-batchcfg{grid-template-columns:1fr;}.wai-hd small{display:none;}.wai-bd{padding:10px;} .wai-drow{grid-template-columns:22px minmax(0,1fr);} .wai-drow .ln{text-align:left;} .wai-drow .wai-dcol,.wai-edit-wrap{grid-column:2/-1;} .wai-qitem{flex-wrap:wrap;} .wai-qacts{max-width:none;width:100%;justify-content:flex-start;padding-left:32px;}}'
    ].join('\n') + '\n' + WAI_THEME_CSS;
    document.head.appendChild(st);
  }

  /* ================================================================ 设置中心 · AI 助手 */
  function kickBootForSettings() {
    if (BOOT_KICK) return;
    BOOT_KICK = true;
    ensureBoot().then(function () {
      BOOT_KICK = false;
      if (host().refreshSettings && host().isSettingsTab && host().isSettingsTab('ai')) host().refreshSettings();
    }).catch(function (e) {
      BOOT_KICK = false;
      BOOT_ERR = (e && e.message) || '读取 AI 配置失败';
      if (host().refreshSettings && host().isSettingsTab && host().isSettingsTab('ai')) host().refreshSettings();
    });
  }

  function newProviderForm(presetId) {
    var pre = presetOf(presetId || 'deepseek') || {};
    return {
      id: '', _new: true, preset: pre.id || 'deepseek', protocol: pre.protocol || 'chat', auth_type: pre.auth_type || 'auto',
      name: pre.name || '', base_url: pre.base_url || '',
      model: pre.model || '', api_key: '', clear_key: false, json_mode: !!pre.json_mode, reasoning: !!pre.reasoning,
      reasoning_effort: pre.reasoning_effort || 'auto',
      timeout: 120, extra_headers: '', extra_body: '', has_key: false, key_hint: '',
      models: (pre.models || []).slice()
    };
  }
  function providerEditForm(p) {
    return {
      id: p.id, _new: false, preset: p.preset || 'custom', protocol: p.protocol || 'chat', auth_type: p.auth_type || 'auto',
      name: p.name || '', base_url: p.base_url || '',
      model: p.model || '', api_key: '', clear_key: false, json_mode: !!p.json_mode, reasoning: !!p.reasoning,
      reasoning_effort: effortOf(p),
      timeout: p.timeout || 120, extra_headers: JSON.stringify(p.extra_headers || {}, null, 2),
      extra_body: JSON.stringify(p.extra_body || {}, null, 2), has_key: !!p.has_key, key_hint: p.key_hint || '',
      models: (p.models || []).slice(), local: !!p.local
    };
  }
  function effortOf(p) {
    var v = p && p.reasoning_effort ? String(p.reasoning_effort).toLowerCase() : 'auto';
    return (v === 'off' || v === 'low' || v === 'medium' || v === 'high') ? v : 'auto';
  }
  function effortLabel(v) {
    var e = effortOf({ reasoning_effort: v });
    return ({ auto: '自动', off: '关', low: '低', medium: '中', high: '高' })[e];
  }
  function effortHintText(protocol, effort) {
    var e = effortOf({ reasoning_effort: effort });
    if (e === 'auto') return '自动：不下发推理参数，由服务商 / 模型默认决定（推荐先用自动；选低/中/高会按推理模型处理，不传 temperature / JSON 模式）。';
    if (protocol === 'responses') {
      return '将发送 reasoning.effort = "' + (e === 'off' ? 'none' : e) + '"（Responses 协议）' +
        (e === 'off' ? '。' : '，不传 temperature / text.format；') + '如渠道不支持，请改回「自动」或用额外请求体覆盖。';
    }
    return '将发送 reasoning_effort = "' + (e === 'off' ? 'none' : e) + '"（Chat Completions）' +
      (e === 'off' ? '。' : '，不传 temperature / response_format；') + '如渠道不支持，请改回「自动」或用额外请求体覆盖。';
  }
  function protocolOf(p) { return p && p.protocol === 'responses' ? 'responses' : 'chat'; }
  function protocolLabel(p) { return protocolOf(p) === 'responses' ? 'Responses' : 'Chat Completions'; }
  function authOf(p) {
    var v = p && p.auth_type ? String(p.auth_type) : 'auto';
    return v === 'bearer' || v === 'x-api-key' || v === 'x-goog-api-key' ? v : 'auto';
  }
  function authLabel(p) {
    var v = authOf(p);
    if (v === 'x-api-key') return 'x-api-key';
    if (v === 'x-goog-api-key') return 'x-goog-api-key';
    if (v === 'bearer') return 'Authorization: Bearer';
    return '自动（Bearer）';
  }
  function apiRootText(baseUrl) {
    return trim(baseUrl).replace(/\/+$/, '').replace(/\/(chat\/completions|responses|models)$/i, '').replace(/\/+$/, '');
  }
  function protocolHintText(protocol, baseUrl) {
    var u = apiRootText(baseUrl);
    if (protocol === 'responses') return '实际请求：' + (u ? u + '/responses' : 'Base URL + /responses') + '（POST；JSON 模式走 text.format=json_object）';
    return '实际请求：' + (u ? u + '/chat/completions' : 'Base URL + /chat/completions') + '（POST；兼容面最广）';
  }
  function authHintText(authType) {
    if (authType === 'x-api-key') return 'API Key 放在 x-api-key 请求头';
    if (authType === 'x-goog-api-key') return 'API Key 放在 x-goog-api-key 请求头';
    if (authType === 'bearer') return 'API Key 放在 Authorization: Bearer 请求头';
    return '自动：OpenAI 兼容默认用 Authorization: Bearer；拉取模型遇到 401 会再试 x-api-key / x-goog-api-key';
  }
  function updateProtocolHint(root) {
    var pf = root || document.getElementById('waiProvForm'); if (!pf) return;
    var psel = $('[data-wai="pfield"][data-k="protocol"]', pf);
    var asel = $('[data-wai="pfield"][data-k="auth_type"]', pf);
    var burl = $('[data-wai="pfield"][data-k="base_url"]', pf);
    var h = document.getElementById('waiProtoHint');
    if (h) h.textContent = protocolHintText(psel ? psel.value : 'chat', burl ? burl.value : '');
    var ah = document.getElementById('waiAuthHint');
    if (ah) ah.textContent = authHintText(asel ? asel.value : 'auto');
    var esel = $('[data-wai="pfield"][data-k="reasoning_effort"]', pf);
    var eh = document.getElementById('waiEffortHint');
    if (eh) eh.textContent = effortHintText(psel ? psel.value : 'chat', esel ? esel.value : 'auto');
    var fh = document.getElementById('waiFetchHint');
    if (fh) {
      var rt = apiRootText(burl ? burl.value : '');
      var urls = rt ? ('GET ' + rt + '/models（404/405 时回退 /v1/models）') : 'GET Base URL + /models';
      fh.textContent = '拉取模型：' + urls + '；已内置桌面 User-Agent，避免被 Cloudflare 1010 当成 Python 爬虫拦截。';
    }
  }
  function providerHint(presetId) {
    var pre = presetOf(presetId);
    return pre ? (pre.hint || '') : '';
  }

  function providerFormHTML() {
    var f = UI.editProvider;
    if (!f) return '';
    var presets = (BOOT.presets || []).map(function (p) {
      return '<option value="' + esc(p.id) + '"' + (p.id === f.preset ? ' selected' : '') + '>' + esc(p.name) + '</option>';
    }).join('');
    var pre = presetOf(f.preset) || {};
    var models = (UI.fetchedModels || f.models || pre.models || []);
    var chips = (pre.models || []).map(function (m) {
      return '<button type="button" class="wai-btn mini" data-wai="pick-model" data-m="' + esc(m) + '">' + esc(m) + '</button>';
    }).join(' ');
    var keyPh = f.has_key ? ('已保存（' + esc(f.key_hint || '已加密') + '）；留空不修改') : (pre.local ? '本地模型可留空' : '粘贴 API Key，仅保存到本机加密文件');
    return '<div class="wai-prov-form" id="waiProvForm">' +
      '<div class="wai-section-title">' + (f._new ? '添加渠道' : '编辑渠道 · ' + esc(f.name || '')) + '</div>' +
      '<div class="wai-pgrid">' +
        '<label class="wai-lab"><span>渠道类型（预置模板）</span><select class="wai-sel" data-wai="pfield" data-k="preset">' + presets + '</select></label>' +
        '<label class="wai-lab"><span>渠道名称</span><input class="wai-input" data-wai="pfield" data-k="name" value="' + esc(f.name) + '" placeholder="例如：DeepSeek 主力"></label>' +
        '<label class="wai-lab" style="grid-column:1/-1"><span>Base URL（通常以 /v1 结尾；填到 /v1 即可，协议路径会自动拼接；也可直接填完整的 /chat/completions 或 /responses 地址）</span><input class="wai-input" data-wai="pfield" data-k="base_url" value="' + esc(f.base_url) + '" placeholder="https://api.deepseek.com/v1"></label>' +
        '<label class="wai-lab"><span>兼容协议（接口路径）</span><select class="wai-sel" data-wai="pfield" data-k="protocol">' +
          '<option value="chat"' + ((f.protocol || 'chat') === 'chat' ? ' selected' : '') + '>Chat Completions（/chat/completions，通用）</option>' +
          '<option value="responses"' + (f.protocol === 'responses' ? ' selected' : '') + '>Responses（/responses，OpenAI 新协议）</option>' +
        '</select><span class="wai-note" id="waiProtoHint" style="display:block;margin-top:4px;line-height:1.5">' + esc(protocolHintText(f.protocol, f.base_url)) + '</span></label>' +
        '<label class="wai-lab"><span>鉴权方式（API Key 放在哪个请求头）</span><select class="wai-sel" data-wai="pfield" data-k="auth_type">' +
          '<option value="auto"' + (authOf(f) === 'auto' ? ' selected' : '') + '>自动（默认 Bearer；401 时拉模型自动重试）</option>' +
          '<option value="bearer"' + (authOf(f) === 'bearer' ? ' selected' : '') + '>Authorization: Bearer</option>' +
          '<option value="x-api-key"' + (authOf(f) === 'x-api-key' ? ' selected' : '') + '>x-api-key</option>' +
          '<option value="x-goog-api-key"' + (authOf(f) === 'x-goog-api-key' ? ' selected' : '') + '>x-goog-api-key</option>' +
        '</select><span class="wai-note" id="waiAuthHint" style="display:block;margin-top:4px;line-height:1.5">' + esc(authHintText(authOf(f))) + '</span></label>' +
        '<label class="wai-lab"><span>推理强度</span><select class="wai-sel" data-wai="pfield" data-k="reasoning_effort">' +
          '<option value="auto"' + (effortOf(f) === 'auto' ? ' selected' : '') + '>自动（不下发，服务商默认）</option>' +
          '<option value="off"' + (effortOf(f) === 'off' ? ' selected' : '') + '>关</option>' +
          '<option value="low"' + (effortOf(f) === 'low' ? ' selected' : '') + '>低</option>' +
          '<option value="medium"' + (effortOf(f) === 'medium' ? ' selected' : '') + '>中</option>' +
          '<option value="high"' + (effortOf(f) === 'high' ? ' selected' : '') + '>高</option>' +
        '</select></label>' +
        '<label class="wai-lab"><span>模型名</span><input class="wai-input" data-wai="pfield" data-k="model" list="waiModelList" value="' + esc(f.model) + '" placeholder="例如 deepseek-chat（也可先点拉取模型再选）"><datalist id="waiModelList">' + models.map(function (m) { return '<option value="' + esc(m) + '"></option>'; }).join('') + '</datalist></label>' +
        '<div class="wai-note" id="waiEffortHint" style="grid-column:1/-1;margin-top:-2px;line-height:1.5">' + esc(effortHintText(f.protocol || 'chat', effortOf(f))) + '</div>' +
        '<label class="wai-lab" style="grid-column:1/-1"><span>API Key' + (pre.local ? '（本地模型通常不需要）' : '') + '</span><input class="wai-input" type="password" autocomplete="new-password" data-wai="pfield" data-k="api_key" value="" placeholder="' + keyPh + '"></label>' +
      '</div>' +
      '<div class="wai-note" id="waiFetchHint" style="margin-top:6px">' + esc('拉取模型：GET Base URL + /models（404/405 时回退 /v1/models）；已内置桌面 User-Agent，避免被 Cloudflare 1010 当成 Python 爬虫拦截。') + '</div>' +
      '<div class="wai-row" style="margin-top:8px;gap:10px" id="waiModelChips">' +
        (chips ? '<span class="wai-note">常用模型：</span>' + chips : '') +
        (f.has_key ? '<label class="wai-chk"><input type="checkbox" data-wai="pfield" data-k="clear_key">清除已保存的 Key</label>' : '') +
        '<span class="wai-note" id="waiPresetHint">' + esc(providerHint(f.preset)) + '</span>' +
      '</div>' +
      '<details style="margin-top:9px"><summary class="wai-note" style="cursor:pointer">高级设置（超时 / JSON 模式 / 自定义请求头 / 额外请求体）</summary>' +
        '<div class="wai-pgrid" style="margin-top:8px">' +
          '<label class="wai-lab"><span>超时时间（秒，10–600）</span><input class="wai-input" type="number" min="10" max="600" data-wai="pfield" data-k="timeout" value="' + esc(f.timeout || 120) + '"></label>' +
          '<div class="wai-row" style="align-items:flex-end;padding-bottom:4px">' +
            '<label class="wai-chk"><input type="checkbox" data-wai="pfield" data-k="json_mode"' + (f.json_mode ? ' checked' : '') + '>要求 JSON 模式（Chat 用 response_format；Responses 用 text.format）</label>' +
            '<label class="wai-chk"><input type="checkbox" data-wai="pfield" data-k="reasoning"' + (f.reasoning ? ' checked' : '') + '>推理模型（不传 temperature / JSON 模式）</label>' +
          '</div>' +
          '<label class="wai-lab"><span>自定义请求头 JSON（可选；User-Agent 已内置，填写会覆盖）</span><textarea class="wai-ta" rows="2" data-wai="pfield" data-k="extra_headers" placeholder=\'{"X-Org":"..."}\'>' + esc(f.extra_headers) + '</textarea></label>' +
          '<label class="wai-lab"><span>额外请求体 JSON（合并进请求体，可选）</span><textarea class="wai-ta" rows="2" data-wai="pfield" data-k="extra_body" placeholder="{}">' + esc(f.extra_body) + '</textarea></label>' +
        '</div>' +
      '</details>' +
      '<div class="wai-form-foot">' +
        '<button type="button" class="wai-btn primary" data-wai="save-provider">保存渠道</button>' +
        '<button type="button" class="wai-btn" data-wai="test-provider-form">测试连接</button>' +
        '<button type="button" class="wai-btn" data-wai="fetch-models">拉取模型列表</button>' +
        '<button type="button" class="wai-btn" data-wai="cancel-provider">取消</button>' +
        '<span class="wai-footmsg" id="waiProvFormMsg"></span>' +
      '</div>' +
    '</div>';
  }

  function settingsHTML() {
    ensureCss();
    if (!BOOT) {
      kickBootForSettings();
      if (BOOT_ERR) {
        return '<div class="setgrp"><div class="gt">AI 助手 <span class="gtx">OpenAI 兼容 · 本地桥接</span></div>' +
          '<div class="wai-callout err">读取 AI 配置失败：' + esc(BOOT_ERR) + '</div>' +
          '<div class="wai-actions" style="margin-top:9px"><button type="button" class="wai-btn" data-wai="retry-boot">重试</button></div></div>';
      }
      return '<div class="setgrp"><div class="gt">AI 助手</div><div class="wai-note">正在读取本机 AI 配置…</div></div>';
    }
    var st = BOOT.settings || {};
    var providers = BOOT.providers || [];
    var templates = BOOT.templates || [];
    var html = '';

    html += '<div class="setgrp"><div class="gt">AI 助手 <span class="gtx">v6.26 · 文档对比专业增强（仅看差异·忽略规则·行内红绿·跨栏搜索·句/段粒度·手动对齐·导出增强·源稿变更提醒·大文稿性能·带编辑锁手动编辑）· 独立 WebView2 配置目录 · 启动端口清理 · 旧版进程识别 · 新手引导动画演示 · 标签页全选导出 · 导出队列整篇导出 · 弹窗防误关 · 校对设置去「去 AI 设置」按钮 · 文档对比字号滑块 · 当前标签页勾选/全选入队 · 暂停后继续修复 · 审阅正文字号滑块 · 人工修改保持滚动 · 对比原文 · 发言人标签改动可复核 · 校对运行状态提示 · 渠道级推理强度 · 本地任务续跑 · 批次并发 1–3 · 试校首批 · 截断自动拆批 · Token 用量 · Chat / Responses</span></div>' +
      '<div class="gd">校对与规则分析由本机 Python 主进程发请求：先在本机脱敏，再按行号分块发送，结果只返回「改哪一行」；应用前由你逐行采纳，原稿与原文件不动。API Key 用 Windows DPAPI 加密保存在本机，不回传页面、不写日志、不进备份与联机同步。</div>' +
      '<div class="wai-callout" style="margin-top:8px;font-size:11px">长文稿处理：按行号自动分批（默认每批 ' + esc(st.chunk_chars || 3000) + ' 字，可在下方调整），超长单行按句切段、拼回后再按行审阅；<b>已完成批次实时保留</b>，后续批次失败不会丢掉前面结果。<br>失败续跑：网络中断/超时会自动暂停并等待网络恢复后从断点继续；也可手动点「立即重试」只重跑未完成批次，或「查看已完成部分」先审阅已完成部分（未完成行保持原样）。<br>重试次数：每批失败后的自动重试次数可在下方设置（0–5，默认 2），校对弹窗里也能临时调整。<br>v6.16 新增强：<b>单稿批次并发 1–3</b>（默认 2，仍共享失败退避与取消）；<b>试校第 1 批</b>确认后再继续剩余批次；<b>开始前预检</b>精确批次/行数；模型输出被截断时自动二分拆批重试；审阅页展示本次 Token 用量。<br>本地工作区与任务检查点使用 Windows DPAPI 加密保存（仅当前 Windows 账户可解密，清理即删）；公网渠道强制 https://（本机/局域网 http 例外），发送前预检会显示目标主机、发送字数与脱敏处数。<br>本地续跑：任务检查点、待审阅缓存和批量队列保存在本机应用数据目录（ai_workspace.json / ai_jobs/），退出后重新打开软件可在右下角胶囊或校对窗口恢复；关闭软件前若有运行中任务会二次确认。<br>兼容协议：在渠道的「添加/编辑渠道 → 兼容协议」中选 Chat Completions（/chat/completions）或 Responses（/responses）；仅支持 Responses 的模型/中转请选 Responses。<br>推理强度：在「添加/编辑渠道 → 推理强度」选 自动 / 关 / 低 / 中 / 高；自动不下发参数，关发 none，低/中/高按推理模型处理（不传 temperature / JSON 模式）；Chat 发 reasoning_effort、Responses 发 reasoning.effort，额外请求体 JSON 可覆盖。<br>拉取模型：默认带桌面 User-Agent（避免 Cloudflare 1010 把 Python 默认客户端当成爬虫拦截）；鉴权默认 Bearer，遇到 401 会自动改试 x-api-key、x-goog-api-key。<br>入口：顶部「文件 → AI 校对后导入… / AI 校对当前文稿…」；「识别规则库 → AI 生成规则…」。</div>' +
    '</div>';

    /* ---- 服务渠道 ---- */
    html += '<div class="setgrp"><div class="gt">服务渠道 <span class="gtx">预置 + 自定义 OpenAI 兼容</span></div>' +
      '<div class="gd">支持 DeepSeek、OpenAI、通义千问、Kimi、智谱、硅基流动、OpenRouter，以及本机 Ollama / LM Studio 和其他自建网关。点「添加渠道」后可直接选预置模板。</div>';
    if (!providers.length) {
      html += '<div class="wai-callout warn">还没有渠道。点下方「＋ 添加渠道」，先用 DeepSeek 或自定义 OpenAI 兼容端点；本地离线可用 Ollama / LM Studio。</div>';
    } else {
      providers.forEach(function (p) {
        var dis = !providerAllowed(p);
        html += '<div class="wai-prov-card' + (st.default_provider === p.id ? ' def' : '') + '">' +
          '<div class="wai-prov-main"><b>' + esc(p.name || '未命名') +
            (st.default_provider === p.id ? ' <span class="wai-tag green">默认</span>' : '') +
            (protocolOf(p) === 'responses' ? ' <span class="wai-tag">Responses</span>' : '') +
            (p.local ? ' <span class="wai-tag green">本地</span>' : ' <span class="wai-tag">云端</span>') +
            (dis ? ' <span class="wai-tag warn">仅本地模式已禁用</span>' : '') +
            (!p.has_key && !p.local ? ' <span class="wai-tag warn">未填 Key</span>' : '') +
            (authOf(p) !== 'auto' ? ' <span class="wai-tag">' + esc(authLabel(p)) + '</span>' : '') +
            '</b><small>' + esc(p.base_url || '') + ' · 协议：' + esc(protocolLabel(p)) + ' · 鉴权：' + esc(authLabel(p)) + ' · 推理强度：' + esc(effortLabel(effortOf(p))) + ' · 模型：' + esc(p.model || '（未选）') + ' · 超时 ' + esc(p.timeout || 120) + 's' +
            (p.has_key ? ' · Key ' + esc(p.key_hint || '已保存') : '') + '</small></div>' +
          '<div class="wai-actions">' +
            '<button type="button" class="wai-btn mini" data-wai="test-saved" data-id="' + esc(p.id) + '">测试</button>' +
            (st.default_provider === p.id ? '' : '<button type="button" class="wai-btn mini" data-wai="default-provider" data-id="' + esc(p.id) + '">设为默认</button>') +
            '<button type="button" class="wai-btn mini" data-wai="edit-provider" data-id="' + esc(p.id) + '">编辑</button>' +
            '<button type="button" class="wai-btn mini danger" data-wai="delete-provider" data-id="' + esc(p.id) + '">删除</button>' +
            '<span class="wai-footmsg" data-wai-status="' + esc(p.id) + '"></span>' +
          '</div></div>';
      });
    }
    html += '<div class="wai-actions" style="margin-top:8px">' +
      '<button type="button" class="wai-btn primary" data-wai="new-provider">＋ 添加渠道</button>' +
      '<span class="wai-note">常用：DeepSeek / 自定义兼容端点 / Ollama 本地；API Key 只显示尾号。</span>' +
      '</div>' + providerFormHTML() + '</div>';

    /* ---- 话术模板 ---- */
    html += '<div class="setgrp"><div class="gt">话术模板 <span class="gtx">校对 / 追问可用 · 规则分析格式固定</span></div>' +
      '<div class="gd">内置话术只读，可复制为自定义再改。话术只控制“怎么改”（风格与取舍）；“只返回改哪一行、行首发言人标签尽量保留”的输出协议由系统固定追加；若模型仍改动了行首标签，不再整行拦截，而是高亮标注“待人工复核”，可逐行确认、手动修改或一键恢复原标签。</div>';
    if (UI.editTemplate) {
      var et = UI.editTemplate;
      html += '<div class="wai-prov-form"><div class="wai-section-title">' + (et.id ? '编辑话术' : '新建话术') + '</div>' +
        '<div class="wai-grid2">' +
          '<label class="wai-lab"><span>话术名称（最多 40 字）</span><input class="wai-input" id="waiTplName" maxlength="40" value="' + esc(et.name) + '" placeholder="例如：医疗口播顺稿"></label>' +
          '<div class="wai-note" style="align-self:end;padding-bottom:5px">示例：只改错别字和标点；把长句拆短但不要合并行；保留专业术语。</div>' +
        '</div>' +
        '<label class="wai-lab" style="margin-top:8px"><span>风格与取舍要求（上限 4000 字；不要写“输出 JSON/行号”等协议要求）</span><textarea class="wai-ta" id="waiTplPrompt" rows="3">' + esc(et.prompt) + '</textarea></label>' +
        '<div class="wai-form-foot"><button type="button" class="wai-btn primary" data-wai="save-template">保存话术</button>' +
        '<button type="button" class="wai-btn" data-wai="cancel-template">取消</button><span class="wai-footmsg" id="waiTplMsg"></span></div></div>';
    }
    templates.forEach(function (t) {
      html += '<div class="wai-tpl-card"><div class="wai-tpl-main"><b>' + esc(t.name || '未命名话术') + ' ' +
        (t.builtin ? '<span class="wai-tag">内置 · 只读</span>' : '<span class="wai-tag green">自定义</span>') + '</b>' +
        '<p>' + esc(t.prompt || '') + '</p></div><div class="wai-tpl-acts">' +
        (t.builtin
          ? '<button type="button" class="wai-btn mini" data-wai="copy-template" data-id="' + esc(t.id) + '">复制为自定义</button>'
          : '<button type="button" class="wai-btn mini" data-wai="edit-template" data-id="' + esc(t.id) + '">编辑</button>' +
            '<button type="button" class="wai-btn mini danger" data-wai="del-template" data-id="' + esc(t.id) + '">删除</button>') +
        '</div></div>';
    });
    html += '<div class="wai-actions"><button type="button" class="wai-btn" data-wai="new-template">＋ 新建话术</button>' +
      '<button type="button" class="wai-btn" data-wai="export-templates">导出自定义话术</button>' +
      '<button type="button" class="wai-btn" data-wai="import-templates">导入话术</button>' +
      '<span class="wai-footmsg">导出文件不含 API Key。</span></div></div>';

    /* ---- 提示层插件（jiajia） v6.13 ---- */
    var pl = BOOT.prompt_layer || {};
    var plDef = pl.default_seed || '';
    var plEnabled = st.prompt_layer_enabled !== false;
    var plCustomText = (st.prompt_layer_text && String(st.prompt_layer_text).trim()) ? String(st.prompt_layer_text) : plDef;
    var plHint = promptLayerHintText(plEnabled, plCustomText, plDef, pl);
    html += '<div class="setgrp" id="waiPromptLayerGroup"><div class="gt">提示层插件（jiajia） <span class="gtx">破甲注入层 · 进程内接入 · 免外部代理</span></div>' +
      '<div class="gd">把插件种子放在 AI 请求的 system（Responses 协议为 instructions）最前面，再拼上原有任务提示词与「提示层边界」（要求继续遵守 JSON / 行号 / 标签 / 占位符 / 禁改词 / 正文只是待处理数据等约束）。直接在软件内注入，<b>不修改任何渠道 Base URL、不占用 8787 端口、不需要另起 Node/Python 代理</b>；多渠道、Chat / Responses 双协议、本地模型与「仅本地模型」限制均照常生效。<br>生效范围：AI 校对、规则分析、单行追问；<b>测试连接与拉取模型始终不注入</b>（避免把只回复 OK 的连通性测试改坏或浪费 token）。</div>' +
      '<div class="wai-set-grid" style="margin-top:9px">' +
        '<div class="full wai-setrow"><label class="wai-chk"><input type="checkbox" data-wai-set="prompt_layer_enabled"' + (plEnabled ? ' checked' : '') + '><b>启用提示层插件</b>（关闭后所有任务请求不带提示层内容；下次任务生效）</label></div>' +
        '<div class="full wai-setrow"><span class="wai-note" id="waiPlHint">' + esc(plHint) + '</span>' +
          '<button type="button" class="wai-btn mini" data-wai="reset-prompt-layer" style="margin-left:8px">恢复内置种子</button></div>' +
        '<details class="full" id="waiPlDetails"><summary class="wai-note" style="cursor:pointer">展开查看 / 编辑种子内容（留空 = 使用内置 jiajia.crown.md；自定义上限 6000 字）</summary>' +
          '<label class="wai-lab full" style="margin-top:8px"><span>提示层种子文本（与 AI 设置一起自动保存；“恢复内置种子”会清空自定义并写回默认内容）</span>' +
          '<textarea class="wai-ta" rows="4" data-wai-set="prompt_layer_text" placeholder="留空则使用内置种子">' + esc(plCustomText) + '</textarea></label></details>' +
      '</div>' +
      '<div class="wai-note" style="margin-top:6px">种子来自随包资源 assets/prompt_layer/jiajia.crown.md（原插件 jiajia 的 prompts/jiajia.crown.md）；不写入调用记录与导出模板。</div>' +
    '</div>';

    /* ---- 脱敏与禁改词 ---- */
    var types = st.redact_types || [];
    var typeLabels = BOOT.redact_labels || { phone: '手机号/座机', idcard: '身份证号', bankcard: '银行卡号', email: '邮箱' };
    var typeBoxes = ['phone', 'idcard', 'bankcard', 'email'].map(function (k) {
      return '<label class="wai-chk"><input type="checkbox" data-wai-set-type value="' + k + '"' + (types.indexOf(k) >= 0 ? ' checked' : '') + '>' + esc(typeLabels[k] || k) + '</label>';
    }).join('');
    html += '<div class="setgrp"><div class="gt">脱敏与禁改词 <span class="gtx">发送前在本机处理</span></div>' +
      '<div class="gd">开启脱敏后，手机号/身份证/银行卡/邮箱以及你指定的敏感词，会在发给模型前替换成【保密N】占位符；模型看不到原文，返回后再在本机还原。若模型漏掉、重复或移动占位符，这一行的修改会被直接拦截。禁改词（品牌名、药名、人名、数字等）由本机校验强制保留。</div>' +
      '<div class="wai-set-grid" style="margin-top:9px">' +
        '<div class="full wai-setrow"><label class="wai-chk"><input type="checkbox" data-wai-set="redact"' + (st.redact !== false ? ' checked' : '') + '><b>默认开启脱敏</b>（校对弹窗里仍可临时关闭）</label></div>' +
        '<div class="full wai-setrow"><span class="wai-note">脱敏类型：</span>' + typeBoxes + '</div>' +
        '<label class="wai-lab full"><span>自定义敏感词（每行或逗号分隔，例如某客户名 / 内部项目代号）</span><textarea class="wai-ta" rows="2" data-wai-set="redact_custom" placeholder="敏感客户名&#10;内部项目代号">' + esc(st.redact_custom || '') + '</textarea></label>' +
        '<label class="wai-lab full"><span>禁改词（每行或逗号分隔；原文含这个词时，AI 改动后若丢失会被拦截）</span><textarea class="wai-ta" rows="2" data-wai-set="protect_terms" placeholder="品牌名&#10;药品名&#10;不得改的人名">' + esc(st.protect_terms || '') + '</textarea></label>' +
        '<label class="wai-lab"><span>每批字数（800–8000，长文稿按此分批；默认 3000）</span><input class="wai-input" type="number" min="800" max="8000" step="100" data-wai-set="chunk_chars" value="' + esc(st.chunk_chars || 3000) + '"></label>' +
        '<label class="wai-lab"><span>请求重试次数（0–5，单批失败后的自动重试次数；默认 2）</span><input class="wai-input" type="number" min="0" max="5" step="1" data-wai-set="max_retries" value="' + esc(st.max_retries != null ? st.max_retries : 2) + '"></label>' +
        '<label class="wai-lab"><span>单稿批次并发数（1–3；默认 2，同时校对多批可缩短长文耗时）</span><input class="wai-input" type="number" min="1" max="3" step="1" data-wai-set="chunk_concurrency" value="' + esc(st.chunk_concurrency != null ? st.chunk_concurrency : 2) + '"></label>' +
        '<label class="wai-lab"><span>规则分析取样字数（1000–12000；默认 6000，长稿抽首尾与中段作样本）</span><input class="wai-input" type="number" min="1000" max="12000" step="500" data-wai-set="rule_sample_chars" value="' + esc(st.rule_sample_chars != null ? st.rule_sample_chars : 6000) + '"></label>' +
        '<div class="full wai-setrow wai-set-row-refusal" style="align-items:flex-end;gap:8px 14px">' +
          '<label class="wai-chk" style="flex:1 1 320px"><input type="checkbox" data-wai-set="refusal_retry_enabled"' + (st.refusal_retry_enabled !== false ? ' checked' : '') + '><b>模型拒答时自动恢复</b>（先合规重申 1 次，仍拒答再按行拆分重试；仅文字校对类任务）</label>' +
          '<label class="wai-lab" style="flex:0 0 200px;min-width:170px"><span>最多拆分次数（0–2；0 = 只重申不拆分）</span><input class="wai-input" type="number" min="0" max="2" step="1" data-wai-set="refusal_max_splits" value="' + esc(st.refusal_max_splits != null ? st.refusal_max_splits : 2) + '"' + (st.refusal_retry_enabled !== false ? '' : ' disabled') + ' title="' + (st.refusal_retry_enabled !== false ? '' : '“模型拒答时自动恢复”已关闭，此项冻结不生效') + '"></label>' +
        '</div>' +
        '<div class="full wai-note" id="waiRefusalHint">' + esc(refusalRetryHintText(st.refusal_retry_enabled !== false, st.refusal_max_splits != null ? st.refusal_max_splits : 2)) + '</div>' +
        '<div class="wai-row" style="align-items:flex-end"><label class="wai-chk"><input type="checkbox" data-wai-set="local_only"' + (st.local_only ? ' checked' : '') + '><b>仅本地模型</b>（只允许 localhost / 127.0.0.1，云端渠道冻结）</label></div>' +
        '<div class="full wai-setrow" style="align-items:flex-end;gap:8px 14px;flex-wrap:wrap"><span class="wai-note" style="flex:1 1 360px">本机 AI 工作区：任务检查点、待审阅缓存与批量队列自动保存在应用数据目录（不写入 localStorage、不写日志）；退出后重开可继续，确认不需要后可一键清理' + (BOOT.workspace && BOOT.workspace.path ? '（' + esc(BOOT.workspace.path) + '）' : '') + '。</span>' +
          '<button type="button" class="wai-btn mini danger" data-wai="clear-ai-workspace">清理本地 AI 缓存与检查点</button></div>' +
      '</div>' +
      '<div class="wai-form-foot"><button type="button" class="wai-btn primary" data-wai="save-ai-settings">保存 AI 设置</button>' +
      '<span class="wai-footmsg" id="waiSetMsg">勾选或输入改完会自动保存，也可点左侧按钮立即保存</span></div>' +
    '</div>';

    /* ---- 调用记录 ---- */
    var hist = BOOT.history || [];
    html += '<div class="setgrp"><div class="gt">调用记录 <span class="gtx">只存元数据，不存文稿正文</span></div>' +
      '<div class="gd">记录最近 60 次 AI 任务的渠道、模型、耗时、改动/拦截行数、状态；不保存你的文稿内容。</div>';
    if (!hist.length) html += '<div class="wai-note">还没有调用记录。</div>';
    else {
      hist.slice(0, 15).forEach(function (h) {
        var scopeName = h.scope === 'proofread' ? '校对' : h.scope === 'rules' ? '规则分析' : h.scope === 'refine' ? '单行追问' : (h.scope || '');
        var s = h.stats || {};
        var extra = h.scope === 'proofread' ? ('改 ' + (s.changed || 0) + ' 行' + (s.blocked ? ' · 拦 ' + s.blocked : '') + (s.label_changed ? ' · 标签改动 ' + s.label_changed : '') + (s.chunks ? ' · ' + s.chunks + ' 批' : '') + (s.redacted ? ' · 脱敏 ' + s.redacted : '')) :
          h.scope === 'rules' ? ('候选 ' + (s.candidate_count || s.candidates || 0) + ' 条') : '';
        if (s.refusal_hits) extra += (extra ? ' · ' : '') + '拒答 ' + s.refusal_hits + (s.refusal_recovered_units ? '（恢复 ' + s.refusal_recovered_units + ' 行）' : '');
        if (s.truncation_splits) extra += (extra ? ' · ' : '') + '截断拆批 ' + s.truncation_splits;
        if (s.usage && s.usage.total_tokens) extra += (extra ? ' · ' : '') + 'Token ' + s.usage.total_tokens;
        html += '<div class="wai-hist-item"><span>' + esc(nowTime(h.ts)) + '</span><span class="wai-tag">' + esc(scopeName) + '</span>' +
          '<span>' + esc(h.provider || '') + (h.model ? ' · ' + esc(h.model) : '') + '</span>' +
          (extra ? '<span>' + esc(extra) + '</span>' : '') + '<span>' + esc(((h.duration_ms || 0) / 1000).toFixed(1)) + 's</span>' +
          '<span class="' + (h.ok ? 'wai-ok' : 'wai-err') + '">' + (h.ok ? '成功' : ('失败' + (h.error ? '：' + esc(h.error) : ''))) + '</span></div>';
      });
    }
    html += '<div class="wai-actions" style="margin-top:8px"><button type="button" class="wai-btn" data-wai="refresh-history">刷新</button>' +
      (hist.length ? '<button type="button" class="wai-btn danger" data-wai="clear-history">清空调用记录</button>' : '') + '</div></div>';

    return html;
  }

  function setElVal(root, k, v) {
    var el = $('[data-wai="pfield"][data-k="' + k + '"]', root);
    if (!el) return;
    if (el.type === 'checkbox') el.checked = !!v; else el.value = v == null ? '' : v;
  }
  function updateModelDatalist(models, pickFirst) {
    var dl = document.getElementById('waiModelList');
    if (dl) dl.innerHTML = (models || []).map(function (m) { return '<option value="' + esc(m) + '"></option>'; }).join('');
    var chips = document.getElementById('waiModelChips');
    if (chips) {
      var first = $('[data-wai="pfield"][data-k="api_key"]', document.getElementById('waiProvForm')) ? '' : '';
      var lab = $('span.wai-note', chips);
      var c = (models || []).slice(0, 8).map(function (m) {
        return '<button type="button" class="wai-btn mini" data-wai="pick-model" data-m="' + esc(m) + '">' + esc(m) + '</button>';
      }).join(' ');
      if (c) {
        var existing = chips.querySelector('.wai-model-chips');
        if (!existing) { existing = document.createElement('span'); existing.className = 'wai-model-chips'; chips.insertBefore(existing, chips.firstChild); }
        existing.innerHTML = '<span class="wai-note">常用模型：</span>' + c;
      }
    }
  }
  function applyPresetSelection(root, presetId) {
    var pre = presetOf(presetId); if (!pre) return;
    setElVal(root, 'preset', pre.id);
    setElVal(root, 'protocol', pre.protocol || 'chat');
    setElVal(root, 'auth_type', pre.auth_type || 'auto');
    setElVal(root, 'name', pre.name || '');
    setElVal(root, 'base_url', pre.base_url || '');
    setElVal(root, 'model', pre.model || '');
    setElVal(root, 'json_mode', !!pre.json_mode);
    setElVal(root, 'reasoning', !!pre.reasoning);
    setElVal(root, 'reasoning_effort', pre.reasoning_effort || 'auto');
    setElVal(root, 'timeout', 120);
    setElVal(root, 'extra_headers', '');
    setElVal(root, 'extra_body', '');
    var hintEl = document.getElementById('waiPresetHint');
    if (hintEl) hintEl.textContent = pre.hint || '';
    var keyEl = $('[data-wai="pfield"][data-k="api_key"]', root);
    if (keyEl) keyEl.placeholder = pre.local ? '本地模型可留空' : '粘贴 API Key，仅保存到本机加密文件';
    UI.fetchedModels = (pre.models || []).slice();
    updateModelDatalist(UI.fetchedModels);
    updateProtocolHint(root);
  }
  function readProviderForm() {
    var root = document.getElementById('waiProvForm'); if (!root) throw new Error('表单未打开');
    var gv = function (k) { var el = $('[data-wai="pfield"][data-k="' + k + '"]', root); return el ? el.value : ''; };
    var gc = function (k) { var el = $('[data-wai="pfield"][data-k="' + k + '"]', root); return el ? !!el.checked : false; };
    var ehRaw = trim(gv('extra_headers')), ebRaw = trim(gv('extra_body'));
    var eh = {}, eb = {};
    if (ehRaw) { try { eh = JSON.parse(ehRaw); } catch (e) { throw new Error('自定义请求头不是合法 JSON'); } if (!eh || typeof eh !== 'object' || Array.isArray(eh)) throw new Error('自定义请求头必须是 JSON 对象'); }
    if (ebRaw) { try { eb = JSON.parse(ebRaw); } catch (e) { throw new Error('额外请求体不是合法 JSON'); } if (!eb || typeof eb !== 'object' || Array.isArray(eb)) throw new Error('额外请求体必须是 JSON 对象'); }
    var f = UI.editProvider || {};
    return {
      id: f.id || '', preset: gv('preset') || 'custom', protocol: gv('protocol') || 'chat', auth_type: gv('auth_type') || 'auto',
      name: trim(gv('name')), base_url: trim(gv('base_url')),
      model: trim(gv('model')), api_key: gv('api_key') || '', clear_key: gc('clear_key'),
      json_mode: gc('json_mode'), reasoning: gc('reasoning'), reasoning_effort: gv('reasoning_effort') || 'auto', timeout: parseInt(gv('timeout'), 10) || 120,
      extra_headers: eh, extra_body: eb, models: UI.fetchedModels || f.models || []
    };
  }
  function applyBootstrapFromResult(r) {
    if (r && r.bootstrap) BOOT = r.bootstrap;
  }

  function normLf(s) { return String(s == null ? '' : s).replace(/\r\n/g, '\n').trim(); }
  function promptLayerHintText(enabled, text, def, pl) {
    def = def || (pl && pl.default_seed) || '';
    if (!enabled) return '已关闭 · 当前不向任何任务请求注入提示层（重新勾选并保存即可启用）';
    if (!def && !normLf(text)) return '未找到内置种子 assets/prompt_layer/jiajia.crown.md，请检查安装包是否完整';
    var t = normLf(text) || normLf(def);
    var isDef = !t || t === normLf(def);
    var base = '已启用 · ' + (isDef ? '使用内置种子' : '使用自定义种子') + ' ' + t.length + ' 字';
    var inj = (isDef && pl && pl.injected_chars) ? ('（含任务边界共约 ' + pl.injected_chars + ' 字）') : '（另加任务边界说明）';
    return base + inj + ' · 下次 AI 任务生效';
  }
  function promptLayerStatusLabel() {
    var st = (BOOT && BOOT.settings) || {};
    var pl = (BOOT && BOOT.prompt_layer) || {};
    if (st.prompt_layer_enabled === false) return '提示层插件：已关闭';
    if (!pl.effective_chars) return '提示层插件：未找到种子（不注入）';
    return '提示层插件：已启用（' + (pl.custom ? '自定义种子' : '内置种子') + (pl.injected_chars ? ' · 含边界约 ' + pl.injected_chars + ' 字' : '') + '）';
  }
  function updatePromptLayerHint(box) {
    if (!box) return;
    var hint = document.getElementById('waiPlHint'); if (!hint) return;
    var chk = $('[data-wai-set="prompt_layer_enabled"]', box);
    var ta = $('[data-wai-set="prompt_layer_text"]', box);
    var pl = (BOOT && BOOT.prompt_layer) || {};
    hint.textContent = promptLayerHintText(chk ? !!chk.checked : true, ta ? ta.value : '', pl.default_seed || '', pl);
  }

  function refusalRetryHintText(enabled, maxSplits) {
    if (!enabled) return '已关闭 · 模型拒答时直接报错并保留已完成批次；下方「最多拆分次数」已冻结、不生效';
    var ms = parseInt(maxSplits, 10); if (isNaN(ms)) ms = 2; ms = Math.max(0, Math.min(2, ms));
    if (!ms) return '已开启 · 模型拒答时先合规重申任务边界 1 次，不做拆分；仍拒答则该行标红并暂停待重试（已完成批次保留）· 下次任务生效';
    return '已开启 · 模型拒答时先合规重申任务边界 1 次，仍拒答则按行逐半拆分（最多 ' + ms + ' 次）；成功的部分保留，仅未恢复的行标红并暂停待重试（已完成批次保留）· 下次任务生效';
  }
  function updateRefusalRetryUI(box) {
    if (!box) return;
    var chk = $('[data-wai-set="refusal_retry_enabled"]', box);
    var inp = $('[data-wai-set="refusal_max_splits"]', box);
    var hint = document.getElementById('waiRefusalHint');
    var on = chk ? !!chk.checked : true;
    if (inp) {
      inp.disabled = !on;
      inp.title = on ? '' : '“模型拒答时自动恢复”已关闭，此项冻结不生效';
    }
    if (hint) hint.textContent = refusalRetryHintText(on, inp ? inp.value : 2);
  }

  function settingsCollect(box) {
    var gv = function (k) { var el = $('[data-wai-set="' + k + '"]', box); return el ? (el.type === 'checkbox' ? !!el.checked : el.value) : null; };
    var types = $all('[data-wai-set-type]', box).filter(function (x) { return x.checked; }).map(function (x) { return x.value; });
    var mrRaw = parseInt(gv('max_retries'), 10);
    var maxRetries = isNaN(mrRaw) ? 2 : Math.max(0, Math.min(5, mrRaw));
    var rsRaw = parseInt(gv('refusal_max_splits'), 10);
    var refusalMaxSplits = isNaN(rsRaw) ? 2 : Math.max(0, Math.min(2, rsRaw));
    var ccRaw = parseInt(gv('chunk_concurrency'), 10);
    var chunkConcurrency = isNaN(ccRaw) ? 2 : Math.max(1, Math.min(3, ccRaw));
    var rsCharRaw = parseInt(gv('rule_sample_chars'), 10);
    var ruleSampleChars = isNaN(rsCharRaw) ? 6000 : Math.max(1000, Math.min(12000, rsCharRaw));
    var plDef = normLf(((BOOT && BOOT.prompt_layer) || {}).default_seed || '');
    var plRaw = gv('prompt_layer_text') == null ? '' : String(gv('prompt_layer_text'));
    var plText = normLf(plRaw);
    // 与内置种子一致的文本不重复写入配置（留空=跟随后续版本更新内置种子）
    if (plDef && plText === plDef) plText = '';
    return {
      redact: gv('redact') !== false,
      redact_types: types,
      redact_custom: gv('redact_custom') == null ? '' : String(gv('redact_custom')),
      protect_terms: gv('protect_terms') == null ? '' : String(gv('protect_terms')),
      chunk_chars: parseInt(gv('chunk_chars'), 10) || 3000,
      max_retries: maxRetries,
      chunk_concurrency: chunkConcurrency,
      rule_sample_chars: ruleSampleChars,
      refusal_retry_enabled: gv('refusal_retry_enabled') !== false,
      refusal_max_splits: refusalMaxSplits,
      local_only: !!gv('local_only'),
      prompt_layer_enabled: gv('prompt_layer_enabled') !== false,
      prompt_layer_text: plText,
      default_provider: (BOOT && BOOT.settings && BOOT.settings.default_provider) || ''
    };
  }
  var settingsTimer = null;
  function saveAiSettings(box, silent) {
    if (!BOOT || !box) return;
    var payload = settingsCollect(box);
    var run = async function () {
      try {
        var a = api(); if (!a) return;
        var r = await a.ai_settings_save(payload);
        if (!r || r.ok === false) { toast(backendError(r, '保存 AI 设置失败'), 'warn'); return; }
        BOOT = r.bootstrap || BOOT;
        updatePromptLayerHint(box);
        updateRefusalRetryUI(box);
        var msg = document.getElementById('waiSetMsg'); if (msg) { msg.textContent = '已保存 · 脱敏/禁改词/分块/并发/重试/拒答恢复/规则取样/提示层下次任务生效'; msg.className = 'wai-footmsg wai-ok'; }
        if (!silent) toast('AI 设置已保存');
      } catch (e) { toast((e && e.message) || '保存 AI 设置失败', 'warn'); }
    };
    if (settingsTimer) clearTimeout(settingsTimer);
    if (silent) run(); else settingsTimer = setTimeout(run, 20);
  }
  function scheduleAutoSave(box) {
    if (settingsTimer) clearTimeout(settingsTimer);
    settingsTimer = setTimeout(function () { saveAiSettings(box, true); }, 450);
  }

  function exportTemplates() {
    var custom = (BOOT.templates || []).filter(function (t) { return !t.builtin; }).map(function (t) { return { name: t.name, prompt: t.prompt }; });
    if (!custom.length) { toast('还没有自定义话术可导出', 'warn'); return; }
    var data = { app: '文字切切', kind: 'ai-templates', version: 1, exportedAt: new Date().toISOString(), templates: custom };
    try { if (host().download) host().download('文字切切_AI话术模板.json', JSON.stringify(data, null, 2), 'application/json'); }
    catch (e) { toast('导出失败：' + ((e && e.message) || e), 'warn'); }
  }
  function importTemplates() {
    var inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.json,application/json'; inp.style.display = 'none';
    document.body.appendChild(inp);
    inp.addEventListener('change', function () {
      var f = inp.files && inp.files[0]; inp.remove(); if (!f) return;
      var rd = new FileReader();
      rd.onload = async function () {
        var raw; try { raw = JSON.parse(String(rd.result || '')); } catch (e) { toast('话术文件不是合法 JSON', 'warn'); return; }
        var arr = raw && Array.isArray(raw.templates) ? raw.templates : (Array.isArray(raw) ? raw : null);
        if (!arr) { toast('话术文件里没有 templates 列表', 'warn'); return; }
        var a = api(); if (!a) return;
        var okN = 0, skip = 0, lastBoot = null;
        for (var i = 0; i < arr.length; i++) {
          var t = arr[i] || {}; var name = trim(t.name), prompt = trim(t.prompt);
          if (!name || !prompt) { skip++; continue; }
          try {
            var r = await a.ai_template_save({ name: name.slice(0, 40), prompt: prompt.slice(0, 4000) });
            if (r && r.ok !== false) { okN++; lastBoot = r.bootstrap || lastBoot; } else skip++;
          } catch (e) { skip++; }
        }
        if (lastBoot) BOOT = lastBoot; else { try { await ensureBoot(true); } catch (e) { /* 忽略 */ } }
        toast('已导入 ' + okN + ' 条自定义话术' + (skip ? '，跳过 ' + skip + ' 条（空名/空内容/失败）' : ''));
        if (host().refreshSettings && host().isSettingsTab && host().isSettingsTab('ai')) host().refreshSettings();
      };
      rd.onerror = function () { toast('读取话术文件失败', 'warn'); };
      rd.readAsText(f, 'utf-8');
    });
    inp.click();
  }

  function bindSettings(box) {
    if (!box || box.__waiSettingsBound) return;
    box.__waiSettingsBound = true;
    box.addEventListener('click', async function (ev) {
      var btn = ev.target.closest ? ev.target.closest('[data-wai]') : null;
      if (!btn || !box.contains(btn)) return;
      var act = btn.getAttribute('data-wai');
      if (!act) return;
      if (act === 'retry-boot') { BOOT_ERR = ''; BOOT = null; kickBootForSettings(); if (host().refreshSettings) host().refreshSettings(); return; }
      if (act === 'new-provider') { UI.editProvider = newProviderForm(UI.lastPreset || 'deepseek'); UI.fetchedModels = (UI.editProvider.models || []).slice(); if (host().refreshSettings) host().refreshSettings(); return; }
      if (act === 'edit-provider') { var p = findProvider(btn.getAttribute('data-id')); if (p) { UI.editProvider = providerEditForm(p); UI.fetchedModels = (p.models || []).slice(); if (host().refreshSettings) host().refreshSettings(); } return; }
      if (act === 'cancel-provider') { UI.editProvider = null; UI.fetchedModels = null; if (host().refreshSettings) host().refreshSettings(); return; }
      if (act === 'pick-model') { var mi = $('[data-wai="pfield"][data-k="model"]', document.getElementById('waiProvForm')); if (mi) { mi.value = btn.getAttribute('data-m') || ''; mi.focus(); } return; }
      if (act === 'save-provider') {
        var msgEl = document.getElementById('waiProvFormMsg');
        var payload;
        try { payload = readProviderForm(); } catch (e) { if (msgEl) { msgEl.textContent = e.message; msgEl.className = 'wai-footmsg wai-err'; } return; }
        if (msgEl) { msgEl.textContent = '正在保存…'; msgEl.className = 'wai-footmsg'; }
        try {
          var r = await api().ai_provider_save(payload);
          if (!r || r.ok === false) { if (msgEl) { msgEl.textContent = backendError(r, '保存失败'); msgEl.className = 'wai-footmsg wai-err'; } return; }
          applyBootstrapFromResult(r); UI.editProvider = null; UI.fetchedModels = null; UI.lastPreset = r.provider && r.provider.preset;
          toast('渠道已保存：' + ((r.provider && r.provider.name) || payload.name));
          if (host().refreshSettings) host().refreshSettings();
        } catch (e) { if (msgEl) { msgEl.textContent = (e && e.message) || '保存失败'; msgEl.className = 'wai-footmsg wai-err'; } }
        return;
      }
      if (act === 'test-provider-form' || act === 'fetch-models') {
        var msgEl2 = document.getElementById('waiProvFormMsg');
        var pl; try { pl = readProviderForm(); } catch (e) { if (msgEl2) { msgEl2.textContent = e.message; msgEl2.className = 'wai-footmsg wai-err'; } return; }
        if (msgEl2) { msgEl2.textContent = act === 'test-provider-form' ? '正在测试连接…' : '正在拉取模型列表…'; msgEl2.className = 'wai-footmsg'; }
        try {
          var rr = act === 'test-provider-form' ? await api().ai_provider_test(pl) : await api().ai_provider_models(pl);
          if (!rr || rr.ok === false) { if (msgEl2) { msgEl2.textContent = backendError(rr, '失败'); msgEl2.className = 'wai-footmsg wai-err'; } return; }
          if (act === 'test-provider-form') {
            if (msgEl2) { msgEl2.textContent = '连接成功 · ' + (rr.latency_ms || 0) + ' ms · 回复：' + (rr.reply || '（空）'); msgEl2.className = 'wai-footmsg wai-ok'; }
            toast('连接成功（' + (rr.latency_ms || 0) + ' ms）');
          } else {
            UI.fetchedModels = rr.models || [];
            updateModelDatalist(UI.fetchedModels);
            var miSet = $('[data-wai="pfield"][data-k="model"]', document.getElementById('waiProvForm'));
            if (miSet && !trim(miSet.value) && UI.fetchedModels.length) miSet.value = UI.fetchedModels[0];
            var authSel = $('[data-wai="pfield"][data-k="auth_type"]', document.getElementById('waiProvForm'));
            var authSwitched = '';
            if (rr.auth && rr.auth !== 'auto' && rr.auth !== 'bearer' && authSel && authSel.value === 'auto') {
              authSel.value = rr.auth;
              authSwitched = rr.auth;
              updateProtocolHint(document.getElementById('waiProvForm'));
            }
            if (msgEl2) {
              msgEl2.textContent = '已拉取 ' + (rr.count || UI.fetchedModels.length) + ' 个模型' +
                (authSwitched ? '；该接口用 ' + authSwitched + ' 鉴权，已自动切换' : '') +
                (UI.fetchedModels.length ? '，可点常用模型或直接输入' : '');
              msgEl2.className = 'wai-footmsg wai-ok';
            }
          }
        } catch (e) { if (msgEl2) { msgEl2.textContent = (e && e.message) || '请求失败'; msgEl2.className = 'wai-footmsg wai-err'; } }
        return;
      }
      if (act === 'test-saved') {
        var pid = btn.getAttribute('data-id');
        var stEl = box.querySelector('[data-wai-status="' + pid + '"]');
        if (stEl) { stEl.textContent = '测试中…'; stEl.className = 'wai-footmsg'; }
        try {
          var rt = await api().ai_provider_test({ provider_id: pid });
          if (stEl) { stEl.textContent = (rt && rt.ok) ? ('成功 ' + (rt.latency_ms || 0) + 'ms') : backendError(rt, '失败'); stEl.className = 'wai-footmsg ' + (rt && rt.ok ? 'wai-ok' : 'wai-err'); }
        } catch (e) { if (stEl) { stEl.textContent = '失败'; stEl.className = 'wai-footmsg wai-err'; } }
        return;
      }
      if (act === 'default-provider') {
        try {
          var rd = await api().ai_provider_set_default(btn.getAttribute('data-id'));
          if (rd && rd.ok !== false) { applyBootstrapFromResult(rd); toast('已设为默认渠道'); if (host().refreshSettings) host().refreshSettings(); }
          else toast(backendError(rd, '设置默认渠道失败'), 'warn');
        } catch (e) { toast('设置默认渠道失败', 'warn'); }
        return;
      }
      if (act === 'delete-provider') {
        var pdel = findProvider(btn.getAttribute('data-id')); if (!pdel) return;
        var okd = true;
        if (host().confirm) okd = await host().confirm({ title: '删除 AI 渠道？', msg: '「' + (pdel.name || '') + '」及其本机保存的 Key 会一并删除；话术模板、规则不受影响。', ok: '删除渠道', cancel: '保留', danger: true });
        if (!okd) return;
        try {
          var rdel = await api().ai_provider_delete(pdel.id);
          if (rdel && rdel.ok !== false) { applyBootstrapFromResult(rdel); toast('渠道已删除'); if (host().refreshSettings) host().refreshSettings(); }
          else toast(backendError(rdel, '删除失败'), 'warn');
        } catch (e) { toast('删除失败', 'warn'); }
        return;
      }
      if (act === 'new-template') { UI.editTemplate = { id: '', name: '', prompt: '' }; if (host().refreshSettings) host().refreshSettings(); return; }
      if (act === 'copy-template' || act === 'edit-template') {
        var tid = btn.getAttribute('data-id');
        var tpl = (BOOT.templates || []).filter(function (x) { return x.id === tid; })[0]; if (!tpl) return;
        UI.editTemplate = { id: act === 'edit-template' ? tpl.id : '', name: (act === 'copy-template' ? '副本 · ' : '') + (tpl.name || ''), prompt: tpl.prompt || '' };
        if (host().refreshSettings) host().refreshSettings(); return;
      }
      if (act === 'cancel-template') { UI.editTemplate = null; if (host().refreshSettings) host().refreshSettings(); return; }
      if (act === 'save-template') {
        var nEl = document.getElementById('waiTplName'), pEl = document.getElementById('waiTplPrompt'), mEl = document.getElementById('waiTplMsg');
        var tplPayload = { id: UI.editTemplate && UI.editTemplate.id || '', name: trim(nEl && nEl.value), prompt: trim(pEl && pEl.value) };
        try {
          var rts = await api().ai_template_save(tplPayload);
          if (!rts || rts.ok === false) { if (mEl) { mEl.textContent = backendError(rts, '保存失败'); mEl.className = 'wai-footmsg wai-err'; } return; }
          applyBootstrapFromResult(rts); UI.editTemplate = null; toast('话术已保存：' + tplPayload.name);
          if (host().refreshSettings) host().refreshSettings();
        } catch (e) { if (mEl) { mEl.textContent = (e && e.message) || '保存失败'; mEl.className = 'wai-footmsg wai-err'; } }
        return;
      }
      if (act === 'del-template') {
        var tid2 = btn.getAttribute('data-id'); var tp = (BOOT.templates || []).filter(function (x) { return x.id === tid2; })[0]; if (!tp) return;
        var ok2 = true; if (host().confirm) ok2 = await host().confirm({ title: '删除自定义话术？', msg: '「' + (tp.name || '') + '」删除后不可恢复（内置话术不受影响）。', ok: '删除', cancel: '保留', danger: true });
        if (!ok2) return;
        try {
          var rtd = await api().ai_template_delete(tid2);
          if (rtd && rtd.ok !== false) { applyBootstrapFromResult(rtd); toast('话术已删除'); if (host().refreshSettings) host().refreshSettings(); }
          else toast(backendError(rtd, '删除失败'), 'warn');
        } catch (e) { toast('删除失败', 'warn'); }
        return;
      }
      if (act === 'export-templates') { exportTemplates(); return; }
      if (act === 'import-templates') { importTemplates(); return; }
      if (act === 'reset-prompt-layer') {
        var taPl = $('[data-wai-set="prompt_layer_text"]', box);
        var plDef = ((BOOT && BOOT.prompt_layer) || {}).default_seed || '';
        if (!plDef) { toast('未找到内置提示层种子', 'warn'); return; }
        if (taPl) taPl.value = plDef;
        updatePromptLayerHint(box);
        saveAiSettings(box, true);
        toast('已恢复内置提示层种子');
        return;
      }
      if (act === 'clear-ai-workspace') {
        var okw = true; if (host().confirm) okw = await host().confirm({ title: '清理本地 AI 工作区？', msg: '会丢弃本机保存的任务检查点、待审阅缓存和批量队列，并取消未完成的 AI 任务；渠道、话术、规则和已应用到标签页的稿件不受影响。', ok: '清理', cancel: '取消', danger: true });
        if (!okw) return;
        try {
          var rw = await clearLocalAiWorkspace();
          if (rw && rw.ok === false) { toast(backendError(rw, '清理失败'), 'warn'); return; }
          toast('本地 AI 缓存与检查点已清理');
          if (host().refreshSettings) host().refreshSettings();
        } catch (e) { toast((e && e.message) || '清理失败', 'warn'); }
        return;
      }
      if (act === 'save-ai-settings') { saveAiSettings(box, false); return; }
      if (act === 'refresh-history') { try { await ensureBoot(true); if (host().refreshSettings) host().refreshSettings(); } catch (e) { toast('刷新失败', 'warn'); } return; }
      if (act === 'clear-history') {
        var okh = true; if (host().confirm) okh = await host().confirm({ title: '清空调用记录？', msg: '只清空渠道/模型/耗时等元数据记录，不影响渠道、话术和文稿。', ok: '清空', cancel: '取消', danger: true });
        if (!okh) return;
        try { var rh = await api().ai_history_clear(); if (rh && rh.ok !== false) { await ensureBoot(true); toast('调用记录已清空'); if (host().refreshSettings) host().refreshSettings(); } } catch (e) { toast('清空失败', 'warn'); }
        return;
      }
    });
    box.addEventListener('change', function (ev) {
      var t = ev.target;
      if (!t || !t.getAttribute) return;
      if (t.getAttribute('data-wai') === 'pfield' && t.getAttribute('data-k') === 'preset') {
        UI.lastPreset = t.value;
        applyPresetSelection(document.getElementById('waiProvForm'), t.value);
        return;
      }
      if (t.getAttribute('data-wai') === 'pfield' && (t.getAttribute('data-k') === 'protocol' || t.getAttribute('data-k') === 'base_url' || t.getAttribute('data-k') === 'auth_type' || t.getAttribute('data-k') === 'reasoning_effort')) {
        updateProtocolHint(document.getElementById('waiProvForm'));
        return;
      }
      if (t.hasAttribute('data-wai-set') || t.hasAttribute('data-wai-set-type')) {
        scheduleAutoSave(box);
        if (t.getAttribute('data-wai-set') === 'prompt_layer_enabled' || t.getAttribute('data-wai-set') === 'prompt_layer_text') updatePromptLayerHint(box);
        if (t.getAttribute('data-wai-set') === 'refusal_retry_enabled' || t.getAttribute('data-wai-set') === 'refusal_max_splits') updateRefusalRetryUI(box);
      }
    });
    box.addEventListener('input', function (ev) {
      var t = ev.target;
      if (!t || !t.getAttribute) return;
      if (t.getAttribute('data-wai') === 'pfield' && t.getAttribute('data-k') === 'base_url') {
        updateProtocolHint(document.getElementById('waiProvForm'));
      }
      if (t.getAttribute('data-wai-set') === 'prompt_layer_text') updatePromptLayerHint(box);
      if (t.getAttribute('data-wai-set') === 'refusal_max_splits') updateRefusalRetryUI(box);
    });
  }

  /* ================================================================ 校对弹窗 */
  function setupProofMask() {
    ensureCss();
    ensureBeforeUnloadGuard();
    var m = document.getElementById('waiProofMask');
    if (m) return m;
    m = document.createElement('div'); m.className = 'wwmask wai-mask'; m.id = 'waiProofMask';
    document.body.appendChild(m);
    m.addEventListener('click', onProofClick);
    m.addEventListener('change', onProofChange);
    m.addEventListener('input', onProofInput);
    m.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        if (REVIEW && REVIEW.edit && ev.target && ev.target.id === 'waiEditText') { ev.preventDefault(); var escLn = REVIEW.edit.line; REVIEW.edit = null; renderProofReviewKeepScroll(escLn, true); return; }
        ev.preventDefault(); closeProofWithConfirm(); return;
      }
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey) && REVIEW && REVIEW.phase === 'review') {
        ev.preventDefault();
        if (REVIEW.edit && ev.target && ev.target.id === 'waiEditText') saveManualEdit();
        else applyProofReview();
      }
    });
    return m;
  }

  function proofBaseName(name) {
    var s = String(name || '未命名稿件').replace(/\.[^.\\/]+$/, '');
    return s || '未命名稿件';
  }
  function proofStatsText(text) {
    var lines = String(text || '').split(/\r?\n/);
    var non = lines.filter(function (x) { return trim(x).length > 0; }).length;
    var chars = String(text || '').replace(/\s/g, '').length;
    return { lines: lines.length, nonEmpty: non, chars: chars };
  }

  /* ================================================================ v6.12 缓存容器 / 二次确认 / 窗口状态 / 后台胶囊 */
  function fnvHash(s) {
    var h = 2166136261; s = String(s || '');
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0; }
    return ('00000000' + h.toString(16)).slice(-8);
  }
  function docIdentity(name, text) { var tx = String(text || ''); return String(name || '') + '|' + tx.length + '|' + fnvHash(tx); }
  function proofCacheKey(name, text, S) {
    S = S || {};
    return docIdentity(name, text) + '|' + (S.provider_id || '') + '|' + (S.model || '') + '|' + (S.template_id || '') +
      '|' + fnvHash(S.instruction || '') + '|' + (S.chunk_chars || 3000) + '|' + (S.redact === false ? 'n' : 'r') + '|' + fnvHash(S.protect_terms || '');
  }
  function proofCacheFindDoc(name, text) {
    var dk = docIdentity(name, text), best = null;
    PROOF_CACHE_ORDER.forEach(function (k) { var e = PROOF_CACHE[k]; if (e && !e.applied && e.docKey === dk) { if (!best || (e.savedAt || 0) > (best.savedAt || 0)) best = e; } });
    return best;
  }
  function proofCacheFindKey(key) { var e = key ? PROOF_CACHE[key] : null; return e && !e.applied ? e : null; }
  /* v6.16：缓存条目不再保存正文/行数组（正文只在 REVIEW 或队列项里存一份），本地工作区只做去重后的持久化 */
  function proofCachePut(entry) {
    if (!entry || !entry.key) return null;
    PROOF_CACHE[entry.key] = entry;
    var ix = PROOF_CACHE_ORDER.indexOf(entry.key); if (ix >= 0) PROOF_CACHE_ORDER.splice(ix, 1);
    PROOF_CACHE_ORDER.push(entry.key);
    while (PROOF_CACHE_ORDER.length > PROOF_CACHE_LIMIT) {
      var old = PROOF_CACHE_ORDER.shift();
      if (old && old !== entry.key) delete PROOF_CACHE[old];
    }
    scheduleWorkspaceSave(600);
    return entry;
  }
  function proofCacheRemove(key) {
    if (!key) return;
    var e = PROOF_CACHE[key];
    if (e) e.applied = true;
    delete PROOF_CACHE[key];
    var ix = PROOF_CACHE_ORDER.indexOf(key); if (ix >= 0) PROOF_CACHE_ORDER.splice(ix, 1);
    scheduleWorkspaceSave(600);
  }
  function proofCacheCount() {
    var n = 0; PROOF_CACHE_ORDER.forEach(function (k) { if (PROOF_CACHE[k] && !PROOF_CACHE[k].applied) n++; }); return n;
  }
  function proofCacheEntryFromReview() {
    if (!REVIEW || !REVIEW.runs || !REVIEW.runs.some(function (r) { return r.status === 'done' && r.result; })) return null;
    var S = REVIEW.setup_snapshot || REVIEW.setup || {};
    var key = proofCacheKey(REVIEW.fileName, REVIEW.rawText, S);
    var old = PROOF_CACHE[key];
    var now = Date.now();
    var entry = {
      key: key, docKey: docIdentity(REVIEW.fileName, REVIEW.rawText), name: REVIEW.fileName, fileName: REVIEW.fileName,
      mode: REVIEW.mode || 'current', batchItemId: REVIEW.batchItemId || '',
      savedAt: old ? old.savedAt : now, updatedAt: now, applied: false,
      settings: JSON.parse(JSON.stringify(S)), runs: REVIEW.runs
    };
    return proofCachePut(entry);
  }
  function proofCacheEntryFromQueueItem(item) {
    if (!item || !item.runs || !item.runs.length) return null;
    var S = item.settings || {};
    var key = proofCacheKey(item.name, item.text, S);
    var old = PROOF_CACHE[key];
    var now = Date.now();
    var entry = {
      key: key, docKey: item.docKey || docIdentity(item.name, item.text), name: item.name, fileName: item.name,
      mode: 'batch', batchItemId: item.id, savedAt: old ? old.savedAt : now, updatedAt: now, applied: false,
      settings: JSON.parse(JSON.stringify(S)), runs: item.runs
    };
    return proofCachePut(entry);
  }
  function loadCachedReview(entry, doc, opts) {
    if (!entry) return;
    opts = opts || {};
    doc = doc || {};
    setupProofMask();
    var text = String(doc.text != null ? doc.text : (entry.text || ''));
    var lines = doc.lines ? doc.lines.slice() : (entry.lines ? entry.lines.slice() : text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n'));
    var heads = doc.heads ? doc.heads.slice() : ((entry.heads || []).slice());
    var settings = JSON.parse(JSON.stringify(entry.settings || {}));
    REVIEW = {
      mode: doc.mode || entry.mode || 'current', fileName: doc.fileName || entry.fileName || entry.name || '未命名稿件.txt', rawText: text, lines: lines, heads: heads,
      phase: 'review', error: '', cancelling: false, setup: settings, setup_snapshot: JSON.parse(JSON.stringify(settings)),
      runs: entry.runs || [], active: 0, showResultAll: false, refine: null, edit: null, pollTimer: null, refineTimer: null,
      uiMax: !!opts.maximized, uiMin: !!opts.minimized, cacheKey: entry.key, batchItemId: entry.batchItemId || '', returnToBatch: !!entry.batchItemId, fromCache: true
    };
    REVIEW.runs.forEach(function (r) { initReviewRun(r); });
    var m = document.getElementById('waiProofMask');
    m.classList.remove('wai-minimized'); m.classList.add('on');
    renderProofAll();
    if (opts.minimized) { REVIEW.uiMin = true; applyProofWindowState(); }
    if (!opts.silent) toast(entry.batchItemId ? '已打开缓存的校对结果，无需重新调用 AI' : '已从缓存恢复上次未确认的校对结果，无需重新调用 AI');
    scheduleWorkspaceSave(600);
  }

  /* ================================================================ v6.16 本地 AI 工作区（检查点/缓存/队列持久化） */
  function activeReviewSnapshot() {
    if (!REVIEW || REVIEW.batchItemId) return null;
    if (REVIEW.phase === 'review') {
      if (!REVIEW.cacheKey || !PROOF_CACHE[REVIEW.cacheKey]) return null;
      return { phase: 'review', mode: REVIEW.mode, fileName: REVIEW.fileName, rawText: REVIEW.rawText, heads: (REVIEW.heads || []).slice(), cacheKey: REVIEW.cacheKey, uiMax: !!REVIEW.uiMax };
    }
    if (REVIEW.phase !== 'running' || !REVIEW.runs || !REVIEW.runs.length) return null;
    return {
      phase: 'running', mode: REVIEW.mode, fileName: REVIEW.fileName, rawText: REVIEW.rawText, heads: (REVIEW.heads || []).slice(),
      setup: JSON.parse(JSON.stringify(REVIEW.setup || {})), setup_snapshot: JSON.parse(JSON.stringify(REVIEW.setup_snapshot || REVIEW.setup || {})),
      active: REVIEW.active || 0, uiMax: !!REVIEW.uiMax, error: '',
      runs: REVIEW.runs.map(function (r) {
        return {
          label: r.label || '', job_id: r.job_id || '', provider_id: r.provider_id || '', model: r.model || '', provider_name: r.provider_name || '',
          status: r.status || 'queued', progress: r.progress || {}, error: r.error || '', failedChunks: r.failedChunks || [],
          canRetry: r.canRetry !== false, canPartial: !!r.canPartial, finishRequested: !!r.finishRequested, trialResult: r.trialResult || null, canContinue: !!r.canContinue
        };
      })
    };
  }
  function workspaceSnapshot() {
    if (!BOOT) return null;
    var order = PROOF_CACHE_ORDER.filter(function (k) { return !!PROOF_CACHE[k]; });
    var entries = {};
    order.forEach(function (k) { entries[k] = PROOF_CACHE[k]; });
    var qs = null;
    if (QUEUE) {
      qs = {
        seq: QUEUE_SEQ, paused: !!QUEUE.paused, pauseSource: QUEUE.pauseSource || '', pauseReason: QUEUE.pauseReason || '',
        activeId: QUEUE.activeId || '', blockedId: QUEUE.blockedId || '', settings: QUEUE.settings || {},
        items: QUEUE.items.map(function (it) {
          var c = {};
          Object.keys(it).forEach(function (k) { if (k.charAt(0) !== '_') c[k] = it[k]; });
          if (c.status === 'starting') c.status = 'running';
          return c;
        })
      };
    }
    return { version: 1, savedAt: Date.now(), cache: { order: order, entries: entries }, queue: qs, review: activeReviewSnapshot() };
  }
  function scheduleWorkspaceSave(delay) {
    if (WORKSPACE_RESTORING) return;
    if (WORKSPACE_TIMER) return;
    WORKSPACE_TIMER = setTimeout(function () { WORKSPACE_TIMER = null; saveWorkspaceNow(); }, delay || 800);
  }
  async function saveWorkspaceNow() {
    if (WORKSPACE_RESTORING) return null;
    var a = api(); if (!a || typeof a.ai_workspace_save !== 'function') return null;
    var snap = workspaceSnapshot(); if (!snap) return null;
    try {
      var payload = JSON.parse(JSON.stringify(snap));
      var r = await a.ai_workspace_save(payload);
      if (r && r.ok !== false && BOOT) {
        BOOT.workspace = Object.assign({}, BOOT.workspace || {}, { path: r.path || (BOOT.workspace && BOOT.workspace.path) || '', exists: true, bytes: r.bytes || 0, savedAt: r.savedAt || 0 });
      }
      return r;
    } catch (e) { return null; }
  }
  async function flushWorkspace() {
    if (WORKSPACE_TIMER) { clearTimeout(WORKSPACE_TIMER); WORKSPACE_TIMER = null; }
    return await saveWorkspaceNow();
  }
  async function clearLocalAiWorkspace() {
    try { if (REVIEW) { if (REVIEW.pollTimer) clearTimeout(REVIEW.pollTimer); if (REVIEW.refineTimer) clearTimeout(REVIEW.refineTimer); closeProofModal(); } } catch (e) { /* 忽略 */ }
    try { if (QUEUE) { queueClearTimer(); QUEUE = null; QUEUE_SEQ = 0; } } catch (e2) { /* 忽略 */ }
    var bm = document.getElementById('waiBatchMask'); if (bm) { bm.classList.remove('on'); bm.classList.remove('wai-minimized'); }
    PROOF_CACHE = {}; PROOF_CACHE_ORDER = [];
    if (WORKSPACE_TIMER) { clearTimeout(WORKSPACE_TIMER); WORKSPACE_TIMER = null; }
    updateCapsules();
    var a = api(); var r = { ok: true };
    if (a && typeof a.ai_workspace_clear === 'function') { try { r = await a.ai_workspace_clear(); } catch (e3) { r = { ok: false, error: (e3 && e3.message) || '清理失败' }; } }
    return r;
  }
  async function restoreWorkspace(a) {
    if (WORKSPACE_RESTORED) return;
    WORKSPACE_RESTORED = true;
    if (!a || typeof a.ai_workspace_load !== 'function') return;
    WORKSPACE_RESTORING = true;
    try {
      var r = await a.ai_workspace_load();
      if (!r || r.ok === false || !r.data) return;
      var d = r.data; if (typeof d === 'string') { try { d = JSON.parse(d); } catch (e) { return; } }
      if (!d || typeof d !== 'object') return;
      var restored = { cache: 0, queue: 0, review: false };
      var c = d.cache || {};
      PROOF_CACHE = {}; PROOF_CACHE_ORDER = [];
      (c.order || []).forEach(function (k) {
        var ent = c.entries && c.entries[k];
        if (ent && ent.key && Array.isArray(ent.runs) && ent.runs.length) {
          ent.applied = false; ent.savedAt = ent.savedAt || Date.now();
          PROOF_CACHE[k] = ent; PROOF_CACHE_ORDER.push(k); restored.cache++;
        }
      });
      if (d.queue && Array.isArray(d.queue.items) && d.queue.items.length) {
        ensureQueue();
        var q = d.queue;
        QUEUE.seq = Math.max(parseInt(q.seq, 10) || 0, QUEUE.seq);
        if (q.settings) QUEUE.settings = Object.assign({}, QUEUE.settings, q.settings);
        QUEUE.items = q.items.map(function (raw) {
          var it = JSON.parse(JSON.stringify(raw));
          it.failedChunks = it.failedChunks || []; it.finishRequested = !!it.finishRequested;
          it.canRetry = !!it.canRetry; it.canPartial = !!it.canPartial; it.error = it.error || '';
          if (it.status === 'starting') it.status = 'running';
          if (it.status === 'running' || it.status === 'queued') {
            if (it.jobId) {
              it.status = 'paused'; it.canRetry = true; it.final = false;
              it.error = '上次退出时中断，已完成批次已保留，点「重试未完成批次」继续';
              it.progress = it.progress || { stage: '', done: 0, total: 0, failed: 0, current: '' };
              it.progress.stage = '上次退出时中断（已完成批次已保留）';
            } else {
              it.status = 'waiting'; it.jobId = ''; it.final = false;
              it.progress = { stage: '等待中', done: 0, total: 1, failed: 0, current: '' };
            }
          }
          if (it.status === 'cached') {
            var ce = it.cacheKey && PROOF_CACHE[it.cacheKey];
            if ((!it.runs || !it.runs.length) && ce && ce.runs) it.runs = ce.runs;
            if (it.runs && it.runs.length) { it.runs.forEach(initReviewRun); it.final = true; }
            else { it.status = 'waiting'; it.cacheKey = ''; it.final = false; it.progress = { stage: '等待中', done: 0, total: 1, failed: 0, current: '' }; }
          }
          return it;
        });
        QUEUE.running = false; QUEUE.modalOn = false; QUEUE.uiMin = false; QUEUE.blockedId = '';
        var act = QUEUE.items.filter(function (it) { return it.status === 'paused' || it.status === 'waiting_network'; })[0];
        QUEUE.activeId = act ? act.id : '';
        if (act) { QUEUE.paused = true; QUEUE.pauseSource = 'restore'; QUEUE.pauseReason = '上次退出时中断，已完成批次已保留，可点「继续队列」或该项「重试未完成批次」'; }
        else if (QUEUE.items.some(function (it) { return it.status === 'waiting'; })) { QUEUE.paused = true; QUEUE.pauseSource = 'restore'; QUEUE.pauseReason = '上次退出时还有等待校对的稿件，点「继续队列」开始'; }
        restored.queue = QUEUE.items.length;
      }
      var rv = d.review;
      if (rv && !REVIEW && rv.rawText) {
        var text = String(rv.rawText);
        if (rv.phase === 'review') {
          var ent2 = (rv.cacheKey && PROOF_CACHE[rv.cacheKey]) || proofCacheFindDoc(rv.fileName || '未命名稿件.txt', text);
          if (ent2) {
            loadCachedReview(ent2, { text: text, heads: rv.heads || [], fileName: rv.fileName, mode: rv.mode }, { silent: true, minimized: true, maximized: !!rv.uiMax });
            restored.review = true;
          }
        } else if (rv.phase === 'running' && Array.isArray(rv.runs) && rv.runs.length) {
          setupProofMask();
          var lines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
          var runs = rv.runs.map(function (rr) {
            return {
              label: rr.label || '模型 A', job_id: rr.job_id || '', provider_id: rr.provider_id || '', model: rr.model || '', provider_name: rr.provider_name || '',
              status: rr.status === 'trial' ? 'trial' : 'paused', final: false, progress: rr.progress || { stage: '已暂停', done: 0, total: 0 },
              result: null, trialResult: rr.trialResult || null, canContinue: !!rr.canContinue, error: '上次退出时中断，已完成批次已保留',
              failedChunks: rr.failedChunks || [], canRetry: true, canPartial: !!rr.canPartial, finishRequested: false, decisions: {}, itemsByLine: {}, showAll: false, _restored: true
            };
          });
          REVIEW = {
            mode: rv.mode || 'current', fileName: rv.fileName || '未命名稿件.txt', rawText: text, lines: lines, heads: rv.heads || [],
            phase: 'running', error: '', cancelling: false, setup: rv.setup || {}, setup_snapshot: rv.setup_snapshot || rv.setup || {},
            runs: runs, active: rv.active || 0, showResultAll: false, refine: null, edit: null, pollTimer: null, refineTimer: null,
            uiMax: !!rv.uiMax, uiMin: true, cacheKey: '', batchItemId: '', returnToBatch: false, restored: true
          };
          var m = document.getElementById('waiProofMask'); if (m) m.classList.add('on');
          renderProofAll();
          restored.review = true;
          pollProofJobs();
        }
      }
      updateCapsules();
      if (restored.cache || restored.queue || restored.review) {
        var parts = [];
        if (restored.cache) parts.push('待审阅缓存 ' + restored.cache + ' 份');
        if (restored.queue) parts.push('批量队列 ' + restored.queue + ' 份');
        if (restored.review) parts.push('上次校对任务');
        toast('已恢复本地 AI 工作区：' + parts.join('、') + '（可点右下角胶囊还原）', 'info');
      }
    } catch (e) { /* 工作区损坏或版本不兼容时忽略，不影响正常使用 */ }
    finally { WORKSPACE_RESTORING = false; }
  }
  function hasActiveWork() {
    var active = 0, cached = proofCacheCount();
    if (REVIEW && REVIEW.phase === 'running' && REVIEW.runs) active += REVIEW.runs.filter(function (r) { return !r.final; }).length;
    if (QUEUE) active += QUEUE.items.filter(function (it) { return it.status === 'waiting' || it.status === 'starting' || it.status === 'running' || it.status === 'paused' || it.status === 'waiting_network'; }).length;
    return { active: active, cached: cached };
  }

  async function doubleConfirm(first, second) {
    var h = host();
    if (typeof h.confirm === 'function') {
      var a = await h.confirm(first || {}); if (!a) return false;
      var b = await h.confirm(second || {}); return !!b;
    }
    if (typeof g.confirm === 'function') {
      if (!g.confirm(((first && first.title) || '确认') + '\n' + ((first && first.msg) || ''))) return false;
      return !!g.confirm(((second && second.title) || '再次确认') + '\n' + ((second && second.msg) || ''));
    }
    return true;
  }

  function ensureCapsuleHost() {
    var c = document.getElementById('waiTaskCapsules');
    if (!c) {
      c = document.createElement('div'); c.id = 'waiTaskCapsules';
      document.body.appendChild(c);
      c.addEventListener('click', onCapsuleClick);
    }
    return c;
  }
  function proofStatusSummary() {
    if (!REVIEW || REVIEW.phase !== 'running') return { cls: '', text: '', wait: false };
    if (REVIEW.cancelling) return { cls: 'wait', text: '正在取消任务…', wait: true };
    var runs = REVIEW.runs || [];
    var live = runs.filter(function (r) { return !r.final; });
    if (!live.length) return { cls: 'done', text: '正在整理结果…', wait: false };
    var finishing = live.filter(function (r) { return r.finishRequested; });
    var trial = live.filter(function (r) { return r.status === 'trial'; });
    var waitNet = live.filter(function (r) { return r.status === 'waiting_network'; });
    var paused = live.filter(function (r) { return r.status === 'paused'; });
    var elapsed = 0; live.forEach(function (r) { elapsed = Math.max(elapsed, proofRunElapsedSec(r)); });
    if (finishing.length) return { cls: '', text: '正在整理已完成部分 · 已用时 ' + fmtElapsed(elapsed), wait: true };
    if (trial.length) return { cls: 'wait', text: '试校完成 · 等待确认' + (elapsed ? ' · 已用时 ' + fmtElapsed(elapsed) : ''), wait: true };
    if (waitNet.length) {
      var wmax = 0; waitNet.forEach(function (r) { wmax = Math.max(wmax, proofRunWaitSec(r)); });
      return { cls: 'wait', text: '等待网络恢复 · 已等待 ' + fmtElapsed(wmax), wait: true };
    }
    if (paused.length) {
      var pmax = 0; paused.forEach(function (r) { pmax = Math.max(pmax, proofRunWaitSec(r)); });
      return { cls: 'wait', text: '任务已暂停 · 已等待 ' + fmtElapsed(pmax), wait: true };
    }
    var busy = live.filter(function (r) { return r.status !== 'queued' && !r.finishRequested; });
    var waited = 0; (busy.length ? busy : live).forEach(function (r) { waited = Math.max(waited, proofRunWaitSec(r)); });
    if (!busy.length) return { cls: 'wait', text: '已提交 · 等待后台开始 ' + fmtElapsed(waited), wait: true };
    if (waited >= 30) return { cls: '', text: '模型处理中 · 已用时 ' + fmtElapsed(elapsed) + ' · 当前等待 ' + fmtElapsed(waited), wait: false };
    return { cls: '', text: '运行中 · 已用时 ' + fmtElapsed(elapsed) + ' · 当前等待 ' + fmtElapsed(waited), wait: false };
  }
  function updateProofLiveStatus() {
    if (!REVIEW || REVIEW.phase !== 'running') return;
    var m = document.getElementById('waiProofMask');
    var st = proofStatusSummary();
    var pill = document.getElementById('waiProofRunStatus');
    if (pill) {
      pill.className = 'wai-runstatus' + (st.cls ? ' ' + st.cls : '');
      var ptxt = pill.querySelector('.txt'); if (ptxt) ptxt.textContent = st.text;
    }
    if (!m) return;
    (REVIEW.runs || []).forEach(function (r, i) {
      var box = m.querySelector('[data-runprog="' + i + '"]'); if (!box) return;
      var busy = !r.final && r.status !== 'trial' && r.status !== 'paused' && r.status !== 'waiting_network' && !r.finishRequested;
      box.classList.toggle('busy', !!busy);
      if (busy) {
        var bar = box.querySelector('.wai-progbar i');
        var p = r.progress || {};
        var pctNow = p.total > 0 ? Math.round((p.done || 0) * 100 / p.total) : 0;
        if (bar && pctNow < 4) bar.style.width = '4%';
      }
      var live = box.querySelector('[data-proglive]');
      if (!live) return;
      if (r.final) { live.style.display = 'none'; return; }
      live.style.display = '';
      var w = proofRunWaitSec(r), e = proofRunElapsedSec(r), cls = 'wai-proglive', msg = '';
      if (r.finishRequested) { cls += ' wait'; msg = '正在整理已完成部分，请稍候…'; }
      else if (r.status === 'trial') { cls += ' wait'; msg = '试校完成，等待你确认后继续剩余批次'; }
      else if (r.status === 'waiting_network') { cls += ' wait'; msg = '等待网络恢复 · 已等待 ' + fmtElapsed(w); }
      else if (r.status === 'paused') { cls += ' wait'; msg = '任务已暂停 · 已等待 ' + fmtElapsed(w) + '（可重试或查看已完成部分）'; }
      else if (r.status === 'queued' || r.alive === false) { cls += ' wait'; msg = '已提交，等待后台开始 · 已等待 ' + fmtElapsed(w); }
      else if (w >= 30) { cls += ' wait'; msg = '模型仍在处理中 · 本批已等待 ' + fmtElapsed(w) + ' · 已用时 ' + fmtElapsed(e) + '（长批次或推理模型响应较慢，可继续等待或取消）'; }
      else { msg = '请求进行中 · 本批已等待 ' + fmtElapsed(w) + ' · 已用时 ' + fmtElapsed(e); }
      live.className = cls;
      var txt = live.querySelector('.txt'); if (txt) txt.textContent = msg;
    });
  }
  function ensureLiveStatusTicker() {
    if (LIVE_STATUS_TIMER) return;
    LIVE_STATUS_TIMER = setInterval(function () {
      var proofOn = !!(REVIEW && REVIEW.phase === 'running');
      var bm = document.getElementById('waiBatchMask');
      var batchOn = !!(QUEUE && bm && bm.classList.contains('on') && !QUEUE.uiMin && (QUEUE.running || QUEUE.activeId || QUEUE.paused));
      if (proofOn) updateProofLiveStatus();
      if (batchOn) updateQueueRunStatusDom();
      if (!proofOn && !batchOn) { clearInterval(LIVE_STATUS_TIMER); LIVE_STATUS_TIMER = null; }
    }, 500);
  }
  function updateQueueRunStatusDom() {
    if (!QUEUE) return;
    var m = document.getElementById('waiBatchMask'); if (!m) return;
    var el = m.querySelector('#waiBatchRunStatus'); if (!el) return;
    var st = queueStatusSummary();
    if (!st) { el.style.display = 'none'; return; }
    el.style.display = '';
    el.className = 'wai-runstatus' + (st.cls ? ' ' + st.cls : '');
    var txt = el.querySelector('.txt');
    if (!txt) el.innerHTML = '<span class="wai-spin"></span><span class="txt"></span>';
    txt = el.querySelector('.txt'); if (txt) txt.textContent = st.text;
  }
  function queueStatusSummary() {
    if (!QUEUE) return null;
    var active = queueActiveItem();
    if (!active) {
      if (QUEUE.running && !QUEUE.paused) return { cls: '', text: '队列运行中 · 准备下一份…' };
      if (QUEUE.paused) return { cls: 'wait', text: '队列已暂停' };
      return null;
    }
    if (active.status === 'starting') return { cls: 'wait', text: '正在提交任务…' };
    if (active.status === 'running' || active.status === 'queued') {
      var e = proofRunElapsedSec(active), w = proofRunWaitSec(active);
      if (active.finishRequested) return { cls: '', text: '正在整理已完成部分 · 已用时 ' + fmtElapsed(e) };
      if (active.status === 'queued') return { cls: 'wait', text: '已提交 · 等待后台开始 ' + fmtElapsed(w) };
      if (w >= 30) return { cls: '', text: '模型处理中 · 已用时 ' + fmtElapsed(e) + ' · 当前批次等待 ' + fmtElapsed(w) };
      return { cls: '', text: '运行中 · 已用时 ' + fmtElapsed(e) + ' · 当前批次等待 ' + fmtElapsed(w) };
    }
    if (active.status === 'waiting_network') return { cls: 'wait', text: '等待网络恢复 · 已等待 ' + fmtElapsed(proofRunWaitSec(active)) };
    if (active.status === 'paused') return { cls: 'wait', text: '已暂停 · 已等待 ' + fmtElapsed(proofRunWaitSec(active)) };
    return null;
  }
  function proofMiniSummary() {
    if (!REVIEW) return { title: 'AI 校对', sub: '', paused: false };
    if (REVIEW.phase === 'setup') return { title: 'AI 校对设置', sub: (REVIEW.fileName || '') + ' · 点击还原窗口', paused: false };
    if (REVIEW.phase === 'running') {
      var r = REVIEW.runs[0] || {}; var p = r.progress || {};
      if (r.status === 'trial') return { title: 'AI 试校完成 · 待确认 · ' + (REVIEW.fileName || ''), sub: '第 1 批已完成 · 点击还原预览并继续', paused: true };
      var st = proofStatusSummary();
      var doneTxt = p.total ? ' · 已完成 ' + (p.done || 0) + '/' + p.total + ' 批' : '';
      return { title: 'AI 校对中 · ' + (REVIEW.fileName || ''), sub: st.text + doneTxt + ' · 点击还原', paused: !!st.wait };
    }
    var run = activeRun(); var ch = run && run.result ? ((run.result.stats || {}).changed || 0) : 0;
    return { title: 'AI 校对 · 待审阅', sub: (REVIEW.fileName || '') + ' · 建议修改 ' + ch + ' 行 · 点击还原', paused: false };
  }
  function onCapsuleClick(ev) {
    var t = ev.target;
    var x = t && t.closest ? t.closest('[data-capsule-x]') : null;
    if (x) {
      ev.preventDefault(); ev.stopPropagation();
      var whichX = x.getAttribute('data-capsule-x');
      if (whichX === 'proof') closeProofWithConfirm();
      return;
    }
    var c = t && t.closest ? t.closest('[data-capsule]') : null; if (!c) return;
    var kind = c.getAttribute('data-capsule');
    if (kind === 'proof' && REVIEW) {
      REVIEW.uiMin = false;
      var m = document.getElementById('waiProofMask');
      if (m) { m.classList.remove('wai-minimized'); m.classList.add('on'); }
      renderProofAll();
    } else if (kind === 'queue') {
      if (QUEUE) QUEUE.uiMin = false;
      openBatchQueue();
    }
  }
  function updateCapsules() {
    if (typeof document === 'undefined' || !document.body) return;
    var box = ensureCapsuleHost();
    var html = '';
    if (QUEUE && (QUEUE.uiMin || !QUEUE.modalOn)) {
      var active = queueActiveItem();
      var pending = QUEUE.items.filter(function (it) { return it.status === 'waiting' || it.status === 'running' || it.status === 'starting' || it.status === 'paused' || it.status === 'waiting_network'; }).length;
      var cachedN = QUEUE.items.filter(function (it) { return it.status === 'cached'; }).length;
      var showQ = QUEUE.uiMin || QUEUE.running || !!QUEUE.activeId || pending > 0 || (cachedN > 0 && !QUEUE.modalOn);
      if (showQ && (QUEUE.items.length || QUEUE.uiMin)) {
        var qs = queueSummaryShort();
        var qcls = 'wai-capsule' + ((QUEUE.paused || (active && (active.status === 'paused' || active.status === 'waiting_network'))) ? ' paused' : (pending === 0 && QUEUE.running ? ' done' : ''));
        html += '<div class="' + qcls + '" data-capsule="queue" title="点击还原批量校对队列"><span class="dot"></span><span class="txt"><b>' + esc(qs.title) + '</b><span>' + esc(qs.sub) + '</span></span></div>';
      }
    }
    if (REVIEW && REVIEW.uiMin) {
      var ps = proofMiniSummary();
      html += '<div class="' + (ps.paused ? 'wai-capsule paused' : 'wai-capsule') + '" data-capsule="proof" title="点击还原校对窗口"><span class="dot"></span><span class="txt"><b>' + esc(ps.title) + '</b><span>' + esc(ps.sub) + '</span></span><button type="button" class="x" data-capsule-x="proof" title="关闭校对窗口">✕</button></div>';
    }
    box.innerHTML = html;
  }
  function reviewFontSize() {
    var n = parseInt(REVIEW_FS, 10);
    if (!isFinite(n)) n = PROOF_FS_DEFAULT;
    return Math.max(PROOF_FS_MIN, Math.min(PROOF_FS_MAX, n));
  }
  function applyReviewFontSize(m) {
    m = m || document.getElementById('waiProofMask');
    if (!m) return;
    var fs = reviewFontSize();
    try { m.style.setProperty('--wai-proof-fs', fs + 'px'); } catch (e) { m.style.setProperty('--wai-proof-fs', fs + 'px'); }
    var rg = m.querySelector('#waiProofFs');
    if (rg && String(rg.value) !== String(fs)) rg.value = String(fs);
    var lb = m.querySelector('#waiProofFsVal');
    if (lb) lb.textContent = fs + 'px';
  }
  function setReviewFontSize(v) {
    var n = parseInt(v, 10);
    if (!isFinite(n)) n = reviewFontSize();
    n = Math.max(PROOF_FS_MIN, Math.min(PROOF_FS_MAX, n));
    REVIEW_FS = n;
    try { g.localStorage.setItem(PROOF_FS_KEY, String(n)); } catch (e) {}
    applyReviewFontSize();
    return n;
  }
  function applyProofWindowState() {
    var m = document.getElementById('waiProofMask');
    if (m) {
      applyReviewFontSize(m);
      if (REVIEW) {
        var box = m.querySelector('.wai-box');
        if (box) {
          box.classList.toggle('wai-max', !!REVIEW.uiMax);
          box.classList.toggle('wai-setupbox', REVIEW.phase === 'setup');
          box.classList.toggle('wai-reviewbox', REVIEW.phase === 'review');
        }
        var mx = m.querySelector('[data-wai="proof-max"]');
        if (mx) { mx.textContent = REVIEW.uiMax ? '⤡' : '⤢'; mx.title = REVIEW.uiMax ? '还原窗口' : '最大化窗口'; }
        m.classList.toggle('wai-minimized', !!REVIEW.uiMin);
      } else {
        m.classList.remove('wai-minimized');
      }
    }
    updateCapsules();
  }

  function closeProofModal() {
    if (REVIEW && REVIEW.pollTimer) { clearTimeout(REVIEW.pollTimer); REVIEW.pollTimer = null; }
    if (REVIEW && REVIEW.refineTimer) { clearTimeout(REVIEW.refineTimer); REVIEW.refineTimer = null; }
    var hadReview = !!REVIEW;
    var m = document.getElementById('waiProofMask'); if (m) { m.classList.remove('on'); m.classList.remove('wai-minimized'); m.innerHTML = ''; }
    REVIEW = null;
    updateCapsules();
    if (hadReview) scheduleWorkspaceSave(400);
  }
  async function closeProofWithConfirm() {
    if (!REVIEW) return;
    var rv = REVIEW;
    var running = rv.phase === 'running' && rv.runs && rv.runs.some(function (r) { return !r.final; });
    if (running) {
      var okRun = await doubleConfirm(
        { title: 'AI 任务正在进行', msg: '当前 AI 校对任务还在进行中。建议点「最小化」让它在后台继续；关闭会取消本次任务（已完成批次不会应用）。确定关闭？', ok: '取消任务并关闭', cancel: '返回', danger: true },
        { title: '再次确认退出校对窗口', msg: '确定取消正在进行的 AI 任务并关闭窗口？已生成但尚未审阅的结果会丢失，原稿不受影响。', ok: '确认退出', cancel: '继续校对', danger: true }
      );
      if (!okRun) return;
      var bidRun = rv.batchItemId;
      await cancelProofJobs(false);
      closeProofModal();
      if (bidRun && QUEUE) openBatchQueue();
      return;
    }
    if (rv.phase === 'review') {
      var firstMsg = rv.batchItemId
        ? '当前校对结果还没有应用。返回队列后，结果会保留在批量队列的缓存容器中，不会重复调用 AI，可随时点「查看/审阅」继续。'
        : '当前校对结果还没有应用。关闭后结果会暂存在缓存容器中，再次打开同一稿件可点「继续审阅缓存」，不会重复调用 AI。';
      var okRev = await doubleConfirm(
        { title: '校对结果尚未应用', msg: firstMsg, ok: '关闭窗口', cancel: '返回审阅', danger: false },
        { title: '再次确认退出审阅窗口', msg: '确定现在关闭？' + (rv.batchItemId ? '稍后可在队列中点「查看/审阅」继续。' : '结果已保存在本机 AI 工作区，重新打开软件或再次校对同一稿件仍可点「继续审阅缓存」，退出软件也不会丢失。'), ok: '确认关闭', cancel: '返回审阅', danger: false }
      );
      if (!okRev) return;
      var bidRev = rv.batchItemId;
      closeProofModal();
      if (bidRev && QUEUE) openBatchQueue();
      return;
    }
    closeProofModal();
  }
  async function cancelProofWithConfirm() {
    if (!REVIEW) return;
    var rv = REVIEW;
    var ok = await doubleConfirm(
      { title: '取消当前校对任务', msg: '确定取消当前校对任务并关闭窗口？本次已生成但尚未应用的结果不会写入原稿。', ok: '继续取消', cancel: '返回', danger: true },
      { title: '再次确认取消任务', msg: '再次确认：取消任务并关闭校对窗口？原稿不会被改动。', ok: '确认取消并关闭', cancel: '返回', danger: true }
    );
    if (!ok) return;
    var bid = rv.batchItemId;
    await cancelProofJobs(false);
    closeProofModal();
    if (bid && QUEUE) openBatchQueue();
  }
  async function cancelProofJobs(closeAfter) {
    if (!REVIEW) return;
    REVIEW.cancelling = true;
    var a = api(); if (a && REVIEW.runs) {
      for (var i = 0; i < REVIEW.runs.length; i++) {
        var r = REVIEW.runs[i]; if (!r.final && r.job_id) { try { await a.ai_task_cancel(r.job_id); } catch (e) { /* 忽略 */ } }
      }
    }
    if (closeAfter) closeProofModal();
  }

  async function openProofreadImport() {
    ensureCss();
    var h = host();
    if (!api()) { toast('AI 功能需要在桌面版中使用', 'warn'); return; }
    try {
      await ensureBoot();
    } catch (e) { toast((e && e.message) || '读取 AI 配置失败', 'warn'); return; }
    if (!h.pickFilesForAi) { toast('当前环境不支持文件选择', 'warn'); return; }
    var fs = await h.pickFilesForAi();
    if (!fs || !fs.length) return;
    var f = fs[0];
    if (!f || f.error) { toast((f && f.error) || '读取文件失败', 'warn'); return; }
    if (/\.json$/i.test(f.name || '')) { toast('工作副本 JSON 请先打开后使用「AI 校对当前稿件」', 'warn'); return; }
    if (!trim(f.text)) { toast('文件里没有可校对的文字', 'warn'); return; }
    if (fs.length > 1) toast('一次只校对一份文件，已取第一份：' + f.name, 'warn');
    openProofModal({ mode: 'import', fileName: f.name || '未命名稿件.txt', rawText: String(f.text), heads: f.heads || [] });
  }
  function openProofreadCurrent() {
    ensureCss();
    if (!api()) { toast('AI 功能需要在桌面版中使用', 'warn'); return; }
    var info = null;
    try { info = host().getCurrentText ? host().getCurrentText() : null; } catch (e) { info = null; }
    if (!info || !trim(info.text)) { toast('当前稿件没有可校对的文字', 'warn'); return; }
    ensureBoot().then(function () {
      var nm = (info.name || '当前稿件');
      if (!/\.[^.\\/]+$/.test(nm)) nm += '.txt';
      openProofModal({ mode: 'current', fileName: nm, rawText: String(info.text), heads: [] });
    }).catch(function (e) { toast((e && e.message) || '读取 AI 配置失败', 'warn'); });
  }

  function openProofModal(opts) {
    setupProofMask();
    var lines = String(opts.rawText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    var st = BOOT.settings || {};
    var usable = usableProviders();
    var p1 = defaultProvider(usable);
    var p2 = usable.length > 1 ? usable[1] : null;
    REVIEW = {
      mode: opts.mode, fileName: opts.fileName || '未命名稿件.txt', rawText: lines.join('\n'), lines: lines, heads: opts.heads || [],
      phase: 'setup', error: '', cancelling: false,
      setup: {
        provider_id: p1 ? p1.id : '', model: modelOf(p1), template_id: 'tpl_proof_basic', instruction: '',
        redact: st.redact !== false, redact_types: (st.redact_types || ['phone', 'idcard', 'bankcard', 'email']).slice(),
        redact_custom: st.redact_custom || '', protect_terms: st.protect_terms || '', chunk_chars: st.chunk_chars || 3000,
        max_retries: st.max_retries != null ? st.max_retries : 2,
        chunk_concurrency: st.chunk_concurrency != null ? Math.max(1, Math.min(3, parseInt(st.chunk_concurrency, 10) || 2)) : 2,
        trial_first: false,
        compare: false, provider2_id: p2 ? p2.id : '', model2: modelOf(p2)
      },
      runs: [], active: 0, showAll: false, showResultAll: false, refine: null, edit: null, pollTimer: null, refineTimer: null,
      uiMax: false, uiMin: false, cacheKey: '', batchItemId: '', returnToBatch: false, preflight: null, _pfKey: ''
    };
    var m = document.getElementById('waiProofMask');
    m.classList.remove('wai-minimized');
    m.classList.add('on');
    renderProofAll();
  }

  function proofModalFrame(title, sub, bodyHtml, footHtml) {
    return '<div class="wai-box" role="dialog" aria-modal="true" aria-label="' + esc(title) + '">' +
      '<div class="wai-hd"><h4>' + esc(title) + '</h4><small>' + esc(sub || '') + '</small><span class="wai-sp"></span>' +
      '<div class="wai-wbtns">' +
        '<button type="button" class="wai-wbtn" data-wai="proof-min" title="最小化到后台（任务继续运行）">—</button>' +
        '<button type="button" class="wai-wbtn" data-wai="proof-max" title="最大化窗口">⤢</button>' +
        '<button type="button" class="wai-wbtn close" data-wai="proof-close" title="关闭">✕</button>' +
      '</div></div>' +
      '<div class="wai-bd">' + bodyHtml + '</div>' +
      '<div class="wai-ft">' + (footHtml || '') + '</div></div>';
  }
  function renderProofAll() {
    var m = document.getElementById('waiProofMask'); if (!m || !REVIEW) return;
    if (REVIEW.phase === 'setup') renderProofSetup(m);
    else if (REVIEW.phase === 'running') renderProofRunning(m);
    else renderProofReview(m);
  }
  function proofSetupBody() {
    var S = REVIEW.setup, st = BOOT.settings || {};
    var usable = usableProviders();
    var stats = proofStatsText(REVIEW.rawText);
    var modeTxt = REVIEW.mode === 'import' ? '导入前校对' : '当前稿件校对';
    var body = '<div class="wai-callout" style="margin-bottom:11px"><b>' + esc(modeTxt) + '</b> · ' + esc(REVIEW.fileName) +
      ' · 共 ' + stats.lines + ' 行（非空 ' + stats.nonEmpty + ' 行） / 约 ' + stats.chars + ' 字' +
      (REVIEW.mode === 'current' ? '<br>说明：使用当前稿件的原稿全文进行校对（不改动当前标签和已有手工拆分）；应用后生成独立「AI 校对稿」新标签，原稿保留。' : '<br>说明：校对结果会先在弹窗里逐行审阅；点应用后生成新标签，原文件不会被改写。') + '</div>';
    var cached = proofCacheFindDoc(REVIEW.fileName, REVIEW.rawText);
    if (cached) {
      var c0 = cached.runs && cached.runs[0]; var cs = (c0 && c0.result && c0.result.stats) || {}; var cset = cached.settings || {};
      body += '<div class="wai-cachebar"><div class="main"><b>缓存容器：有一份已生成但还没确认的校对结果</b> · 缓存于 ' + esc(nowTime(cached.savedAt)) + ' · ' + esc(cset.model || '模型') + ' · 建议修改 ' + (cs.changed || 0) + ' 行<br>continue 审阅不会重复调用 AI，人工修改也会保留；想重新校对可点「忽略缓存」。缓存已保存在本机 AI 工作区，退出软件后仍可恢复。</div><div class="acts"><button type="button" class="wai-btn primary mini" data-wai="proof-cache-open">继续审阅缓存</button><button type="button" class="wai-btn mini" data-wai="proof-cache-discard">忽略缓存</button></div></div>';
    }
    if (!usable.length) {
      body += '<div class="wai-callout warn">还没有可用的 AI 渠道' + (st.local_only ? '（已开启「仅本地模型」，但还没配置本地 Ollama / LM Studio 渠道）' : '') + '。请先到「设置 → AI 助手 → 服务渠道」添加并测试连接。</div>';
      return body;
    }
    var p1 = usable.filter(function (p) { return p.id === S.provider_id; })[0] || usable[0];
    S.provider_id = p1.id;
    if (!S.model || (S.provider_id !== S._last_pid)) { /* 保留用户输入；仅初始为空时填默认 */ }
    if (!S.model) S.model = modelOf(p1);
    var p2 = usable.filter(function (p) { return p.id === S.provider2_id; })[0] || (usable.length > 1 ? usable[1] : null);
    S.provider2_id = p2 ? p2.id : '';
    if (S.compare && !S.model2 && p2) S.model2 = modelOf(p2);
    var tplOpts = (BOOT.templates || []).map(function (t) {
      return '<option value="' + esc(t.id) + '"' + (t.id === S.template_id ? ' selected' : '') + '>' + esc(t.name) + (t.builtin ? '' : '（自定义）') + '</option>';
    }).join('');
    var typeLabels = BOOT.redact_labels || { phone: '手机号/座机', idcard: '身份证号', bankcard: '银行卡号', email: '邮箱' };
    var typeBoxes = ['phone', 'idcard', 'bankcard', 'email'].map(function (k) {
      return '<label class="wai-chk"><input type="checkbox" data-wai-ref="rtype" value="' + k + '"' + (S.redact_types.indexOf(k) >= 0 ? ' checked' : '') + '>' + esc(typeLabels[k] || k) + '</label>';
    }).join('');
    var chunk = parseInt(S.chunk_chars, 10) || 3000;
    var conc = Math.max(1, Math.min(3, parseInt(S.chunk_concurrency, 10) || 2));
    var pf = REVIEW.preflight && REVIEW.preflight.chunk_chars === chunk ? REVIEW.preflight : null;
    var estChunks = pf ? pf.chunks : Math.max(1, Math.ceil(stats.chars / chunk));
    var estUnits = pf ? pf.units : 0;
    var retries = S.max_retries != null ? Math.max(0, Math.min(5, parseInt(S.max_retries, 10) || 0)) : 2;
    var refusalOn = st.refusal_retry_enabled !== false;
    var refusalSplits = st.refusal_max_splits != null ? Math.max(0, Math.min(2, parseInt(st.refusal_max_splits, 10) || 0)) : 2;
    var refusalTxt = refusalOn
      ? ('模型拒答时：<b>已开启自动恢复</b>（先合规重述任务边界 1 次，仍拒答则按行拆分，最多 ' + refusalSplits + ' 次；成功的部分保留，未恢复的行标红待重试）')
      : '模型拒答时：<b>已关闭自动恢复</b>（直接暂停并保留已完成批次；可到「设置 → AI 助手」开启）';
    body += '<div class="wai-sec"><div class="wai-section-title">1 · 选择渠道与话术</div>' +
      '<div class="wai-grid3">' +
        '<label class="wai-lab"><span>渠道</span><select class="wai-sel" id="waiProofProv">' + optionProviders(p1.id, true) + '</select></label>' +
        '<label class="wai-lab"><span>模型（可改，不影响渠道默认值）</span><input class="wai-input" id="waiProofModel" list="waiProofModels" value="' + esc(S.model) + '"></label>' +
        '<label class="wai-lab"><span>话术模板</span><select class="wai-sel" id="waiProofTpl">' + tplOpts + '</select></label>' +
      '</div>' +
      '<div class="wai-row" style="margin-top:8px"><input class="wai-input" style="flex:1;min-width:240px" id="waiProofInstr" placeholder="手动补充要求（可选），例如：不要改产品名「XX」；把长句拆短但不要合并行" value="' + esc(S.instruction) + '"></div>' +
      '<div class="wai-note" style="margin-top:5px" id="waiPreflightText"><span id="waiPreflightMain">预计按每批 ' + chunk + ' 字分批，约 <b>' + estChunks + '</b> 批' + (estUnits ? '（' + estUnits + ' 个行号单元）' : '') + '；并发 <b>' + conc + '</b> 批同时校对（无需逐批等待，仍共享失败退避与取消）</span>；模型只返回「行号 + 改后整行」，不会重写全文。每批失败自动重试 <b>' + retries + '</b> 次（0–5，可在「展开」里临时改）。已完成批次会实时保留：网络中断时暂停等待恢复，也可手动重试未完成批次；模型输出被截断时会自动二分拆批重试。<br>' + refusalTxt + '；相关设置可在「设置 → AI 助手」调整。<br>' + esc(promptLayerStatusLabel()) + '（可在「设置 → AI 助手 → 提示层插件」开关或改种子）。</div>' +
      '<div id="waiPreflightSecurity" class="wai-note" style="margin-top:6px">正在检查传输安全与脱敏预估…</div></div>';

    body += '<div class="wai-sec"><div class="wai-section-title">2 · 脱敏与保护</div>' +
      '<div class="wai-row"><label class="wai-chk"><input type="checkbox" id="waiProofRedact"' + (S.redact ? ' checked' : '') + '><b>发送前脱敏</b>（敏感信息先在本机替换成【保密N】占位符，返回后还原）</label>' +
      '<span class="wai-note">类型、自定义敏感词与禁改词可在「设置 → AI 助手」统一维护，下面可临时改。</span></div>' +
      '<details style="margin-top:7px"><summary class="wai-note" style="cursor:pointer">展开脱敏类型 / 自定义敏感词 / 禁改词 / 分块字数 / 并发数 / 重试次数</summary>' +
        '<div style="margin-top:8px;display:flex;gap:10px;flex-wrap:wrap;align-items:center">' + typeBoxes + '</div>' +
        '<div class="wai-grid2" style="margin-top:8px">' +
          '<label class="wai-lab"><span>自定义敏感词（本次临时，每行或逗号分隔）</span><textarea class="wai-ta" rows="2" id="waiProofRedactCustom">' + esc(S.redact_custom) + '</textarea></label>' +
          '<label class="wai-lab"><span>禁改词（本次临时，每行或逗号分隔）</span><textarea class="wai-ta" rows="2" id="waiProofProtect">' + esc(S.protect_terms) + '</textarea></label>' +
          '<label class="wai-lab"><span>每批字数（800–8000）</span><input class="wai-input" type="number" id="waiProofChunk" min="800" max="8000" step="100" value="' + esc(chunk) + '"></label>' +
          '<label class="wai-lab"><span>每批失败自动重试次数（0–5，默认 2；0 表示不自动重试）</span><input class="wai-input" type="number" id="waiProofRetries" min="0" max="5" step="1" value="' + esc(retries) + '"></label>' +
          '<label class="wai-lab"><span>单稿批次并发数（1–3，默认 2；同时校对多批，结果仍按行合并）</span><input class="wai-input" type="number" id="waiProofConc" min="1" max="3" step="1" value="' + esc(conc) + '"></label>' +
        '</div>' +
      '</details></div>';

    body += '<div class="wai-sec"><div class="wai-section-title">3 · 审阅方式</div>' +
      '<label class="wai-chk" style="margin-bottom:6px"><input type="checkbox" id="waiProofTrial"' + (S.trial_first && !(S.compare && usable.length > 1) ? ' checked' : '') + (S.compare && usable.length > 1 ? ' disabled' : '') + '>先试校第 1 批（仅单模型可用；先看首批改写效果、耗时与 Token 用量，确认后再继续剩余批次，不重复已试校批次）' + (S.compare && usable.length > 1 ? ' · 当前已选双模型对比，此项冻结' : '') + '</label>' +
      '<label class="wai-chk"><input type="checkbox" id="waiProofCompare"' + (S.compare && usable.length > 1 ? ' checked' : '') + (usable.length > 1 ? '' : ' disabled') + '>双模型对比（同一份稿同时让两个渠道/模型各校一遍，分别按行审阅；' + (usable.length > 1 ? '耗时为单模型约 2 倍' : '需要至少 2 个可用渠道') + '）</label>';
    if (usable.length > 1) {
      body += '<div class="wai-grid2" id="waiProofCompareRow" style="margin-top:8px;' + (S.compare ? '' : 'display:none') + '">' +
        '<label class="wai-lab"><span>第二个渠道</span><select class="wai-sel" id="waiProofProv2">' + optionProviders(S.provider2_id, true) + '</select></label>' +
        '<label class="wai-lab"><span>第二个模型</span><input class="wai-input" id="waiProofModel2" list="waiProofModels2" value="' + esc(S.model2) + '"></label>' +
      '</div>';
    }
    body += '</div>';
    var p2obj = findProvider(S.provider2_id);
    body += datalistModels('waiProofModels', p1.models || []) + datalistModels('waiProofModels2', (p2obj && p2obj.models) || []);
    if (REVIEW.error) body += '<div class="wai-callout err" style="margin-top:10px">' + esc(REVIEW.error) + '</div>';
    return body;
  }
    function renderProofSetup(m) {
    var body = proofSetupBody();
    var foot = '<button type="button" class="wai-btn" data-wai="proof-close">取消</button>' +
      '<span class="wai-sp"></span>' +
      (usableProviders().length ? '<button type="button" class="wai-btn primary" data-wai="proof-start">开始校对</button>' : '<button type="button" class="wai-btn primary" data-wai="goto-ai-settings">去添加渠道</button>');
    m.innerHTML = proofModalFrame((REVIEW.mode === 'import' ? 'AI 校对后导入' : 'AI 校对当前稿件'), REVIEW.fileName, body, foot);
    bindProofSetupInputs();
    applyProofWindowState();
    refreshProofPreflight();
  }
  async function refreshProofPreflight() {
    if (!REVIEW || REVIEW.phase !== 'setup') return;
    var a = api(); if (!a || typeof a.ai_preflight !== 'function') return;
    var S = REVIEW.setup || {};
    var chunk = Math.max(800, Math.min(8000, parseInt(S.chunk_chars, 10) || 3000));
    var key = REVIEW.rawText.length + '|' + chunk + '|' + fnvHash(REVIEW.rawText) + '|' + (S.provider_id || '') + '|' + (S.compare ? (S.provider2_id || '') : '') + '|' + (S.redact ? '1' : '0') + '|' + (S.redact_types || []).join(',') + '|' + (S.redact_custom || '');
    if (REVIEW._pfKey === key) return;
    REVIEW._pfKey = key;
    try {
      var r = await a.ai_preflight({ text: REVIEW.rawText, chunk_chars: chunk, provider_id: S.provider_id || '',
        provider2_id: S.compare ? (S.provider2_id || '') : '',
        redact: !!S.redact, redact_types: (S.redact_types || []).slice(), redact_custom: S.redact_custom || '' });
      if (!r || r.ok === false || !REVIEW || REVIEW.phase !== 'setup' || REVIEW._pfKey !== key) return;
      REVIEW.preflight = r;
      var el = document.getElementById('waiPreflightMain');
      if (el) el.innerHTML = '预计按每批 ' + chunk + ' 字分批，共 <b>' + (r.chunks || 1) + '</b> 批（' + (r.units || 0) + ' 个行号单元 / ' + (r.non_empty_lines || 0) + ' 个非空行 / ' + (r.chars || 0) + ' 字）；并发 <b>' + (r.concurrency || 2) + '</b> 批同时校对（无需逐批等待，仍共享失败退避与取消）';
      var secEl = document.getElementById('waiPreflightSecurity');
      if (secEl) secEl.innerHTML = securityNoteHTML(r.security, r.redact_on, r.redact_total, r.chars, r.security2);
    } catch (e) { /* 预检失败时保留本地估算 */ }
  }
  function securityLineHTML(sec, redactOn, redactTotal, chars, label) {
    if (!sec) return '<span>' + esc(label || '') + '安全提示：发送前默认先在本机脱敏，正文会发送给所选 AI 渠道；敏感稿请使用可信渠道或本地模型。</span>';
    var host = String(sec.host || ''), scheme = String(sec.scheme || 'https');
    if (sec.insecure_public || (!sec.secure && !sec.local)) {
      return '<div class="wai-callout err" style="margin-top:4px"><b>安全风险：已拦截公网明文连接</b> — ' + esc(label || '') + '当前渠道 http://' + esc(host) + ' 未加密，会把稿件与 API Key 明文发上外网。请把 Base URL 改为 https://（本机/局域网 http 地址不受限制）。</div>';
    }
    var red = redactOn
      ? '已在本机脱敏 <b>' + (parseInt(redactTotal, 10) || 0) + '</b> 处（敏感信息替换为【保密N】占位符，返回后本机还原）'
      : '<b style="color:var(--t-err-fg,#c00)">未开启脱敏：原文将发送给该渠道</b>';
    if (sec.local) {
      return '<span>' + esc(label || '') + '<b>本机/局域网渠道</b> ' + esc(scheme) + '://' + esc(host) + '（不上传外网）· 将发送约 <b>' + (parseInt(chars, 10) || 0) + '</b> 字 · ' + red + '。</span>';
    }
    return '<span>' + esc(label || '') + '<b>外网渠道</b> ' + esc(host) + ' · <b>HTTPS 加密传输</b>（已校验证书与域名）· 将发送约 <b>' + (parseInt(chars, 10) || 0) + '</b> 字 · ' + red +
      '。<br>正文仍会发送给该服务商/中转站阅读，请确认渠道可信；敏感稿建议使用可信渠道或本地模型。</span>';
  }
  function securityNoteHTML(sec, redactOn, redactTotal, chars, sec2) {
    var h = securityLineHTML(sec, redactOn, redactTotal, chars, '');
    if (sec2) h += '<br>' + securityLineHTML(sec2, redactOn, redactTotal, chars, '第二个渠道（双模型对比）：');
    return h;
  }
  function bindProofSetupInputs() {
    var m = document.getElementById('waiProofMask'); if (!m) return;
    var syncFromDom = function () {
      if (!REVIEW) return;
      var S = REVIEW.setup;
      var pv = $('#waiProofProv', m), md = $('#waiProofModel', m), tp = $('#waiProofTpl', m), ins = $('#waiProofInstr', m);
      if (pv) S.provider_id = pv.value; if (md) S.model = trim(md.value); if (tp) S.template_id = tp.value; if (ins) S.instruction = ins.value;
      var rd = $('#waiProofRedact', m); if (rd) S.redact = !!rd.checked;
      S.redact_types = $all('[data-wai-ref="rtype"]', m).filter(function (x) { return x.checked; }).map(function (x) { return x.value; });
      var rc = $('#waiProofRedactCustom', m); if (rc) S.redact_custom = rc.value;
      var pr = $('#waiProofProtect', m); if (pr) S.protect_terms = pr.value;
      var ch = $('#waiProofChunk', m); if (ch) S.chunk_chars = Math.max(800, Math.min(8000, parseInt(ch.value, 10) || 3000));
      var rt = $('#waiProofRetries', m); if (rt) { var rv = parseInt(rt.value, 10); S.max_retries = isNaN(rv) ? 2 : Math.max(0, Math.min(5, rv)); }
      var cc = $('#waiProofConc', m); if (cc) { var ccv = parseInt(cc.value, 10); S.chunk_concurrency = isNaN(ccv) ? 2 : Math.max(1, Math.min(3, ccv)); }
      var cp = $('#waiProofCompare', m); if (cp) S.compare = !!cp.checked;
      var tr = $('#waiProofTrial', m); S.trial_first = (!S.compare && tr && tr.checked) ? true : false;
      var pv2 = $('#waiProofProv2', m), md2 = $('#waiProofModel2', m);
      if (pv2) S.provider2_id = pv2.value; if (md2) S.model2 = trim(md2.value);
    };
    REVIEW._sync = syncFromDom;
  }
  function syncProofSetup() { if (REVIEW && typeof REVIEW._sync === 'function') REVIEW._sync(); }

  function collectProofSetup() {
    syncProofSetup();
    var S = REVIEW.setup, usable = usableProviders();
    if (!usable.length) throw new Error('没有可用的 AI 渠道，请先到「设置 → AI 助手」添加');
    if (!S.provider_id) throw new Error('请选择渠道');
    if (!trim(S.model)) throw new Error('请填写模型名');
    S.chunk_chars = Math.max(800, Math.min(8000, parseInt(S.chunk_chars, 10) || 3000));
    var mr = parseInt(S.max_retries, 10); S.max_retries = isNaN(mr) ? 2 : Math.max(0, Math.min(5, mr));
    var ccr = parseInt(S.chunk_concurrency, 10); S.chunk_concurrency = isNaN(ccr) ? 2 : Math.max(1, Math.min(3, ccr));
    if (S.compare && usable.length > 1) {
      if (!S.provider2_id) throw new Error('双模型对比需要选择第二个渠道');
      if (!trim(S.model2)) throw new Error('请填写第二个模型名');
      S.trial_first = false;
    } else { S.compare = false; }
    if (!S.compare && !S.trial_first) S.trial_first = false;
    return S;
  }

  async function startProofread() {
    if (!REVIEW) return;
    var S;
    try { S = collectProofSetup(); } catch (e) { REVIEW.error = e.message; renderProofAll(); return; }
    var a = api(); if (!a) { REVIEW.error = '未检测到桌面桥接'; renderProofAll(); return; }
    REVIEW.error = '';
    var base = {
      scope: 'proofread', text: REVIEW.rawText, template_id: S.template_id, instruction: S.instruction,
      redact: !!S.redact, redact_types: (S.redact_types || []).slice(), redact_custom: S.redact_custom || '',
      protect_terms: S.protect_terms || '', chunk_chars: S.chunk_chars, max_retries: S.max_retries,
      chunk_concurrency: S.chunk_concurrency, trial_first: !!S.trial_first && !S.compare
    };
    var defs = [{ label: '模型 A', provider_id: S.provider_id, model: S.model }];
    if (S.compare) defs.push({ label: '模型 B', provider_id: S.provider2_id, model: S.model2 });
    var runs = [];
    try {
      for (var i = 0; i < defs.length; i++) {
        var pl = Object.assign({}, base, { provider_id: defs[i].provider_id, model: defs[i].model });
        var r = await a.ai_task_start(pl);
        if (!r || r.ok === false) {
          // 回滚已启动的任务
          for (var k = 0; k < runs.length; k++) { try { await a.ai_task_cancel(runs[k].job_id); } catch (e) { /* 忽略 */ } }
          REVIEW.error = backendError(r, '启动校对失败');
          renderProofAll(); return;
        }
        var pobj = findProvider(defs[i].provider_id) || {};
        runs.push({ label: defs[i].label, job_id: r.job_id, provider_id: defs[i].provider_id, model: defs[i].model, provider_name: pobj.name || '', status: 'running', final: false, progress: { stage: '排队中', done: 0, total: 0 }, result: null, error: '', failedChunks: [], canRetry: false, canPartial: false, canContinue: false, trialResult: null, decisions: {}, showAll: false, itemsByLine: {}, startedAt: Date.now(), duration_ms: 0, idleBaseAt: Date.now(), idle_seconds: 0, alive: true, _progSig: '' });
      }
    } catch (e) { REVIEW.error = (e && e.message) || '启动校对失败'; renderProofAll(); return; }
    REVIEW.setup_snapshot = JSON.parse(JSON.stringify(S));
    REVIEW.runs = runs; REVIEW.active = 0; REVIEW.phase = 'running'; REVIEW.cancelling = false; REVIEW.edit = null; REVIEW.refine = null; REVIEW.cacheKey = '';
    scheduleWorkspaceSave(400);
    renderProofAll();
    pollProofJobs();
  }

function renderProofRunning(m) {
    var body = '<div class="wai-callout" style="margin-bottom:10px">长文稿正在按行号分批校对。已完成批次实时保留：网络中断会暂停并等待恢复，也可点「立即重试」只重跑未完成批次，或「查看已完成部分」先审阅。切到别的标签或点「最小化」不会打断任务（右下角胶囊可还原）；关闭弹窗会先二次确认。</div>';
    REVIEW.runs.forEach(function (r, i) {
      body += '<div class="wai-prog" data-runprog="' + i + '"><div class="wai-prog-top"><b>' + esc(r.label) + '</b><span>' + esc(r.provider_name) + ' · ' + esc(r.model) + '</span><span class="sp"></span><span class="wai-progtext">' + esc((r.progress && r.progress.stage) || '准备中') + '</span></div>' +
        '<div class="wai-progbar"><i style="width:0%"></i></div><div class="wai-note" style="margin-top:5px" data-progsub>等待第一批结果…</div>' +
        '<div class="wai-proglive" data-proglive><span class="wai-spin"></span><span class="txt">正在连接任务…</span></div></div>';
    });
    var foot = '<div id="waiProofFooter" class="wai-foot" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center"><button type="button" class="wai-btn danger" data-wai="proof-cancel">取消任务</button><span class="wai-sp"></span><span class="wai-note">批量校对中 · 已完成批次不会丢失</span><span id="waiProofRunStatus" class="wai-runstatus" title="运行状态每 0.5 秒刷新；可据此确认后台任务是否仍在运行"><span class="wai-spin"></span><span class="txt">正在连接任务…</span></span></div>';
    m.innerHTML = proofModalFrame((REVIEW.mode === 'import' ? 'AI 校对后导入' : 'AI 校对当前稿件'), REVIEW.fileName, body, foot);
    updateProofProgressDom();
    applyProofWindowState();
    ensureLiveStatusTicker();
  }
  function updateProofActionButtons() {
    if (!REVIEW || REVIEW.phase !== 'running') return;
    var foot = document.getElementById('waiProofFooter'); if (!foot) return;
    var waiting = REVIEW.runs.filter(function (r) { return r.status === 'waiting_network'; });
    var paused = REVIEW.runs.filter(function (r) { return r.status === 'paused' && !r.finishRequested; });
    var trialRuns = REVIEW.runs.filter(function (r) { return !r.final && r.status === 'trial'; });
    var trialRemain = trialRuns.reduce(function (a, r) { return a + (parseInt(r.trialRemaining, 10) || 0); }, 0);
    var canRetryAny = REVIEW.runs.some(function (r) { return !r.final && !r.finishRequested && r.canRetry && (r.status === 'paused' || r.status === 'waiting_network'); });
    var canPartialAny = REVIEW.runs.some(function (r) { return !r.final && r.canPartial && (r.status === 'paused' || r.status === 'waiting_network'); });
    var sig = REVIEW.runs.map(function (r) { return r.job_id + ':' + r.status + ':' + (r.canPartial ? 1 : 0) + ':' + (r.canRetry ? 1 : 0) + ':' + (r.finishRequested ? 1 : 0) + ':' + (r.trialRemaining || 0); }).join('|') + '|' + REVIEW.runs.length;
    if (foot.getAttribute('data-sig') === sig) return;
    foot.setAttribute('data-sig', sig);
    var h = '<button type="button" class="wai-btn danger" data-wai="proof-cancel">取消任务</button>';
    if (trialRuns.length) h += '<button type="button" class="wai-btn primary" data-wai="proof-continue-trial">继续校对剩余批次' + (trialRemain ? '（' + trialRemain + ' 批）' : '') + '</button>';
    if (canRetryAny) h += '<button type="button" class="wai-btn prim" data-wai="proof-retry">立即重试未完成批次</button>';
    if (canPartialAny) h += '<button type="button" class="wai-btn" data-wai="proof-partial">查看已完成部分</button>';
    h += '<span class="wai-sp"></span>';
    if (trialRuns.length) h += '<span class="wai-note">试校第 1 批已完成：可先看下方示例与 Token 用量，确认后继续剩余批次（不重复第 1 批）</span>';
    else if (waiting.length) h += '<span class="wai-note">检测到网络不可用：已完成批次已保留，网络恢复后自动继续</span>';
    else if (paused.length) h += '<span class="wai-note">任务已暂停：已完成批次已保留，可点重试或先查看已完成部分</span>';
    else h += '<span class="wai-note">批量校对中 · 关闭弹窗会先询问</span>';
    h += '<span id="waiProofRunStatus" class="wai-runstatus" title="运行状态每 0.5 秒刷新；可据此确认后台任务是否仍在运行"><span class="wai-spin"></span><span class="txt"></span></span>';
    foot.innerHTML = h;
    updateProofLiveStatus();
  }
  function updateProofProgressDom() {
    if (!REVIEW || REVIEW.phase !== 'running') return;
    var m = document.getElementById('waiProofMask'); if (!m) return;
    REVIEW.runs.forEach(function (r, i) {
      var box = m.querySelector('[data-runprog="' + i + '"]'); if (!box) return;
      var p = r.progress || {};
      var doneN = p.done || 0, totalN = p.total || 0;
      var failedN = p.failed || (r.failedChunks ? r.failedChunks.length : 0);
      var pct = totalN > 0 ? Math.min(100, Math.round(doneN * 100 / totalN)) : (r.status === 'done' ? 100 : 4);
      var active = !r.final && r.status !== 'paused' && r.status !== 'waiting_network' && r.status !== 'trial' && !r.finishRequested && r.status !== 'done';
      if (r.status === 'done') pct = 100;
      if (active && pct < 4) pct = 4;
      if ((r.status === 'paused' || r.status === 'waiting_network') && totalN > 0) pct = Math.min(100, Math.round(doneN * 100 / totalN));
      var bar = box.querySelector('.wai-progbar i'); if (bar) bar.style.width = pct + '%';
      var txt = box.querySelector('.wai-progtext');
      var txtS;
      if (r.final) txtS = r.status === 'done' ? '完成' : (r.status === 'cancelled' ? '已取消' : '失败');
      else if (r.status === 'trial') txtS = '试校完成 · 待确认' + (totalN ? ' · 已完成 ' + doneN + '/' + totalN + ' 批' : '');
      else if (r.status === 'waiting_network') txtS = '等待网络恢复' + (totalN ? ' · 已完成 ' + doneN + '/' + totalN + ' 批' : '');
      else if (r.status === 'paused') txtS = r.finishRequested ? '正在整理已完成部分…' : ('已暂停' + (totalN ? ' · 已完成 ' + doneN + '/' + totalN + ' 批' : ''));
      else txtS = (p.stage || '处理中') + (totalN ? ' · ' + doneN + '/' + totalN + ' 批' : '');
      if (txt) txt.textContent = txtS;
      var sub = box.querySelector('[data-progsub]');
      if (sub) {
        if (r.final) sub.textContent = r.status === 'done' ? '校对完成，正在整理差异…' : (r.error || '任务已结束');
        else if (r.status === 'trial') sub.textContent = trialPreviewText(r);
        else if (r.status === 'waiting_network') {
          sub.textContent = (totalN ? '已完成 ' + doneN + '/' + totalN + ' 批已保留' : '已完成批次已保留') +
            (failedN ? '，失败 ' + failedN + ' 批' : '') +
            '；网络暂时不可用，恢复后自动从断点继续，也可点「立即重试」。' + (r.error ? '（' + r.error + '）' : '');
        } else if (r.status === 'paused') {
          if (r.finishRequested) sub.textContent = '正在用已完成批次生成审阅结果，未完成行保持原样…';
          else sub.textContent = (totalN ? '已完成 ' + doneN + '/' + totalN + ' 批已保留' : '已完成批次已保留') +
            (failedN ? '，失败 ' + failedN + ' 批' : '') +
            '；可点「立即重试未完成批次」只补跑剩余批次，或点「查看已完成部分」先审阅。' + (r.error ? '（' + r.error + '）' : '');
        } else if (p.current) sub.textContent = p.current + (totalN ? ' · 共 ' + totalN + ' 批' : '') + (doneN ? ' · 已完成 ' + doneN + ' 批已保留' : '');
        else sub.textContent = totalN ? ('等待模型返回… 已完成 ' + doneN + '/' + totalN + ' 批') : '等待模型返回…';
      }
    });
    updateProofActionButtons();
    updateProofLiveStatus();
    updateCapsules();
  }
  function trialPreviewText(run) {
    var res = (run && run.trialResult) || {};
    var st = res.stats || {};
    var remain = parseInt(run && run.trialRemaining, 10) || 0;
    var s = '试校第 1 批已完成：建议修改 ' + (st.changed || 0) + ' 行' + (st.blocked ? '，本机拦截 ' + st.blocked + ' 行' : '') +
      (st.completed_chunks != null ? '（完成 ' + st.completed_chunks + ' 批）' : '') + '；剩余 ' + remain + ' 批待确认。';
    var items = (res.items || []).filter(function (it) { return it && it.status === 'ok'; }).slice(0, 3);
    if (items.length) {
      s += ' 示例：' + items.map(function (it) {
        var o = String(it.old == null ? '' : it.old), n = String(it.new == null ? '' : it.new);
        if (o.length > 22) o = o.slice(0, 22) + '…';
        if (n.length > 22) n = n.slice(0, 22) + '…';
        return '第' + it.line + '行「' + o + '」→「' + n + '」';
      }).join('；');
    }
    var u = st.usage || {};
    if (u.total_tokens) s += ' · Token ' + u.total_tokens + '（输入 ' + (u.prompt_tokens || 0) + ' / 输出 ' + (u.completion_tokens || 0) + '）';
    if (st.truncation_splits) s += ' · 截断拆批 ' + st.truncation_splits + ' 次';
    return s;
  }
  async function continueProofTrial() {
    if (!REVIEW || REVIEW.phase !== 'running') return;
    var a = api(); if (!a || typeof a.ai_task_continue !== 'function') { toast('当前版本不支持继续试校任务', 'warn'); return; }
    var targets = REVIEW.runs.filter(function (r) { return !r.final && r.status === 'trial'; });
    if (!targets.length) return;
    var any = false, errs = [];
    for (var i = 0; i < targets.length; i++) {
      var r = targets[i];
      try {
        var res = await a.ai_task_continue(r.job_id);
        if (res && res.ok !== false) {
          r.status = 'running'; r.trialResult = null; r.trialRemaining = 0; r.error = ''; r.canContinue = false;
          if (r.progress) r.progress.stage = '继续校对剩余批次';
          any = true;
        } else errs.push(backendError(res, '继续失败'));
      } catch (e) { errs.push((e && e.message) || '继续失败'); }
    }
    if (errs.length) toast('继续校对失败：' + errs[0], 'warn');
    if (any) { updateProofProgressDom(); scheduleWorkspaceSave(300); }
  }
  async function retryProofFailed() {
    if (!REVIEW || REVIEW.phase !== 'running') return;
    var a = api(); if (!a) return;
    var targets = REVIEW.runs.filter(function (r) { return !r.final && !r.finishRequested && (r.status === 'waiting_network' || r.status === 'paused') && r.canRetry !== false; });
    if (!targets.length) { toast('当前没有可重试的失败批次', 'info'); return; }
    for (var i = 0; i < targets.length; i++) {
      var r = targets[i];
      var res = await a.ai_task_retry(r.job_id);
      if (res && res.ok !== false) {
        r.status = 'running'; r.error = ''; r.canRetry = false; r.finishRequested = false;
        if (r.progress) r.progress.stage = '重试未完成批次';
      } else {
        toast('重试启动失败：' + backendError(res, '未知错误'), 'err');
      }
    }
    updateProofProgressDom();
  }
  async function finishProofPartial() {
    if (!REVIEW || REVIEW.phase !== 'running') return;
    var a = api(); if (!a) return;
    var targets = REVIEW.runs.filter(function (r) { return !r.final && !r.finishRequested && r.canPartial && (r.status === 'paused' || r.status === 'waiting_network'); });
    if (!targets.length) { toast('还没有已完成批次可用于查看', 'info'); return; }
    for (var i = 0; i < targets.length; i++) {
      var r = targets[i];
      var res = await a.ai_task_finish_partial(r.job_id);
      if (res && res.ok !== false) {
        r.finishRequested = true;
        if (r.progress) r.progress.stage = '整理已完成部分';
      } else {
        toast('生成部分结果失败：' + backendError(res, '未知错误'), 'err');
      }
    }
    updateProofProgressDom();
  }
  async function pollProofJobs() {
    if (!REVIEW || REVIEW.phase !== 'running') return;
    var a = api(); if (!a) return;
    var allDone = true;
    try {
      for (var i = 0; i < REVIEW.runs.length; i++) {
        var run = REVIEW.runs[i]; if (run.final) continue;
        var r = await a.ai_task_poll(run.job_id);
        if (!r || r.ok === false) { run.final = true; run.status = 'error'; run.error = backendError(r, '任务丢失'); continue; }
        run.status = r.status;
        run.progress = r.progress || run.progress;
        if (r.duration_ms != null) {
          run.duration_ms = Math.max(0, Number(r.duration_ms) || 0);
          run.startedAt = Date.now() - run.duration_ms;
        } else if (!run.startedAt) {
          run.startedAt = Date.now() - (Number(run.duration_ms) || 0);
        }
        if (r.idle_seconds != null && !(r.restored && (r.status === 'paused' || r.status === 'trial'))) {
          run.idle_seconds = Math.max(0, Number(r.idle_seconds) || 0);
          run.idleBaseAt = Date.now() - run.idle_seconds * 1000;
        } else {
          var psig = [r.status, (r.progress || {}).stage, (r.progress || {}).done, (r.progress || {}).total, (r.progress || {}).current, (r.progress || {}).failed].join('|');
          if (run._progSig !== psig) { run._progSig = psig; run.idleBaseAt = Date.now(); }
        }
        run.restored = !!r.restored;
        run.alive = r.alive !== false;
        run.failedChunks = r.failed_chunks || run.failedChunks || [];
        run.canRetry = !!r.can_retry;
        run.canPartial = !!r.can_finish_partial;
        if (run.status === 'trial') {
          run.trialResult = r.result || run.trialResult || null;
          run.trialRemaining = (r.result && r.result.trial_remaining != null) ? r.result.trial_remaining : (run.trialRemaining || 0);
          run.canContinue = !!(r.can_continue !== false && r.can_continue !== undefined ? r.can_continue : true);
          run.error = ''; run.canRetry = false; run.canPartial = false;
          allDone = false;
          scheduleWorkspaceSave(900);
        } else if (run.status === 'done') { run.final = true; run.result = r.result; run.duration_ms = r.duration_ms; run.error = ''; run.trialResult = null; }
        else if (run.status === 'error' || run.status === 'cancelled') { run.final = true; run.error = r.error || (run.status === 'cancelled' ? '已取消' : '任务失败'); run.duration_ms = r.duration_ms; }
        else allDone = false;
        if (run.status === 'paused' || run.status === 'waiting_network') {
          if (r.error) run.error = r.error;
        } else if (run.status === 'running' || run.status === 'queued') {
          run.error = '';
        }
      }
    } catch (e) {
      // 单次轮询异常不立刻判死，继续等，但记录
      allDone = false;
    }
    if (!REVIEW) return;
    if (REVIEW.cancelling) return; // 等待取消结果或关闭
    updateProofProgressDom();
    if (!allDone) { REVIEW.pollTimer = setTimeout(pollProofJobs, 350); return; }
    var done = REVIEW.runs.filter(function (x) { return x.status === 'done' && x.result; });
    if (done.length) {
      REVIEW.runs.forEach(initReviewRun);
      REVIEW.active = 0;
      REVIEW.phase = 'review';
      REVIEW.edit = null;
      var ce = proofCacheEntryFromReview();
      if (ce) REVIEW.cacheKey = ce.key;
      scheduleWorkspaceSave(300);
      renderProofAll();
    } else {
      var errs = REVIEW.runs.map(function (x) { return x.error; }).filter(Boolean);
      REVIEW.phase = 'setup';
      REVIEW.error = '校对失败：' + (errs[0] || '模型没有返回可用结果') + (/已暂停|waiting|网络|timeout|network/i.test(errs[0] || '') ? '（未完成任何批次；可检查网络后重新开始，原稿未改动）' : '');
      renderProofAll();
    }
  }
  function initReviewRun(run) {
    if (!run.decisions) run.decisions = {};
    if (!run.itemsByLine) run.itemsByLine = {};
    if (run.showAll === undefined) run.showAll = false;
    if (!run.viewLimit) run.viewLimit = REVIEW_ROW_PAGE;   /* v6.14：长文审阅分段渲染上限（按运行/模型分别记忆） */
    var items = (run.result && run.result.items) || [];
    items.forEach(function (it) {
      run.itemsByLine[it.line] = it;
      if (!run._initialized) run.decisions[it.line] = it.status === 'ok';
      if (it._aiNew === undefined) it._aiNew = it.new;
    });
    run._initialized = true;
  }
  function activeRun() {
    if (!REVIEW || !REVIEW.runs) return null;
    return REVIEW.runs[REVIEW.active] || null;
  }
  function acceptedCount(run) {
    if (!run) return 0;
    var n = 0; Object.keys(run.itemsByLine).forEach(function (ln) { var it = run.itemsByLine[ln]; if (it.status === 'ok' && run.decisions[it.line]) n++; });
    return n;
  }
  function rejectedCount(run) {
    if (!run) return 0;
    var n = 0; Object.keys(run.itemsByLine).forEach(function (ln) { var it = run.itemsByLine[ln]; if (it.status === 'ok' && !run.decisions[it.line]) n++; });
    return n;
  }
  function blockedCount(run) {
    if (!run) return 0;
    var n = 0; Object.keys(run.itemsByLine).forEach(function (ln) { if (run.itemsByLine[ln].status === 'blocked') n++; });
    return n;
  }
  function manualCount(run) {
    if (!run) return 0;
    var n = 0; Object.keys(run.itemsByLine).forEach(function (ln) { var it = run.itemsByLine[ln]; if (it.status === 'ok' && it.manual) n++; });
    return n;
  }
  /* v6.20：行首发言人标签改动改为“可审阅提示”——与后端 line_prefix 同规则的标签识别、计数与一键恢复原标签 */
  var LABEL_PREFIX_RE = /^(\s*(?:[\[【〔（(][^\]】〕）)\r\n]{1,24}[\]】〕）)]\s*[：:]|[^\s：:，。！？；,.;!?]{1,24}\s*[：:]))/;
  function linePrefix(text) { var m = LABEL_PREFIX_RE.exec(String(text == null ? '' : text)); return m ? m[1] : ''; }
  function labelChangedCount(run) {
    if (!run || !run.itemsByLine) return 0;
    var n = 0; Object.keys(run.itemsByLine).forEach(function (ln) { var it = run.itemsByLine[ln]; if (it && it.status === 'ok' && it.label_changed) n++; });
    return n;
  }
  function labelChangedSample(run) {
    if (!run || !run.itemsByLine) return '';
    var ks = Object.keys(run.itemsByLine).sort(function (a, b) { return (+a) - (+b); });
    for (var i = 0; i < ks.length; i++) {
      var it = run.itemsByLine[ks[i]];
      if (it && it.status === 'ok' && it.label_changed) return '“' + (it.label_from || '无') + '” → “' + (it.label_to || '无') + '”';
    }
    return '';
  }
  function labelChangeText(it) { return '“' + ((it && it.label_from) || '无') + '” → “' + ((it && it.label_to) || '无') + '”'; }
  function syncItemLabelState(it) {
    if (!it) return;
    var oldP = linePrefix(it.old), newP = linePrefix(it.new);
    it.label_changed = oldP !== newP;
    it.label_from = oldP; it.label_to = newP;
  }
  /* 去掉某一行 AI 对行首标签的改动、保留正文修改；若去掉后与原文完全相同则移除该条建议 */
  function stripLabelChange(run, it) {
    var newP = linePrefix(it.new);
    var body = newP ? String(it.new).slice(newP.length) : String(it.new == null ? '' : it.new);
    var restored = linePrefix(it.old) + body;
    if (restored === it.old) {
      delete run.itemsByLine[it.line];
      delete run.decisions[it.line];
      if (run.result && run.result.items) run.result.items = run.result.items.filter(function (x) { return x !== it; });
      return false;
    }
    it.new = restored;
    it.manual = (restored !== it._aiNew);
    it.label_changed = false; it.label_from = ''; it.label_to = '';
    run.decisions[it.line] = true;
    return true;
  }

  /* ---- 行级 diff：公共前后缀 + 中段 LCS（超长退化为整段标红/标绿）
     v6.14：短行沿用原算法；超长行（>8000 字符）不再 Array.from 拆整行 + 反复 join，
     改用 UTF-16 公共前后缀线性切分（避开代理对），减少 10 万字单行审阅时的内存与耗时。 ---- */
  function _surrogateSafePrefix(a, b) {
    var n = Math.min(a.length, b.length), i = 0;
    while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
    if (i > 0) {
      var c = a.charCodeAt(i - 1);
      if (c >= 0xD800 && c <= 0xDBFF) i--;   /* 不劈开高/低代理对 */
    }
    return i;
  }
  function _surrogateSafeSuffix(a, b, pre) {
    var max = Math.min(a.length - pre, b.length - pre), i = 0;
    while (i < max && a.charCodeAt(a.length - 1 - i) === b.charCodeAt(b.length - 1 - i)) i++;
    if (i > 0 && i < max) {
      var c = a.charCodeAt(a.length - i);
      if (c >= 0xDC00 && c <= 0xDFFF) i--;   /* 后缀起点落在低代理上时退回整对 */
    }
    return i;
  }
  function diffHTML(oldS, newS) {
    var os = String(oldS == null ? '' : oldS), ns = String(newS == null ? '' : newS);
    if (os === ns) return { left: esc(os), right: esc(ns), del: 0, ins: 0, changed: false };
    if (os.length + ns.length > 8000) {
      var pre = _surrogateSafePrefix(os, ns);
      var suf = _surrogateSafeSuffix(os, ns, pre);
      var preT = os.slice(0, pre), sufO = os.slice(os.length - suf), sufN = ns.slice(ns.length - suf);
      var om = os.slice(pre, os.length - suf), nm = ns.slice(pre, ns.length - suf);
      return {
        left: esc(preT) + (om ? '<del>' + esc(om) + '</del>' : '') + esc(sufO),
        right: esc(preT) + (nm ? '<ins>' + esc(nm) + '</ins>' : '') + esc(sufN),
        del: om ? Array.from(om).length : 0,
        ins: nm ? Array.from(nm).length : 0,
        changed: true
      };
    }
    var a = Array.from(os), b = Array.from(ns);
    if (a.join('') === b.join('')) return { left: esc(os), right: esc(ns), del: 0, ins: 0, changed: false };
    var pre2 = 0;
    while (pre2 < a.length && pre2 < b.length && a[pre2] === b[pre2]) pre2++;
    var suf2 = 0;
    while (suf2 < a.length - pre2 && suf2 < b.length - pre2 && a[a.length - 1 - suf2] === b[b.length - 1 - suf2]) suf2++;
    var preT2 = a.slice(0, pre2).join('');
    var sufT2 = a.slice(a.length - suf2).join('');
    var am = a.slice(pre2, a.length - suf2), bm = b.slice(pre2, b.length - suf2);
    if (!am.length) return { left: esc(preT2 + sufT2), right: esc(preT2) + '<ins>' + esc(bm.join('')) + '</ins>' + esc(sufT2), del: 0, ins: bm.length, changed: true };
    if (!bm.length) return { left: esc(preT2) + '<del>' + esc(am.join('')) + '</del>' + esc(sufT2), right: esc(preT2 + sufT2), del: am.length, ins: 0, changed: true };
    if (am.length <= 320 && bm.length <= 320) {
      var n = am.length, m2 = bm.length;
      var dp = new Array(n + 1); for (var i = 0; i <= n; i++) dp[i] = new Uint16Array(m2 + 1);
      for (var ii = n - 1; ii >= 0; ii--) for (var jj = m2 - 1; jj >= 0; jj--) dp[ii][jj] = am[ii] === bm[jj] ? (dp[ii + 1][jj + 1] + 1) : Math.max(dp[ii + 1][jj], dp[ii][jj + 1]);
      var lout = '', rout = '', i2 = 0, j2 = 0, delN = 0, insN = 0;
      while (i2 < n && j2 < m2) {
        if (am[i2] === bm[j2]) { lout += esc(am[i2]); rout += esc(bm[j2]); i2++; j2++; }
        else if (dp[i2 + 1][j2] >= dp[i2][j2 + 1]) { lout += '<del>' + esc(am[i2]) + '</del>'; delN++; i2++; }
        else { rout += '<ins>' + esc(bm[j2]) + '</ins>'; insN++; j2++; }
      }
      while (i2 < n) { lout += '<del>' + esc(am[i2]) + '</del>'; delN++; i2++; }
      while (j2 < m2) { rout += '<ins>' + esc(bm[j2]) + '</ins>'; insN++; j2++; }
      return { left: esc(preT2) + lout + esc(sufT2), right: esc(preT2) + rout + esc(sufT2), del: delN, ins: insN, changed: true };
    }
    return { left: esc(preT2) + '<del>' + esc(am.join('')) + '</del>' + esc(sufT2), right: esc(preT2) + '<ins>' + esc(bm.join('')) + '</ins>' + esc(sufT2), del: am.length, ins: bm.length, changed: true };
  }

  /* ---- v6.21：审阅列表滚动位置保持 + 人工修改“对比原文” ---- */
  function proofScrollContainer(m) { return m ? m.querySelector('.wai-bd') : null; }
  function proofRowByLine(sc, line) { return (sc && line) ? sc.querySelector('[data-drow="' + line + '"]') : null; }
  function captureProofScroll(m, line) {
    var sc = proofScrollContainer(m); if (!sc) return null;
    var cr = sc.getBoundingClientRect();
    var anchor = line ? proofRowByLine(sc, line) : null;
    if (!anchor) {
      var rows = sc.querySelectorAll('.wai-drow');
      for (var i = 0; i < rows.length; i++) {
        var r = rows[i].getBoundingClientRect();
        if (r.bottom > cr.top + 4) { anchor = rows[i]; break; }
      }
    }
    var aln = line || (anchor ? (parseInt(anchor.getAttribute('data-drow'), 10) || 0) : 0);
    return { top: sc.scrollTop, line: aln, offset: anchor ? (anchor.getBoundingClientRect().top - cr.top) : 0 };
  }
  function ensureProofRowVisible(sc, line) {
    var row = proofRowByLine(sc, line); if (!row) return;
    var cr = sc.getBoundingClientRect(), tr = row.getBoundingClientRect(), pad = 10;
    if (tr.height > cr.height - pad * 2) {
      if (tr.top < cr.top + pad || tr.top > cr.bottom - pad * 2) sc.scrollTop += tr.top - (cr.top + pad);
      return;
    }
    if (tr.top < cr.top + pad) sc.scrollTop -= (cr.top + pad - tr.top);
    else if (tr.bottom > cr.bottom - pad) sc.scrollTop += (tr.bottom - (cr.bottom - pad));
  }
  function restoreProofScroll(m, snap, preferredLine, reveal) {
    if (!snap) return;
    var sc = proofScrollContainer(m); if (!sc) return;
    var target = null;
    if (preferredLine) target = proofRowByLine(sc, preferredLine);
    if (!target && snap.line) target = proofRowByLine(sc, snap.line);
    if (!target && preferredLine) {
      var rows = sc.querySelectorAll('.wai-drow[data-drow]'), prev = null;
      for (var i = 0; i < rows.length; i++) {
        var ln = parseInt(rows[i].getAttribute('data-drow'), 10) || 0;
        if (ln && ln >= preferredLine) { target = rows[i]; break; }
        if (ln) prev = rows[i];
      }
      if (!target) target = prev;
    }
    if (target) {
      var cr = sc.getBoundingClientRect(), tr = target.getBoundingClientRect();
      sc.scrollTop += (tr.top - cr.top) - snap.offset;
    } else {
      sc.scrollTop = snap.top;
    }
    if (reveal && preferredLine) ensureProofRowVisible(sc, preferredLine);
  }
  function renderProofReviewKeepScroll(line, reveal) {
    var m = document.getElementById('waiProofMask'); if (!m) return;
    var snap = captureProofScroll(m, line || 0);
    renderProofReview(m);
    restoreProofScroll(m, snap, line || 0, !!reveal);
  }
  function renderProofAllKeepScroll(line, reveal) {
    var m = document.getElementById('waiProofMask'); if (!m || !REVIEW) return;
    var snap = captureProofScroll(m, line || 0);
    renderProofAll();
    restoreProofScroll(m, snap, line || 0, !!reveal);
  }
  function proofCompareHTML(line, cur) {
    var run = activeRun(), it = run && run.itemsByLine[line];
    if (!it) return '';
    var raw = it.old != null ? String(it.old) : '';
    var val = String(cur == null ? '' : cur);
    var d = diffHTML(raw, val);
    var stat = d.changed
      ? ('相对原文：<span class="del">删 ' + (d.del || 0) + ' 字</span> · <span class="ins">增 ' + (d.ins || 0) + ' 字</span>')
      : '<span style="color:var(--t-ok-fg,#5eead4)">与原文一致</span>';
    return '<div class="wai-cmp" id="waiCmpPanel" data-cmp-line="' + line + '">' +
      '<div class="wai-cmp-head"><b>对比原文</b><span class="wai-cmp-stat" id="waiCmpStat">' + stat + '</span><span class="wai-sp" style="flex:1"></span><button type="button" class="wai-btn mini" data-wai="edit-cmp" data-line="' + line + '">收起对比</button></div>' +
      '<div class="wai-cmp-grid">' +
        '<div class="wai-cmp-col"><div class="wai-cmp-title">原文（原稿）</div><div class="wai-cmp-txt" id="waiCmpOld">' + d.left + '</div></div>' +
        '<div class="wai-cmp-col"><div class="wai-cmp-title">当前编辑（与原文差异）</div><div class="wai-cmp-txt" id="waiCmpNew">' + d.right + '</div></div>' +
      '</div></div>';
  }
  function updateProofComparePanel() {
    if (!REVIEW || !REVIEW.edit) return;
    var panel = document.getElementById('waiCmpPanel'); if (!panel || !panel.parentNode) return;
    var ta = document.getElementById('waiEditText');
    var cur = ta ? ta.value : (REVIEW.edit.value || '');
    var tmp = document.createElement('div'); tmp.innerHTML = proofCompareHTML(REVIEW.edit.line, cur);
    var fresh = tmp.firstChild;
    if (fresh) panel.parentNode.replaceChild(fresh, panel);
  }
  function onProofInput(ev) {
    var t = ev.target;
    if (t && t.id === 'waiProofFs') { setReviewFontSize(t.value); return; }
    if (!t || t.id !== 'waiEditText' || !REVIEW || !REVIEW.edit) return;
    REVIEW.edit.value = t.value;
    if (REVIEW.edit.cmp) updateProofComparePanel();
  }

  function renderProofReview(m) {
    var run = activeRun(), S = REVIEW.setup_snapshot || REVIEW.setup;
    if (!run || !run.result) { REVIEW.phase = 'setup'; renderProofAll(); return; }
    var res = run.result, stats = res.stats || {};
    var body = '';
    if (REVIEW.runs.length > 1) {
      body += '<div class="wai-runtabs">' + REVIEW.runs.map(function (r, i) {
        if (r.status !== 'done' || !r.result) return '';
        var stx = r.result.stats || {};
        return '<button type="button" class="wai-runtab' + (i === REVIEW.active ? ' on' : '') + '" data-wai="proof-tab" data-idx="' + i + '">' + esc(r.label) + ' · ' + esc(r.provider_name) + ' / ' + esc(r.model) + '（改 ' + (stx.changed || 0) + ' 行）</button>';
      }).join('') + '</div>';
    }
    body += '<div class="wai-sumgrid">' +
      '<div class="wai-sum"><b>' + (stats.changed || 0) + '</b><span>AI 建议修改行</span></div>' +
      '<div class="wai-sum"><b>' + (stats.blocked || 0) + '</b><span>本机校验拦截行</span></div>' +
      (labelChangedCount(run) ? '<div class="wai-sum" style="border-color:var(--t-warn-bd,#6b5520)"><b style="color:var(--t-warn-fg,#fcd34d)">' + labelChangedCount(run) + '</b><span>标签改动待复核</span></div>' : '') +
      '<div class="wai-sum"><b>' + (stats.chunks || 0) + '</b><span>分批数' + (stats.completed_chunks != null && stats.failed_chunks ? '（完成 ' + stats.completed_chunks + ' · 失败 ' + stats.failed_chunks + '）' : (stats.failed_chunks ? '（失败 ' + stats.failed_chunks + '）' : '')) + '</span></div>' +
      '<div class="wai-sum"><b>' + (stats.redacted || 0) + '</b><span>脱敏占位次数</span></div>' +
      '<div class="wai-sum"><b>' + ((S.compare ? REVIEW.runs.length + ' 个模型' : '单模型')) + '</b><span>' + esc(res.provider_name || '') + ' / ' + esc(res.model || '') + '</span></div>' +
      '</div>';
    if (res.template_name) body += '<div class="wai-note" style="margin-bottom:6px">话术：' + esc(res.template_name) + ' · 原稿 ' + (stats.total_lines || 0) + ' 个非空行 · 约 ' + (stats.chars || 0) + ' 字 · 用模型返回的只增改对应行，不重写全文。</div>';
    var usage = stats.usage || {};
    if (usage.total_tokens || stats.truncation_splits) {
      body += '<div class="wai-note" style="margin-bottom:6px">' +
        (usage.total_tokens ? ('Token 用量：输入 ' + (usage.prompt_tokens || 0) + ' · 输出 ' + (usage.completion_tokens || 0) + ' · 合计 <b>' + usage.total_tokens + '</b>') : '') +
        (usage.total_tokens && stats.truncation_splits ? ' · ' : '') +
        (stats.truncation_splits ? ('模型输出截断后自动二分拆批 <b>' + stats.truncation_splits + '</b> 次（相关批次已恢复）') : '') + '</div>';
    }
    if (res.warnings && res.warnings.length) {
      body += '<div class="wai-callout warn" style="margin-bottom:8px"><b>部分批次有提示</b><br>' + res.warnings.slice(0, 12).map(esc).join('<br>') + '</div>';
    }
    if (res.questions && res.questions.length) {
      body += '<details style="margin-bottom:8px"><summary class="wai-warn" style="cursor:pointer;font-size:11px">AI 拿不准的疑问 ' + res.questions.length + ' 条（未改动原文，建议人工看一眼）</summary><ul class="wai-examples">' + res.questions.slice(0, 30).map(function (q) { return '<li>' + esc(q) + '</li>'; }).join('') + '</ul></details>';
    }
    var lblN = labelChangedCount(run), lblEx = labelChangedSample(run);
    if (lblN) {
      body += '<div class="wai-callout warn" id="waiLabelCallout" style="margin-bottom:8px"><b>有 ' + lblN + ' 行同时改动了行首发言人标签</b>（例如 ' + esc(lblEx) + '）——不再整行拦截，已作为普通建议列入下方审阅（默认勾选）。请人工复核；可逐行取消勾选或点「人工修改」，也可以一键处理：' +
        '<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">' +
        '<button type="button" class="wai-btn mini" data-wai="proof-strip-label">保留正文、恢复原标签（' + lblN + ' 行）</button>' +
        '<button type="button" class="wai-btn mini" data-wai="proof-reject-label">取消勾选标签改动行</button>' +
        '</div></div>';
    }
    body += '<div class="wai-toolrow">' +
      '<label class="wai-chk"><input type="checkbox" id="waiProofShowAll"' + (run.showAll ? ' checked' : '') + '>显示全文（含未改动行）</label>' +
      '<label class="wai-fsctl" title="拖动调整审阅正文字号（对比行、人工修改、对比原文同步放大），自动记住设置">' +
        '<span>正文字号</span>' +
        '<input type="range" id="waiProofFs" min="' + PROOF_FS_MIN + '" max="' + PROOF_FS_MAX + '" step="1" value="' + reviewFontSize() + '" aria-label="审阅正文字号">' +
        '<b id="waiProofFsVal">' + reviewFontSize() + 'px</b>' +
      '</label>' +
      '<span class="wai-sp" style="flex:1"></span>' +
      '<button type="button" class="wai-btn mini" data-wai="proof-accept-all">采纳全部可改行</button>' +
      '<button type="button" class="wai-btn mini" data-wai="proof-reject-all">全部拒绝</button>' +
      '<span class="wai-note" id="waiAccCount"></span>' +
      '</div>';

    /* 行列表（v6.14：超长文稿按 viewLimit 分段渲染，避免一次插入上千～上万行 DOM） */
    var rows = '';
    var lines = REVIEW.lines;
    var limit = Math.max(1, parseInt(run.viewLimit, 10) || REVIEW_ROW_PAGE);
    var listed = 0, built = 0;
    for (var i = 0; i < lines.length; i++) {
      var ln = i + 1, raw = lines[i], it = run.itemsByLine[ln];
      if (!it && !run.showAll) continue;
      if (!it) {
        if (!trim(raw)) continue;
        listed++;
        if (built >= limit) continue;
        built++;
        rows += '<div class="wai-drow unchanged" data-drow="' + ln + '"><span></span><span class="ln">' + ln + '</span><div class="wai-dcol">' + esc(raw) + '</div></div>';
        continue;
      }
      listed++;
      if (built >= limit) continue;
      built++;
      if (it.status === 'blocked') {
        rows += '<div class="wai-drow blocked"><span></span><span class="ln">' + ln + '</span><div class="wai-dcol">' + esc(raw) + '</div><div class="wai-dcol new">（未应用）</div>' +
          '<div class="wai-dreason">已拦截：' + esc(it.reason || '未通过本机校验') + '</div></div>';
        continue;
      }
      var d = diffHTML(it.old, it.new);
      var acc = !!run.decisions[ln];
      var editing = !!(REVIEW.edit && REVIEW.edit.line === ln);
      var cmpOn = editing && !!REVIEW.edit.cmp;
      if (editing) {
        rows += '<div class="wai-drow changed editing' + (it.label_changed ? ' labelwarn' : '') + '" data-drow="' + ln + '">' +
          '<input type="checkbox" class="wai-chk wai-accept-chk" data-wai-line="' + ln + '"' + (acc ? ' checked' : '') + ' title="勾选＝采纳这一行">' +
          '<span class="ln">' + ln + '</span>' +
          '<div class="wai-dcol old">' + d.left + '</div>' +
          '<div class="wai-edit-wrap">' +
            (it.label_changed ? '<div class="wai-dlabelwarn" style="grid-column:auto;margin:0 0 6px"><span class="wai-lbltag">⚠ 发言人标签有改动</span><span class="wai-lblchg">' + esc(labelChangeText(it)) + '</span><span>保存前可在文本框里直接改回原标签</span></div>' : '') +
            '<textarea class="wai-ta wai-edit-ta" id="waiEditText" spellcheck="false" placeholder="在这里人工修改这一行的最终文本…">' + esc(REVIEW.edit.value) + '</textarea>' +
            '<div class="wai-edit-bar">' +
              '<button type="button" class="wai-btn primary mini" data-wai="edit-save" data-line="' + ln + '">保存修改</button>' +
              '<button type="button" class="wai-btn mini" data-wai="edit-cancel" data-line="' + ln + '">取消</button>' +
              '<button type="button" class="wai-btn mini" data-wai="edit-reset" data-line="' + ln + '">恢复 AI 原文</button>' +
              '<button type="button" class="wai-btn mini' + (cmpOn ? ' primary' : '') + '" data-wai="edit-cmp" data-line="' + ln + '">' + (cmpOn ? '收起对比原文' : '对比原文') + '</button>' +
              '<span class="wai-note">窗口已自动放大；人工修改按原样应用，单行不能换行（Ctrl+Enter 保存）</span>' +
            '</div>' +
            (cmpOn ? proofCompareHTML(ln, REVIEW.edit.value) : '') +
            (REVIEW.edit.error ? '<div class="wai-err">' + esc(REVIEW.edit.error) + '</div>' : '') +
          '</div>' +
        '</div>';
        continue;
      }
      rows += '<div class="wai-drow changed' + (acc ? '' : ' rej') + (it.label_changed ? ' labelwarn' : '') + '" data-drow="' + ln + '">' +
        '<input type="checkbox" class="wai-chk wai-accept-chk" data-wai-line="' + ln + '"' + (acc ? ' checked' : '') + ' title="勾选＝采纳这一行">' +
        '<span class="ln">' + ln + '</span>' +
        '<div class="wai-dcol old">' + d.left + '</div>' +
        '<div class="wai-dcol new">' + d.right + '</div>' +
        '<div style="display:flex;flex-direction:column;gap:4px;align-items:flex-end">' +
          '<button type="button" class="wai-btn mini" data-wai="edit-open" data-line="' + ln + '" title="人工修改这一行的最终文本并采纳">人工修改</button>' +
          '<button type="button" class="wai-btn mini" data-wai="refine-open" data-line="' + ln + '">追问改写</button>' +
          (it.label_changed ? '<button type="button" class="wai-btn mini" data-wai="edit-restore-label" data-line="' + ln + '" title="去掉 AI 对行首标签的改动，保留正文修改">恢复原标签</button>' : '') +
        '</div>' +
        (it.label_changed ? '<div class="wai-dlabelwarn"><span class="wai-lbltag">⚠ 发言人标签有改动</span><span class="wai-lblchg">' + esc(labelChangeText(it)) + '</span><span>已列入审阅（默认勾选），请人工复核后再采纳</span></div>' : '') +
        (it.manual ? '<div style="grid-column:2/-1"><span class="wai-edited-tag">已人工修改 · 应用按修改后文本</span></div>' : '') +
        (REVIEW.refine && REVIEW.refine.line === ln ? refineRowHTML(ln) : '') +
        '</div>';
    }
    if (!listed) rows = '<div class="wai-empty">这份稿子没有可显示的改动。可以切回上一步换渠道或调整话术再校一遍。</div>';
    else if (listed > built) {
      rows += '<div class="wai-morebar" id="waiMoreBar" style="display:flex;gap:8px;align-items:center;justify-content:center;padding:10px 8px;border-top:1px dashed rgba(127,127,127,.35);flex-wrap:wrap">' +
        '<span class="wai-note">已显示 ' + built + ' / 共 ' + listed + ' 行' + (listed > REVIEW_ALL_CAP ? '（长文分段渲染，避免一次塞入过多界面元素）' : '') + '</span>' +
        '<button type="button" class="wai-btn mini" data-wai="proof-more">再显示 ' + Math.min(REVIEW_ROW_PAGE, listed - built) + ' 行</button>' +
        (listed <= REVIEW_ALL_CAP ? '<button type="button" class="wai-btn mini" data-wai="proof-more-all">显示全部 ' + listed + ' 行</button>' : '') +
        '</div>';
    }
    body += '<div class="wai-difflist" id="waiDiffList">' + rows + '</div>';

    /* 底部 */
    var accN = acceptedCount(run);
    var isBatch = !!REVIEW.batchItemId;
    var backBtn = isBatch
      ? '<button type="button" class="wai-btn" data-wai="proof-return-batch">← 返回队列</button>'
      : '<button type="button" class="wai-btn" data-wai="proof-back">换设置重校</button>';
    var foot = backBtn +
      '<button type="button" class="wai-btn" data-wai="proof-close">' + (isBatch ? '关闭（暂存）' : '取消') + '</button><span class="wai-sp"></span>' +
      '<span class="wai-note" id="waiApplyHint">' + (accN ? '将生成新标签「' + esc(proofBaseName(REVIEW.fileName) + '（AI校对稿）.txt') + '」，原稿保留' : '未采纳任何改动') + '</span>' +
      '<button type="button" class="wai-btn primary" data-wai="proof-apply"' + (accN ? '' : ' disabled') + '>生成校对稿标签（' + accN + ' 行）</button>';
    var title = isBatch ? '批量校对审阅' : (REVIEW.mode === 'import' ? 'AI 校对后导入 · 审阅' : 'AI 校对当前稿件 · 审阅');
    var sub = REVIEW.fileName + ' · ' + run.provider_name + ' / ' + run.model + (isBatch ? ' · 结果已存于队列缓存' : '');
    m.innerHTML = proofModalFrame(title, sub, body, foot);
    updateReviewCounts(m);
    applyProofWindowState();
  }
  function refineRowHTML(line) {
    var r = REVIEW.refine;
    return '<div class="wai-refine" data-refine-line="' + line + '">' +
      '<input class="wai-input" id="waiRefineInput" placeholder="对第 ' + line + ' 行继续提要求，例如：再口语一点 / 缩短一半 / 保留「XX」" value="' + esc(r.instruction || '') + '"' + (r.busy ? ' disabled' : '') + '>' +
      '<button type="button" class="wai-btn primary mini" data-wai="refine-run"' + (r.busy ? ' disabled' : '') + '>' + (r.busy ? '改写中…' : '让 AI 再改') + '</button>' +
      '<button type="button" class="wai-btn mini" data-wai="refine-cancel">收起</button>' +
      (r.error ? '<span class="wai-err">' + esc(r.error) + '</span>' : '') + '</div>';
  }
  function updateReviewCounts(m) {
    var run = activeRun(); if (!run) return;
    var el = document.getElementById('waiAccCount');
    var accN = acceptedCount(run), rejN = rejectedCount(run), blkN = blockedCount(run), manN = manualCount(run), lblN = labelChangedCount(run);
    if (el) el.textContent = '采纳 ' + accN + ' · 拒绝 ' + rejN + ' · 拦截 ' + blkN + (lblN ? ' · 标签改动待复核 ' + lblN : '') + (manN ? ' · 人工改 ' + manN : '');
    var hint = document.getElementById('waiApplyHint');
    if (hint) hint.textContent = accN ? ('将生成新标签「' + proofBaseName(REVIEW.fileName) + '（AI校对稿）.txt」，原稿保留') : '未采纳任何改动';
    var btn = m.querySelector('[data-wai="proof-apply"]');
    if (btn) { btn.disabled = !accN; btn.textContent = '生成校对稿标签（' + accN + ' 行）'; }
    if (run.itemsByLine) {
      Object.keys(run.decisions).forEach(function (ln) {
        var row = m.querySelector('[data-drow="' + ln + '"]');
        if (row) row.classList.toggle('rej', !run.decisions[ln]);
      });
    }
  }
  function applyProofReview() {
    if (!REVIEW || REVIEW.phase !== 'review') return;
    var run = activeRun(); if (!run || !run.result) return;
    var lines = REVIEW.lines.slice();
    var n = 0;
    Object.keys(run.itemsByLine).forEach(function (k) {
      var it = run.itemsByLine[k];
      if (it.status === 'ok' && run.decisions[it.line]) { lines[it.line - 1] = it.new; n++; }
    });
    if (!n) { toast('还没有采纳任何改动', 'warn'); return; }
    var finalText = lines.join('\n');
    var base = proofBaseName(REVIEW.fileName);
    var newName = base + '（AI校对稿）.txt';
    var h = host(); if (typeof h.importBatch !== 'function') { toast('导入入口不可用', 'warn'); return; }
    var cacheKey = REVIEW.cacheKey, batchId = REVIEW.batchItemId || '', isBatch = !!batchId;
    var manN = manualCount(run);
    try {
      h.importBatch([{ name: newName, text: finalText, heads: REVIEW.mode === 'import' ? REVIEW.heads : [] }], true);
      if (cacheKey) proofCacheRemove(cacheKey);
      else { var still = proofCacheFindDoc(REVIEW.fileName, REVIEW.rawText); if (still) proofCacheRemove(still.key); }
      var item = batchId && QUEUE ? queueFind(batchId) : null;
      if (item) {
        var totalN = (item.progress && item.progress.total) || (item.progress && item.progress.done) || 1;
        item.status = 'applied'; item.appliedAt = Date.now(); item.result = null; item.error = '';
        item.progress = { stage: '已应用', done: totalN, total: totalN };
        if (item.cacheKey && item.cacheKey !== cacheKey) proofCacheRemove(item.cacheKey);
        item.cacheKey = '';
        item.appliedStats = { accepted: n, manual: manN };
      }
      toast('已生成校对稿标签：' + newName + '（采纳 ' + n + ' 行' + (manN ? ' · 人工修改 ' + manN + ' 行' : '') + ' · 原稿保留）' + (isBatch ? ' · 队列继续' : ''));
      scheduleWorkspaceSave(300);
      closeProofModal();
      if (isBatch) openBatchQueue();
    } catch (e) { toast('生成校对稿失败：' + ((e && e.message) || e), 'warn'); }
  }

  function saveManualEdit() {
    if (!REVIEW || !REVIEW.edit) return;
    var run = activeRun(); if (!run) return;
    var ln = REVIEW.edit.line, it = run.itemsByLine[ln];
    if (!it || it.status !== 'ok') { REVIEW.edit = null; renderProofReviewKeepScroll(ln, true); return; }
    var ta = document.getElementById('waiEditText');
    var val = String(ta ? ta.value : REVIEW.edit.value).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!trim(val)) { REVIEW.edit.value = val; REVIEW.edit.error = '内容不能为空；如不想采用这一行，请取消勾选或点「全部拒绝」。'; renderProofReviewKeepScroll(ln, true); return; }
    if (val.indexOf('\n') >= 0) { REVIEW.edit.value = val; REVIEW.edit.error = '单行修改不能包含换行（否则行号会错位），请合并为一行后再保存。'; renderProofReviewKeepScroll(ln, true); return; }
    if (it._aiNew === undefined) it._aiNew = it.new;
    it.new = val;
    it.manual = (val !== it._aiNew);
    syncItemLabelState(it);
    run.decisions[ln] = true;
    REVIEW.edit = null; REVIEW.refine = null;
    scheduleWorkspaceSave(500);
    renderProofReviewKeepScroll(ln, true);
    toast('第 ' + ln + ' 行已人工修改并勾选采纳');
  }

  async function startRefine() {
    if (!REVIEW || !REVIEW.refine) return;
    var run = activeRun(); if (!run) return;
    var inp = document.getElementById('waiRefineInput');
    var instruction = trim(inp && inp.value);
    if (!instruction) { REVIEW.refine.error = '请先写这一行想怎么改'; renderProofReviewKeepScroll(REVIEW.refine.line, true); return; }
    REVIEW.refine.instruction = instruction; REVIEW.refine.error = ''; REVIEW.refine.busy = true;
    var line = REVIEW.refine.line;
    renderProofReviewKeepScroll(line, true);
    var rawOld = REVIEW.lines[line - 1];
    var it = run.itemsByLine[line];
    var cur = it && it.status === 'ok' ? it.new : rawOld;
    var S = REVIEW.setup_snapshot || REVIEW.setup;
    var a = api(); if (!a) return;
    var payload = {
      scope: 'refine', provider_id: run.provider_id, model: run.model, old: rawOld, current: cur, instruction: instruction,
      redact: !!S.redact, redact_types: S.redact_types || [], redact_custom: S.redact_custom || '', protect_terms: S.protect_terms || ''
    };
    try {
      var r = await a.ai_task_start(payload);
      if (!r || r.ok === false) throw new Error(backendError(r, '启动追问失败'));
      var jobId = r.job_id;
      var poll = async function () {
        if (!REVIEW || !REVIEW.refine || REVIEW.refine.line !== line) return;
        var q = await a.ai_task_poll(jobId);
        if (!q || q.ok === false) { REVIEW.refine.busy = false; REVIEW.refine.error = backendError(q, '任务丢失'); renderProofReviewKeepScroll(line, true); return; }
        if (q.status === 'running' || q.status === 'queued') { REVIEW.refineTimer = setTimeout(poll, 350); return; }
        if (q.status === 'done' && q.result) {
          var res = q.result;
          if (res.new === cur) { REVIEW.refine.busy = false; REVIEW.refine.error = 'AI 没有再改动（可能已满足要求）'; renderProofReviewKeepScroll(line, true); return; }
          run.itemsByLine[line] = { line: line, old: rawOld, new: res.new, status: 'ok', _aiNew: res.new, label_changed: !!res.label_changed, label_from: res.label_from || '', label_to: res.label_to || '' };
          run.decisions[line] = true;
          REVIEW.refine = null;
          scheduleWorkspaceSave(500);
          renderProofReviewKeepScroll(line, true);
          toast('第 ' + line + ' 行已更新（勾选为采纳）');
        } else {
          REVIEW.refine.busy = false; REVIEW.refine.error = q.error || '追问失败'; renderProofReviewKeepScroll(line, true);
        }
      };
      poll();
    } catch (e) { REVIEW.refine.busy = false; REVIEW.refine.error = (e && e.message) || '追问失败'; renderProofReviewKeepScroll(line, true); }
  }

  function onProofClick(ev) {
    if (!REVIEW) return;
    var btn = ev.target.closest ? ev.target.closest('[data-wai]') : null;
    if (!btn) return;
    var act = btn.getAttribute('data-wai');
    if (act === 'proof-close') { closeProofWithConfirm(); return; }
    if (act === 'proof-min') { REVIEW.uiMin = true; applyProofWindowState(); return; }
    if (act === 'proof-max') { REVIEW.uiMax = !REVIEW.uiMax; applyProofWindowState(); return; }
    if (act === 'goto-ai-settings') { closeProofModal(); if (host().openSettings) host().openSettings('ai'); return; }
    if (act === 'proof-start') { startProofread(); return; }
    if (act === 'proof-cancel') { cancelProofWithConfirm(); return; }
    if (act === 'proof-retry') { retryProofFailed(); return; }
    if (act === 'proof-continue-trial') { continueProofTrial(); return; }
    if (act === 'proof-partial') { finishProofPartial(); return; }
    if (act === 'proof-cache-open') {
      var ce = proofCacheFindDoc(REVIEW.fileName, REVIEW.rawText);
      if (ce) loadCachedReview(ce, { text: REVIEW.rawText, lines: REVIEW.lines, heads: REVIEW.heads || [], fileName: REVIEW.fileName, mode: REVIEW.mode }); else toast('缓存已不存在', 'info');
      return;
    }
    if (act === 'proof-cache-discard') {
      var ce2 = proofCacheFindDoc(REVIEW.fileName, REVIEW.rawText);
      if (ce2) proofCacheRemove(ce2.key);
      renderProofAll(); toast('已忽略这份缓存，重新校对会重新调用 AI');
      return;
    }
    if (act === 'proof-return-batch') { closeProofModal(); if (QUEUE) openBatchQueue(); return; }
    if (act === 'proof-more' || act === 'proof-more-all') {
      var runMore = activeRun(); if (!runMore) return;
      var oldTop = 0;
      var mEl = document.getElementById('waiProofMask');
      var sc = mEl ? mEl.querySelector('.wai-bd') : null;
      if (sc) oldTop = sc.scrollTop;
      if (act === 'proof-more') runMore.viewLimit = (parseInt(runMore.viewLimit, 10) || REVIEW_ROW_PAGE) + REVIEW_ROW_PAGE;
      else runMore.viewLimit = Math.max(REVIEW_ALL_CAP, REVIEW.lines.length);
      renderProofReview(mEl);
      var sc2 = mEl ? mEl.querySelector('.wai-bd') : null;
      if (sc2) sc2.scrollTop = oldTop;
      return;
    }
    if (act === 'proof-tab') { syncProofSetup(); var idx = parseInt(btn.getAttribute('data-idx'), 10) || 0; REVIEW.active = idx; REVIEW.refine = null; REVIEW.edit = null; renderProofAll(); return; }
    if (act === 'proof-back') { syncProofSetup(); REVIEW.phase = 'setup'; REVIEW.error = ''; REVIEW.refine = null; REVIEW.edit = null; renderProofAll(); return; }
    if (act === 'proof-accept-all') { var run = activeRun(); if (run) { Object.keys(run.itemsByLine).forEach(function (k) { var it = run.itemsByLine[k]; if (it.status === 'ok') run.decisions[it.line] = true; }); REVIEW.edit = null; scheduleWorkspaceSave(500); renderProofAllKeepScroll(0); } return; }
    if (act === 'proof-reject-all') { var run2 = activeRun(); if (run2) { Object.keys(run2.itemsByLine).forEach(function (k) { var it = run2.itemsByLine[k]; if (it.status === 'ok') run2.decisions[it.line] = false; }); REVIEW.edit = null; scheduleWorkspaceSave(500); renderProofAllKeepScroll(0); } return; }
    if (act === 'proof-reject-label') {
      var runRl = activeRun(); if (!runRl) return;
      var rlN = 0;
      Object.keys(runRl.itemsByLine).forEach(function (k) { var it = runRl.itemsByLine[k]; if (it && it.status === 'ok' && it.label_changed) { runRl.decisions[it.line] = false; rlN++; } });
      REVIEW.edit = null; scheduleWorkspaceSave(500); renderProofAllKeepScroll(0);
      toast(rlN ? ('已取消勾选 ' + rlN + ' 行标签改动（可随时重新勾选）') : '没有待处理的标签改动行', 'info');
      return;
    }
    if (act === 'proof-strip-label') {
      var runSl = activeRun(); if (!runSl) return;
      var keepN = 0, dropN = 0;
      Object.keys(runSl.itemsByLine).sort(function (a, b) { return (+a) - (+b); }).forEach(function (k) {
        var it = runSl.itemsByLine[k];
        if (it && it.status === 'ok' && it.label_changed) { if (stripLabelChange(runSl, it)) keepN++; else dropN++; }
      });
      REVIEW.edit = null; scheduleWorkspaceSave(500); renderProofAllKeepScroll(0);
      toast(keepN || dropN ? ('已恢复原标签并保留正文修改：' + keepN + ' 行' + (dropN ? '；另有 ' + dropN + ' 行去掉标签改动后与原文相同，已从建议中移除' : '')) : '没有待处理的标签改动行', 'info');
      return;
    }
    if (act === 'edit-restore-label') {
      var lrl = parseInt(btn.getAttribute('data-line'), 10);
      var runSr = activeRun(); var itSr = runSr && runSr.itemsByLine[lrl];
      if (!itSr || itSr.status !== 'ok' || !itSr.label_changed) return;
      var kept = stripLabelChange(runSr, itSr);
      REVIEW.edit = null; scheduleWorkspaceSave(500); renderProofAllKeepScroll(lrl);
      toast(kept ? ('第 ' + lrl + ' 行已恢复原标签并保留正文修改（仍勾选采纳）') : ('第 ' + lrl + ' 行去掉标签改动后与原文相同，已从建议中移除'), 'info');
      return;
    }
    if (act === 'proof-apply') { applyProofReview(); return; }
    if (act === 'edit-cmp') {
      if (!REVIEW || !REVIEW.edit) return;
      var cln = parseInt(btn.getAttribute('data-line'), 10) || REVIEW.edit.line;
      var taC = document.getElementById('waiEditText');
      var curC = taC ? taC.value : (REVIEW.edit.value || '');
      REVIEW.edit.value = curC;
      var oldPanel = document.getElementById('waiCmpPanel');
      if (oldPanel) {
        if (oldPanel.parentNode) oldPanel.parentNode.removeChild(oldPanel);
        REVIEW.edit.cmp = false;
        var cBtns = document.querySelectorAll('#waiProofMask [data-wai="edit-cmp"]');
        for (var ci = 0; ci < cBtns.length; ci++) { cBtns[ci].textContent = '对比原文'; cBtns[ci].classList.remove('primary'); }
        if (taC) { try { taC.focus({ preventScroll: true }); } catch (eC) { taC.focus(); } }
      } else {
        var ebar = document.querySelector('#waiProofMask .wai-edit-bar');
        if (ebar && ebar.parentNode) {
          var ctmp = document.createElement('div'); ctmp.innerHTML = proofCompareHTML(cln, curC);
          var cfresh = ctmp.firstChild;
          if (cfresh) ebar.parentNode.insertBefore(cfresh, ebar.nextSibling);
          REVIEW.edit.cmp = true;
          var cBtns2 = document.querySelectorAll('#waiProofMask [data-wai="edit-cmp"]');
          for (var cj = 0; cj < cBtns2.length; cj++) { cBtns2[cj].textContent = cj === 0 ? '收起对比原文' : '收起对比'; cBtns2[cj].classList.toggle('primary', cj === 0); }
        }
        if (taC) { var scC = proofScrollContainer(document.getElementById('waiProofMask')); var topC = scC ? scC.scrollTop : 0; try { taC.focus({ preventScroll: true }); } catch (eC2) { taC.focus(); } if (scC) scC.scrollTop = topC; }
      }
      return;
    }
    if (act === 'edit-open') {
      syncProofSetup();
      var eln = parseInt(btn.getAttribute('data-line'), 10);
      var erun = activeRun(); var eit = erun && erun.itemsByLine[eln];
      if (!eit || eit.status !== 'ok') return;
      REVIEW.edit = { line: eln, value: eit.new, error: '', cmp: false };
      REVIEW.refine = null;
      REVIEW.uiMax = true; /* 人工修改自动放大窗口 */
      renderProofReviewKeepScroll(eln, true);
      var eta = document.getElementById('waiEditText');
      if (eta) {
        var scO = proofScrollContainer(document.getElementById('waiProofMask'));
        var topO = scO ? scO.scrollTop : 0;
        try { eta.focus({ preventScroll: true }); } catch (e3) { eta.focus(); }
        if (scO) scO.scrollTop = topO;
        try { eta.selectionStart = eta.selectionEnd = eta.value.length; eta.scrollTop = eta.scrollHeight; } catch (e2) { /* 忽略 */ }
      }
      return;
    }
    if (act === 'edit-save') { saveManualEdit(); return; }
    if (act === 'edit-cancel') { var elcn = REVIEW.edit ? REVIEW.edit.line : (parseInt(btn.getAttribute('data-line'), 10) || 0); REVIEW.edit = null; renderProofReviewKeepScroll(elcn, true); return; }
    if (act === 'edit-reset') {
      var rln = parseInt(btn.getAttribute('data-line'), 10);
      var rrun = activeRun(); var rit = rrun && rrun.itemsByLine[rln];
      if (!rit) return;
      var ai = rit._aiNew !== undefined ? rit._aiNew : rit.new;
      var rcmp = !!(REVIEW.edit && REVIEW.edit.cmp);
      REVIEW.edit = { line: rln, value: ai, error: '', cmp: rcmp };
      renderProofReviewKeepScroll(rln, true);
      var rta = document.getElementById('waiEditText');
      if (rta) { var scR = proofScrollContainer(document.getElementById('waiProofMask')); var topR = scR ? scR.scrollTop : 0; try { rta.focus({ preventScroll: true }); } catch (e4) { rta.focus(); } if (scR) scR.scrollTop = topR; }
      toast('已填入第 ' + rln + ' 行的 AI 原文，点「保存修改」后生效');
      return;
    }
    if (act === 'refine-open') {
      syncProofSetup();
      var line = parseInt(btn.getAttribute('data-line'), 10);
      REVIEW.edit = null;
      REVIEW.refine = { line: line, instruction: '', error: '', busy: false };
      renderProofReviewKeepScroll(line, true);
      var inp = document.getElementById('waiRefineInput');
      if (inp) { var scI = proofScrollContainer(document.getElementById('waiProofMask')); var topI = scI ? scI.scrollTop : 0; try { inp.focus({ preventScroll: true }); } catch (e5) { inp.focus(); } if (scI) scI.scrollTop = topI; }
      return;
    }
    if (act === 'refine-cancel') { syncProofSetup(); var rcln = REVIEW.refine ? REVIEW.refine.line : 0; REVIEW.refine = null; renderProofReviewKeepScroll(rcln, true); return; }
    if (act === 'refine-run') { startRefine(); return; }
  }
  function onProofChange(ev) {
    if (!REVIEW) return;
    var t = ev.target; if (!t || !t.getAttribute) return;
    if (t.id === 'waiProofFs') { setReviewFontSize(t.value); return; }
    if (t.id === 'waiProofProv') {
      var p = findProvider(t.value); var md = document.getElementById('waiProofModel');
      if (p && md) { md.value = modelOf(p); var dl = document.getElementById('waiProofModels'); if (dl) dl.innerHTML = (p.models || []).map(function (m) { return '<option value="' + esc(m) + '"></option>'; }).join(''); }
      syncProofSetup(); REVIEW._pfKey = ''; refreshProofPreflight(); return;
    }
    if (t.id === 'waiProofProv2') {
      var p2 = findProvider(t.value); var md2 = document.getElementById('waiProofModel2');
      if (p2 && md2) { md2.value = modelOf(p2); var dl2 = document.getElementById('waiProofModels2'); if (dl2) dl2.innerHTML = (p2.models || []).map(function (m) { return '<option value="' + esc(m) + '"></option>'; }).join(''); }
      syncProofSetup(); REVIEW._pfKey = ''; refreshProofPreflight(); return;
    }
    if (t.id === 'waiProofRedact' || t.id === 'waiProofRedactCustom' || (t.getAttribute && t.getAttribute('data-wai-ref') === 'rtype')) {
      syncProofSetup(); REVIEW._pfKey = ''; refreshProofPreflight(); return;
    }
    if (t.id === 'waiProofCompare') {
      var row = document.getElementById('waiProofCompareRow'); if (row) row.style.display = t.checked ? '' : 'none';
      var trEl = document.getElementById('waiProofTrial');
      if (trEl) { if (t.checked) trEl.checked = false; trEl.disabled = !!t.checked; }
      syncProofSetup(); REVIEW._pfKey = ''; refreshProofPreflight(); return;
    }
    if (t.id === 'waiProofChunk') { syncProofSetup(); REVIEW._pfKey = ''; renderProofAll(); return; }
    if (t.id === 'waiProofConc') { syncProofSetup(); renderProofAll(); return; }
    if (REVIEW.phase === 'review') {
      if (t.id === 'waiProofShowAll') { syncProofSetup(); var run = activeRun(); if (run) { run.showAll = !!t.checked; renderProofReviewKeepScroll(0); } return; }
      if (t.classList && t.classList.contains('wai-accept-chk')) {
        var run2 = activeRun(); var ln = parseInt(t.getAttribute('data-wai-line'), 10);
        if (run2) { run2.decisions[ln] = !!t.checked; updateReviewCounts(document.getElementById('waiProofMask')); scheduleWorkspaceSave(600); }
        return;
      }
    }
    syncProofSetup();
  }

/* ================================================================ v6.12 批量校对队列 + 缓存容器 + 后台运行 */
  function ensureQueue() {
    if (QUEUE) return QUEUE;
    var usable = usableProviders(); var p = defaultProvider(usable); var st = (BOOT && BOOT.settings) || {};
    QUEUE = {
      items: [], seq: 0, running: false, paused: false, pauseSource: '', pauseReason: '',
      activeId: '', blockedId: '', timer: null, _polling: false, modalOn: false, uiMax: false, uiMin: false,
      settings: {
        provider_id: p ? p.id : '', model: modelOf(p), template_id: 'tpl_proof_basic', instruction: '',
        redact: st.redact !== false, redact_types: (st.redact_types || ['phone', 'idcard', 'bankcard', 'email']).slice(),
        redact_custom: st.redact_custom || '', protect_terms: st.protect_terms || '',
        chunk_chars: st.chunk_chars || 3000, max_retries: st.max_retries != null ? st.max_retries : 2,
        chunk_concurrency: st.chunk_concurrency != null ? Math.max(1, Math.min(3, parseInt(st.chunk_concurrency, 10) || 2)) : 2
      }
    };
    return QUEUE;
  }
  function queueFind(id) {
    if (!QUEUE || !id) return null;
    for (var i = 0; i < QUEUE.items.length; i++) if (QUEUE.items[i].id === id) return QUEUE.items[i];
    return null;
  }
  function queueActiveItem() { return QUEUE && QUEUE.activeId ? queueFind(QUEUE.activeId) : null; }
  function queueItemActiveBusy(it) { return !!(it && (it.status === 'starting' || it.status === 'running' || it.status === 'paused' || it.status === 'waiting_network')); }
  function queuePendingCount() {
    if (!QUEUE) return 0;
    return QUEUE.items.filter(function (it) { return it.status === 'waiting' || it.status === 'starting' || it.status === 'running' || it.status === 'paused' || it.status === 'waiting_network'; }).length;
  }
  function queueSummaryShort() {
    if (!QUEUE) return { title: '批量校对', sub: '' };
    var items = QUEUE.items, n = items.length;
    var cachedN = items.filter(function (it) { return it.status === 'cached'; }).length;
    var waitingN = items.filter(function (it) { return it.status === 'waiting'; }).length;
    var appliedN = items.filter(function (it) { return it.status === 'applied'; }).length;
    var errorN = items.filter(function (it) { return it.status === 'error'; }).length;
    var active = queueActiveItem();
    var title = '批量校对 · ' + appliedN + '/' + n + ' 已应用';
    var sub = '';
    if (!n) return { title: title, sub: '空队列 · 点击还原窗口' };
    if (active && (active.status === 'starting' || active.status === 'running')) {
      var p = active.progress || {};
      sub = '正在校对：' + active.name + ' · ' + (p.stage || '处理中') + (p.total ? ' ' + (p.done || 0) + '/' + p.total + ' 批' : '') +
        (active.startedAt ? ' · 已用 ' + fmtElapsed(proofRunElapsedSec(active)) + ' · 当前等待 ' + fmtElapsed(proofRunWaitSec(active)) : '');
    } else if (active && (active.status === 'paused' || active.status === 'waiting_network')) {
      var p2 = active.progress || {};
      sub = (active.status === 'waiting_network' ? '等待网络：' : (active.finishRequested ? '整理已完成部分：' : '已暂停：')) + active.name +
        (p2.total ? ' · 已完成 ' + (p2.done || 0) + '/' + p2.total + ' 批' : '');
    } else if (QUEUE.running && !QUEUE.paused) sub = '队列依次校对中';
    else if (QUEUE.paused && waitingN) sub = '队列已暂停 · 等待 ' + waitingN + ' 份';
    else if (cachedN) sub = '待审阅 ' + cachedN + ' 份' + (waitingN ? ' · 等待 ' + waitingN + ' 份' : '') + ' · 点击查看';
    else if (waitingN) sub = '等待开始 · ' + waitingN + ' 份';
    else if (errorN) sub = '有 ' + errorN + ' 份失败待处理';
    else sub = '共 ' + n + ' 份 · 点击还原窗口';
    if (QUEUE.modalOn && !QUEUE.uiMin) sub = '共 ' + n + ' 份';
    return { title: title, sub: sub };
  }

  function setupBatchMask() {
    ensureCss();
    var m = document.getElementById('waiBatchMask');
    if (m) return m;
    m = document.createElement('div'); m.className = 'wwmask wai-mask'; m.id = 'waiBatchMask';
    m.style.zIndex = '349';
    document.body.appendChild(m);
    m.addEventListener('click', onBatchClick);
    m.addEventListener('change', onBatchChange);
    m.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); closeBatchWithConfirm(); }
    });
    return m;
  }
  function batchModalFrame(body, foot) {
    return '<div class="wai-box wai-batchbox" role="dialog" aria-modal="true" aria-label="批量校对队列">' +
      '<div class="wai-hd"><h4>批量校对队列</h4><small>多份稿件依次校对 · 结果自动暂存缓存容器 · 可后台运行</small><span class="wai-sp"></span>' +
      '<div class="wai-wbtns">' +
        '<button type="button" class="wai-wbtn" data-wai="batch-min" title="最小化到后台（队列继续运行）">—</button>' +
        '<button type="button" class="wai-wbtn" data-wai="batch-max" title="最大化窗口">⤢</button>' +
        '<button type="button" class="wai-wbtn close" data-wai="batch-close" title="关闭窗口（后台继续）">✕</button>' +
      '</div></div>' +
      '<div class="wai-bd">' + body + '</div>' +
      '<div class="wai-ft">' + foot + '</div></div>';
  }
  function openBatchQueue() {
    ensureCss();
    if (!api()) { toast('AI 功能需要在桌面版中使用', 'warn'); return; }
    ensureBoot().then(function () {
      ensureQueue();
      var usable = usableProviders(); var S = QUEUE.settings;
      if (usable.length && !usable.some(function (p) { return p.id === S.provider_id; })) {
        var p = defaultProvider(usable); S.provider_id = p ? p.id : ''; S.model = modelOf(p);
      }
      if (usable.length && !S.model) S.model = modelOf(usable.filter(function (p) { return p.id === S.provider_id; })[0] || usable[0]);
      setupBatchMask();
      QUEUE.uiMin = false; QUEUE.modalOn = true;
      TAB_PICK.tabs = null; TAB_PICK.rows = []; TAB_PICK.sel = {};
      tabPickReload(false);
      var m = document.getElementById('waiBatchMask');
      m.classList.remove('wai-minimized'); m.classList.add('on');
      renderBatchAll();
      bindBatchCfg();
    }).catch(function (e) { toast((e && e.message) || '读取 AI 配置失败', 'warn'); });
  }
  function hideBatchModal() {
    var m = document.getElementById('waiBatchMask');
    if (m) { m.classList.remove('on'); m.classList.remove('wai-minimized'); }
    if (QUEUE) { QUEUE.modalOn = false; QUEUE.uiMin = false; }
    updateCapsules();
  }
  function applyBatchWindowState() {
    var m = document.getElementById('waiBatchMask');
    if (m && QUEUE) {
      var box = m.querySelector('.wai-box');
      if (box) box.classList.toggle('wai-max', !!QUEUE.uiMax);
      var mx = m.querySelector('[data-wai="batch-max"]');
      if (mx) { mx.textContent = QUEUE.uiMax ? '⤡' : '⤢'; mx.title = QUEUE.uiMax ? '还原窗口' : '最大化窗口'; }
      m.classList.toggle('wai-minimized', !!QUEUE.uiMin);
    }
    updateCapsules();
  }
  async function closeBatchWithConfirm() {
    if (!QUEUE) return;
    var waitingN = QUEUE.items.filter(function (it) { return it.status === 'waiting' || it.status === 'starting' || it.status === 'running' || it.status === 'paused' || it.status === 'waiting_network'; }).length;
    var cachedN = QUEUE.items.filter(function (it) { return it.status === 'cached'; }).length;
    var activeNow = !!(QUEUE.running || QUEUE.activeId);
    if (waitingN || cachedN) {
      var st1 = [];
      if (waitingN) st1.push((activeNow ? '进行中/等待中 ' : '等待校对 ') + waitingN + ' 份');
      if (cachedN) st1.push('待审阅缓存 ' + cachedN + ' 份');
      var msg1 = '批量队列里还有未完成/未审阅的内容（' + st1.join('，') + '）。关闭窗口后' +
        (activeNow ? '队列继续在后台依次校对，' : '队列状态会保留，') +
        '缓存结果不会丢失；可点右下角任务胶囊或「文件 → 批量校对队列…」重新打开。任务检查点、待审阅缓存与队列已自动保存到本机 AI 工作区。';
      var ok = await doubleConfirm(
        { title: '关闭批量校对窗口？', msg: msg1, ok: '关闭窗口', cancel: '返回', danger: false },
        { title: '再次确认关闭批量校对窗口', msg: '确定关闭窗口？' + (activeNow ? '后台队列会继续运行，不会中断；' : '') + (cachedN ? '待审阅结果仍留在缓存容器中；' : '') + '本机 AI 工作区已保存队列、缓存与检查点，之后重新打开软件也能恢复。', ok: '确认关闭', cancel: '留在窗口', danger: false }
      );
      if (!ok) return;
    }
    hideBatchModal();
  }
  function bindBatchCfg() {
    var m = document.getElementById('waiBatchMask'); if (!m || !QUEUE) return;
    var pv = $('#waiBatchProv', m), md = $('#waiBatchModel', m);
    if (pv && md && !md.getAttribute('data-bound')) {
      md.setAttribute('data-bound', '1');
      md.addEventListener('input', syncBatchSettings);
    }
  }
  function syncBatchSettings() {
    if (!QUEUE) return; var m = document.getElementById('waiBatchMask'); if (!m) return;
    var S = QUEUE.settings;
    var pv = $('#waiBatchProv', m); if (pv) S.provider_id = pv.value;
    var md = $('#waiBatchModel', m); if (md) S.model = trim(md.value);
    var tp = $('#waiBatchTpl', m); if (tp) S.template_id = tp.value;
    var rd = $('#waiBatchRedact', m); if (rd) S.redact = !!rd.checked;
  }
  function onBatchChange(ev) {
    if (!QUEUE) return;
    var t = ev.target; if (!t) return;
    /* v6.22：当前标签页选择列表的勾选/全选 */
    if (t.id === 'waiTabPickAll') {
      if (t.checked) tabPickEligible().forEach(function (r) { TAB_PICK.sel[r.id] = true; });
      else TAB_PICK.sel = {};
      updateTabPickDom();
      return;
    }
    if (t.hasAttribute && t.hasAttribute('data-wai-tabpick')) {
      var tid = String(t.value || '');
      var row = null;
      (TAB_PICK.rows || []).forEach(function (r) { if (r.id === tid) row = r; });
      if (!row || row.block) { updateTabPickDom(); return; }
      if (t.checked) TAB_PICK.sel[tid] = true; else delete TAB_PICK.sel[tid];
      updateTabPickDom();
      return;
    }
    if (!t.id) return;
    if (t.id === 'waiBatchProv') {
      var p = findProvider(t.value); var md = document.getElementById('waiBatchModel');
      if (p && md) { md.value = modelOf(p); var dl = document.getElementById('waiBatchModels'); if (dl) dl.innerHTML = (p.models || []).map(function (m) { return '<option value="' + esc(m) + '"></option>'; }).join(''); }
      syncBatchSettings(); return;
    }
    syncBatchSettings();
  }
  function batchStatusInfo(it, idx) {
    var prog = it.progress || { stage: '', done: 0, total: 0, failed: 0, current: '' };
    var doneN = prog.done || 0, totalN = prog.total || 0;
    var pct = totalN > 0 ? Math.min(100, Math.round(doneN * 100 / totalN)) : 0;
    var modelTxt = (it.providerName ? it.providerName + ' / ' : '') + (it.model || '');
    var baseStat = '约 ' + (it.chars || 0) + ' 字 · ' + (it.lines || 0) + ' 行（非空 ' + (it.nonEmpty || 0) + ' 行）';
    if (it.status === 'waiting') {
      return {
        tag: '<span class="wai-tag gray">等待中</span>', pct: 0,
        stat: baseStat + ' · 预计 ' + Math.max(1, Math.ceil((it.chars || 1) / ((QUEUE.settings.chunk_chars) || 3000))) + ' 批',
        sub: '等待前面的稿件完成；也可以点「移除」。',
        actions: '<button type="button" class="wai-btn mini" data-wai="batch-remove" data-qid="' + esc(it.id) + '">移除</button>'
      };
    }
    if (it.status === 'starting' || it.status === 'running') {
      pct = it.status === 'starting' ? 4 : Math.max(4, pct);
      return {
        tag: '<span class="wai-tag">' + (it.status === 'starting' ? '提交中' : '校对中') + '</span>', pct: pct,
        stat: (prog.stage || (it.status === 'starting' ? '提交任务' : '处理中')) + (totalN ? ' · 已完成 ' + doneN + '/' + totalN + ' 批' : '') + (it.startedAt ? ' · 已用时 ' + fmtElapsed(proofRunElapsedSec(it)) + ' · 当前等待 ' + fmtElapsed(proofRunWaitSec(it)) : '') + (modelTxt ? ' · ' + modelTxt : ''),
        sub: (doneN ? '已完成 ' + doneN + ' 批已实时保留；' : '') + (prog.failed ? '有 ' + prog.failed + ' 批失败重试中；' : '') + (prog.current ? prog.current : '等待模型返回…'),
        actions: '<button type="button" class="wai-btn mini" data-wai="batch-remove" data-qid="' + esc(it.id) + '">移除并取消</button>'
      };
    }
    if (it.status === 'paused' || it.status === 'waiting_network') {
      pct = totalN > 0 ? Math.round(doneN * 100 / totalN) : 0;
      var net = it.status === 'waiting_network';
      var failedN = prog.failed || (it.failedChunks ? it.failedChunks.length : 0);
      return {
        tag: '<span class="wai-tag warn">' + (it.finishRequested ? '整理已完成部分' : (net ? '等待网络' : '已暂停')) + '</span>', pct: pct,
        stat: (totalN ? '已完成 ' + doneN + '/' + totalN + ' 批已保留' : '已完成批次已保留') + (failedN ? ' · 失败 ' + failedN + ' 批' : '') + (modelTxt ? ' · ' + modelTxt : ''),
        sub: (it.finishRequested ? '正在用已完成批次整理审阅结果，未完成行保持原样…' : (net ? '网络暂时不可用，恢复后自动续跑；也可以点「重试未完成批次」或「查看已完成部分」。' : '可点「重试未完成批次」只补跑剩余批次，或点「查看已完成部分」先审阅；也可以跳过此项。')) + (it.error ? '（' + it.error + '）' : ''),
        actions: (it.finishRequested ? '' :
          '<button type="button" class="wai-btn mini primary" data-wai="batch-item-retry" data-qid="' + esc(it.id) + '">重试未完成批次</button>' +
          '<button type="button" class="wai-btn mini" data-wai="batch-item-partial" data-qid="' + esc(it.id) + '"' + (it.canPartial ? '' : ' disabled') + '>查看已完成部分</button>' +
          '<button type="button" class="wai-btn mini" data-wai="batch-item-skip" data-qid="' + esc(it.id) + '">跳过此项</button>') +
          '<button type="button" class="wai-btn mini" data-wai="batch-remove" data-qid="' + esc(it.id) + '">移除</button>'
      };
    }
    if (it.status === 'cached') {
      var run0 = it.runs && it.runs[0]; var st0 = (run0 && run0.result && run0.result.stats) || {};
      var manN = manualCount(run0);
      return {
        tag: '<span class="wai-tag green">待审阅 · 已缓存</span>', pct: 100,
        stat: baseStat + ' · 建议修改 ' + (st0.changed || 0) + ' 行' + (manN ? ' · 人工改 ' + manN + ' 行' : '') + ' · 缓存于 ' + nowTime(it.finishedAt || it.addedAt),
        sub: '结果已暂存在缓存容器，不会重复调用 AI；可逐行审阅、人工修改确认后再生成标签。',
        actions: '<button type="button" class="wai-btn mini primary" data-wai="batch-review" data-qid="' + esc(it.id) + '">查看 / 审阅</button>' +
          '<button type="button" class="wai-btn mini" data-wai="batch-rerun" data-qid="' + esc(it.id) + '">重新校对</button>' +
          '<button type="button" class="wai-btn mini" data-wai="batch-remove" data-qid="' + esc(it.id) + '">移除</button>'
      };
    }
    if (it.status === 'error') {
      return {
        tag: '<span class="wai-tag red">失败</span>', pct: 0,
        stat: baseStat + (modelTxt ? ' · ' + modelTxt : ''),
        sub: (it.error || '任务失败') + '；修复问题后可点「重试」重新校对这一份。',
        actions: '<button type="button" class="wai-btn mini primary" data-wai="batch-item-retry-error" data-qid="' + esc(it.id) + '">重试</button>' +
          '<button type="button" class="wai-btn mini" data-wai="batch-remove" data-qid="' + esc(it.id) + '">移除</button>'
      };
    }
    if (it.status === 'applied') {
      var aps = it.appliedStats || {};
      return {
        tag: '<span class="wai-tag green">已应用</span>', pct: 100,
        stat: baseStat + (aps.accepted ? ' · 采纳 ' + aps.accepted + ' 行' : '') + (aps.manual ? ' · 人工改 ' + aps.manual + ' 行' : '') + (it.appliedAt ? ' · ' + nowTime(it.appliedAt) : ''),
        sub: '已生成「' + proofBaseName(it.name) + '（AI校对稿）.txt」新标签，原稿保留。',
        actions: '<button type="button" class="wai-btn mini" data-wai="batch-remove" data-qid="' + esc(it.id) + '">移除记录</button>'
      };
    }
    // skipped / cancelled / unknown
    return {
      tag: '<span class="wai-tag gray">' + (it.status === 'skipped' ? '已跳过' : '未完成') + '</span>', pct: 0,
      stat: baseStat,
      sub: it.error || '该份未完成校对，不影响队列里的其他稿件。',
      actions: '<button type="button" class="wai-btn mini" data-wai="batch-requeue" data-qid="' + esc(it.id) + '">重新加入</button>' +
        '<button type="button" class="wai-btn mini" data-wai="batch-remove" data-qid="' + esc(it.id) + '">移除</button>'
    };
  }
  function batchRowHTML(it, idx) {
    var info = batchStatusInfo(it, idx);
    return '<div class="wai-qitem ' + esc(it.status) + '" data-qid="' + esc(it.id) + '">' +
      '<div class="wai-qidx">' + (idx + 1) + '</div>' +
      '<div class="wai-qmain">' +
        '<div class="wai-qtitle"><span>' + esc(it.name) + '</span><span data-qtag>' + info.tag + '</span><span class="sub">' + esc((it.providerName ? it.providerName + ' / ' : '') + (it.model || '')) + '</span></div>' +
        '<div class="wai-qbar"><i style="width:' + (info.pct || 0) + '%"></i></div>' +
        '<div class="wai-qstat">' + esc(info.stat) + '</div>' +
        '<div class="wai-qsub">' + esc(info.sub) + '</div>' +
      '</div>' +
      '<div class="wai-qacts">' + info.actions + '</div>' +
      '</div>';
  }
  function batchListHTML() {
    if (!QUEUE || !QUEUE.items.length) {
      return '<div class="wai-qempty">队列还是空的。<br>1）从上方「当前打开的标签页」勾选一份或多份（点「全选」可全勾），再点「添加所选」加入队列；也可以点「＋ 添加文件…（可多选）」选本地 txt / md / docx；<br>2）点「开始队列」，按顺序逐份校对；<br>3）每份校对完成后自动进入缓存容器，可随时点「查看 / 审阅」逐行确认、人工修改，再生成校对稿标签。</div>';
    }
    return QUEUE.items.map(function (it, i) { return batchRowHTML(it, i); }).join('');
  }
  function renderBatchAll() {
    var m = document.getElementById('waiBatchMask'); if (!m || !QUEUE) return;
    var S = QUEUE.settings, usable = usableProviders();
    if (usable.length) {
      var p1 = usable.filter(function (p) { return p.id === S.provider_id; })[0] || usable[0];
      S.provider_id = p1.id; if (!trim(S.model)) S.model = modelOf(p1);
    }
    var pcur = usable.filter(function (p) { return p.id === S.provider_id; })[0] || usable[0] || null;
    var tplOpts = (BOOT.templates || []).map(function (t) {
      return '<option value="' + esc(t.id) + '"' + (t.id === S.template_id ? ' selected' : '') + '>' + esc(t.name) + (t.builtin ? '' : '（自定义）') + '</option>';
    }).join('');
    var cfg = '<div class="wai-batchcfg">' +
      '<label class="wai-lab"><span>渠道（队列统一使用）</span><select class="wai-sel" id="waiBatchProv">' + (usable.length ? optionProviders(S.provider_id, true) : '<option value="">（未配置渠道）</option>') + '</select></label>' +
      '<label class="wai-lab"><span>模型</span><input class="wai-input" id="waiBatchModel" list="waiBatchModels" value="' + esc(S.model || '') + '"></label>' +
      '<label class="wai-lab"><span>话术模板</span><select class="wai-sel" id="waiBatchTpl">' + tplOpts + '</select></label>' +
      '<label class="wai-chk" style="padding-bottom:6px"><input type="checkbox" id="waiBatchRedact"' + (S.redact ? ' checked' : '') + '>发送前脱敏</label>' +
      '</div>' + datalistModels('waiBatchModels', (pcur && pcur.models) || []) +
      '<div class="wai-qmeta" style="margin-top:7px">每批 ' + (parseInt(S.chunk_chars, 10) || 3000) + ' 字 · 每批失败自动重试 ' + (S.max_retries != null ? S.max_retries : 2) + ' 次 · 单稿并发 ' + (Math.max(1, Math.min(3, parseInt(S.chunk_concurrency, 10) || 2))) + ' 批（批次并发可在「AI 助手」设置调整） · 沿用「AI 助手」的脱敏类型/敏感词/禁改词 · 队列按单模型依次校对（双模型对比请用单篇校对） · 队列与缓存自动保存到本机 AI 工作区，重启可恢复</div>';
    if (!usable.length) cfg += '<div class="wai-callout warn" style="margin-top:8px">还没有可用的 AI 渠道，请先到「设置 → AI 助手 → 服务渠道」添加并测试连接。</div>';
    var cachedN = proofCacheCount();
    var cacheBar = '<div class="wai-cachebar" style="margin-top:10px;margin-bottom:4px"><div class="main"><b id="waiBatchCacheCount">缓存容器：' + cachedN + ' 份未确认结果</b><br>AI 已生成但还没审阅完的结果会自动暂存到这里（保存在本机 AI 工作区，退出软件后可恢复）；再次添加同一份稿子会直接复用，不会重复调用。关闭或最小化窗口后队列继续在后台运行。</div><div class="acts"><button type="button" class="wai-btn mini" id="waiBatchClearCacheBtn" data-wai="batch-clear-cache" style="' + (cachedN ? '' : 'display:none') + '">清空缓存</button></div></div>';
    var bar = '<div class="wai-bbatchbar">' +
      '<button type="button" class="wai-btn primary" data-wai="batch-add-files">＋ 添加文件…（可多选）</button>' +
      '<button type="button" class="wai-btn" data-wai="batch-add-current">＋ 添加当前稿件</button>' +
      '<span class="wai-sp" style="flex:1"></span>' +
      '<button type="button" class="wai-btn primary" id="waiBatchStartBtn" data-wai="batch-start">开始队列</button>' +
      '<button type="button" class="wai-btn" id="waiBatchPauseBtn" data-wai="batch-pause" style="display:none">暂停队列</button>' +
      '<button type="button" class="wai-btn primary" id="waiBatchContinueBtn" data-wai="batch-continue" style="display:none">继续队列</button>' +
      '<button type="button" class="wai-btn" data-wai="batch-clear-done" title="从列表移除已应用/已跳过的记录（不影响已生成标签）">清空已完成</button>' +
      '</div>';
    var body = cfg + cacheBar + bar + tabPickHTML() + '<div class="wai-qlist" id="waiBatchList">' + batchListHTML() + '</div>';
    var foot = '<span class="wai-qmeta" id="waiBatchSummary"></span><span id="waiBatchRunStatus" class="wai-runstatus" style="display:none"></span><span class="wai-sp"></span>' +
      (usable.length ? '' : '<button type="button" class="wai-btn" data-wai="batch-goto-settings">去 AI 设置</button>') +
      '<button type="button" class="wai-btn" data-wai="batch-min">最小化到后台</button>' +
      '<button type="button" class="wai-btn" data-wai="batch-close">关闭窗口</button>';
    m.innerHTML = batchModalFrame(body, foot);
    QUEUE.items.forEach(function (it, i) {
      var row = m.querySelector('.wai-qitem[data-qid="' + it.id + '"]');
      if (row) {
        var info = batchStatusInfo(it, i);
        row.setAttribute('data-sig', [it.status, info.pct || 0, info.stat, info.sub, info.tag, info.actions].join('|'));
      }
    });
    bindBatchCfg();
    updateTabPickDom();
    updateBatchSummaryDom();
    applyBatchWindowState();
    ensureLiveStatusTicker();
  }
  function updateBatchRow(it) {
    var m = document.getElementById('waiBatchMask'); if (!m || !QUEUE) return;
    var idx = QUEUE.items.indexOf(it); if (idx < 0) return;
    var list = m.querySelector('#waiBatchList'); if (!list) return;
    var row = list.querySelector('.wai-qitem[data-qid="' + it.id + '"]');
    if (!row) { list.innerHTML = batchListHTML(); return; }
    var info = batchStatusInfo(it, idx);
    var sig = [it.status, info.pct || 0, info.stat, info.sub, info.tag, info.actions].join('|');
    if (row.getAttribute('data-sig') === sig) return;
    row.setAttribute('data-sig', sig);
    row.className = 'wai-qitem ' + it.status;
    var bar = row.querySelector('.wai-qbar i'); if (bar) bar.style.width = (info.pct || 0) + '%';
    var tag = row.querySelector('[data-qtag]'); if (tag) tag.innerHTML = info.tag;
    var stat = row.querySelector('.wai-qstat'); if (stat) stat.textContent = info.stat;
    var sub = row.querySelector('.wai-qsub'); if (sub) sub.textContent = info.sub;
    var acts = row.querySelector('.wai-qacts'); if (acts) acts.innerHTML = info.actions;
    var pSub = row.querySelector('.wai-qtitle .sub'); if (pSub) pSub.textContent = (it.providerName ? it.providerName + ' / ' : '') + (it.model || '');
  }
  function updateBatchSummaryDom() {
    if (!QUEUE) return;
    var m = document.getElementById('waiBatchMask');
    if (!m) { updateCapsules(); return; }
    var counts = { waiting: 0, starting: 0, running: 0, paused: 0, waiting_network: 0, cached: 0, error: 0, skipped: 0, applied: 0 };
    QUEUE.items.forEach(function (it) { counts[it.status] = (counts[it.status] || 0) + 1; });
    var sum = m.querySelector('#waiBatchSummary');
    if (sum) sum.textContent = '共 ' + QUEUE.items.length + ' 份 · 等待 ' + (counts.waiting || 0) + ' · 校对中 ' + ((counts.starting || 0) + (counts.running || 0)) + ' · 待审阅 ' + (counts.cached || 0) + ' · 已应用 ' + (counts.applied || 0) + ' · 失败 ' + (counts.error || 0) + ((counts.skipped) ? ' · 跳过 ' + counts.skipped : '');
    var active = queueActiveItem(); var activeBusy = queueItemActiveBusy(active);
    var waitingN = counts.waiting || 0;
    var usable = usableProviders().length > 0;
    var startBtn = m.querySelector('#waiBatchStartBtn'), pauseBtn = m.querySelector('#waiBatchPauseBtn'), contBtn = m.querySelector('#waiBatchContinueBtn');
    if (startBtn) {
      startBtn.style.display = (!QUEUE.running && !QUEUE.paused && waitingN > 0) ? '' : 'none';
      startBtn.disabled = !usable;
    }
    if (pauseBtn) pauseBtn.style.display = (QUEUE.running && !QUEUE.paused && (activeBusy || waitingN > 0)) ? '' : 'none';
    if (contBtn) {
      contBtn.style.display = (QUEUE.paused && (waitingN > 0 || activeBusy)) ? '' : 'none';
      contBtn.disabled = (!usable && !activeBusy);
      contBtn.textContent = QUEUE.pauseSource === 'user' ? '继续队列' : '继续队列';
    }
    var cc = proofCacheCount();
    var cEl = m.querySelector('#waiBatchCacheCount'); if (cEl) cEl.textContent = '缓存容器：' + cc + ' 份未确认结果';
    var cBtn = m.querySelector('#waiBatchClearCacheBtn'); if (cBtn) cBtn.style.display = cc ? '' : 'none';
    updateQueueRunStatusDom();
    updateCapsules();
  }

  async function addBatchFiles() {
    var h = host();
    if (typeof h.pickFilesForAi !== 'function') { toast('当前环境不支持文件选择', 'warn'); return; }
    if (!api()) { toast('AI 功能需要在桌面版中使用', 'warn'); return; }
    try { await ensureBoot(); } catch (e) { toast((e && e.message) || '读取 AI 配置失败', 'warn'); return; }
    var fs = await h.pickFilesForAi(true);
    if (!fs || !fs.length) return;
    addBatchDocs(fs, 'files');
  }
  function addBatchDocs(fs, source) {
    ensureQueue();
    var added = 0, errs = [], dup = 0, cachedHit = 0;
    (fs || []).forEach(function (f) {
      var name = f.name || '未命名稿件.txt';
      if (f.error) { errs.push(name + '：' + f.error); return; }
      if (/\.json$/i.test(name)) { errs.push(name + '：工作副本 JSON 不能直接批量校对，请先打开后添加当前稿件'); return; }
      var text = String(f.text == null ? '' : f.text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      if (!trim(text)) { errs.push(name + '：文件里没有可校对的文字'); return; }
      var dk = docIdentity(name, text);
      var exists = QUEUE.items.some(function (it) { return it.docKey === dk && it.status !== 'applied' && it.status !== 'skipped'; });
      if (exists) { dup++; return; }
      if (QUEUE.items.length >= 100) { errs.push(name + '：队列最多 100 份'); return; }
      var st = proofStatsText(text);
      var ce = proofCacheFindDoc(name, text);
      var item = {
        id: 'q' + (++QUEUE_SEQ), name: name, text: text, heads: Array.isArray(f.heads) ? f.heads.slice(0) : [],
        docKey: dk, chars: st.chars, lines: st.lines, nonEmpty: st.nonEmpty,
        status: ce ? 'cached' : 'waiting', error: '', cacheKey: ce ? ce.key : '', jobId: '',
        settings: ce ? JSON.parse(JSON.stringify(ce.settings || {})) : null, runs: ce ? ce.runs : [], result: null,
        progress: ce ? { stage: '待审阅（已缓存）', done: 1, total: 1, failed: 0, current: '' }
          : { stage: '等待中', done: 0, total: Math.max(1, Math.ceil((st.chars || 1) / (QUEUE.settings.chunk_chars || 3000))), failed: 0, current: '' },
        failedChunks: [], canRetry: false, canPartial: false, finishRequested: false, attempts: 0,
        addedAt: Date.now(), startedAt: 0, finishedAt: ce ? (ce.savedAt || Date.now()) : 0, duration_ms: 0, appliedAt: 0,
        appliedStats: null, model: ce && ce.settings ? (ce.settings.model || '') : '', providerName: '', source: source || 'files', final: ce ? true : false
      };
      if (ce) {
        item.runs.forEach(function (r) { initReviewRun(r); });
        ce.batchItemId = item.id; ce.mode = 'batch'; ce.fileName = name;
        var pobj = findProvider((ce.settings && ce.settings.provider_id) || ''); if (pobj) item.providerName = pobj.name || '';
        cachedHit++;
      }
      QUEUE.items.push(item);
      added++;
    });
    if (added) toast('已加入队列 ' + added + ' 份' + (cachedHit ? '（其中 ' + cachedHit + ' 份命中缓存，无需重跑）' : ''));
    if (dup) toast('已跳过 ' + dup + ' 份重复稿件（队列里已有相同名称和内容的稿子）', 'info');
    if (errs.length) toast('有 ' + errs.length + ' 份未加入：' + errs[0] + (errs.length > 1 ? ' 等' : ''), 'warn');
    if (added || errs.length || dup) { scheduleWorkspaceSave(500); renderBatchAll(); }
  }
  function addBatchCurrent() {
    var info = null;
    try { info = host().getCurrentText ? host().getCurrentText() : null; } catch (e) { info = null; }
    if (!info || !trim(info.text)) { toast('当前稿件没有可校对的文字', 'warn'); return; }
    var nm = info.name || '当前稿件.txt'; if (!/\.[^.\\/]+$/.test(nm)) nm += '.txt';
    addBatchDocs([{ name: nm, text: String(info.text), heads: [] }], 'current');
  }

  /* ================================================================ v6.22 当前打开的标签页选择列表（勾选 + 全选，选中的才进队列） */
  function tabPickStatusLabel(st) {
    var map = {
      waiting: '等待中', starting: '提交中', running: '校对中', paused: '已暂停', waiting_network: '等待网络',
      cached: '待审阅', error: '失败待处理', cancelled: '未完成', skipped: '已跳过'
    };
    return map[st] || st || '已在队列';
  }
  function tabPickNormalizeName(nm) {
    var n = String(nm == null || nm === '' ? '未命名标签' : nm);
    if (!/\.[^.\\/]+$/.test(n)) n += '.txt';
    return n;
  }
  function tabPickFetchTabs() {
    var h = host(); var arr = [];
    try {
      if (typeof h.listTabsForAi === 'function') arr = h.listTabsForAi() || [];
      else if (typeof h.getCurrentText === 'function') {
        var cur = h.getCurrentText();
        if (cur && trim(cur.text)) arr = [{ id: '__current__', name: cur.name || '当前稿件', active: true, text: cur.text }];
      }
    } catch (e) { arr = []; }
    var out = [], seen = {};
    (arr || []).forEach(function (t, i) {
      if (!t || typeof t !== 'object') return;
      var id = String(t.id || ('t' + i));
      if (seen[id]) id = id + '_' + i;
      seen[id] = 1;
      var name = tabPickNormalizeName(t.name || t.title || ('标签页 ' + (i + 1)));
      var text = String(t.text == null ? '' : t.text).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      out.push({ id: id, name: name, active: !!t.active, text: text });
    });
    return out;
  }
  function tabPickSnapshot() {
    if (!TAB_PICK.tabs) TAB_PICK.tabs = tabPickFetchTabs();
    var queued = {}, applied = {};
    (QUEUE ? QUEUE.items : []).forEach(function (it) {
      if (!it || !it.docKey) return;
      if (it.status === 'applied') applied[it.docKey] = 1;
      else if (it.status !== 'skipped') queued[it.docKey] = it.status;
    });
    var rows = (TAB_PICK.tabs || []).map(function (t) {
      var empty = !trim(t.text);
      var dk = empty ? '' : docIdentity(t.name, t.text);
      var block = '';
      if (empty) block = '无文字，不加入';
      else if (queued[dk]) block = '已在队列 · ' + tabPickStatusLabel(queued[dk]);
      return {
        id: t.id, name: t.name, active: !!t.active, text: t.text, empty: empty, dk: dk,
        block: block, applied: !!(dk && applied[dk]),
        stats: empty ? null : proofStatsText(t.text)
      };
    });
    TAB_PICK.rows = rows;
    /* 只保留仍然可添加的勾选项：已在队列/空稿自动取消勾选 */
    var clean = {};
    rows.forEach(function (r) { if (!r.block && TAB_PICK.sel[r.id]) clean[r.id] = true; });
    TAB_PICK.sel = clean;
    return rows;
  }
  function tabPickReload(keepSel) {
    var prev = keepSel ? (TAB_PICK.sel || {}) : null;
    TAB_PICK.tabs = tabPickFetchTabs();
    TAB_PICK.sel = {};
    var rows = tabPickSnapshot();
    if (prev) {
      rows.forEach(function (r) { if (!r.block && prev[r.id]) TAB_PICK.sel[r.id] = true; });
    } else {
      /* 首次打开默认勾选当前标签（若当前标签可添加）；其它标签不默认勾选，避免误加 */
      var act = rows.filter(function (r) { return r.active && !r.block; })[0];
      if (act) TAB_PICK.sel[act.id] = true;
    }
    return rows;
  }
  function tabPickEligible() {
    return (TAB_PICK.rows || []).filter(function (r) { return !r.block; });
  }
  function tabPickSelectedRows() {
    return tabPickEligible().filter(function (r) { return !!TAB_PICK.sel[r.id]; });
  }
  function updateTabPickDom() {
    var m = document.getElementById('waiBatchMask'); if (!m) return;
    var rows = TAB_PICK.rows || [];
    var elig = tabPickEligible();
    var selRows = tabPickSelectedRows();
    var selN = selRows.length, totalElig = elig.length;
    var all = m.querySelector('#waiTabPickAll');
    if (all) {
      all.disabled = !totalElig;
      all.checked = totalElig > 0 && selN === totalElig;
      try { all.indeterminate = selN > 0 && selN < totalElig; } catch (e) {}
      var allLab = all.closest ? all.closest('label') : null;
      if (allLab) allLab.classList.toggle('disabled', !totalElig);
    }
    var add = m.querySelector('#waiTabPickAdd');
    if (add) { add.disabled = selN <= 0; add.textContent = selN > 0 ? ('添加所选（' + selN + '）') : '添加所选'; }
    var cnt = m.querySelector('#waiTabPickCount');
    if (cnt) {
      cnt.textContent = '已选 ' + selN + ' 个 · 可添加 ' + totalElig + ' 个' +
        (rows.length > totalElig ? '（共 ' + rows.length + ' 个，已排除空稿和已在队列的）' : '');
    }
    var rowEls = m.querySelectorAll('.wai-tabpick-row');
    Array.prototype.forEach.call(rowEls, function (rowEl) {
      var id = rowEl.getAttribute('data-tabpick-id');
      var r = null;
      for (var i = 0; i < rows.length; i++) if (rows[i].id === id) { r = rows[i]; break; }
      if (!r) return;
      var inp = rowEl.querySelector('input[data-wai-tabpick]');
      var on = !r.block && !!TAB_PICK.sel[r.id];
      if (inp) inp.checked = on;
      rowEl.classList.toggle('on', on);
    });
  }
  function tabPickHTML() {
    var rows = tabPickSnapshot();
    var eligN = rows.filter(function (r) { return !r.block; }).length;
    var hd = '<div class="wai-tabpick-hd">' +
      '<b>当前打开的标签页 <span style="font-weight:400;color:var(--t-dim,#8fa9bc)">（共 ' + rows.length + ' 个）</span></b>' +
      '<span class="wai-qmeta">勾选后点右侧「添加所选」才会进入队列，可单选或多选</span>' +
      '<span class="wai-sp"></span>' +
      '<label class="wai-chk wai-tabpick-all' + (eligN ? '' : ' disabled') + '" title="全选/取消全选可添加的标签页"><input type="checkbox" id="waiTabPickAll"' + (eligN ? '' : ' disabled') + '>全选</label>' +
      '<button type="button" class="wai-btn mini" data-wai="batch-tabs-refresh" title="重新读取当前所有标签页">刷新</button>' +
      '<button type="button" class="wai-btn mini primary" data-wai="batch-tabs-add" id="waiTabPickAdd" disabled>添加所选</button>' +
      '</div>';
    var list;
    if (!rows.length) {
      list = '<div class="wai-tabpick-empty">没有读到已打开的标签页。可以点「刷新」，或继续用「＋ 添加文件…」加入本地文件。</div>';
    } else {
      list = '<div class="wai-tabpick-list" id="waiTabPickList" role="group" aria-label="当前打开的标签页">' + rows.map(function (r) {
        var checked = !r.block && !!TAB_PICK.sel[r.id];
        var meta = r.stats ? ('约 ' + r.stats.chars + ' 字 · ' + r.stats.lines + ' 行（非空 ' + r.stats.nonEmpty + ' 行）') : '没有可校对的文字';
        var tags = (r.active ? '<span class="wai-tabpick-badge">当前标签</span>' : '') +
          (r.block ? '<span class="wai-tabpick-st">' + esc(r.block) + '</span>' : (r.applied ? '<span class="wai-tabpick-st applied">已应用过 · 可再次添加</span>' : ''));
        return '<label class="wai-tabpick-row' + (checked ? ' on' : '') + (r.block ? ' disabled' : '') + '" data-tabpick-id="' + esc(r.id) + '">' +
          '<input type="checkbox" data-wai-tabpick="1" value="' + esc(r.id) + '"' + (checked ? ' checked' : '') + (r.block ? ' disabled' : '') + '>' +
          '<span class="wai-tabpick-main">' +
            '<div class="wai-tabpick-name">' + esc(r.name) + tags + '</div>' +
            '<div class="wai-tabpick-meta">' + esc(meta) + '</div>' +
          '</span></label>';
      }).join('') + '</div>';
    }
    var ft = '<div class="wai-tabpick-ft"><span class="wai-qmeta" id="waiTabPickCount"></span></div>';
    return '<div class="wai-tabpick" id="waiTabPick">' + hd + list + ft + '</div>';
  }
  function tabPickAdd() {
    if (!QUEUE) return;
    /* 点击添加前再取一次最新标签正文，并按 id 保留已勾选项；只有勾选的才会进入队列 */
    tabPickReload(true);
    var docs = tabPickSelectedRows().map(function (r) { return { name: r.name, text: r.text, heads: [] }; });
    if (!docs.length) { toast('请先勾选要加入队列的标签页', 'warn'); renderBatchAll(); return; }
    TAB_PICK.sel = {};
    addBatchDocs(docs, 'tabs');
  }
  function tabPickRefresh() {
    tabPickReload(true);
    renderBatchAll();
    var n = (TAB_PICK.rows || []).length;
    var eligN = tabPickEligible().length;
    toast('已刷新标签页列表：共 ' + n + ' 个，可添加 ' + eligN + ' 个' + (n > eligN ? '（空稿/已在队列的已排除）' : ''), 'info');
  }

  function queueEnsureTimer(ms) {
    if (!QUEUE) return;
    if (QUEUE.timer) return;
    QUEUE.timer = setTimeout(function () { QUEUE.timer = null; queueTick(); }, ms || 240);
  }
  function queueClearTimer() { if (QUEUE && QUEUE.timer) { clearTimeout(QUEUE.timer); QUEUE.timer = null; } }
  function queueStart() {
    ensureQueue();
    if (!api()) { toast('AI 功能需要在桌面版中使用', 'warn'); return; }
    var usable = usableProviders();
    if (!usable.length) { toast('还没有可用的 AI 渠道，请先到「设置 → AI 助手」添加', 'warn'); return; }
    syncBatchSettings();
    var S = QUEUE.settings;
    if (usable.length && !S.model) S.model = modelOf(defaultProvider(usable));
    if (!trim(S.model)) { toast('请填写模型名', 'warn'); return; }
    if (QUEUE.running && !QUEUE.paused) { toast('队列正在依次校对中', 'info'); return; }
    var waitingN = QUEUE.items.filter(function (it) { return it.status === 'waiting'; }).length;
    var active = queueActiveItem();
    if (!waitingN && !active) { toast('没有等待校对的稿件，请先添加文件', 'info'); return; }
    QUEUE.paused = false; QUEUE.pauseSource = ''; QUEUE.pauseReason = '';
    QUEUE.running = true; queueClearTimer();
    if (!QUEUE.activeId) queueStartNext(); else queueEnsureTimer(60);
    ensureLiveStatusTicker();
    updateBatchSummaryDom(); updateCapsules();
  }
  function queuePause() {
    if (!QUEUE) return;
    QUEUE.paused = true; QUEUE.pauseSource = 'user';
    scheduleWorkspaceSave(400);
    toast('已暂停队列：当前正在校对的稿件会继续完成，之后不再启动下一份');
    updateBatchSummaryDom(); updateCapsules();
  }
  function queueContinue() {
    if (!QUEUE) return;
    syncBatchSettings();
    var active = queueActiveItem();
    /* v6.22 修复：点「继续队列」一律先解除暂停（含用户暂停/网络暂停/恢复暂停），
       否则当前项处于暂停状态时点继续只重试了当前项、QUEUE.paused 仍是 true，队列不会接着往下跑 */
    QUEUE.paused = false; QUEUE.pauseSource = ''; QUEUE.pauseReason = ''; QUEUE.blockedId = '';
    scheduleWorkspaceSave(400);
    if (active && (active.status === 'paused' || active.status === 'waiting_network') && active.jobId && active.canRetry !== false) {
      QUEUE.running = true;
      Promise.resolve(queueRetryItem(active)).then(function (ok) {
        if (!QUEUE) return;
        if (ok) { if (!QUEUE.paused) queueEnsureTimer(60); }
        else {
          QUEUE.running = false; QUEUE.paused = true; QUEUE.pauseSource = 'item'; QUEUE.blockedId = active.id;
          updateBatchSummaryDom(); updateCapsules();
        }
      }, function () {
        if (!QUEUE) return;
        QUEUE.running = false; QUEUE.paused = true; QUEUE.pauseSource = 'item'; QUEUE.blockedId = active.id;
        updateBatchSummaryDom(); updateCapsules();
      });
      updateBatchSummaryDom(); updateCapsules();
      return;
    }
    QUEUE.running = true; queueClearTimer();
    if (!QUEUE.activeId) queueStartNext(); else queueEnsureTimer(60);
    ensureLiveStatusTicker();
    updateBatchSummaryDom(); updateCapsules();
  }
  function queueStartNext() {
    if (!QUEUE || !QUEUE.running || QUEUE.paused || QUEUE.activeId) return;
    var next = QUEUE.items.filter(function (it) { return it.status === 'waiting'; })[0];
    if (!next) { QUEUE.running = false; updateBatchSummaryDom(); updateCapsules(); return; }
    queueStartItem(next);
  }
  async function queueStartItem(item) {
    if (!QUEUE || !item) return;
    var S = QUEUE.settings || {}; var usable = usableProviders();
    if (!usable.length) {
      toast('没有可用的 AI 渠道，请先到「设置 → AI 助手」添加', 'warn');
      QUEUE.running = false; QUEUE.paused = true; QUEUE.pauseSource = 'error'; QUEUE.pauseReason = '没有可用的 AI 渠道';
      updateBatchSummaryDom(); return;
    }
    if (!S.provider_id || !usable.some(function (p) { return p.id === S.provider_id; })) {
      var p0 = defaultProvider(usable); S.provider_id = p0 ? p0.id : ''; S.model = modelOf(p0);
    }
    if (!trim(S.model)) { toast('请填写模型名', 'warn'); return; }
    S.chunk_chars = Math.max(800, Math.min(8000, parseInt(S.chunk_chars, 10) || 3000));
    var mr = parseInt(S.max_retries, 10); S.max_retries = isNaN(mr) ? 2 : Math.max(0, Math.min(5, mr));
    var ccr = parseInt(S.chunk_concurrency, 10); S.chunk_concurrency = isNaN(ccr) ? 2 : Math.max(1, Math.min(3, ccr));
    /* 命中缓存容器直接复用，避免重复消耗 */
    var exactKey = proofCacheKey(item.name, item.text, S);
    var ce = proofCacheFindKey(exactKey) || proofCacheFindDoc(item.name, item.text);
    if (ce && ce.runs && ce.runs.length) {
      item.settings = JSON.parse(JSON.stringify(ce.settings || S));
      item.model = (item.settings && item.settings.model) || S.model;
      var cpo = findProvider((item.settings && item.settings.provider_id) || S.provider_id) || {};
      item.providerName = cpo.name || '';
      item.runs = ce.runs; item.runs.forEach(initReviewRun);
      item.cacheKey = ce.key; item.result = null; item.error = '';
      item.status = 'cached'; item.finishedAt = ce.savedAt || Date.now(); item.final = true;
      ce.batchItemId = item.id; ce.mode = 'batch'; ce.fileName = item.name;
      var cstats = (item.runs[0] && item.runs[0].result && item.runs[0].result.stats) || {};
      var ctot = cstats.chunks || 1;
      item.progress = { stage: '待审阅（已缓存）', done: ctot, total: ctot, failed: 0, current: '' };
      if (QUEUE.activeId === item.id) QUEUE.activeId = '';
      scheduleWorkspaceSave(400);
      updateBatchRow(item); updateBatchSummaryDom();
      toast('队列命中缓存：' + item.name + '（不重复调用 AI）');
      if (QUEUE.running && !QUEUE.paused) queueEnsureTimer(30);
      return;
    }
    item.status = 'starting'; item.error = ''; item.jobId = ''; item.runs = []; item.result = null;
    item.canRetry = false; item.canPartial = false; item.finishRequested = false; item.finishedAt = 0; item.duration_ms = 0;
    item.startedAt = Date.now(); item.idleBaseAt = Date.now(); item.idle_seconds = 0; item.alive = true; item._progSig = '';
    item.attempts = (item.attempts || 0) + 1; item.final = false;
    item.settings = JSON.parse(JSON.stringify(S));
    item.model = S.model; var pobj = findProvider(S.provider_id) || {}; item.providerName = pobj.name || '';
    item.progress = { stage: '提交任务', done: 0, total: Math.max(1, Math.ceil((item.chars || 1) / (S.chunk_chars || 3000))), failed: 0, current: '' };
    QUEUE.activeId = item.id; QUEUE.blockedId = '';
    updateBatchRow(item); updateBatchSummaryDom();
    var a = api(); if (!a) { queueHandleItemError(item, '未检测到桌面桥接'); return; }
    var payload = {
      scope: 'proofread', provider_id: S.provider_id, model: S.model, text: item.text,
      template_id: S.template_id || 'tpl_proof_basic', instruction: S.instruction || '',
      redact: !!S.redact, redact_types: (S.redact_types || []).slice(), redact_custom: S.redact_custom || '',
      protect_terms: S.protect_terms || '', chunk_chars: S.chunk_chars, max_retries: S.max_retries,
      chunk_concurrency: S.chunk_concurrency || 2
    };
    try {
      var r = await a.ai_task_start(payload);
      if (!QUEUE || queueFind(item.id) !== item) return;
      if (QUEUE.activeId !== item.id) return;
      if (!r || r.ok === false) { queueHandleItemError(item, backendError(r, '启动校对失败')); return; }
      item.jobId = r.job_id; item.status = 'running';
      item.progress = { stage: '排队中', done: 0, total: item.progress.total || 1, failed: 0, current: '' };
      scheduleWorkspaceSave(300);
      updateBatchRow(item); updateBatchSummaryDom();
      queueEnsureTimer(160);
    } catch (e) {
      if (QUEUE && queueFind(item.id) === item && QUEUE.activeId === item.id) queueHandleItemError(item, (e && e.message) || '启动校对失败');
    }
  }
  function queueHandleItemError(item, msg) {
    if (!QUEUE || !item) return;
    item.status = 'error'; item.error = msg || '任务失败'; item.finishedAt = Date.now(); item.final = true;
    if (QUEUE.activeId === item.id) QUEUE.activeId = '';
    if (item.jobId) item.jobId = '';
    item.canRetry = false; item.canPartial = false; item.finishRequested = false;
    QUEUE.running = false; QUEUE.paused = true; QUEUE.pauseSource = 'error';
    QUEUE.pauseReason = '某项校对失败，修复后点「继续队列」或该项「重试」';
    scheduleWorkspaceSave(400);
    updateBatchRow(item); updateBatchSummaryDom();
    toast('校对失败：' + item.name + ' · ' + item.error, 'err');
  }
  function queueTick() {
    if (!QUEUE) return;
    var active = queueActiveItem();
    if (!QUEUE.activeId) {
      if (QUEUE.running && !QUEUE.paused) queueStartNext();
      else updateBatchSummaryDom();
      return;
    }
    if (!active) { QUEUE.activeId = ''; queueEnsureTimer(50); return; }
    if (active.status === 'starting') { queueEnsureTimer(60); return; }
    if (active.status === 'running' || active.status === 'queued' || active.status === 'paused' || active.status === 'waiting_network' || active.finishRequested) {
      queuePollActive().then(function () {
        if (!QUEUE) return;
        var it = queueActiveItem(); if (!it) { updateBatchSummaryDom(); return; }
        if (it.status === 'paused' && !it.finishRequested) queueEnsureTimer(900);
        else if (it.status === 'waiting_network') queueEnsureTimer(900);
        else if (it.status === 'running' || it.status === 'queued' || it.finishRequested) queueEnsureTimer(220);
        else queueEnsureTimer(120);
      });
      return;
    }
    queueEnsureTimer(100);
  }
  async function queuePollActive() {
    if (!QUEUE || !QUEUE.activeId || QUEUE._polling) return;
    var active = queueActiveItem(); if (!active || !active.jobId) return;
    var a = api(); if (!a) return;
    var jobId = active.jobId;
    QUEUE._polling = true;
    try {
      var r = await a.ai_task_poll(jobId);
      if (!QUEUE || queueFind(active.id) !== active || QUEUE.activeId !== active.id || active.jobId !== jobId) return;
      if (!r || r.ok === false) { queueHandleItemError(active, backendError(r, '任务丢失')); return; }
      active.status = r.status;
      active.progress = r.progress || active.progress || { stage: '', done: 0, total: 0, failed: 0, current: '' };
      if (r.duration_ms != null) {
        active.duration_ms = Math.max(0, Number(r.duration_ms) || 0);
        active.startedAt = Date.now() - active.duration_ms;
      } else if (!active.startedAt) active.startedAt = Date.now();
      if (r.idle_seconds != null) {
        active.idle_seconds = Math.max(0, Number(r.idle_seconds) || 0);
        active.idleBaseAt = Date.now() - active.idle_seconds * 1000;
      } else {
        var qsig = [r.status, (r.progress || {}).stage, (r.progress || {}).done, (r.progress || {}).total, (r.progress || {}).current, (r.progress || {}).failed].join('|');
        if (active._progSig !== qsig) { active._progSig = qsig; active.idleBaseAt = Date.now(); }
      }
      active.alive = r.alive !== false;
      active.failedChunks = r.failed_chunks || active.failedChunks || [];
      active.canRetry = !!r.can_retry;
      active.canPartial = !!r.can_finish_partial;
      if (r.status === 'paused' || r.status === 'waiting_network') {
        if (r.error) active.error = r.error;
        if (QUEUE.pauseSource !== 'user') { QUEUE.paused = true; QUEUE.pauseSource = 'item'; QUEUE.blockedId = active.id; }
        else QUEUE.blockedId = active.id;
        scheduleWorkspaceSave(900);
        updateBatchRow(active); updateBatchSummaryDom(); updateCapsules();
        if (active._lastNotified !== r.status) {
          active._lastNotified = r.status;
          toast((r.status === 'waiting_network' ? '网络不可用，已完成批次已保留：' : '校对暂停，已完成批次已保留：') + active.name, 'warn');
        }
        return;
      }
      if (r.status === 'running' || r.status === 'queued') {
        active.error = '';
        if (QUEUE.pauseSource === 'item' || QUEUE.pauseSource === 'restore') { QUEUE.paused = false; QUEUE.pauseSource = ''; QUEUE.blockedId = ''; }
        active._lastNotified = '';
        QUEUE.running = true;
        scheduleWorkspaceSave(900);
        updateBatchRow(active); updateBatchSummaryDom(); updateCapsules();
        return;
      }
      if (r.status === 'done') {
        active.progress = r.progress || active.progress;
        active.duration_ms = r.duration_ms || 0;
        active.finishedAt = Date.now(); active.final = true; active.error = '';
        var S = active.settings || {};
        var pobj = findProvider(S.provider_id || '') || {};
        var run = {
          label: '模型 A', job_id: jobId, provider_id: S.provider_id || '', model: active.model || S.model || '',
          provider_name: active.providerName || pobj.name || '', status: 'done', final: true,
          result: r.result, progress: active.progress, error: '', decisions: {}, showAll: false, itemsByLine: {}
        };
        initReviewRun(run);
        active.runs = [run];
        active.progress = active.progress || {}; active.progress.stage = '待审阅（已缓存）';
        active.canRetry = false; active.canPartial = false; active.finishRequested = false;
        active.status = 'cached';
        var entry = proofCacheEntryFromQueueItem(active);
        active.cacheKey = entry ? entry.key : '';
        QUEUE.activeId = ''; QUEUE.blockedId = '';
        if (QUEUE.pauseSource === 'item' || QUEUE.pauseSource === 'error' || QUEUE.pauseSource === 'restore') { QUEUE.paused = false; QUEUE.pauseSource = ''; QUEUE.pauseReason = ''; }
        scheduleWorkspaceSave(250);
        updateBatchRow(active); updateBatchSummaryDom(); updateCapsules();
        toast('队列完成：' + active.name + '（已存入缓存，待审阅）');
        if (QUEUE.running && !QUEUE.paused) queueEnsureTimer(40);
        return;
      }
      // error / cancelled
      active.final = true; active.finishedAt = Date.now(); active.duration_ms = r.duration_ms || 0;
      active.status = r.status === 'cancelled' ? 'skipped' : 'error';
      active.error = r.error || (r.status === 'cancelled' ? '已取消' : '任务失败');
      active.canRetry = false; active.canPartial = false; active.finishRequested = false;
      QUEUE.activeId = '';
      if (active.status === 'error') {
        QUEUE.running = false; QUEUE.paused = true; QUEUE.pauseSource = 'error'; QUEUE.pauseReason = '某项校对失败，修复后点「继续队列」或该项「重试」';
      } else {
        if (QUEUE.pauseSource === 'item' || QUEUE.pauseSource === 'restore') { QUEUE.paused = false; QUEUE.pauseSource = ''; }
      }
      scheduleWorkspaceSave(300);
      updateBatchRow(active); updateBatchSummaryDom(); updateCapsules();
      if (active.status === 'error') toast('校对失败：' + active.name + ' · ' + active.error, 'err');
      else if (QUEUE.running && !QUEUE.paused) queueEnsureTimer(40);
    } catch (e) {
      // 单次轮询异常不立刻判死，下一轮继续
      if (QUEUE && queueFind(active.id) === active) queueEnsureTimer(600);
    } finally {
      if (QUEUE) QUEUE._polling = false;
    }
  }
  async function queueRetryItem(item) {
    if (!QUEUE || !item || !item.jobId) return false;
    if (item.status !== 'paused' && item.status !== 'waiting_network') return false;
    var a = api(); if (!a) return false;
    try {
      var r = await a.ai_task_retry(item.jobId);
      if (r && r.ok !== false) {
        item.status = 'running'; item.error = ''; item.canRetry = false; item.finishRequested = false; item._lastNotified = '';
        if (item.progress) item.progress.stage = '重试未完成批次';
        if (QUEUE.activeId !== item.id) QUEUE.activeId = item.id;
        if (QUEUE.pauseSource === 'item' || QUEUE.pauseSource === 'error' || QUEUE.pauseSource === 'restore') { QUEUE.paused = false; QUEUE.pauseSource = ''; QUEUE.blockedId = ''; QUEUE.pauseReason = ''; }
        QUEUE.running = true; queueClearTimer();
        scheduleWorkspaceSave(300);
        updateBatchRow(item); updateBatchSummaryDom(); queueEnsureTimer(140);
        return true;
      } else { toast('重试启动失败：' + backendError(r, '未知错误'), 'err'); return false; }
    } catch (e) { toast('重试启动失败：' + ((e && e.message) || e), 'err'); return false; }
  }
  async function queuePartialItem(item) {
    if (!QUEUE || !item || !item.jobId) return;
    if (!item.canPartial) { toast('还没有已完成批次可用于查看', 'info'); return; }
    var a = api(); if (!a) return;
    try {
      var r = await a.ai_task_finish_partial(item.jobId);
      if (r && r.ok !== false) {
        item.finishRequested = true; if (item.progress) item.progress.stage = '整理已完成部分';
        scheduleWorkspaceSave(400);
        queueClearTimer();
        updateBatchRow(item); updateBatchSummaryDom(); queueEnsureTimer(150);
      } else toast('生成部分结果失败：' + backendError(r, '未知错误'), 'err');
    } catch (e) { toast('生成部分结果失败：' + ((e && e.message) || e), 'err'); }
  }
  async function queueSkipItem(item) {
    if (!QUEUE || !item) return;
    var ok = true;
    if (typeof host().confirm === 'function') {
      ok = await host().confirm({ title: '跳过这一项？', msg: '将取消「' + item.name + '」的当前任务；已生成但未完成的批次不会保留。其他稿件不受影响。', ok: '跳过这一项', cancel: '返回', danger: false });
    }
    if (!ok) return;
    var a = api(); if (a && item.jobId) { try { await a.ai_task_cancel(item.jobId); } catch (e) { /* 忽略 */ } }
    item.jobId = ''; item.status = 'skipped'; item.error = ''; item.canRetry = false; item.canPartial = false; item.finishRequested = false; item.finishedAt = Date.now();
    if (QUEUE.activeId === item.id) QUEUE.activeId = '';
    if (QUEUE.pauseSource === 'item' || QUEUE.pauseSource === 'error') { QUEUE.paused = false; QUEUE.pauseSource = ''; QUEUE.pauseReason = ''; QUEUE.blockedId = ''; }
    if (QUEUE.running && !QUEUE.paused) queueEnsureTimer(40);
    else if (!QUEUE.activeId && !QUEUE.items.some(function (it) { return it.status === 'waiting'; })) QUEUE.running = false;
    scheduleWorkspaceSave(300);
    renderBatchAll();
    toast('已跳过：' + item.name);
  }
  async function removeQueueItem(qid) {
    if (!QUEUE) return;
    var it = queueFind(qid); if (!it) return;
    var busy = QUEUE.activeId === it.id && queueItemActiveBusy(it);
    if (busy || it.status === 'cached') {
      var msg = busy
        ? '「' + it.name + '」正在校对中，移除会取消当前 AI 任务；已完成但未应用的批次不会保留。'
        : '「' + it.name + '」的校对结果还在缓存容器中，移除会丢弃这份待审阅结果（原稿不受影响）。';
      var ok = true;
      if (typeof host().confirm === 'function') ok = await host().confirm({ title: busy ? '移除并取消这一项？' : '移除待审阅项？', msg: msg, ok: '移除', cancel: '返回', danger: true });
      if (!ok) return;
    }
    if (busy) {
      var a = api(); if (a && it.jobId) { try { await a.ai_task_cancel(it.jobId); } catch (e) { /* 忽略 */ } }
      if (QUEUE.activeId === it.id) QUEUE.activeId = '';
      if (QUEUE.pauseSource === 'item') { QUEUE.paused = false; QUEUE.pauseSource = ''; QUEUE.blockedId = ''; }
    }
    if (it.cacheKey) proofCacheRemove(it.cacheKey);
    var ix = QUEUE.items.indexOf(it); if (ix >= 0) QUEUE.items.splice(ix, 1);
    if (QUEUE.running && !QUEUE.paused && !QUEUE.activeId) queueEnsureTimer(50);
    scheduleWorkspaceSave(300);
    renderBatchAll();
    toast('已从队列移除：' + it.name);
  }
  function openBatchItemReview(qid) {
    if (!QUEUE) return;
    var item = queueFind(qid); if (!item) return;
    if (item.status !== 'cached') { toast('这一项还没有可审阅的结果', 'info'); return; }
    var entry = proofCacheFindKey(item.cacheKey) || proofCacheFindDoc(item.name, item.text);
    if (!entry && item.runs && item.runs.length) entry = proofCacheEntryFromQueueItem(item);
    if (!entry) { toast('缓存已失效，请重新校对这一项', 'warn'); item.status = 'waiting'; item.cacheKey = ''; updateBatchSummaryDom(); renderBatchAll(); return; }
    entry.batchItemId = item.id; entry.mode = 'batch'; item.cacheKey = entry.key;
    var bm = document.getElementById('waiBatchMask');
    if (bm) { bm.classList.remove('on'); bm.classList.remove('wai-minimized'); }
    QUEUE.modalOn = false; QUEUE.uiMin = false;
    updateCapsules();
    loadCachedReview(entry, { text: item.text, heads: item.heads || [], fileName: item.name, mode: 'batch' });
  }
  async function rerunQueueItem(item) {
    if (!QUEUE || !item) return;
    var ok = true;
    if (typeof host().confirm === 'function') ok = await host().confirm({ title: '重新校对这一项？', msg: '会丢弃「' + item.name + '」当前缓存的校对结果并重新调用 AI；其中的人工修改也会丢失。', ok: '重新校对', cancel: '返回', danger: true });
    if (!ok) return;
    if (item.cacheKey) proofCacheRemove(item.cacheKey);
    item.cacheKey = ''; item.runs = []; item.result = null; item.error = ''; item.status = 'waiting'; item.jobId = '';
    item.failedChunks = []; item.canRetry = false; item.canPartial = false; item.finishRequested = false; item.finishedAt = 0; item.final = false;
    item.progress = { stage: '等待中', done: 0, total: Math.max(1, Math.ceil((item.chars || 1) / ((QUEUE.settings.chunk_chars) || 3000))), failed: 0, current: '' };
    scheduleWorkspaceSave(300);
    renderBatchAll();
    toast('已重置为等待校对');
    if (QUEUE.running && !QUEUE.paused && !QUEUE.activeId) queueEnsureTimer(40);
    else if (!QUEUE.running && !QUEUE.paused) queueStart();
  }
  async function requeueItem(item, autoStart) {
    if (!QUEUE || !item) return;
    item.status = 'waiting'; item.error = ''; item.jobId = ''; item.runs = []; item.result = null; item.final = false;
    item.canRetry = false; item.canPartial = false; item.finishRequested = false; item.finishedAt = 0; item.final = false;
    item.progress = { stage: '等待中', done: 0, total: Math.max(1, Math.ceil((item.chars || 1) / ((QUEUE.settings.chunk_chars) || 3000))), failed: 0, current: '' };
    if (QUEUE.pauseSource === 'error' && autoStart) { QUEUE.paused = false; QUEUE.pauseSource = ''; QUEUE.pauseReason = ''; }
    scheduleWorkspaceSave(300);
    renderBatchAll();
    if (autoStart && !QUEUE.running && !QUEUE.paused) queueStart();
    else if (QUEUE.running && !QUEUE.paused && !QUEUE.activeId) queueEnsureTimer(40);
  }
  function clearBatchDone() {
    if (!QUEUE) return;
    var before = QUEUE.items.length;
    QUEUE.items = QUEUE.items.filter(function (it) { return it.status !== 'applied' && it.status !== 'skipped' && it.status !== 'cancelled'; });
    if (QUEUE.items.length === before) { toast('没有可清理的已完成/已跳过记录', 'info'); return; }
    scheduleWorkspaceSave(300);
    renderBatchAll(); toast('已清理 ' + (before - QUEUE.items.length) + ' 条已完成记录');
  }
  async function clearBatchCache() {
    var n = proofCacheCount();
    if (!n && !(QUEUE && QUEUE.items.some(function (it) { return it.status === 'cached'; }))) { toast('缓存容器已经是空的', 'info'); return; }
    var ok = true;
    if (typeof host().confirm === 'function') ok = await host().confirm({ title: '清空缓存容器？', msg: '将丢弃 ' + n + ' 份未确认的校对结果；队列中待审阅的稿件会回到「等待中」，之后需要重新调用 AI。已应用到标签页的稿件不受影响。', ok: '清空缓存', cancel: '返回', danger: true });
    if (!ok) return;
    PROOF_CACHE = {}; PROOF_CACHE_ORDER = [];
    if (QUEUE) {
      QUEUE.items.forEach(function (it) {
        if (it.status === 'cached') {
          it.status = 'waiting'; it.cacheKey = ''; it.runs = []; it.result = null; it.final = false; it.finishedAt = 0;
          it.progress = { stage: '等待中', done: 0, total: Math.max(1, Math.ceil((it.chars || 1) / ((QUEUE.settings.chunk_chars) || 3000))), failed: 0, current: '' };
        }
      });
    }
    scheduleWorkspaceSave(300);
    renderBatchAll(); toast('缓存容器已清空');
  }
  function onBatchClick(ev) {
    if (!QUEUE) return;
    var btn = ev.target.closest ? ev.target.closest('[data-wai]') : null; if (!btn) return;
    var act = btn.getAttribute('data-wai');
    var qid = btn.getAttribute('data-qid'); var item = qid ? queueFind(qid) : null;
    if (act === 'batch-close') { closeBatchWithConfirm(); return; }
    if (act === 'batch-min') { QUEUE.uiMin = true; applyBatchWindowState(); return; }
    if (act === 'batch-max') { QUEUE.uiMax = !QUEUE.uiMax; applyBatchWindowState(); return; }
    if (act === 'batch-add-files') { addBatchFiles(); return; }
    if (act === 'batch-add-current') { addBatchCurrent(); return; }
    if (act === 'batch-tabs-add') { tabPickAdd(); return; }
    if (act === 'batch-tabs-refresh') { tabPickRefresh(); return; }
    if (act === 'batch-start') { queueStart(); return; }
    if (act === 'batch-pause') { queuePause(); return; }
    if (act === 'batch-continue') { queueContinue(); return; }
    if (act === 'batch-clear-done') { clearBatchDone(); return; }
    if (act === 'batch-clear-cache') { clearBatchCache(); return; }
    if (act === 'batch-goto-settings') { hideBatchModal(); if (host().openSettings) host().openSettings('ai'); return; }
    if (act === 'batch-review' && item) { openBatchItemReview(item.id); return; }
    if (act === 'batch-rerun' && item) { rerunQueueItem(item); return; }
    if (act === 'batch-remove' && item) { removeQueueItem(item.id); return; }
    if (act === 'batch-item-retry' && item) { queueRetryItem(item); return; }
    if (act === 'batch-item-partial' && item) { queuePartialItem(item); return; }
    if (act === 'batch-item-skip' && item) { queueSkipItem(item); return; }
    if (act === 'batch-item-retry-error' && item) { requeueItem(item, true); return; }
    if (act === 'batch-requeue' && item) { requeueItem(item, false); return; }
  }
  function ensureBeforeUnloadGuard() {
    if (g.__waiUnloadGuard) return;
    g.__waiUnloadGuard = true;
    g.addEventListener('beforeunload', function (ev) {
      var busy = (REVIEW && REVIEW.phase === 'running' && REVIEW.runs && REVIEW.runs.some(function (r) { return !r.final; })) ||
        (QUEUE && (QUEUE.running || !!QUEUE.activeId || QUEUE.items.some(function (it) { return it.status === 'paused' || it.status === 'waiting_network'; })));
      if (busy) { ev.preventDefault(); ev.returnValue = ''; return ''; }
    });
  }

  /* ================================================================ 规则 AI 生成弹窗 */
  function setupRuleMask() {
    ensureCss();
    var m = document.getElementById('waiRuleMask');
    if (m) return m;
    m = document.createElement('div'); m.className = 'wwmask wai-mask'; m.id = 'waiRuleMask';
    document.body.appendChild(m);
    m.addEventListener('click', onRuleClick);
    m.addEventListener('change', onRuleChange);
    m.addEventListener('input', function (ev) {
      if (!RULE || RULE.phase !== 'results') return;
      /* 勾选/取消勾选候选不是改规则内容，不能作废旧试跑结果（否则取消后无法再选回） */
      if (ev.target && ev.target.hasAttribute && ev.target.hasAttribute('data-rule-sel')) return;
      if (ev.target && ev.target.closest && ev.target.closest('[data-rule-cand]')) {
        // 编辑了候选之后旧试跑结果作废
        var idx = parseInt(ev.target.closest('[data-rule-cand]').getAttribute('data-rule-cand'), 10);
        if (RULE.tests && RULE.tests[idx]) delete RULE.tests[idx];
      }
    });
    return m;
  }
  function closeRuleModal() {
    if (RULE && RULE.pollTimer) { clearTimeout(RULE.pollTimer); RULE.pollTimer = null; }
    var m = document.getElementById('waiRuleMask'); if (m) { m.classList.remove('on'); m.innerHTML = ''; }
    RULE = null;
  }
  function sampleForRule(raw, maxChars) {
    var lines = String(raw || '').split(/\r?\n/).filter(function (x) { return trim(x); });
    if (!lines.length) return '';
    var total = lines.reduce(function (a, x) { return a + x.length + 1; }, 0);
    if (total <= (maxChars || 6000)) return lines.join('\n');
    var max = maxChars || 6000;
    var out = lines.slice(0, 30), used = out.reduce(function (a, x) { return a + x.length + 1; }, 0);
    var rest = lines.slice(30);
    var step = Math.max(1, Math.floor(rest.length / 60));
    for (var i = 0; i < rest.length && used < max - 200; i += step) {
      if (used + rest[i].length + 1 > max) break;
      out.push(rest[i]); used += rest[i].length + 1;
    }
    return out.join('\n');
  }
  function openRuleAi() {
    ensureCss();
    if (!api()) { toast('AI 功能需要在桌面版中使用', 'warn'); return; }
    ensureBoot().then(function () {
      var raw = ''; try { raw = host().getCurrentRaw ? host().getCurrentRaw() : ''; } catch (e) { raw = ''; }
      var usable = usableProviders();
      var p = defaultProvider(usable);
      RULE = {
        phase: 'setup', error: '', sample: sampleForRule(raw, (BOOT.settings && BOOT.settings.rule_sample_chars) || 6000),
        provider_id: p ? p.id : '', model: modelOf(p), instruction: '',
        redact: false, result: null, edits: {}, selected: {}, tests: {}, pollTimer: null
      };
      var m = setupRuleMask(); m.classList.add('on'); renderRuleAll();
    }).catch(function (e) { toast((e && e.message) || '读取 AI 配置失败', 'warn'); });
  }
  function renderRuleAll() {
    var m = document.getElementById('waiRuleMask'); if (!m || !RULE) return;
    if (RULE.phase === 'setup') renderRuleSetup(m);
    else if (RULE.phase === 'running') renderRuleRunning(m);
    else renderRuleResults(m);
  }
  function ruleFrame(body, foot) {
    return '<div class="wai-box wai-rulebox" role="dialog" aria-modal="true" aria-label="AI 生成识别规则">' +
      '<div class="wai-hd"><h4>AI 分析文稿 · 生成自定义识别规则</h4><small>只生成「自定义规则」候选；不改内置规则；本地校验 + 试跑后由你勾选导入</small><span class="wai-sp"></span>' +
      '<button type="button" class="wai-btn mini" data-wai="rule-close">关闭</button></div>' +
      '<div class="wai-bd">' + body + '</div><div class="wai-ft">' + foot + '</div></div>';
  }
  function renderRuleSetup(m) {
    var usable = usableProviders();
    var p = usable.filter(function (x) { return x.id === RULE.provider_id; })[0] || usable[0];
    if (p) RULE.provider_id = p.id; if (!RULE.model && p) RULE.model = modelOf(p);
    var body = '<div class="wai-callout" style="margin-bottom:10px">把带发言人格式的文稿样例交给 AI，让它总结格式并写出可直接用于 JS 的正则（捕获组 1＝发言人、组 2＝正文）。AI 只返回候选；本工具会在本地做正则校验、去重和样例试跑，<b>必须由你勾选才会加入自定义规则库</b>，内置规则不会被修改。</div>';
    if (!usable.length) {
      body += '<div class="wai-callout warn">还没有可用的 AI 渠道，请先到「设置 → AI 助手 → 服务渠道」添加。</div>';
      m.innerHTML = ruleFrame(body, '<button type="button" class="wai-btn" data-wai="rule-close">取消</button><span class="wai-sp"></span><button type="button" class="wai-btn primary" data-wai="rule-goto-settings">去 AI 设置</button>');
      return;
    }
    body += '<div class="wai-grid3">' +
      '<label class="wai-lab"><span>渠道</span><select class="wai-sel" id="waiRuleProv">' + optionProviders(p ? p.id : '', true) + '</select></label>' +
      '<label class="wai-lab"><span>模型</span><input class="wai-input" id="waiRuleModel" list="waiRuleModels" value="' + esc(RULE.model || (p ? modelOf(p) : '')) + '"></label>' +
      '<div style="display:flex;align-items:flex-end"><label class="wai-chk"><input type="checkbox" id="waiRuleRedact"' + (RULE.redact ? ' checked' : '') + '>发送前脱敏（按 AI 设置的类型/敏感词）</label></div>' +
      '</div>' + datalistModels('waiRuleModels', (p && p.models) || []) +
      '<label class="wai-lab" style="margin-top:9px"><span>文稿样例（默认取当前稿件原稿前约 6000 字；也可以直接粘贴几行典型格式）</span><textarea class="wai-ta" id="waiRuleSample" rows="8" placeholder="例如：&#10;张三：大家好，今天介绍……&#10;【主持人】：第一个问题……">' + esc(RULE.sample || '') + '</textarea></label>' +
      '<label class="wai-lab" style="margin-top:8px"><span>手动要求（可选），例如：行首为【姓名】加冒号；正文可能在下一行；不要匹配「注意：」这类提示语</span><textarea class="wai-ta" id="waiRuleInstr" rows="2" placeholder="补充你的稿式特点…">' + esc(RULE.instruction || '') + '</textarea></label>';
    if (RULE.error) body += '<div class="wai-callout err" style="margin-top:9px">' + esc(RULE.error) + '</div>';
    m.innerHTML = ruleFrame(body, '<button type="button" class="wai-btn" data-wai="rule-close">取消</button><span class="wai-sp"></span><button type="button" class="wai-btn primary" data-wai="rule-start">让 AI 分析并生成候选</button>');
  }
  function renderRuleRunning(m) {
    var p = RULE.progress || {};
    var pct = (p.total ? Math.round((p.done || 0) * 100 / p.total) : 15);
    var body = '<div class="wai-callout" style="margin-bottom:10px">AI 正在阅读样例并总结发言人格式；返回后会在本机做正则校验与样例试跑。可以取消。</div>' +
      '<div class="wai-prog"><div class="wai-prog-top"><b>' + esc(p.stage || '正在分析') + '</b><span class="sp"></span><span>' + esc(RULE.model || '') + '</span></div>' +
      '<div class="wai-progbar"><i style="width:' + pct + '%"></i></div></div>';
    m.innerHTML = ruleFrame(body, '<button type="button" class="wai-btn danger" data-wai="rule-cancel">取消任务</button><span class="wai-sp"></span><span class="wai-note">分析完成后不会自动写入规则库</span>');
  }
  function currentRulePatterns() {
    try { return (host().rulesExisting && host().rulesExisting()) || []; } catch (e) { return []; }
  }
  function startRuleJob() {
    var m = document.getElementById('waiRuleMask'); if (!m || !RULE) return;
    var pv = $('#waiRuleProv', m), md = $('#waiRuleModel', m), sm = $('#waiRuleSample', m), ins = $('#waiRuleInstr', m), rd = $('#waiRuleRedact', m);
    RULE.provider_id = pv ? pv.value : RULE.provider_id; RULE.model = trim(md && md.value); RULE.sample = sm ? sm.value : ''; RULE.instruction = ins ? ins.value : ''; RULE.redact = !!(rd && rd.checked);
    if (!trim(RULE.sample)) { RULE.error = '请先粘贴或保留至少几行带发言人的样例'; renderRuleAll(); return; }
    if (!RULE.model) { RULE.error = '请填写模型名'; renderRuleAll(); return; }
    RULE.error = ''; RULE.phase = 'running'; RULE.progress = { stage: '提交任务', done: 0, total: 1 }; renderRuleAll();
    var st = BOOT.settings || {};
    (async function () {
      try {
        var a = api(); if (!a) throw new Error('未检测到桌面桥接');
        var r = await a.ai_task_start({
          scope: 'rules', provider_id: RULE.provider_id, model: RULE.model, text: RULE.sample, instruction: RULE.instruction,
          redact: !!RULE.redact, redact_types: st.redact_types || [], redact_custom: st.redact_custom || '',
          existing_patterns: currentRulePatterns()
        });
        if (!r || r.ok === false) throw new Error(backendError(r, '启动分析失败'));
        RULE.job_id = r.job_id;
        var poll = async function () {
          if (!RULE || RULE.phase !== 'running') return;
          var q = await a.ai_task_poll(RULE.job_id);
          if (!RULE || RULE.phase !== 'running') return;
          if (!q || q.ok === false) { RULE.phase = 'setup'; RULE.error = backendError(q, '任务丢失'); renderRuleAll(); return; }
          RULE.progress = q.progress || RULE.progress;
          if (q.status === 'running' || q.status === 'queued') {
            var bar = document.querySelector('#waiRuleMask .wai-progbar i'); if (bar) bar.style.width = Math.max(8, (RULE.progress.total ? Math.round((RULE.progress.done || 0) * 100 / RULE.progress.total) : 20)) + '%';
            var top = document.querySelector('#waiRuleMask .wai-prog-top b'); if (top) top.textContent = RULE.progress.stage || '正在分析';
            RULE.pollTimer = setTimeout(poll, 350); return;
          }
          if (q.status === 'done' && q.result) {
            RULE.result = q.result; RULE.phase = 'results';
            RULE.edits = {}; RULE.selected = {}; RULE.tests = {};
            (q.result.candidates || []).forEach(function (c, i) {
              RULE.edits[i] = { name: c.name || ('AI 规则 ' + (i + 1)), re: c.re || '', flags: c.flags || 'u', w: (c.w == null ? 0.85 : c.w) };
              RULE.selected[i] = true;
            });
            runAllRuleTests();
            renderRuleAll();
          } else {
            RULE.phase = 'setup'; RULE.error = q.status === 'cancelled' ? '已取消分析' : (q.error || '分析失败'); renderRuleAll();
          }
        };
        poll();
      } catch (e) { RULE.phase = 'setup'; RULE.error = (e && e.message) || '分析失败'; renderRuleAll(); }
    })();
  }
  function normalizeRuleEdit(ed) {
    var name = trim(ed.name), re = trim(ed.re), flags = trim(ed.flags).toLowerCase(), w = parseFloat(ed.w);
    if (!name) return { ok: false, error: '规则名称不能为空' };
    if (name.length > 30) return { ok: false, error: '规则名称最多 30 字' };
    if (!re) return { ok: false, error: '正则表达式为空' };
    if (re.length > 400) return { ok: false, error: '正则超过 400 字符上限（' + re.length + '）' };
    if (!flags) flags = 'u';
    if (/[^imsu]/.test(flags)) return { ok: false, error: 'flags 只能包含 i/m/s/u，不能有 g 或 y' };
    flags = flags.split('').filter(function (c, i, arr) { return arr.indexOf(c) === i; }).join('') || 'u';
    if (!isFinite(w)) w = 0.85; w = Math.max(0.1, Math.min(1, w));
    if (/\((?:[^()\\]|\\.)*[*+](?:[^()\\]|\\.)*\)\s*(?:[*+]|\{\d*,?\d*\})/.test(re)) return { ok: false, error: '疑似嵌套量词（容易回溯卡顿），已拒绝' };
    if (/(\[[^\]]*\]|\.)\s*[*+]\s*[*+]/.test(re)) return { ok: false, error: '疑似连续量词，已拒绝' };
    var rx;
    try { rx = new RegExp(re, flags); } catch (e) { return { ok: false, error: '正则语法错误：' + ((e && e.message) || e) }; }
    var groups = 0;
    try { groups = new RegExp(re + '|', flags).exec('').length - 1; } catch (e2) { groups = 0; }
    if (groups < 2) return { ok: false, error: '至少需要 2 个捕获组（第 1 组＝发言人，第 2 组＝正文），当前 ' + groups + ' 个' };
    return { ok: true, name: name, re: re, flags: flags, w: Math.round(w * 100) / 100, rx: rx };
  }
  function testRuleOnSample(ed, sample, skipIdx) {
    var nr = normalizeRuleEdit(ed); if (!nr.ok) return nr;
    var lines = String(sample || '').split(/\r?\n/).filter(function (x) { return trim(x); }).slice(0, 500);
    var speakers = [], matched = 0, examples = [];
    for (var i = 0; i < lines.length; i++) {
      var s = trim(lines[i]).slice(0, 600);
      var m; try { m = nr.rx.exec(s); } catch (e) { return { ok: false, error: '试跑出错：' + e }; }
      if (!m || m.length < 3 || !trim(m[1])) continue;
      if (m[2] === undefined) continue;
      matched++; var spk = trim(m[1]), body = String(m[2] || '');
      if (speakers.indexOf(spk) < 0 && speakers.length < 20) speakers.push(spk);
      if (examples.length < 3) examples.push({ line: s.slice(0, 80), speaker: spk.slice(0, 30), body: body.slice(0, 50) });
    }
    var total = lines.length;
    var warnings = [];
    if (!matched) warnings.push('在当前样本里 0 命中，可能不适用于这篇稿子');
    if (speakers.length > 40 && total && matched / total > 0.7) warnings.push('命中比例过高且发言人数很多，可能把普通正文误判成发言人');
    examples.forEach(function (ex) { if (ex.speaker.length > 16 || /[。！？!?]/.test(ex.speaker)) { if (warnings.indexOf('捕获到的“发言人”过长或像正文，请检查正则') < 0) warnings.push('捕获到的“发言人”过长或像正文，请检查正则'); } });
    var existing = currentRulePatterns();
    var dup = existing.some(function (r) {
      var re2 = String(r.re || '').trim();
      if (re2.charAt(0) === '/' && re2.lastIndexOf('/') > 0) { var last = re2.lastIndexOf('/'); var fl = re2.slice(last + 1) || 'u'; re2 = re2.slice(1, last); if (fl !== nr.flags) return false; }
      return re2 === nr.re && String(r.flags || 'u') === nr.flags;
    });
    if (dup) return { ok: false, error: '与现有规则库里的规则重复，无需重复导入' };
    return { ok: true, stats: { matched: matched, total: total, match_ratio: total ? Math.round(matched / total * 1000) / 1000 : 0, speaker_count: speakers.length, speakers: speakers.slice(0, 12), examples: examples }, warnings: warnings };
  }
  function runAllRuleTests() {
    if (!RULE || !RULE.result) return;
    var cands = RULE.result.candidates || [];
    for (var i = 0; i < cands.length; i++) {
      if (RULE.edits[i]) RULE.tests[i] = testRuleOnSample(RULE.edits[i], RULE.sample, i);
      if (RULE.tests[i] && !RULE.tests[i].ok) RULE.selected[i] = false;
    }
  }
  function collectRuleEditsFromDom(m) {
    if (!RULE || !RULE.edits) return;
    $all('[data-rule-cand]', m).forEach(function (card) {
      var idx = parseInt(card.getAttribute('data-rule-cand'), 10);
      var e = RULE.edits[idx]; if (!e) return;
      var nm = card.querySelector('[data-rule-k="name"]'), re = card.querySelector('[data-rule-k="re"]'), fl = card.querySelector('[data-rule-k="flags"]'), w = card.querySelector('[data-rule-k="w"]');
      if (nm) e.name = nm.value; if (re) e.re = re.value; if (fl) e.flags = fl.value; if (w) e.w = w.value;
      var chk = card.querySelector('[data-rule-sel]'); if (chk) RULE.selected[idx] = !!chk.checked;
    });
  }
  function renderRuleResults(m) {
    var res = RULE.result || {}, st = res.stats || {};
    var body = '<div class="wai-sumgrid">' +
      '<div class="wai-sum"><b>' + (res.candidates ? res.candidates.length : 0) + '</b><span>通过校验的候选</span></div>' +
      '<div class="wai-sum"><b>' + (res.rejected ? res.rejected.length : 0) + '</b><span>被拦截 / 剔除</span></div>' +
      '<div class="wai-sum"><b>' + (st.sample_lines || 0) + '</b><span>试跑样本行</span></div>' +
      '<div class="wai-sum"><b>' + (st.redacted || 0) + '</b><span>脱敏占位次数</span></div>' +
      '</div>';
    if (res.rejected && res.rejected.length) {
      body += '<details style="margin-bottom:8px"><summary class="wai-warn" style="cursor:pointer;font-size:11px">被拦截的候选 ' + res.rejected.length + ' 条（点开看原因）</summary><ul class="wai-examples">' + res.rejected.map(function (x) { return '<li>' + esc(x.name || '') + '：' + esc(x.reason || '') + '</li>'; }).join('') + '</ul></details>';
    }
    var cands = res.candidates || [];
    if (!cands.length) body += '<div class="wai-callout warn">这次没有生成可用的规则候选。可以给更典型的样例、补充说明“行首是【姓名】加冒号”等格式，或换一个更强的模型再试。</div>';
    cands.forEach(function (c, i) {
      var ed = RULE.edits[i] || { name: c.name, re: c.re, flags: c.flags || 'u', w: c.w };
      var test = RULE.tests[i];
      var testHtml = '';
      if (test) {
        if (test.ok) {
          var s = test.stats;
          testHtml = '<div class="stats ok">本地试跑：命中 ' + s.matched + '/' + s.total + ' 行 · 识别出 ' + s.speaker_count + ' 位发言人' + (s.speakers && s.speakers.length ? '（' + esc(s.speakers.slice(0, 8).join('、')) + '）' : '') +
            (test.warnings && test.warnings.length ? '<br><span class="wai-warn">提示：' + esc(test.warnings.join('；')) + '</span>' : '') +
            (s.examples && s.examples.length ? '<ul class="wai-examples">' + s.examples.map(function (ex) { return '<li>' + esc(ex.speaker) + ' → ' + esc(ex.body) + '…</li>'; }).join('') + '</ul>' : '') + '</div>';
        } else {
          testHtml = '<div class="stats bad">未通过本地校验：' + esc(test.error || '') + '</div>';
        }
      } else {
        testHtml = '<div class="stats">点「本地试跑」校验并查看命中效果。</div>';
      }
      var dis = test && !test.ok;
      body += '<div class="wai-rule-card' + (dis ? ' bad' : '') + '" data-rule-cand="' + i + '">' +
        '<div class="top"><label class="wai-chk"><input type="checkbox" data-rule-sel' + (RULE.selected[i] ? ' checked' : '') + (dis ? ' disabled' : '') + '><b>候选 ' + (i + 1) + '</b></label>' +
        (c.reason ? '<span class="wai-note">AI 理由：' + esc(c.reason) + '</span>' : '') +
        '<span style="flex:1"></span><button type="button" class="wai-btn mini" data-wai="rule-test" data-idx="' + i + '">本地试跑</button></div>' +
        '<div class="wai-rule-edit">' +
          '<label class="wai-lab"><span>规则名称</span><input class="wai-input" data-rule-k="name" value="' + esc(ed.name) + '"></label>' +
          '<label class="wai-lab"><span>flags</span><input class="wai-input" data-rule-k="flags" value="' + esc(ed.flags) + '"></label>' +
          '<label class="wai-lab"><span>权重 0.1–1</span><input class="wai-input" type="number" min="0.1" max="1" step="0.01" data-rule-k="w" value="' + esc(ed.w) + '"></label>' +
          '<div style="display:flex;align-items:flex-end;padding-bottom:2px"><span class="wai-tag">JS 正则</span></div>' +
        '</div>' +
        '<label class="wai-lab" style="margin-top:7px"><span>正则（第 1 捕获组＝发言人，第 2 捕获组＝正文；不含 / 定界符）</span><textarea class="wai-ta" rows="2" data-rule-k="re" style="font-family:ui-monospace,Consolas,monospace;font-size:11px">' + esc(ed.re) + '</textarea></label>' +
        testHtml + '</div>';
    });
    var selN = 0; Object.keys(RULE.selected).forEach(function (k) { if (RULE.selected[k] && RULE.tests[k] && RULE.tests[k].ok) selN++; });
    if (RULE.error) body += '<div class="wai-callout err" style="margin-top:8px">' + esc(RULE.error) + '</div>';
    var foot = '<button type="button" class="wai-btn" data-wai="rule-back">返回修改</button><button type="button" class="wai-btn" data-wai="rule-close">关闭</button><span class="wai-sp"></span>' +
      '<span class="wai-note">只写入自定义规则，不改内置规则 · 已选 ' + selN + ' 条</span>' +
      '<button type="button" class="wai-btn primary" data-wai="rule-import"' + (selN ? '' : ' disabled') + '>加入规则库（' + selN + ' 条）</button>';
    m.innerHTML = ruleFrame(body, foot);
  }
  function ruleLocalTest(idx) {
    var m = document.getElementById('waiRuleMask'); if (!m || !RULE) return;
    collectRuleEditsFromDom(m);
    RULE.tests[idx] = testRuleOnSample(RULE.edits[idx], RULE.sample, idx);
    if (RULE.tests[idx] && !RULE.tests[idx].ok) RULE.selected[idx] = false;
    RULE.error = '';
    renderRuleAll();
  }
  function ruleImport() {
    var m = document.getElementById('waiRuleMask'); if (!m || !RULE) return;
    collectRuleEditsFromDom(m);
    var cands = (RULE.result && RULE.result.candidates) || [];
    var chosen = [];
    for (var i = 0; i < cands.length; i++) {
      if (!RULE.selected[i]) continue;
      var test = RULE.tests[i] || testRuleOnSample(RULE.edits[i], RULE.sample, i);
      RULE.tests[i] = test;
      if (!test.ok) { RULE.error = '候选 ' + (i + 1) + ' 未通过本地校验：' + (test.error || ''); renderRuleAll(); return; }
      chosen.push({ idx: i, ed: RULE.edits[i] });
    }
    if (!chosen.length) { RULE.error = '请至少勾选一条通过本地试跑的候选规则'; renderRuleAll(); return; }
    var existing = currentRulePatterns();
    var newRules = [];
    var stamp = Date.now().toString(36);
    for (var k = 0; k < chosen.length; k++) {
      var ed = chosen[k].ed;
      var rid = 'ai_' + stamp + '_' + chosen[k].idx;
      var ruleObj = { id: rid, name: trim(ed.name), re: trim(ed.re), flags: trim(ed.flags).toLowerCase() || 'u', w: parseFloat(ed.w) || 0.85, on: true, builtin: false };
      var vr = null;
      var VR = g.WW && g.WW.Recognizer;
      try { vr = VR && VR.validateRule ? VR.validateRule(ruleObj, 0) : null; } catch (e) { vr = { ok: false, error: (e && e.message) || String(e) }; }
      if (!vr) { RULE.error = '规则校验器不可用'; renderRuleAll(); return; }
      if (!vr.ok) { RULE.error = '候选 ' + (chosen[k].idx + 1) + '：' + vr.error; renderRuleAll(); return; }
      newRules.push(vr.rule || ruleObj);
    }
    var hr;
    try { hr = host().rulesAdd ? host().rulesAdd(newRules) : { ok: false, error: '规则库入口不可用' }; }
    catch (e) { hr = { ok: false, error: (e && e.message) || String(e) }; }
    if (!hr || !hr.ok) { RULE.error = (hr && hr.error) || '加入规则库失败'; renderRuleAll(); return; }
    toast('已加入 ' + newRules.length + ' 条自定义识别规则（只影响之后导入；可在规则库点「重新识别当前稿」试跑）');
    closeRuleModal();
  }
  function onRuleClick(ev) {
    if (!RULE) return;
    var btn = ev.target.closest ? ev.target.closest('[data-wai]') : null; if (!btn) return;
    var act = btn.getAttribute('data-wai');
    if (act === 'rule-close') { closeRuleModal(); return; }
    if (act === 'rule-cancel') { (async function () { try { if (RULE && RULE.job_id) await api().ai_task_cancel(RULE.job_id); } catch (e) { /* 忽略 */ } if (RULE) { RULE.phase = 'setup'; RULE.error = '已取消分析'; renderRuleAll(); } })(); return; }
    if (act === 'rule-goto-settings') { closeRuleModal(); if (host().openSettings) host().openSettings('ai'); return; }
    if (act === 'rule-start') { startRuleJob(); return; }
    if (act === 'rule-test') { ruleLocalTest(parseInt(btn.getAttribute('data-idx'), 10)); return; }
    if (act === 'rule-import') { ruleImport(); return; }
    if (act === 'rule-back') { var m = document.getElementById('waiRuleMask'); collectRuleEditsFromDom(m); RULE.phase = 'setup'; RULE.error = ''; renderRuleAll(); return; }
  }
  function onRuleChange(ev) {
    if (!RULE) return;
    var t = ev.target; if (!t || !t.getAttribute) return;
    if (t.id === 'waiRuleProv') {
      var p = findProvider(t.value), md = document.getElementById('waiRuleModel');
      if (p && md) { md.value = modelOf(p); var dl = document.getElementById('waiRuleModels'); if (dl) dl.innerHTML = (p.models || []).map(function (m) { return '<option value="' + esc(m) + '"></option>'; }).join(''); }
      return;
    }
    if (RULE.phase === 'results') {
      var card = t.closest ? t.closest('[data-rule-cand]') : null;
      if (card) {
        var idx = parseInt(card.getAttribute('data-rule-cand'), 10);
        if (t.hasAttribute && t.hasAttribute('data-rule-sel')) { RULE.selected[idx] = !!t.checked; updateRuleSelCount(); }
        else delete RULE.tests[idx];
      }
    }
  }
  function updateRuleSelCount() {
    var m = document.getElementById('waiRuleMask'); if (!m || !RULE) return;
    var selN = 0; Object.keys(RULE.selected).forEach(function (k) { if (RULE.selected[k] && RULE.tests[k] && RULE.tests[k].ok) selN++; });
    var btn = m.querySelector('[data-wai="rule-import"]'); if (btn) { btn.disabled = !selN; btn.textContent = '加入规则库（' + selN + ' 条）'; }
    var note = m.querySelector('.wai-ft .wai-note'); if (note) note.textContent = '只写入自定义规则，不改内置规则 · 已选 ' + selN + ' 条';
  }

  /* ================================================================ 对外接口 */
  var WWAi = {
    version: AI_VERSION,
    get bootCache() { return BOOT; },
    ensureBoot: ensureBoot,
    settingsHTML: settingsHTML,
    bindSettings: bindSettings,
    openSettings: function () { if (host().openSettings) host().openSettings('ai'); },
    openProofreadImport: openProofreadImport,
    openProofreadCurrent: openProofreadCurrent,
    openBatchQueue: openBatchQueue,
    clearProofCache: function () { PROOF_CACHE = {}; PROOF_CACHE_ORDER = []; scheduleWorkspaceSave(300); },
    openRuleAi: openRuleAi,
    hasActiveWork: hasActiveWork,
    flushWorkspace: flushWorkspace,
    clearLocalWorkspace: clearLocalAiWorkspace,
    _debug: function () { return { boot: BOOT, review: REVIEW, rule: RULE, ui: UI, queue: QUEUE, workspaceRestored: WORKSPACE_RESTORED, cache: { count: proofCacheCount(), keys: PROOF_CACHE_ORDER.slice(), entries: PROOF_CACHE } }; },
    _diffHTML: diffHTML,
    _normalizeRuleEdit: normalizeRuleEdit
  };
  g.WWAi = WWAi;
})(window);