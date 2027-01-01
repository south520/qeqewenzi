# CHANGELOG

All notable changes to 文字切切. Version numbers are `vMAJOR.MINOR` with a build date.

---

## v6.44 测试版 · 2027-01-02（Pre-release）

> v6.7 之后的累积测试版（v6.8–v6.44）：AI 助手（校对 / 文档对比 / 规则分析）、统一查找替换、多套界面配色与字体、启动提速与 onedir 免解包版、主从同步「稳定跟随 v2」、手机/平板原地编辑（高亮 / 批注 / 导出）、改稿粘贴字号统一。协议仍为 `PROTO = 1`，四端（PC / 手机·平板 / TV / 遥控）任意互通；同步升级手机 / 平板提词器 v1.4.4、TV 提词器 v1.0.3，遥控器沿用 v1.1.11。

### Added
- **AI 助手（v6.8–v6.25）**：OpenAI 兼容服务渠道接入；AI 校对、文档对比、识别规则分析；分批校对断点保留与失败重试、模型拒答两步自动恢复、渠道级「推理强度」；大健康 / 品牌营销稿提示词优化（只做文字层面工作）；行首发言人标签改动改为「可审阅提示 + 人工复核 + 一键恢复原标签」；人工修改保持滚动位置、对比原文实时并排 diff；标签页勾选入队、审阅与对比字号滑块、批量导出防缺内容、标签页全选导出。
- **统一查找替换面板（v6.27）**：左规则表 + 右双 Tab + 底部操作栏，可选「全部标签页」。
- **界面配色预设与字体（v6.28–v6.33）**：设置中心 →「外观与字体」，多套配色预设（默认「青岚夜」）、口播字体与按需下载字体；提词窗口跟随主界面配色与字体；全览浅色层次色、DOM / Canvas 连线随主题换色、选中 / 半选 / 勾选框主题化；清理浅色主题残留的深色硬编码。
- **文档对比标签页（v6.17）**：并排对比两份稿件的差异并支持字号调整。
- **剪贴板与右栏（v6.34–v6.39）**：剪贴板监听增强（序号变化读不到文字时给出提示、OpenClipboard 被占用时退避）；右栏折叠、剪贴板标签筛选与搜索命中高亮；空预览自动收窄；修复右栏头部接缝与底部提示行被遮挡。
- **启动性能与免解包版（v6.35–v6.37）**：启动热点优化、TCP 监听表直读替代 netstat 子进程、启动提速；新增 onedir 免解包目录版（启动更快）；新手引导改为每次启动首先显示。
- **PC 提词器 · 主从同步「稳定跟随 v2」（v6.40）**：跟随锚点限速缓动、目标位置插值、`pos` 序号判重、健康包 `err` 统计、从机失联与重连下限加固；与手机提词器 v1.3.13+ / TV v1.0.1+ 同一模型。
- **PC 提词器 · 识别与改稿（v6.41–v6.44）**：
  - 识别不再吞掉「（第一）」等序号 / 括号；
  - 文档完整性优先：不能确定的规则回退为「未命名发言人」，不缺少、不省略原文；修正「他说：……我就对他讲：……」类发言人标签误识别；
  - 主界面右键菜单新增「添加署名到正文」，识别困难时手动补署名；
  - 提词器底栏「上一段 / 下一段」绑定为上一个 / 下一个发言人跳段（设置中心的跳段规则用于键盘快捷键与鼠标跳段）；
  - 修复全览窗口里经常无法组合文字块的问题；清理重复 / 冲突代码并完成全软件冲突设置测试；
  - 双击改稿粘贴外部文字：只接受纯文本、继承提词器字号 / 行距 / 字体，并加改稿区 DOM 清场观察器与 CSS 兜底，彻底解决粘贴文字变很小的问题。
- **手机 / 平板提词器 v1.4.4（versionCode 40）**：
  - 点「编辑」直接在提词界面原地切换文本编辑模式：高亮显示、批注显示（文字右上角插入标记）、支持导出；底栏换成适合文字编辑的功能键（首段 / 上一段 / 下一段 / 末段、字号调整、高亮颜色胶囊紧凑化）；
  - 锁定界面后正文只读并主动收起键盘、点字不弹键盘，仍可选中标记高亮；解锁恢复输入；
  - 移动端后台保活与重连下限加固；从机显示微调最小阈值下探到 5%；
  - 顶栏窄屏紧凑布局（字数 / 段数不压字）、底栏「上一位 / 下一位」按发言人跳段、音量键三连击切换发言人。
- **TV 提词器 v1.0.3（versionCode 4）**：同步主从同步「稳定跟随 v2」、从机显示微调 5%、底栏按发言人跳段；保留遥控焦点与简洁大屏特色（不带手机/平板的原地编辑、高亮、批注、导出）。

### Fixed
- 修复全览窗口无法组合文字块（选中不连续 / 组合入口失效）的问题。
- 修复提词器双击改稿粘贴外部文字后字号 / 行距不同步（偏小）的问题（v6.43 拦截富文本，v6.44 加 DOM 清场与兜底）。
- 修复识别把「（第一）」等序号括号吞掉、以及发言人标签误判为「另外一个」的问题。
- 修复右栏剪贴板底部提示文字被遮挡、旧版缓存串台、浅色主题残留等问题。

### Compatibility
- 四端协议完全兼容：`PROTO = 1`、端口 8790、一行一条 UTF-8 JSON；PC 主机不下发手机专属参数，手机 / TV 从机逐字段判空保留本机设置。
- 手机与平板共用同一 APK（`com.wenziqieqie.prompter`）；TV 独立包名（`com.wenziqieqie.prompter.tv`），可与手机版共存。

---

## v6.7 测试版 · 2026-12-29（Pre-release）

> v5.0 正式版之后的累积测试版：离线语音朗读与完整版 / 精简版双包、标签页排序、语音双主时钟、PC 提词器联机同步抗干扰、PC 搜索发现修复、PC 主机 20 台从机扩容；协议未改，安卓端沿用提词器 v1.3.12 / 遥控器 v1.1.11。

### Added
- **离线语音朗读（v5.1–v5.9）**：随包 Piper 离线女声（huayan）、系统男声与 Piper 增强男声（chaowen，自研轻量前端）；情绪韵律、断点续读、热键起停、朗读缓存治理（64 文件 / 96 MB / 14 天）。
- **双包交付（v6.0）**：完整版内置音色模型（约 189 MB）；精简版不含模型（约 70 MB），首次使用按需下载。
- **VAD 语音跟读（v6.0，实验·默认关）**：`vad_listen.py` 纯 stdlib 采集、自适应底噪、灵敏度 1–5 档、停顿判定 120–1500 ms；停顿自动暂停、开口自动续播；设置中心可「试听 4 秒」。
- **标签页排序（v6.2）**：名称（中文自然排序）/ 字数 / 块数 / 最近修改 / 打开时间 / 默认顺序 6 种依据、升 / 降序；顶栏标签条与左栏同步；偏好持久化到 `ww_tabsort_v1`。
- **语音双主时钟（v6.3，提词器 v3.71）**：播放方式（手动 / 全局）× 主时钟（语音带动 / 滚动带动）四种组合；无效项冻结并说明原因；语音设置区按 7 组重排并给出「当前生效组合」摘要。
- **PC 联机同步抗干扰（v6.4，提词器 v3.72）**：即时事件通道 `ev`、100 ms 平滑插值缓冲、1.2 s 软阻塞滑行、每 60 s 轻量重校时、可选 250 ms 高频位置档、从机健康统计；联机期间阻止系统空闲睡眠；提词器 WebView2 后台不节流。
- **PC 主机多从机扩容（v6.7，提词器 v3.75）**：`MAX_PEERS` 5 → 20，监听队列 8 → 64，界面在线数显示 `x/20 台在线`；旧版安卓从机无需升级即可接入。

### Fixed
- **v6.1**：矮屏 / 小屏（1024×768、1366×768 等）顶栏下拉菜单被底部操作条遮挡；左 / 中 / 右键菜单与浮层叠开。
- **v6.5**：提词器「联机同步 → 抗抖动」一行标题 / 说明被挤成竖排（提词器 v3.73）。
- **v6.6**：PC 提词器「搜索主机」搜不到主机——后端按每张网卡定向广播，前端显示可见候选并自动填入第一台（提词器 v3.74）。

### Changed
- **v6.0**：共享状态轮询 0.50 → 0.19 ms、推稿落盘 6.5 → 2.5 ms、启动加载约 1.24 → 0.75 s；清理冗余函数；主界面内联脚本外迁评估后暂缓。
- 版本口径：主界面 / 外壳 `v6.7 测试版 · 2026-12-29`，提词器 `v3.75`。

### Notes
- 联机同步协议 `PROTO = 1`、端口与配对流程未改；安卓端未改。
- 首次全量串跑有两项时序类断言偶发失败，单独复跑与第二次全量均通过（高负载时序抖动）。

---

## v5.0 正式版 · 2026-12-27

> 数据安全与工程备份、可编辑识别规则库、Canvas 全览混合渲染、三视图连线统一、游戏感交互、PC 提词器 v3.60 DOM 热路径优化，并修复全览 Ctrl / Shift 加选回归；随包安卓端仍为提词器 v1.3.12 / 遥控器 v1.1.11。

### Added
- **P0 数据安全**：关闭标签二次确认；最近关闭 / 已关闭标签恢复（桌面端与 Win7 壳）；快照时间轴单条删除。
- **P1 工程能力**：工程级备份包（多标签 + 设置 + 历史 + 已关闭标签）；可编辑识别规则库（新增 / 编辑 / 删除 / 启停 / 试跑 / 导入导出，内置规则 + 白名单 + 二次归并 + 自定义规则 / 正则）；「重新识别当前稿」并自动快照。
- **识别规则**：内置写法新增 Markdown 粗体 `**张三**：`、`__张三__：` 与尾时间 `张三 10:05：`（内置共 12 条）。
- **P2 架构**：命令总线 + 7 个模块（识别器 / 块模型 / 渲染 / 连线 / 导出 / 历史 / 同步）；全览 Canvas 混合渲染默认启用，保留旧 DOM 全览回退开关。
- **三视图连线统一**：全览 Canvas / 泳道 / 串行共用 `routeGrid` 贴边端口、圆角、分轨、虚线、配色与箭头；全览默认绘制全部可见边。
- **游戏感交互**：全览按压回弹、选中脉冲（尊重减少动效）、多指针隔离、失焦 / 取消取消拖拽；连线热态高亮、非热态压暗。
- **导出队列**：队列上移、失败保留、重试、状态徽标；JSON 工作副本保真往返；PDF / OCR / 音视频与 TTS 预留接口协议。
- **PC 提词器 v3.60**：`pushCur` O(1)、`idxAt` 二分、`measure` 批量只读预分配；保留 DOM 原生滚动。

### Fixed
- 修复全览滚轮 / 拖动滑块后出现大面积空白。
- 修复预览点击段落 → 全览定位不准、其余块未压暗。
- 修复全局 `pointerdown` 将 `#ovCanvas` 当作空白清空选区，导致全览 Ctrl / Shift / 普通单击加选失效的回归。
- 修复中文输入法组合期间空格 / 方向键 / 快捷键与自动保存误触发；缩放后文本缓存命中旧键。

### Notes
- 联机同步协议 `SYNC_PROTO = 1` 未改，安卓提词器 v1.3.12 无需调整；随包安卓端未改。
- v4.9 压测：1000 / 2000 块 pan / zoom / hover / 框选 60fps 档，点击反馈最大 16.9ms；v5.0 正式版未重跑全套压测。
- 说明见 `docs/文字切切_v5.0_正式版说明.md`。

---

## v4.2 正式版 · 2026-12-26

> 提示显示体验修正：移除全览顶部提示条、所有提示移到底部，新增底部 HUD 堆叠与交互防重叠机制；随包安卓端仍为提词器 v1.3.12 / 遥控器 v1.1.11。

### Changed
- **全览顶部提示条移除**：删除画布顶部「全览选择 · 单击加选…」说明条；设置中心不再提供「全览顶部操作提示条」开关，旧偏好中的 `showOvHint` 自动忽略。
- **预览快照状态条移到底部**：`#previewbar` 从画布内部移到窗口底部 HUD 区，改为固定定位、随底部堆叠动态排布，不再压住顶部卡片和按钮。
- **底部 HUD 防重叠**：新增 `hudLayout / hudAudit / initHudGuard` 避让引擎——预览快照、切刀、挂起、隔离、提示胶囊五类浮层自下而上堆叠；避让快照抽屉、顶栏/操作条更多菜单、右键菜单、中键圆盘；弹窗/设置中心/放大编辑窗打开时，状态条让位且提示胶囊锚定在底部按钮栏上方。
- 提示胶囊 / 底部状态条改为直接写 `bottom` 并禁止位置过渡，避免系统「减少动画」下同帧布局读到旧位置；右键菜单等 pop 动画结束后自动重排一次。

### Fixed
- 修复全览顶部操作提示与预览快照条/画布按钮重叠的问题。
- 修复提示胶囊与挂起条、切刀条、隔离条同时出现时互相重叠、挡住按钮的问题；修复打开设置中心时提示胶囊盖住底部按钮栏的问题。

### Tests
- v4.2 HUD 防重叠专项 22/22 通过（全览无顶部提示、五层堆叠、右键菜单/抽屉/弹窗/窄窗 900×640/收起静默/旧偏好迁移/真实快照预览）。
- 既有回归 211/211 通过；压力测试运行异常 0、控制台错误 0、重复 id 0；提示突发 100 条平均 3.36ms、最大 3.8ms。
- 说明见 `docs/文字切切_v4.2_正式版说明.md`。

---

## v4.1 正式版 · 2026-12-26

> 以 PC 主界面为重点：统一设置中心、可自定义快捷键、底部提示胶囊，并完成交互压力测试与体检；随包安卓端仍为提词器 v1.3.12 / 遥控器 v1.1.11。

### Added
- **统一设置中心**：顶栏新增「设置」一级菜单与底栏「⚙ 设置」入口（`Ctrl+,`）；五个分类页签（识别与导入 / 界面与显示 / 交互与连线 / 快捷键 / 快照与维护）；支持设置 JSON 导出 / 导入、两步确认恢复默认与运行诊断（刷新 / 复制）。
- **相邻相同发言人合并开关**：设置 → 识别与导入；默认开启，关闭后相邻同人回合各自独立成块，导入与二次识别归并同时生效。
- **快捷键自定义**：32 个动作支持键帽录制、搜索过滤、单项清除、全部恢复默认；同键冲突先提示，确认覆盖后旧动作自动解绑；硬保留键拒绝并说明；提词器键位重叠时提示优先级。
- **底部固定提示胶囊**：固定在窗口底部居中（操作条上方），带类型图标与进度条，最多同时 2 条；可设置提示模式（全部 / 仅警告 / 静默关闭）、停留时长（1.2–6.0 秒）与全览顶部提示条开关。
- **低开销与减动效**：新增「低开销外观」「减少界面动效」运行期开关，并尊重系统减少动态效果设置。

### Changed
- 底栏原「⚙ 显示项」弹层与视图菜单里的版式设置迁入设置中心；偏好与显示项统一持久化到 `wallww.prefs.v1`。
- 提示胶囊在收起界面或静默关闭时立即清空，不再残留到超时。
- 快捷键统一走注册表分发：固定上下文键 → 自定义动作键；输入框 / 弹窗 / 提词器 / 录制态逐层让位。
- 帮助里的快捷键页更新为动态提示：指向设置中心改键与冲突优先级说明。

### Fixed
- 修复旧版 `openFileDialog()` 重复定义（约 40 行死代码）。
- 修复静默关闭提示后屏幕残留旧胶囊、收起状态 `#toasts` 只藏不清的问题。

### Tests
- PC 既有回归 171/171 通过；v4.1 设置 / 快捷键 / 胶囊专项 40/40 通过。
- 压力测试与体检：运行异常 0、控制台错误 0、重复 DOM id 0；快捷键 32/32 绑定、动作冲突 0、保留键冲突 0（提词器默认键重叠 2 项已提示）。
- 压力数据与短板、加固建议见 `docs/文字切切_v4.1_正式版说明.md`。

---

## v4.0 正式版 · 2026-12-26

> 从 v3.16 到 v3.65 的集中收口，版本由「顺读版」转为**正式版**；同步随包提供安卓提词器 v1.3.12 与安卓遥控器 v1.1.11。

### Added
- **全览窗口独立交互**：带连线文字块联动选中；卡片文字小标签；反向全选；切换标签页后回到初始位置；方向键移动与 Shift 连选同步定位全文预览。
- **无标题标签页补首块**：导入文件没有识别到标题时，自动以文件名作为第一个标题文字块。
- **查找 / 替换二级页**：与主界面统一风格，可选「全部标签页」搜索/替换范围（默认关闭）。
- **主页面外观与预览控制**：字体加粗多档选项；参考阅读软件的多套文字/背景配色；输出预览「置顶 / 回中 / 到底」。
- **中键容器切刀预览**：放大编辑窗内先以颜色区分预览切割效果，可撤回；退出切刀后才正式生效，并支持连续使用切刀预览。
- **沉浸式锁定**：提词器主页面新增沉浸式设置按键，启用后隐藏下方控件、状态提示与浮层。
- **局域网联机同步**：支持 PC ↔ PC、PC ↔ 安卓、安卓 ↔ 安卓，主从角色、房间码、同步内容与自动重连；双端设置面板统一。
- **提词器速度回退定位**：正常减速到最低速度后继续减速，进入带轻微后退感的平滑回退定位；按加速键平滑回正到原速度继续播放。
- **手机配套**：安卓提词器 v1.3.12、安卓蓝牙遥控器 v1.1.11。

### Changed
- **PC 提词器重构**：界面与设置面板对齐手机端设计（画面 / 播放 / 屏幕 / 联机 / 按键），保留 PC 特色功能；时间码位置、播放/暂停沉浸状态与旧设定保持一致；提示全部静默。
- **泳道 / 串行性能重构**：点选、拖动快照与虚拟化收紧，泳道点选约 4.3 倍、串行点选约 5.3 倍提速，串行滚动长帧基本清零；全览/三视图点击卡片精准定位全文预览。
- **文字选择光标**：统一为类似文档输入编辑的 I-beam 光标。
- **发言人识别库升级**：时间码前缀、VTT/SRT 字幕、嵌套括号、破折号、角色词与字幕噪声规则，提高导入识别准确度。
- **发布链路**：版本号、Release 正文与附件清单改为由 `version.json` + `release-notes.md` 驱动；Release 附件上传 PC 正式版 exe 与两个手机 APK，不上传 Win7 版本。

### Fixed
- 修复全览窗口文字排版混乱、切换标签页后定位丢失。
- 修复输出预览选中段落/卡片时跳到段首，点击预览不跳段首。
- 修复长文档「原稿逐字核对中」可能卡死，并保留预览滚动位置。
- 修复右键菜单过长或靠近窗口底部时被裁切；改为按真实尺寸自适应并可内部滚动。
- 修复 PC 暂停后安卓仍在跑、安卓长按减速回退后继续跑、联机暂停/回退不同步。
- 修复导入 / 导出与队列导出异常，补齐导出回归。

### Tested
- PC v3.65 全量回归：右键菜单 11/11、三视图与方向键 15/15、主页面 66/66、预览滚动 12/12、v3.60 功能 30/30、识别库 37/37；提词器 115/116（唯一失败为未改动的空闲隐藏动画时序临界）。
- v4.0 正式版：新增/沿用回归脚本全部通过（详见发布记录）；构建单文件 exe 并完成启动与版本号校验。

---

## v3.16 · 2026-12-14

### Changed
- **块字段收成一张表。** `id / no / sp / text / kind / frozen / disputed / fold / todo / conf / why / head / name / color2 / label / edited / linkFrom / splitFromId / children` 这 19 个字段，以前在造块（`mkBlock`）、归一化（`normalizeBlocks`）、读工作副本（`workBlocksOf`）、写工作副本（`docSavePayload`）四处各写一遍。加一个字段要改四处，漏一处就出现"内存里有、存盘没有"或反过来——读回来的块少一个 `children`，下游几十处 `b.children.map` 就连锁抛错。现在字段名、类型、默认值、合法取值集中在 `BLOCK_FIELDS` 一张表里，四处都从表里取。
- **存盘瘦身。** 等于默认值的字段不再写进文件（`id / no / text` 三项例外，身份和排序依据永远写）。417 块的话本模板从 157,613 B 降到 82,623 B（−47.6%），工作副本同比例缩小。读回来按同一张表补齐，感官上没有区别。
- **文件格式带版本。** 写 `v:3` 与 `schema:3`。新版能读 v3.12 以来的旧文件（缺字段即取默认值），旧版也能读新文件（旧版本来就按缺省补）。
- **读盘不再让发号器虚涨。** `workBlocksOf` 以前借 `mkBlock` 补字段、发完临时号再把发号器退回去；现在直接按表铺默认值 + 覆盖，`uid` 一动不动。

### Added
- `__ww.blockSchema()` 列字段表，`__ww.payloadStats()` 报瘦身比，`__ww.roundTrip()` 验打包往返一致，`__ww.normalizeList(arr)` 洗外部数组而不碰 state。

### Tested
- 无头 Chrome：字段表 19 条、打包往返 0 差异、存盘再读回逐字段 0 差异、二次存盘字节幂等；
- 真实 v3.15 工作副本（417 块，122,907 字符）读入 0 差异，瘦身重存 47,963 字符（39.0%），读回 0 差异，再存幂等；
- 坏数据 14 例（`null` / `42` / `'x'` / `[]` / 非法 `no` / 坏 `kind` / 重复 id / 悬空 `linkFrom` / 字符串 `children`）：丢 4、补 168 字段、重发 6 个 id、清 2 条悬空连线、容器补空数组；再洗一遍 0 变更；
- 压力：2,000 块打包 4 ms、读回 3 ms；417 块打包 100 次 5 ms、读回 100 次 5 ms；
- 真机 exe：首启 417 块、模板重写为 v:3 82,623 B；连开三次 `bootAt` 2320 / 2718 / 2340 ms、`fast:true`、块数 417。

---

## v3.15 · 2026-12-14

### Fixed
- **预览纸面改了字不刷新。** 重画预览的判据 `pvHoldKey` 只拼了范围、上一块、局部、选中这些**位置**信息，块内容变了键不变，纸面就一直停在旧字上。加了一层内容指纹 `pvSigOf()`（块序、编号、正文长度、标签、容器子段文本），717 块约 0.05 ms。
- **提词自愈探针失效。** 页面调 `prompt_running`，后端只有私有 `_prompt_running`，pywebview 不暴露下划线方法。补了公开转调。

### Added
- **显示编号全局去重。** `dedupeBlockNos` 顺延重排重复/非法编号，重复的一次记进台账（左栏「重复编号」能翻），不再悄悄改数。
- **坏结构自动归一。** `normalizeBlocks`（补字段、纠类型、重发 id、清悬空连线、清悬空选中）与只读体检 `auditBlocks`。
- **CSV 按记录解析。** `csvRows` 取代按行切，引号里的换行不再把一条记录拆成两半。
- **导入保真。** `workBlocksOf` / `importSpeakers` 重建发言人表，导入后不再沿用上一份稿子的人。
- **保存路径解除。** `forgetSavePath`：切标签、换稿子都解除后端的"覆盖保存"记忆，避免按 Ctrl+S 把 B 稿静默写进 A 文件。
- **导出健壮。** `xesc` 剔控制字符、`xcolor` 兜非法色值、`expqName` 清理文件名（`a/b..c` → `a_b_c-纯净.docx`）。
- **预览点段即定位。** 纸面点一段，画布跳到对应卡片（`pvJumpTo` + `VIRT.rows`），串行视图同样生效；跳转时纸面不塌缩成只剩这一段。

---

## v3.14.2 · 2026-12-12

### Fixed
- **虚拟化空壳断了连线。** 离屏卡片用 2D `translate()` 摆位，连线判定却只认 `translate3d`，空壳一律被判为"位置无效"，线就断在半空。两种写法都认。
- 纸面点段跳转时不让预览当场塌缩。

---

## v3.14.1 · 2026-12-12

### Changed
- **「增」只增不减、一直亮。** 以前是拿当前块数跟进场时的基线比，删回原样标记就灭了。改成一旦加过块就钉住。

---

## v3.14 · 2026-12-12

### Added
- **退出即清理，重开是话本。** 正常退出时把 `docs` 下的工作副本整体归档（保留最近 5 次），下次启动空白起步，直接是那份 417 块的话本模板。
- **模板缓存 `_template.json`。** 第一次启动现场识别一遍话本（四百多块要小一秒），存成模板；以后冷启动直接读，省掉识别。
- **启动计时探针。** `WWW_BOOTPROBE=1` 时把 `bootAt` 和分阶段耗时写进 `_bootprobe.txt`。

---

## v3.13.3 · 2026-12-11

### Added
- **每个标签的块数各算各的**，改块时立刻跟着变，不用等切标签重画整条标签栏。
- **「增」标记**：这份稿子进场后加过块，标签上挂一颗琥珀色「增」，一眼能认出来。

---

## v3.13.2 · 2026-12-11

### Changed
- 选中描边只画视野里的卡（字都不在的空壳画个框纯属多一次重绘）。
- 全览里格子只有指甲盖大时不画 20px 投影。

---

## v3.13.1 · 2026-12-11

### Added
- 页面里的 JS 异常留一份在 `window.__wwErr`，出问题能直接看，不弹窗不打断。

---

## v3.13 · 2026-12-11

### Added
- **真虚拟化。** 离屏卡片只留左侧色条 + 一块同高的底板（空壳），滚进视野再实体化。几百块的稿子滚动不再整页重排。
- **统计条钉在快照栏上方**，不随正文滚动；窄窗口下上半区可滚、统计不动。

---

## v3.12 · 2026-12-11

### Changed
- **折叠了就不再画线。** 折叠状态下的块保留连线数据，但端口一律不可用、画布上不画：一条连线只有在两端块都展开时才出现。折叠期间的悬空虚线、绕过竖条的乱线都由此消失。
- **跟随系统「减少动画」偏好。**

### Notes
- v3.11 的 beta 系列（折叠连线规则、统计条、420 块大稿界面）在这一版收口成正式版。

---

## v3.11 beta4 · 2026-12-11

### Added
- **收窄和折叠分成了两个动作，各管各的。** 中键圆盘「收窄」＝**所有**泳道一起收到 168px（不看选了什么，再点一次恢复）；「折叠」＝**按选中**来，选一条折一条、选两条折两条，什么都没选就全折——折下去的泳道收成 32px 竖条，颜色条和竖排名字都留着，条上多一颗「展」，点一下单独展开。
- **左栏发言人条目和泳道是同一个开关。** 点左栏某一行的「▾」，这一位的泳道同时收成竖条、他的块先藏起来；在中键里折了泳道，左栏那一行自动压成一行；`Shift` + 点「▾」＝全部一起折／展开。以前这是两套互不知情的状态，会出现"左栏写着收窄、画布还摊开着"。
- **整条发言人栏可以折。** 标题行右侧的「«」把左栏收成 34px 竖标签（竖排「发言人」＋人数），点回来还原。
- **标签粘连的块自动进争议。** 一句里挤着「画外音（女）·康复患者1（语音）·患者家属（男）……」十几个标签时，识别器只认下第一个名字、其余全成正文。现在导入时会按"用 `·` 切出 ≥4 段、六成以上是短段、括号注释 ≥2 处、角色词命中 ≥3 段"判定，命中即标为争议并写明原因，不自动拆（拆错比不拆更难收拾）。手动取消过争议的块按正文指纹记住，下次不再标回。
- **二次识别的下拉列表框修好了。** 以前把全部发言人原样铺进去，可疑名字自己也在列表里（一路回车就"归并到自己"），未命名也在。现在排除本次清单里的可疑名字、排除「未命名*」、只留有块的发言人、按块数从多到少排，选项上直接写「N 块」。

### Changed
- **长块展开后高度定死，进度改看"第几成"。** 展开的长块卡片高度一次定死（不超过当前画布区），看后面的字用卡片外侧右边那条竖滑块，读数是 0%–100%，鼠标停在滑块上滚轮也能推。
- **交互设置多了一组。**「视图 → 连线与放置设置…」里可以挑端口大小四档（小／中／大／特大），以及挂起落点、拷贝后释放、拖块压块这些手感项。
- **结构性操作有一下反馈。** 删除＝卡片碎开淡出，合并／组合＝新卡亮一下（组合用紫色），拆分＝一道亮线从切点扫开；系统开了「减少动态效果」时自动跳过。
- 顶栏改成能换行的条带：窗口拉窄时「另存为／收起界面／提词」这些主按钮不再被挤出或压到标签条上。

### Fixed
- **折了一条泳道再切全览，整页格子会空一块、末尾错位。** 全览走的是网格摆位，从不清理折叠时打上的 `lanefold`（`display:none`），于是被折那一层的卡片在全览里仍是隐藏的，格子里留下一个个空洞，画布高度还算错。现在全览量格子之前先把折叠标记全部摘掉，退回泳道时再按折叠状态重新打上。
- 卡片左侧的颜色条不再从圆角戳出去。
- 长卡片进度滑块方向反了（拖到底反而回顶部），读数改成"看到第几成"。

### Tested
- Headless Chrome，19 项回归全绿、0 JS 错误：收窄全 168px／折叠单选 7 块可见 17／多选 2 条可见 11／不选全折可见 0／左栏箭头与泳道互相同步／Shift 全折全展／泳道→串行→全览→泳道各 24 块／折叠后切全览 24 块 0 空洞／全文搜索／导出 24 段齐全／冻结块不导出／标签粘连正例命中反例不误报／隔离压暗 23 块／圆盘 8 项／多标签新建／提词 24 段／中英切换正文不动。
- 72 块（示例稿复制三遍）压测：折叠后切全览，修复前 54 块可见、18 个空洞，修复后 72 块铺满。

---

## v3.10 · 2026-12-10

### Added
- **Speed control you can keep pressing.** Nudging the speed while paused now flips the direction immediately — press "slower" on a paused teleprompter and the text starts walking backwards (the sign follows the last key, the magnitude keeps climbing), then keeps accelerating while you tap. Five bump steps: 20 / 40 / 80 / 120 / 160 wpm. Made for stage work: "I went one line too far."
- **Bottom bar that only shows up when you reach for it.** The whole control strip is silent until the pointer comes within 96 px of the bottom edge, then stays up for a moment after it leaves.
- **Jump size is yours to choose**: whole segment / one screen / three lines / one line, remembered between runs. `←` `→` in the teleprompter and the panel buttons both follow it.
- **Decide what happens after a jump**: keep scrolling (handy for rehearsals) or stop on the spot (the old behaviour, and still the default). `PageUp` / `PageDown` follow the same setting.

### Fixed
- **Double-clicking into a long segment no longer throws you back to its first line, and you can scroll while typing.** Two separate causes: `focus()` made the browser scroll the caret into view, and `content-visibility: auto` on off-screen segments collapsed them to 140 px placeholders, dragging the segment under your cursor upwards. The caret now lands on the line you double-clicked (measured per character, not estimated), the container can no longer be scrolled programmatically, the wheel and `PageUp` / `PageDown` move the text while the caret follows.
- **Single-clicking the segment you are already reading no longer rewinds it to its start.** Clicking a different segment still jumps to that segment's beginning and resets the speed.

### Tested
- Headless Chrome, 52 px type, a 562-character segment: click at the tail keeps offset and segment top unchanged (0 px drift); double-click at y = 520 lands the caret at character 467 on the clicked line; wheel ±600 / −300 → ±540 / −270; `PageDown` / `PageUp` → ±499; keep mode continues scrolling after a jump, stop mode halts.

---

## v3.9 · 2026-12-10

### Added
- **Selected character count, everywhere you look.** The action bar reads `已选 3 · 共 128 字`; the Stats panel adds `选中 3 块 · 128 字`; the preview pane header shows the same total. The teleprompter header now reports the whole run (`共 14,503 字`) and its bottom bar the current segment (`第 3 / 41 段 · 本段 320 字`).
- Nine new i18n rules cover the counted strings, so they still read naturally in English (535 entries / 50 rules).

### Fixed
- **Part of a several-thousand-character block going missing after a split, and link lines landing on the wrong container.** Two independent causes:
  1. Card bodies had no height cap: an expanded block of 5,000+ characters stretched its card thousands of pixels tall, pushed every later block off screen and left `linkFrom` anchors pointing into the void. Card bodies are now clamped to `min(54vh, 520px)` with `共 N 字 · 双击看全文` in the footer — the full text stays in the block, the preview pane and the edit window.
  2. Block ids were derived from a running counter that rolled back after merges and deletions, so a freshly created or split block could reuse a live id. Two blocks sharing an id collapse into one card: one looks like it vanished and the other's links land on it. Ids are now issued through a `USED_IDS` uniqueness check (`nextBlockId`), and the counter is seeded from the maximum of both `no` and id suffixes on load.
- **Older files are healed on open.** `repairIds` renumbers duplicate or missing ids and drops links that point at blocks which no longer exist — references only, not one character of text — and reports what it fixed.
- Long blocks now say how long they are on the card foot, since the body is clipped.

### Tested
- A single **100,000-character** block: create 110 ms, expand 40 ms, layout 39–106 ms, card height capped at 521 px; split yields one extra block with every id unique; undo/merge/delete/new cycle never repeats an id; console errors 0.
- Geometry pass: zero card overlap, every link endpoint inside a card rectangle, including while links are hanging.
- 5,843-character block: split, then split the remainder — blocks in order, ids unique, document total unchanged at 6,509 字, selected pair reports 5,843 字.

---

## v3.8 · 2026-12-10

### Added
- **Bilingual UI (Chinese / English).** A `中 / EN` pill on the title bar switches the whole interface. The dictionary (`src/i18n.js`) holds 535 entries plus 41 numeric sentence rules; it translates what is drawn on screen — text nodes, `title` / `placeholder` / `aria-label` — and restores the Chinese on the way back.
- **Script text is never translated.** Block bodies, teleprompter text, the zoom editor and the paper preview keep the user's words. The wordmark 文字切切 and the icon stay Chinese by design.
- The teleprompter window and the timecode overlay follow the interface language (via `ui_cfg.json` and the language field returned by `poll_prompt` / `state_get`), without reopening.
- English edition of the built-in playbook: *Sample · Rift the Cutter*, same story and same three gates (Rift, Master Seam, Narrator, Ledger, Cloud, Sticky, Twin, Campfire, Lantern, Mirror, Tally, Void, Prism, Flat, Tie).
- English manual `文字切切_v3.8_使用说明_EN.md` / `.docx`, section for section with the Chinese one.
- Tooltips and status toasts are covered too (49 tooltips, 154 messages).

### Fixed
- In English the longer words pushed the header into vertical text, wrapped `Save as` / `Collapse UI` and clipped `Overview`. The header now never wraps in any language: search and replace fields shrink first, then the zoom label steps aside; under 1500px the buttons tighten.
- Switching back to Chinese left input `placeholder` text in English — both versions are now stored per attribute and restored.
- `app.py` reported version 3.7 (window title, tray, About) while the UI said 3.8; now 3.8.
- The English demo lost its third context link (anchor text mismatch: "these blocks" vs "these two blocks").

### Housekeeping
- Sources, docs, screenshots, maintenance scripts and builds split into folders; README (zh + en), LICENSE (MIT), CHANGELOG, `.gitignore` added for the GitHub release.

---

## v3.7 · 2026-12-10

### Fixed
- **Stutter and inconsistent colour blocks** when double-click editing long paragraphs in the teleprompter. Entering edit no longer changes the paragraph box (`padding` / negative `margin` removed; a zero-footprint teal `outline` marks it instead), other paragraphs are no longer dimmed to 14% opacity, the whole page no longer becomes a GPU composite layer while typing, and off-screen paragraphs are skipped with `content-visibility`.

### Added
- **Two timecode modes**, switchable at any time: **scroll timer** (runs with the teleprompter scrolling, stops with it) and **total timer** (global stopwatch, runs until reset). Three entry points (overlay control bar, `⚙` panel, the two lines on the prompt window) share one state; a small hint line names the active clock.
- The prompt window header gained a total-time line; click to pause/resume, double-click to reset.
- The built-in playbook was rewritten end to end (13 chapters + appendices, ~20% longer, fifteen characters with distinct tempers), with containers, context links and three clipboard snippets staged inside it.
- **Chapter Zero · Three Gates** — a folded card, a frozen target (press `F` to thaw) and a three-speaker card to break apart with `S`: features turned into playable gates, plus a guide telling the first-time user to thaw the text below before reading on.

### Fixed
- `S` was labelled in the menu but never bound; selecting a block and pressing `S` now splits (on a container: breaks the group apart).
- After a version bump renumbered the sample, stale fold memory opened the gates at launch; fold memory for that document is cleared on upgrade.
- Samples saved by older versions are replaced in place on upgrade (user documents untouched).

---

## v3.6 · 2026-12-10

### Added
- **Timecode overlay**: the scroll timer enlarged into an always-on-top window (View menu, or `⏱ overlay` on the prompt bar). Draggable, adjustable backdrop, size, width and colour; start/pause and ±10 s on the overlay itself.
- Two-way time sync between prompt window and overlay every 0.4 s; with no prompt window open the overlay becomes a local stopwatch.

---

## v3.5 · 2026-12-10

### Fixed
- Three-view state machine: `overview → serial` used to fall through to lanes.

### Changed
- View switch became "Lanes L / Serial R / Overview O"; Collapse UI moved to the title bar.
- Menu bar regrouped into six groups, names matched to behaviour.

### Added
- Speaker whitelist (Help menu).
- Export queue (Save as → "Add to queue" / "Export now", batched from the File menu).
- Built-in teaching playbook on first launch.

---

## Earlier versions

v2.x – v3.4: block recognition and speakers, three views, containers and folding, context links, freeze/disputed, snapshots and rollback, clipboard, exports, teleprompter (borders, layout, reverse scroll, mirror, focus band, per-speaker filtering, in-place editing), multi-document tabs, export queue groundwork.
