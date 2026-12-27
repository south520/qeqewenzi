/* ============================================================================
   文字切切 · 界面双语层（v3.9）
   三扇窗（主界面 / 提词器 / 时间码浮窗）共用这一份字典。

   做法：不改原来的每一处中文，只把"画出来的字"翻一遍——
   走一遍 DOM 的文本节点，命中字典就换成英文；切回中文时按记下的原文复原。
   字典里没有的条目（比如软件名、logo、用户自己的稿子）一律原样保留，
   所以英文界面里「文字切切」这四个字还是中文。

   给开发者：要加词，只在 WW_I18N.en 里加一条「中文原文: English」即可；
   带数字的句子（"已选 3 块"）写进 WW_I18N.rules，用正则 + 替换模板。
   ========================================================================== */
window.WW_I18N = {
  en: {
    /* ---------- 菜单：文件 ---------- */
    '文件': 'File',
    '编辑': 'Edit',
    '视图': 'View',
    '发言人': 'Speakers',
    '快照': 'Snapshots',
    '帮助': 'Help',
    '语言': 'Language',
    '中文': 'Chinese',
    '界面语言': 'Interface language',
    '即时切换': 'Instant switch',
    '显示语言': 'Display language',
    '切换整个界面的显示语言（中文 / English），并记住下次启动使用；文稿正文与软件名保持不变。': 'Switch the whole interface language (Chinese / English); the choice is remembered for next launch. Document text and the app name stay unchanged.',
    '原顶栏「中 / EN」已移到这里，减少顶栏占用、避免误触。': 'The old top-bar 中 / EN switch now lives here to keep the header compact and avoid accidental taps.',
    '块缩放': 'Block zoom',
    '文字块视觉比例': 'Block visual scale',
    '70%–150%，100% 为标准比例；实际缩放还会结合窗口宽高自适应计算，与顶栏滑块、Ctrl+滚轮同步。': '70%–150%, with 100% as the standard. Actual scaling also adapts to the window size and stays in sync with the top-bar slider and Ctrl+wheel.',
    '新建标签': 'New tab',
    '导入文档…': 'Import…',
    '关闭标签': 'Close tab',
    '下一个标签': 'Next tab',
    '保存工作副本': 'Save working copy',
    '另存为…': 'Save as…',
    '自动保存': 'Auto-save',
    '恢复上次自动保存': 'Restore last auto-save',
    '导出纯净 Word（无颜色）': 'Export clean Word (no colors)',
    '导出队列…': 'Export queue…',
    '文档名称与说明…': 'Document title & notes…',
    '回收站': 'Recycle bin',
    '快速保存': 'Quick save',

    /* ---------- 菜单：编辑 ---------- */
    '撤销': 'Undo',
    '重做': 'Redo',
    '撤销合并': 'Undo merge',
    '合并为一个块': 'Merge into one block',
    '合并选中块': 'Merge selected',
    '拆分选中块': 'Split selected',
    '在句边界拆分': 'Split at sentence boundary',
    '组合成容器': 'Group into container',
    '新建文字块…': 'New block…',
    '新建块 · 沿用上一位发言人': 'New block · keep last speaker',
    '放大编辑…': 'Zoom edit…',
    '放大编辑文字…': 'Zoom edit text…',
    '变更发言人…': 'Change speaker…',
    '冻结／解冻': 'Freeze / Unfreeze',
    '标记／取消争议': 'Mark / unmark dispute',
    '挂起／放回': 'Hold / release',
    '选中全部块': 'Select all blocks',
    '选中冻结块': 'Select frozen blocks',
    '选中争议块': 'Select disputed blocks',
    '全选': 'Select all',
    '取消选择': 'Clear selection',
    '隔离选中块': 'Isolate selection',
    '取消隔离': 'Clear isolation',
    '上移': 'Move up',
    '下移': 'Move down',
    '移到顶部': 'Move to top',
    '移到底部': 'Move to bottom',
    '删除': 'Delete',
    '切刀：按句切分': 'Cutter: split by sentence',
    '切分与合并': 'Split & merge',

    /* ---------- 菜单：视图 ---------- */
    '泳道': 'Lanes',
    '串行': 'Serial',
    '全览': 'Overview',
    '折叠全部容器': 'Collapse all containers',
    '展开全部容器': 'Expand all containers',
    '折叠全部长块': 'Collapse all long blocks',
    '展开全部长块': 'Expand all long blocks',
    '折叠选中块': 'Collapse selected',
    '上下文连线': 'Context links',
    '紧凑泳道：收起空泳道': 'Compact lanes: hide empty ones',
    '收回手动展开的泳道': 'Reset manually expanded lanes',
    '泳道宽度自适应窗口': 'Fit lane width to window',
    '泳道宽度': 'Lane width',
    '泳道版式': 'Lane layout',
    '字号': 'Font size',
    '显示': 'Show',
    '时间码': 'Timecode',
    '时间码浮窗…': 'Timecode overlay…',
    '收掉时间码浮窗': 'Close timecode overlay',
    '收起界面': 'Collapse UI',
    '展开 ⌄': 'Expand ⌄',
    '界面已收起': 'UI collapsed',

    /* ---------- 菜单：发言人 ---------- */
    '发言人管理…': 'Speakers…',
    '发言人白名单…': 'Speaker whitelist…',
    '二次识别可疑发言人…': 'Re-detect suspicious speakers…',
    '二次识别 · 可疑发言人': 'Re-detect · suspicious speakers',
    '待处理清单…': 'To-do list…',
    '待处理清单': 'To-do list',
    '按状态': 'By status',
    '排序': 'Sort',

    /* ---------- 菜单：快照 ---------- */
    '立即存快照': 'Snapshot now',
    '预览快照': 'Preview snapshot',
    '回滚到此处': 'Roll back to here',
    '保留数量': 'Keep count',
    '自动快照': 'Auto snapshot',
    '快照与回滚怎么用': 'How snapshots work',
    '折叠时间轴': 'Collapse timeline',

    /* ---------- 菜单：帮助 ---------- */
    '使用说明': 'Manual',
    '快捷键一览': 'Keyboard shortcuts',
    '关于文字切切': 'About 文字切切',

    /* ---------- 顶栏 / 工具条 ---------- */
    '缩放': 'Zoom',
    '全文搜索': 'Search all',
    '替换': 'Replace',
    '替换成…': 'Replace with…',
    '替换全部': 'Replace all',
    '另存为': 'Save as',
    '提词': 'Teleprompter',
    '选中块': 'Selected block',
    '新建': 'New',

    /* ---------- 左栏 ---------- */
    '句选可多选': 'Multi-select lines',
    '全部': 'All',
    '筛选': 'Filter',
    '搜索发言人…': 'Search speakers…',
    '容器': 'Container',
    '已挂起': 'Held',
    '已隔离': 'Isolated',
    '待办': 'To-do',
    '未命名': 'Unnamed',

    /* ---------- 画布 / 卡片 ---------- */
    '选中冻结块': 'Select frozen',
    '块': 'block',
    '字': 'chars',
    '个': '',
    '容器 · 组合': 'Container · group',
    '折叠': 'Collapse',
    '收起': 'Collapse',
    '展开': 'Expand',
    '冻': 'FROZEN',
    '改': 'EDIT',
    '争议': 'DISPUTE',
    '挂起': 'Hold',
    '原位': 'origin',
    '未选择': 'Nothing selected',
    '块编号': 'Block no.',
    '画布空白处': 'empty canvas',
    '右键块＝块菜单 · 空白拖框多选 · 滚轮缩放': 'Right-click a block for its menu · drag on empty canvas to box-select · wheel to zoom',
    '双击块＝改字 · 拖块相碰＝连上下文': 'Double-click a block to edit · drop one block onto another to link them',
    '中键单击＝快捷圆盘': 'Middle-click for the quick wheel',

    /* ---------- 右栏：预览 / 剪切板 ---------- */
    '输出预览 · Word': 'Preview · Word',
    '输出预览': 'Preview',
    '换行': 'Wrap',
    '选择块后，这里显示导出效果': 'Select blocks to preview the export here',
    '只预览这一块': 'Preview this block only',
    '退出预览': 'Exit preview',
    '剪切板': 'Clipboard',
    '清空': 'Clear',
    '反序': 'Newest last',
    '监听': 'Watch',
    '搜索剪贴板…': 'Search clipboard…',
    '＋收下': '+ Keep',
    '单击＝复制 · 双击＝插入': 'Click to copy · double-click to insert',
    '快照': 'Snapshots',
    '拖右下角缩放': 'Drag the corner to resize',
    '取消': 'Cancel',
    '关闭': 'Close',
    '确定': 'OK',

    /* ---------- 底栏 / 提示 ---------- */
    '冻结': 'Freeze',
    '解冻': 'Unfreeze',
    '标记争议': 'Mark dispute',
    '合并': 'Merge',
    '拆分': 'Split',
    '组合': 'Group',
    '拆散组合': 'Ungroup',
    '＋ 新块': '+ New',
    '↑ 上移': '↑ Up',
    '↓ 下移': '↓ Down',
    '已选': 'Selected',
    '空格右键＝新建块': 'Right-click empty canvas = new block',
    'Esc 也可放回': 'Esc releases too',
    '退出切刀': 'Exit cutter',
    '切刀已开 · 十字光标停在句末点上点一下，就从那儿切开（Esc 退出）': 'Cutter on · click a sentence end to cut there (Esc to exit)',
    'Esc 退出': 'Esc to exit',
    '快捷工具': 'Quick tools',
    '拷贝': 'Copy',
    '释放': 'Release',
    '抓取': 'Grab',
    '保留': 'Keep',
    '行数': 'Lines',
    '已挂起': 'Held',
    '手上': 'In hand',
    '切刀': 'Cutter',
    '收窄': 'Narrow',
    '收窄泳道': 'Narrow lanes',
    '隔离': 'Isolate',
    '取消隔离': 'Clear isolation',
    '已选 0': '0 selected',
    '未处理': 'Open',
    '已处理': 'Done',
    '并入': 'Merge into',
    '新增': 'Add',
    '改名': 'Rename',
    '颜色': 'Color',
    '白名单': 'Whitelist',
    '一行一个名字': 'One name per line',
    '保存': 'Save',
    '已保存': 'Saved',
    '全部保存': 'Save all',
    '刷新': 'Refresh',
    '上一处': 'Previous',
    '下一处': 'Next',
    '上一条': 'Previous',
    '下一条': 'Next',
    '无': 'none',
    '共': 'of',
    '条': 'items',
    '导入': 'Import',
    '导出': 'Export',
    '加入队列': 'Add to queue',
    '全部导出': 'Export all',
    '格式': 'Format',
    '文件名': 'File name',
    '来源': 'Source',
    '块数': 'Blocks',
    '移除': 'Remove',
    '置顶': 'Pin',
    '删除这条': 'Delete this item',
    '复制': 'Copy',
    '插入': 'Insert',
    '撤销合并': 'Undo merge',

    /* ---------- 提词器窗口 ---------- */
    '提词 · 文字切切': 'Teleprompter · 文字切切',
    '提词': 'Teleprompter',
    '▶ 播放': '▶ Play',
    '暂停': 'Pause',
    '速度': 'Speed',
    '版式 Aa': 'Layout Aa',
    '版式 · 行距与字距': 'Layout · line & letter spacing',
    '行距': 'Line height',
    '字距': 'Letter spacing',
    '左边界': 'Left margin',
    '右边界': 'Right margin',
    '边界 G': 'Margins G',
    '复位版式': 'Reset layout',
    '专注 L': 'Focus L',
    '镜像 M': 'Mirror M',
    '倒 ↑': 'Rev ↑',
    '倒': 'Rev',
    '只滚': 'Follow',
    '字号': 'Font size',
    '全屏 F11': 'Fullscreen F11',
    '复位': 'Reset',
    '关闭 Esc': 'Close Esc',
    '第 1 / 1 段': 'Segment 1 / 1',
    '余 --:--': 'Left --:--',
    '总 00:00:00': 'Total 00:00:00',
    '220 字/分': '220 wpm',
    '+1 分': '+1 min',
    '+10 秒': '+10 s',
    '−1 分': '−1 min',
    '−10 秒': '−10 s',
    '⏱ 浮': '⏱ Float',
    '提词快捷键 · 点右侧按键改': 'Teleprompter keys · click a key to rebind',
    '点按键 → 直接按新键（可带 Ctrl / Alt）。F11 与 Esc 固定，避免把窗口关死了没退路。': 'Click a key, then press the new one (Ctrl / Alt allowed). F11 and Esc are fixed so you can never lock yourself out.',
    '改动即时保存，下次开窗还在': 'Saved instantly, still there next time',
    '恢复默认': 'Restore defaults',
    '这个提词窗口没有拿到稿子。': 'This teleprompter window got no script.',
    '回主窗口选中要念的块，再按一次 F9。': 'In the main window, select the blocks to read and press F9 again.',
    '行距越大越松；字距给负值会收紧': 'Bigger line height = looser; negative letter spacing tightens',

    /* ---------- 时间码浮窗 ---------- */
    '时间码浮窗': 'Timecode overlay',
    '正计时': 'Elapsed',
    '全计时': 'Total',
    '正计时 · 跟滚动': 'Elapsed · follows scroll',
    '正计时 · 等提词器': 'Elapsed · waiting for teleprompter',
    '全计时 · 不停': 'Total · never stops',
    '正计时＝播才走、停就停；全计时＝开窗就走到你按复位。': 'Elapsed runs only while scrolling; Total runs until you reset it.',
    '底纹': 'Backdrop',
    '宽度': 'Width',
    '字大小': 'Text size',
    '拖动数字可移动位置。底纹是底色深浅（0 最深、投浅色画面时调亮）。': 'Drag the digits to move it. Backdrop is how dark the plate is (0 = darkest; raise it for bright screens).',

    /* ---------- 常见提示 ---------- */
    '已复制': 'Copied',
    '已粘贴': 'Pasted',
    '已删除': 'Deleted',
    '已撤销': 'Undone',
    '已重做': 'Redone',
    '已冻结': 'Frozen',
    '已解冻': 'Unfrozen',
    '已挂起，滚到目标块点一下即可接上': 'Held — scroll to the target block and click it to link',
    '已放回': 'Released',
    '已取消': 'Cancelled',
    '已选中': 'Selected',
    '已保存到剪贴板': 'Saved to clipboard',
    '已在剪贴板里': 'Already in clipboard',
    '没有可复制的块': 'No blocks to copy',
    '先选中块': 'Select blocks first',
    '没有选中的块': 'No blocks selected',
    '标签已关闭': 'Tab closed',
    '已新建标签': 'New tab created',
    '请输入内容': 'Enter some text',
    '请输入要查找的文字': 'Type something to find',
    '没找到': 'Not found',
    '展开全文': 'Expand',
    '展开全文 · 共': 'Expand · ',
    '∈容器': '∈ container',
    '错缝比例': 'Stagger',
    '纸上预览': 'Paper preview',
    '放大窗': 'Zoom window',
    '标签': 'Tags',
    '文档': 'Doc',
    '标记': 'Marks',
    '选择': 'Select',
    '中键': 'Middle',
    '统计': 'Stats',
    '自动': 'Auto',
    '收起全部': 'Collapse all',
    '展开全部': 'Expand all',
    '这份稿子还没有块': 'This script has no blocks yet',
    '画布空白处右键': 'Right-click empty canvas',
    '搜索': 'Search',
    '上一页': 'Prev',
    '下一页': 'Next',
    '完成': 'Done',
    '已全部处理': 'All handled',
    '没有待处理项': 'Nothing to handle',
    '导出中': 'Exporting',
    '等待导出': 'Queued',
    '导出完成': 'Exported',
    '队列为空': 'Queue is empty',
    '拖到这里': 'Drop here',
    '编辑文字': 'Edit text',
    '变更发言人': 'Change speaker',
    '正文': 'Body',
    '发言人：': 'Speaker: ',
    '勾选可多选': 'Multi',
    '折叠发言人栏（把宽度让给画布）': 'Collapse the speaker panel',
    '发言人栏已折叠 · 点竖标签或这里展开': 'Speaker panel collapsed · click the rail to expand',
    '展开发言人栏': 'Expand the speaker panel',
    '发言人栏已折叠 · 画布多出 152px': 'Speaker panel collapsed · +152px canvas',
    '发言人栏已展开': 'Speaker panel expanded',
    '折叠／展开这一位的泳道（左栏压成一行，画布上那几块先收起）· Shift+点＝全部一起': 'Fold or unfold this speaker\'s lane (row collapses, its blocks hide) · Shift+click = all',
    '标签粘连：正文里挤着好几位发言人的标签': 'Labels stuck together: several speakers\' labels sit inside one paragraph',
    '发言人条目已全部收窄 · 一行一位': 'All speaker rows shrunk · one line each',
    '发言人条目已全部展开 · 字号与块数回来了': 'All speaker rows expanded · word and block counts are back',
    '勾选多选 · 全选／反序／监听在上方 · 单击复制 · 双击插入 · 📌置顶 · 拖上沿调高': 'Tick to multi-select · All / Newest last / Watch above · click to copy · double-click to insert · 📌 pin · drag the top edge to resize',
    '全文搜索  Ctrl+F': 'Search all  Ctrl+F',
    '替换成…  Ctrl+H': 'Replace with…  Ctrl+H',
    '搜索剪切板…': 'Search clipboard…',
    '在这里改字：回车分段，Esc 取消，Ctrl+S 保存': 'Edit here: Enter for a new paragraph, Esc to cancel, Ctrl+S to save',
    '（切刀／挂起／隔离／冻结）': '(cutter / hold / isolate / freeze)',
    '选中块：冻结／合并／拆分 · 空白右键＝新建块': 'Selected: freeze / merge / split · right-click empty canvas = new block',
    '块 · 滚到目标块后点它即可连上': 'blocks · scroll to the target and click it to link',
    '挂起（拿到手边）': 'Hold (bring to hand)',
    '自动换行：开': 'Wrap: on',
    '自动换行：关': 'Wrap: off',
    '原文发言人标签': 'Original speaker labels',
    '全部按右边填的并入': 'Merge all as filled on the right',
    '退出 Esc': 'Exit Esc',
    '恢复': 'Restore',
    '放回': 'Release',
    '片段': 'Snippet',
    '50% 透明（三个视图都一样）': ' at 50% in all three views',
    '全览（O）': 'Overview (O)',
    '泳道（L）': 'Lanes (L)',
    '串行（R）': 'Serial (R)'
,
    "上一处（Shift+Enter）": "Previous match (Shift+Enter)",
    "上下拖动可调整高度": "Drag up or down to resize",
    "上移一格（Alt+↑）": "Move up a slot (Alt+Up)",
    "下一处（Enter）": "Next match (Enter)",
    "下移一格（Alt+↓）": "Move down a slot (Alt+Down)",
    "串行：收成一列，从上往下顺着读（R）": "Serial: one column, read top to bottom (R)",
    "全览：所有块铺满一屏，先看全局（O）": "Overview: every block on one screen (O)",
    "全计时：开窗即走，只有复位才归零": "Total timer: runs with the window, only Reset clears it",
    "全选／取消全选（按当前搜索结果）": "Select all / clear (current search hits)",
    "关掉浮窗": "Close the overlay",
    "内容标尺：点击可跳转": "Content ruler: click to jump",
    "减 10 秒": "-10 s",
    "切换计时方式：正计时（跟滚动）/ 全计时（全局不停）": "Timer mode: scroll timer (follows reading) / total timer (never stops)",
    "加 10 秒": "+10 s",
    "反向滚动：文字往下走（镜面提词用）": "Reverse scroll: text runs downward (for mirror prompts)",
    "反转排序（新的在上／新的在下）": "Reverse order (newest first / newest last)",
    "另存为（Ctrl+Shift+S）": "Save as (Ctrl+Shift+S)",
    "导入文档…（可多选，每个文件开一个标签）": "Import documents… (multi-select, one tab per file)",
    "展开界面（数据没动，只是把界面收起来）": "Expand UI (data untouched, only the UI was folded)",
    "左右拖动调整预览栏宽度（双击复位）": "Drag sideways to resize the preview pane (double-click to reset)",
    "开启后，在系统里任意程序复制文字，都会自动收进这里（需允许读取剪贴板，页面在前台时生效）": "When on, text copied in any app lands here (clipboard read permission needed, works while this page is in front)",
    "开始 / 暂停": "Start / pause",
    "开着：内容有改动就每 60 秒自动存一份快照（收藏的不会被清掉）": "On: a snapshot every 60 s when content changed (starred ones are kept)",
    "快捷键设置": "Shortcut settings",
    "把全部命中一次换掉（可撤销）": "Replace every hit at once (undoable)",
    "把当前全部块选上": "Select every block in view",
    "把选中块的文字收进来": "Pull the selected blocks' text into the clipboard",
    "按住拖动，跳到任意一段": "Hold and drag to jump to any segment",
    "按发言人过滤：只滚自己那几段": "Filter by speaker: scroll only that speaker's segments",
    "排序方式": "Sort by",
    "提词：单开一个念稿窗口（F9），可拖到会场大屏再全屏": "Teleprompter: a separate reading window (F9), drag it to the venue screen and go fullscreen",
    "收起界面：只留菜单与标题条（Ctrl+Shift+H）": "Collapse UI: keep only the menu and title bar (Ctrl+Shift+H)",
    "放大字号": "Larger type",
    "新建一个文字块（含发言人）": "New block (with speaker)",
    "时间码浮窗：把上面的正计时放大摆到屏幕最上层，可拖动、可调透明度和字号": "Timecode overlay: the scroll timer enlarged and kept on top, draggable, with opacity and font size",
    "显示左右边界线并可直接拖": "Show the left and right text edges, drag them directly",
    "替换当前这一处": "Replace this hit",
    "正计时：点一下校对或复位": "Scroll timer: click to adjust or reset",
    "泳道：按发言人分列排版，可拖拽（L）": "Lanes: one column per speaker, draggable (L)",
    "清空剪切板（置顶的会留下）": "Clear the clipboard (pinned items stay)",
    "界面语言 / UI language": "UI language",
    "目光专注：上下黑帘夹一条亮带；两侧把手上下拖可移亮区，Shift+拖调高度": "Focus band: black curtains above and below a lit strip; drag the side handles to move it, Shift-drag to change its height",
    "缩小字号": "Smaller type",
    "自动换行": "Word wrap",
    "行距 / 字距（也可按 Alt+↑↓ 调行距）": "Line / letter spacing (Alt+Up/Down also changes line spacing)",
    "计时方式 / 底纹 / 字号 / 宽度 / 颜色": "Timer mode / backdrop / size / width / colour",
    "识别时拿不准的块，集中在未命名里等人工确认": "Blocks the parser was unsure about wait in Unnamed for a human check",
    "逐条确认待办块的发言人": "Confirm the speaker of each pending block",
    "预览栏加宽／还原": "Widen / restore the preview pane",
    "一次只能拆一块": "One block at a time",
    "串行阅读态：不拖拽 · 换位用卡片右侧 ▲▼ 或 Alt+↑/↓（Shift 直接到顶/到底）": "Serial reading mode: no dragging · reorder with ▲▼ on the card or Alt+Up/Down (Shift jumps to top/bottom)",
    "二次识别完成：共归并": "Second pass done: merged ",
    "保存失败": "Save failed",
    "先双击块打开编辑窗，再双击片段插入": "Double-click a block to open the editor, then double-click a snippet to insert it",
    "先在右侧填一个目标发言人": "Fill in a target speaker on the right first",
    "先在搜索框里填要查找的字": "Type what to find in the search box first",
    "先填一个发言人再确认": "Pick a speaker, then confirm",
    "先填一个目标发言人（可以直接敲新名字）": "Type a target speaker first (a new name is fine)",
    "先打开或新建一个标签再排队": "Open or create a tab before queueing",
    "先搜一下，或用「全部」一次换完": "Search first, or use Replace all",
    "先选一位发言人": "Pick a speaker first",
    "先选中块，再收进剪切板": "Select blocks first, then pull them into the clipboard",
    "先选中块，再调顺序": "Select blocks first, then reorder",
    "先选中要挂起的块": "Select the blocks to hold first",
    "先选中要改发言人的块": "Select the blocks whose speaker you want to change",
    "先选中要改的块": "Select the blocks to change first",
    "先选中要留下来的块，再隔离": "Select the blocks to keep, then isolate",
    "全选": "Selected all: ",
    "冻结块不可删除，请先解冻": "Frozen blocks can't be deleted — thaw first",
    "冻结块不可合并": "Frozen blocks can't be merged",
    "冻结块不可拆分": "Frozen blocks can't be split",
    "冻结块不可拆分，请先解冻": "Frozen blocks can't be split — thaw first",
    "冻结块不可断开关联，请先解冻": "Frozen blocks can't be unlinked — thaw first",
    "冻结块不可移动，请先解冻": "Frozen blocks can't be moved — thaw first",
    "冻结块不可编辑，请先解冻": "Frozen blocks can't be edited — thaw first",
    "冻结块不能建立上下文，请先解冻": "Frozen blocks can't gain context — thaw first",
    "冻结块不能建立连线": "Frozen blocks can't be linked",
    "冻结块不能挂起，请先解冻": "Frozen blocks can't be held — thaw first",
    "冻结块已跳过，只挂起": "Frozen blocks skipped; held ",
    "切刀已开 · 把准星停在句末点（。！？）上一点就从那儿切开；放大窗里也能切；Esc 退出": "Cutter on · park the crosshair on a sentence end (。！？) and click to cut there; works in the zoom window too; Esc to exit",
    "切刀已收": "Cutter off",
    "切到「": "Switched to \"",
    "剪切板已经是空的": "The clipboard is already empty",
    "勾选": "Ticked ",
    "发言人恢复原始顺序 · 泳道跟着回到原始顺序": "Speakers back in their original order · lanes follow",
    "发言人按「": "Speakers sorted by \"",
    "右侧预览已切换为单块": "Preview switched to a single block",
    "含冻结块，先解冻再调整顺序": "Frozen blocks included — thaw before reordering",
    "含冻结块，冻结块不参与批量修改，请先解冻": "Frozen blocks included — they stay out of batch edits, thaw first",
    "回到泳道编辑视图": "Back to the lane editor",
    "回收站是空的": "The bin is empty",
    "容器 #": "Container #",
    "容器请用「拆分」→ 拆散组合": "For containers use Split → Break container",
    "导出": "Export ",
    "已从入口断开关联 · 随时可从出口重新连": "Link removed at the entry · you can reconnect from the exit any time",
    "已保存到": "Saved to ",
    "已保存工作副本 ·": "Working copy saved · ",
    "已全选": "Selected all: ",
    "已关闭标签「": "Closed tab \"",
    "已关闭系统剪贴板监听": "System clipboard watch off",
    "已切开 · 后半块是 #": "Cut · the second half is #",
    "已删除": "Deleted ",
    "已加入导出队列（": "Added to the export queue (",
    "已单独展开「": "Expanded separately: ",
    "已取消「改」标 · 文字没有变动": "\"Changed\" mark removed · text untouched",
    "已取消全选": "Selection cleared",
    "已取消隔离 · 全部块恢复正常": "Isolation cleared · every block back to normal",
    "已另存 Word ·": "Saved as Word · ",
    "已另存为": "Saved as ",
    "已回滚 · 生成新快照，历史未被擦除": "Rolled back · a new snapshot was taken, history kept",
    "已在句边界拆开 · 自动带「拆分自」标注": "Split on a sentence edge · tagged with \"split from\"",
    "已复制": "Copied ",
    "已复制 ·": "Copied · ",
    "已复制到系统剪切板": "Copied to the system clipboard",
    "已存快照 ·": "Snapshot taken · ",
    "已定位 #": "Jumped to #",
    "已定位到容器 #": "Jumped to container #",
    "已导入": "Imported ",
    "已开启系统剪贴板监听": "System clipboard watch on",
    "已开启系统剪贴板监听 · 在别的程序里复制会自动收进来": "System clipboard watch on · text copied in other apps lands here",
    "已归给": "Given to ",
    "已恢复上次自动保存": "Restored the last autosave",
    "已恢复到原位置、原编号": "Back in place with the original number",
    "已把": "Moved ",
    "已拆散组合 ·": "Container broken apart · ",
    "已拷贝": "Copied ",
    "已挂起": "Held ",
    "已插入到编辑窗": "Inserted into the editor",
    "已撤销合并 · 边界、编号、标记全部还原": "Merge undone · edges, numbers and marks all restored",
    "已收进剪切板：": "Pulled into the clipboard: ",
    "已改": "Changed ",
    "已改为": "Changed to ",
    "已改字 · 打上「改」标 · 原文仍在快照里，可随时对比或回滚": "Text changed · tagged \"changed\" · the original stays in snapshots for diff or rollback",
    "已放回原位 · 没有建立连线": "Put back · no link made",
    "已断开这段上下文 · 顺序不变，只是不再连线": "Context link removed · order unchanged, just no longer linked",
    "已新增「": "Added \"",
    "已新建文字块 ·": "Block created · ",
    "已新建空白标签 · 用「文件 → 导入文档…」或 ＋ 把稿子拉进来": "Blank tab created · bring a script in with File → Import documents… or +",
    "已清空查找 · 全部块恢复": "Search cleared · all blocks back",
    "已覆盖保存 ·": "Overwritten · ",
    "已连上": "Linked ",
    "已连上：": "Linked: ",
    "已选中全部": "Selected all ",
    "已隔离": "Isolated ",
    "当前没有隔离": "Nothing is isolated",
    "待办": "Pending ",
    "快照保留数量：": "Snapshots kept: ",
    "快照已改名：": "Snapshot renamed: ",
    "找到": "Found ",
    "按状态筛选：已选": "Filtered by status: selected ",
    "排序方向：": "Sort direction: ",
    "提词里改了": "Edited in the teleprompter: ",
    "撤销：": "Undo: ",
    "文件读取失败": "Couldn't read the file",
    "文字切切": "文字切切 ",
    "文档名称与说明已更新": "Title and description updated",
    "时间码浮窗启动失败：": "Timecode overlay failed to start: ",
    "时间码浮窗已收掉": "Timecode overlay closed",
    "时间码浮窗是桌面版的功能，网页版没有": "The timecode overlay is desktop-only",
    "有": "There are ",
    "本机还没有自动保存记录": "No autosave on this machine yet",
    "正在读取文件…": "Reading the file…",
    "没从这份文件里读到文字": "No text found in that file",
    "没找到「": "Not found: \"",
    "没有可另存的内容": "Nothing to save yet",
    "没有可拷的文字": "No text to copy",
    "没有可撤销的操作": "Nothing to undo",
    "没有可疑发言人可归并": "No suspicious speakers to merge",
    "没有可重做的操作": "Nothing to redo",
    "没有命中，没得换": "No hits, nothing to replace",
    "没有待办块 · 识别结果都拿到了发言人": "No pending blocks · every block has a speaker",
    "没有选择文件": "No file selected",
    "白名单已清空（": "Whitelist cleared (",
    "目标块已冻结，不能接入": "The target block is frozen",
    "目标就是它自己，不用归并": "Same block — nothing to merge",
    "目标是冻结块，不能接入": "The target is a frozen block",
    "自动保存写不进本机存储（文档太大或空间不足），请用「保存工作副本」留档": "Autosave can't write to local storage (document too large or disk full) — use Save working copy",
    "自动快照已开始 · 内容有改动就每 60 秒存一份（收藏的不会被清掉）": "Auto snapshots on · one every 60 s when content changed (starred ones are kept)",
    "自动快照已暂停 · 时间轴里已有的都还在": "Auto snapshots paused · everything already in the timeline stays",
    "至少选两块才能合并": "Select at least two blocks to merge",
    "请先选择要导出的块": "Select the blocks to export first",
    "请在弹出的提示里允许“读取剪贴板”，并让页面保持在前台再试": "Allow \"read clipboard\" in the prompt and keep this page in front, then try again",
    "跳到 #": "Jumped to #",
    "还没有容器 · 先选中几块点「合并」": "No containers yet · select a few blocks and hit Merge",
    "还没有输入内容": "Nothing entered yet",
    "这一块还没有上游连线；从别的块「出口」拖到这里的「入口」即可连上": "This block has no upstream link yet; drag from another block's exit to its entry to connect",
    "这个 JSON 不是文字切切的工作副本": "That JSON isn't a 文字切切 working copy",
    "这个位置切不开，请点在句末点上": "Can't cut here — click on a sentence-ending mark",
    "这个工具刚出错了：": "The tool just failed: ",
    "这个浏览器不支持读取系统剪贴板，只能收本页的复制": "This browser can't read the system clipboard; only copies made on this page are captured",
    "这个浏览器不让下载文件": "This browser blocks downloads",
    "这个环境不让写文件": "This environment is read-only",
    "这个范围里没有能念的字（冻结的块不进提词器）· 换成全篇或别的块再按 F9": "Nothing readable in that range (frozen blocks stay out of the teleprompter) · switch to whole script or another block and press F9",
    "这块只有一句话，没有可拆的句边界": "Single sentence — no boundary to split on",
    "连带选中": "Also selected ",
    "选中争议块": "Selected disputed ",
    "选中冻结块": "Selected frozen ",
    "选择文件…（可按住 Ctrl 多选）": "Choose a file… (Ctrl-click for several)",
    "重做：": "Redo: ",
    "队列导出完成：成功": "Queue export done: succeeded ",
    "队列已清空": "Queue cleared",
    "队列是空的": "The queue is empty",
    "＋ 连带": " + also ",
    "全计时 · 一直走": "total timer · always running",
    "全计时 · 已暂停": "total timer · paused",
    "正计时 · 滚动才走": "scroll timer · runs with the text",
    "· 本机（点 ▶ 开始）": "· local (press ▶ to start)",
    "全计时": "Total timer",
    "正计时": "Scroll timer",
    "提词范围：": "Range: ",
    "全部发言人": "All speakers",
    "全计时已暂停 · 再点继续": "Total paused · click to resume",
    "全计时继续走": "Total running again",
    "全计时已归零": "Total reset",
    "正在写回主程序…": "Writing back to the main window…",
    "改稿中：Esc 保存 · Shift+Esc 放弃 · 点别处也保存 · 直接写回主程序": "Editing: Esc saves · Shift+Esc discards · clicking elsewhere also saves · writes straight back to the main window",
    "改稿中：滚轮上下翻 · Esc 保存 · Shift+Esc 放弃 · 点别处也保存": "Editing: wheel scrolls · Esc saves · Shift+Esc discards · clicking elsewhere also saves",
    "改稿中：滚轮上下翻 · Esc 保存 · Shift+Esc 放弃 · 点别处也保存 · 直接写回主程序": "Editing: wheel or PageUp/PageDown to scroll · Esc saves · Shift+Esc discards · clicking elsewhere also saves · writes straight back to the main window",
    "行距 ": "Line spacing ",
    "左边界 ": "Left edge ",
    "右边界 ": "Right edge ",
    "跳段：速度复位 ": "Jump: speed reset to ",
    "主界面改动已同步 · ": "Synced from the main window · ",
    "念到最后一段了 · 按 ": "Last paragraph reached · press ",
    "倒着念到开头了 · 按 ": "Back at the start · press ",
    "快捷键已恢复默认 · ": "Shortcuts restored to defaults · ",
    "版式已复位：行距 1.62 · 字距 0 · ": "Layout reset: spacing 1.62 · tracking 0 · ",
    "时间码浮窗要桌面版才有 · ": "The timecode overlay needs the desktop build · ",
    "跳段幅度": "Jump by", "整段": "Paragraph", "整页": "Page", "3 行": "3 lines", "1 行": "1 line",
    "跳段幅度：整段": "Jump by: paragraph", "跳段幅度：整页": "Jump by: page",
    "跳段幅度：3 行": "Jump by: 3 lines", "跳段幅度：1 行": "Jump by: 1 line",
    "跳段以后": "After jump", "继续滚": "Keep rolling", "停下": "Stop",
    "跳段以后：继续滚": "After jump: keep rolling", "跳段以后：停下": "After jump: stop",
    "离线稿：这次没连上主程序，只能看不能改 · 按 Esc 关掉再按 F9 重开 · ": "Offline script: the main window wasn't reachable, read-only · press Esc to close, then F9 to reopen · ",
    /* ---------- v3.11 beta3：外置进度滑块 / 端口 / 交互设置 ---------- */
    "滚动": "Scroll",
    "交互设置 · 连线与放置": "Interaction · links & placement",
    "端口大小": "Port size",
    "入口（琥珀色）和出口（青色）那颗点的大小。看不清就调大一档。": "Size of the input dot (amber) and the output dot (teal). Pick one step larger if it's hard to see.",
    "小号": "S", "中号（默认）": "M (default)", "大号": "L", "特大号": "XL",
    "挂起后点目标块": "Clicking a target while holding",
    "鼠标停在目标块上点它、或点它的端口时，手上这几块怎么处理。": "What happens to the blocks in hand when you click a target block or one of its ports.",
    "只连线 · 原位不动（默认）": "Link only · stay put (default)",
    "挪到它后面再连线": "Move behind it, then link",
    "复制一份放它后面": "Copy one behind it",
    "同标签「拷贝」释放": "Release a copy in the same tab",
    "在同一份文稿里点「拷贝」→「释放」时用哪一套。跨标签一律按快照落地（等于复制）。": "Which rule Copy → Release follows inside one document. Across tabs it always lands as a copy.",
    "复制一份（默认）": "Make a copy (default)",
    "只把原件接上（不复制）": "Link the original only",
    "拖块压到另一块": "Dropping a block onto another",
    "把一块拖到另一块身上松手时。": "When you drag one block on top of another and let go.",
    "只连线并复位（默认）": "Link, then snap back (default)",
    "挪到那块后面并连线": "Move behind it and link",
    "端口怎么用": "How the ports work",
    "交互设置…": "Interaction settings…",
    "交互": "Interaction",
    "连线与放置设置…": "Link & placement settings…",
    "端口大小等": "port size, etc.",
    "上下文连线": "Context link"  },

  /* 带数字的句子：正则 + 替换（$1、$2 对应括号） */
  rules: [
    [/^已抓取 (\d+) 块 · 切到目标标签，把鼠标停在要接的块上，点「释放」$/, 'Grabbed $1 block(s) · switch tab, hover the block to attach, then Release'],
    [/^已释放 (\d+) 块 · (.*)$/, 'Released $1 block(s) · $2'],
    [/^已取消抓取$/, 'Grab cancelled'],
    [/^剪切板只留最近 (\d+) 条，再多就从最旧的开始顶掉$/, 'Clipboard keeps the newest $1 entries'],
    [/^已选 (\d+) · 共 ([\d,]+) 字$/, '$1 selected · $2 chars'],
    [/^已选 (\d+) \+(\d+)半 · 共 ([\d,]+) 字$/, '$1 selected +$2 partial · $3 chars'],
    [/^选中 (\d+) 块 · ([\d,]+) 字$/, '$1 selected · $2 chars'],
    [/^共 ([\d,]+) 字 · 双击看全文$/, '$1 chars · double-click for all'],
    [/^提词范围：(.*) · (\d+) 段 · 共 ([\d,]+) 字$/, 'Scope: $1 · $2 segments · $3 chars'],
    [/^第 (\d+) \/ (\d+) 段 · 本段 ([\d,]+) 字$/, 'Segment $1 / $2 · $3 chars'],
    [/^这份稿子里有 (\d+) 个重复编号、(\d+) 条断了头的连线，已自动修好 · 文字没动$/, 'Repaired $1 duplicate ids and $2 dangling links on open — no text changed'],
    [/^打开时修好了 (\d+) 个重复编号(?:、断开 (\d+) 条指向已删块的连线)? · 文字一个字没动$/, 'Repaired $1 duplicate ids on open — no text changed'],
    [/^已选 (\d+) 块 · ([\d,]+) 字$/, '$1 selected · $2 chars'],
    [/^已选 (\d+) 块 · Ctrl\+C 可整段复制进右侧剪切板$/, '$1 selected · Ctrl+C pulls the whole passage into the clipboard on the right'],
    [/^已选 (\d+) 块$/, '$1 selected'],
    [/^已选 (\d+)$/, '$1 selected'],
    [/^(\d+) 块 · ([\d,]+) 字$/, '$1 blocks · $2 chars'],
    [/^(\d+) 块$/, '$1 blocks'],
    [/^共 (\d+) 块 · ([\d,]+) 字$/, '$1 blocks · $2 chars'],
    [/^共 ([\d,]+) 字$/, '$1 chars'],
    [/^共 (\d+) 块$/, '$1 blocks'],
    [/^([\d,]+) 字$/, '$1 chars'],
    [/^(\d+) 字$/, '$1 chars'],
    [/^(\d+) 字\/分$/, '$1 wpm'],
    [/^([\d,]+) 字\/分$/, '$1 wpm'],
    [/^第 (\d+) \/ (\d+) 段$/, 'Segment $1 / $2'],
    [/^余 ([\d:]+|--:--)$/, 'Left $1'],
    [/^总 (\d+:\d+:\d+)$/, 'Total $1'],
    [/^(\d+) 条$/, '$1 items'],
    [/^(\d+) 个$/, '$1'],
    [/^(\d+) 项$/, '$1'],
    [/^(\d+) 段$/, '$1 segments'],
    [/^(\d+) 人$/, '$1 speakers'],
    [/^共 (\d+) 块$/, '$1 blocks'],
    [/^展开全文 · 共 ([\d,]+) 字$/, 'Expand · $1 chars'],
    [/^展开全文 · 共 ([\d,]+) 字 · (\d+) 块$/, 'Expand · $1 chars · $2 blocks'],
    [/^展开 (\d+) 块$/, 'Expand $1 blocks'],
    [/^收起 (\d+) 块$/, 'Collapse $1 blocks'],
    [/^容器 · (\d+) 块 · 主 (.+)$/, 'Container · $1 blocks · lead $2'],
    [/^容器 · (\d+) 块$/, 'Container · $1 blocks'],
    [/^共 ([\d,]+) 字 · (\d+) 块$/, '$1 chars · $2 blocks'],
    [/^([\d,]+) 字 · (\d+) 块$/, '$1 chars · $2 blocks'],
    [/^(\d+) 份 · (\d+) 块$/, '$1 file · $2 blocks'],
    [/^· 字$/, '· chars'],
    [/^· 争议$/, '· disputed'],
    [/^· 回收站$/, '· bin'],
    [/^自动 (\d+)$/, 'Auto $1'],
    [/^(\d+) 块 · 已选 (\d+)$/, '$1 blocks · $2 selected'],
    [/^共 (\d+) 条$/, '$1 items'],
    [/^(\d+) 人 · ([\d,]+) 字$/, '$1 speakers · $2 chars'],
    [/^([\d,]+) 字 \/ (\d+) 块$/, '$1 chars / $2 blocks'],
    [/^已隔离 ([\d,]+) 块 · 其余 ([\d,]+) 块(.*)$/, 'Isolated $1 · others $2$3'],
    [/^已选 ([\d,]+) 块 · 共 ([\d,]+) 字$/, '$1 selected · $2 chars'],
    [/^(\d+) 块 · 共 ([\d,]+) 字$/, '$1 blocks · $2 chars'],
    [/^正着走 ([\d,]+) 字\/分 · 连按更快$/, 'Forward $1 wpm · keep tapping for faster'],
    [/^倒着走 ([\d,]+) 字\/分 · 连按更快$/, 'Reverse $1 wpm · keep tapping for faster']
  ]
};

/* ---------------------------------------------------------------------------
   引擎：把"画出来的中文"翻成英文，切回来再复原。
   - 只动文本节点与 title/placeholder 属性，不碰 input 的值、不碰脚本样式
   - 新画出来的节点（重排、翻页、弹窗）由 MutationObserver 兜住
   - 只翻字典里有的，字典里没有原样保留（软件名、稿件正文都不动）
   ------------------------------------------------------------------------- */
window.WWLang = (function(){
  var D = window.WW_I18N || {en:{}, rules:[]};
  var EN = D.en || {};
  var RULES = D.rules || [];
  var HAN = /[\u4e00-\u9fa5]/;
  var SKIP = {SCRIPT:1, STYLE:1, TEXTAREA:1, CODE:1, PRE:1, NOSCRIPT:1};
  /* 稿件正文一律不翻：块正文 .tx、提词正文 .prtx、放大窗正文 .zb、预览纸面 .paper */
  var SKIPCLS = ['tx', 'prtx', 'zb', 'zbp'];

  var lang = 'zh';
  var srcMap = new WeakMap();     /* 文本节点 → 中文原文 */
  var outMap = new WeakMap();     /* 文本节点 → 上次写进去的英文 */
  var atMap = new WeakMap();      /* 元素 → {attr: {zh, en}} */
  var listeners = [];
  var pending = 0, applied = false;

  function core(s){
    var m = s.match(/^\s*/)[0], n = s.match(/\s*$/)[0];
    var t = s.trim();
    if(!t) return s;
    if(Object.prototype.hasOwnProperty.call(EN, t)) return m + EN[t] + n;
    /* 带换行缩进的长提示（title 里常有）压成单空格再查一次 */
    var flat = t.replace(/\s+/g, ' ');
    if(flat !== t && Object.prototype.hasOwnProperty.call(EN, flat)){
      return m + EN[flat].replace(/\n/g, '\n' + m) + n;
    }
    for(var i = 0; i < RULES.length; i++){
      var re = RULES[i][0];
      if(re.test(t)) return m + t.replace(re, RULES[i][1]) + n;
    }
    return s;
  }

  function inBody(node){
    var p = node.parentNode;
    while(p && p.nodeType === 1){
      if(p.classList){
        for(var i = 0; i < SKIPCLS.length; i++){
          if(p.classList.contains(SKIPCLS[i])) return true;
        }
      }
      p = p.parentNode;
    }
    return false;
  }

  function textNode(node){
    var cur = node.nodeValue;
    if(inBody(node)) return;
    if(cur == null || !HAN.test(cur)){
      /* 已经是英文（或者空行/数字），把旧的原文记事本清掉，免得复活成一堆中文 */
      if(lang === 'en' && srcMap.has(node) && cur !== outMap.get(node)) srcMap.delete(node);
      return;
    }
    var src = srcMap.get(node);
    if(src == null || cur !== outMap.get(node)){
      src = cur;
      srcMap.set(node, src);
    }
    var want = core(src);
    if(want !== cur){
      node.nodeValue = want;
      outMap.set(node, want);
    }else{
      outMap.set(node, cur);
    }
  }

  function restoreNode(node){
    var src = srcMap.get(node);
    if(src != null && node.nodeValue !== src){
      node.nodeValue = src;
      outMap.delete(node);
    }
  }

  function attrs(el){
    var list = ['title', 'placeholder', 'aria-label'];
    for(var i = 0; i < list.length; i++){
      var a = list[i];
      if(!el.hasAttribute || !el.hasAttribute(a)) continue;
      var cur = el.getAttribute(a);
      var box = atMap.get(el);
      var rec = box ? box[a] : null;
      if(lang === 'en'){
        if(!cur || !HAN.test(cur)) continue;
        if(!box){ box = {}; atMap.set(el, box); }
        if(!rec || cur !== rec.en){ rec = box[a] = {zh:cur}; }
        var en = core(rec.zh);
        if(en !== cur) el.setAttribute(a, en);
        rec.en = en;
      }else if(rec && cur !== rec.zh){
        el.setAttribute(a, rec.zh);
      }
    }
  }

  function walk(root, fn){
    if(!root) return;
    if(root.nodeType === 3){ fn(root); return; }
    if(root.nodeType !== 1 && root.nodeType !== 9 && root.nodeType !== 11) return;
    if(root.nodeType === 1){
      if(SKIP[root.tagName]) return;
      attrs(root);
    }
    var it = document.createNodeIterator(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, null);
    var n = it.nextNode();
    while(n){
      if(n.nodeType === 3){
        if(!SKIP[n.parentNode && n.parentNode.tagName]) fn(n);
      }else{
        attrs(n);
      }
      n = it.nextNode();
    }
  }

  function apply(root){
    if(!applied && lang === 'zh') return;   /* 中文模式第一次不用扫 */
    applied = true;
    walk(root || document.body, lang === 'en' ? textNode : restoreNode);
  }

  function schedule(){
    if(pending) return;
    pending = requestAnimationFrame(function(){
      pending = 0;
      try{ apply(document.body); }catch(e){}
    });
  }

  var obs = null;
  function observe(){
    if(obs || !window.MutationObserver) return;
    obs = new MutationObserver(function(recs){
      for(var i = 0; i < recs.length; i++){
        if(recs[i].type === 'characterData' || recs[i].addedNodes.length) { schedule(); return; }
      }
    });
    obs.observe(document.body, {childList:true, subtree:true, characterData:true});
  }

  function setLang(l){
    var want = (String(l).toLowerCase().indexOf('en') === 0) ? 'en' : 'zh';
    if(want === lang){ apply(document.body); return lang; }
    lang = want;
    try{
      document.documentElement.setAttribute('lang', lang === 'en' ? 'en' : 'zh-CN');
      document.body.classList.toggle('lang-en', lang === 'en');
    }catch(e){}
    apply(document.body);
    for(var i = 0; i < listeners.length; i++){
      try{ listeners[i](lang); }catch(e){}
    }
    return lang;
  }

  function t(s){
    return lang === 'en' ? core(String(s == null ? '' : s)) : String(s == null ? '' : s);
  }

  return {
    get lang(){ return lang; },
    isEn: function(){ return lang === 'en'; },
    setLang: setLang,
    apply: apply,
    schedule: schedule,
    observe: observe,
    t: t,
    on: function(fn){ listeners.push(fn); },
    count: function(){ return Object.keys(EN).length; }
  };
})();