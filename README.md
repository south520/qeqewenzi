# 文字切切 · 切多人对话稿的一把刀

**v3.16 · 2026-12-14**　｜　作者：**qeqexia**　｜　致谢：**豆包 AI**

**关键词**：多人对话稿 · 切稿 · 话轮拆分 · 提词器 · 剧本分场 · 桌面小工具

![中文界面](screenshots/01-chinese-ui.png)

[English README](README_EN.md)

---

## 这是什么

一份两万字的活动串词、一场圆桌记录、十几个人交叉说话的稿子，在 Word 里改一句就找不到下一句在哪。

文字切切把这种人名开头的多人稿切成一个个**话轮块**，再按发言人码进各自**泳道**：纵向是文档顺序，横向是谁在说。改字、并稿、拆稿、连线、冻结、导出、现场提词，全在同一张画布上完成。

- **原稿只读**：导入的文件原样躺在磁盘里，所有编辑都发生在工作副本上；
- **不联网**：桌面版数据全在本机 `%APPDATA%\文字切切\`，不上传、不统计；
- **中英双语**：标题条 `中 / EN` 一键切换（v3.8）；
- **字数是活的**：选中几块，底部条与统计面板直接报「已选 N · 共 X 字」，提词窗口报全篇与当前段（v3.9）；
- **提词器好按了**：暂停时按「减速」＝立刻倒着走、连按越走越快，鼠标一靠近底栏才现身，跳段幅度可选（整段／整页／3 行／1 行），跳完「继续滚」还是「停下」自己定（v3.10）。
- **泳道能收窄也能折叠了**：中键圆盘「收窄」＝所有泳道一起收到 168px，「折叠」＝按选中（选一条折一条，不选则全折），折下去的收成 32px 竖条、留颜色条和竖排名字；左栏发言人条目和泳道是同一个开关，`Shift` + 点「▾」全部一起折（v3.11）。
- **折了就不画线**：折叠状态下的块保留连线数据，但端口一律不可用、画布上不画——一条线只有两端块都展开时才出现（v3.12）。
- **几百块也不卡**：离屏卡片只留左侧色条和一块同高底板，滚进视野再实体化；统计条钉在快照栏上方不随滚动；每个标签的块数各算各的，进场后加过块会挂一颗琥珀「增」，加了就一直亮（v3.13）。
- **退出就清爽**：正常退出时工作副本整体归档（留最近 5 次），下次启动直接落在话本模板上；模板缓存在 `_template.json`，冷启动省掉一次现场识别（v3.14）。
- **预览点哪跳哪**：纸面点一段，画布跳到那块卡片，串行视图同样生效；纸面改字立刻刷新。显示编号自动全局去重，重复的记进左栏「重复编号」台账（v3.15）。
- **块结构有表可依**：19 个块字段收进一张表，存盘只写非默认值——话本模板 157 KB → 82 KB，旧文件照样能读（v3.16）。

## 三分钟上手

1. 双击 `release\文字切切.exe`（或便携版文件夹里的 exe）；
2. 首屏自带教学话本「示例 · 切切侠外传」，**第〇回就是三关**：折一张卡、解一块冻、拆一个组合——跟着做一遍，主要功能就摸清了；
3. 把自己的稿子拖进来（`Ctrl+O`），看泳道视图里有没有"一个人说了一整篇"；
4. 改完 `Ctrl+Shift+S` 另存为，Word 纯净版直接交给客户。

## 主要能力

| 能力 | 说明 |
| --- | --- |
| 识别成块 | "人名＋冒号"切块，自动建发言人；序号行（第一招／第二步）不会误判成人名 |
| 三视图 | 泳道（L）看人、串行（R）改顺序、全览（O）看结构 |
| 块与容器 | 合并、组合、拆分、折叠成目录行；容器里逐段可编辑 |
| 上下文连线 | 拖出口到入口即连上，顺序不变；"挂起"可以先把块拿在手上再滚过去连 |
| 冻结 / 争议 | 冻结＝只读，批量替换、合并、删除、提词全都跳过它 |
| 快照 | 每次结构操作自动打点，回滚＝把旧快照复制成新快照，历史只增不减 |
| 剪切板 | 迷你 CopyQ：单击复制、双击插入、置顶、监听系统复制 |
| 导出 | Word 纯净 / Word 彩色 / 署名 TXT / Markdown / 工作副本 JSON，可排队批量导出 |
| 提词器 | 独立窗口，拖到会场大屏 `F11` 全屏；按段滚、可镜像、可反向、可按发言人只滚自己那段 |
| 时间码浮窗 | 永远置顶的小表：**正计时**（跟滚动）与**全计时**（全局不停）一键切换 |
| 双语 | 中 / EN 胶囊切换，软件名与稿件正文保持原样 |
| 字数统计 | 选中块合计字数（操作条 / 统计面板 / 预览头），提词器报全篇与当段 |

## 截图

| 英文界面 · 泳道 | 英文界面 · 串行 |
| --- | --- |
| ![](screenshots/02-english-ui-lanes.png) | ![](screenshots/03-english-ui-serial.png) |

| 第〇回 · 折 | 第〇回 · 冻 | 第〇回 · 拆 |
| --- | --- | --- |
| ![](screenshots/05-gate1-fold.png) | ![](screenshots/06-gate2-freeze.png) | ![](screenshots/07-gate3-split.png) |

| 提词器改稿 | 时间码 · 全计时 | 时间码 · 正计时 |
| --- | --- | --- |
| ![](screenshots/08-teleprompter-edit.png) | ![](screenshots/09-timecode-total.png) | ![](screenshots/10-timecode-scroll.png) |

| v3.9 · 选中块字数 | v3.9 · 长块拆分不再乱跑 |
| v3.10 · 提词面板（跳段幅度／跳段以后） | v3.10 · 长段双击改稿不跳首 |
| v3.11 · 左栏条目与泳道同步折叠 | v3.11 · 折了泳道再切全览不再空格 |
| --- | --- |
| ![](screenshots/11-selected-word-count.png) | ![](screenshots/12-long-block-split.png) |
| ![](screenshots/13-lane-fold-sync.png) | ![](screenshots/14-overview-after-fold.png) |

## 目录结构

```
.
├─ src/                  源码：主界面 / 提词器 / 时间码 / 双语词典 / pywebview 外壳
│  └─ assets/            图标与启动图
├─ docs/                 使用说明与教学话本（中英各一份，md + docx）
├─ screenshots/          截图
├─ tools/                维护脚本：注入话本、生成 docx、CDP 调试
├─ release/              打包产物（exe / 便携版 zip，不进 git，见 Releases）
├─ README.md / README_EN.md
├─ CHANGELOG.md
├─ LICENSE
└─ .gitignore
```

## 自己跑起来

需要 Windows + WebView2 运行时（Win10/11 自带），Python 3.9+：

```powershell
pip install pywebview pystray pillow olefile
cd src
python app.py
```

打包单文件 exe（务必带上双语词典，否则三扇窗都翻不了）：

```powershell
python -m PyInstaller --noconfirm --clean --onefile --windowed --name "文字切切" `
  --icon "assets\app.ico" `
  --add-data "文字切切.html;." --add-data "提词器.html;." --add-data "时间码.html;." `
  --add-data "i18n.js;." --add-data "assets;assets" `
  --hidden-import pystray --hidden-import pystray._win32 --hidden-import olefile app.py
```

## 文档

- [使用说明 v3.10（中文；v3.11 起的改动见 CHANGELOG）](docs/文字切切_v3.10_使用说明.md) ／ [docx](docs/文字切切_v3.10_使用说明.docx)
- [User Manual v3.10 (English)](docs/文字切切_v3.10_使用说明_EN.md) ／ [docx](docs/文字切切_v3.10_使用说明_EN.docx)
- 教学话本：[中文](docs/文字切切_话本_切切侠外传.md) ／ [English](docs/文字切切_话本_切切侠外传_EN.md)

## 发布到 GitHub

**一步到位（不用装 git）**

双击 `一键发布.bat`，只剩一步：粘贴 Token（账号 `south520`、仓库 `qeqewenzi` 已预置，回车即按此发布）。脚本会验证身份、上传全部文件、建 `v3.16` Release 并把 exe 与便携版 zip 传成附件。

> 仓库地址：https://github.com/south520/qeqewenzi
> 仓库还是空的也能用——脚本会自动建首个提交；以后重发只覆盖改动的文件。

> GitHub 从 2021 年起不接受账号密码推送，Token 就是替代品：脚本会替你打开创建页。建议用 Fine-grained token——Repository access 选 **Only select repositories** 并勾上本仓库，Permissions 里 **Contents** 与 **Administration** 都给 Read and write，生成后把 `github_pat_` 开头那串粘回去。Token 只在内存里用，不落盘。

**手动方式（装了 git 的话）**

```powershell
cd 文字切切_GitHub
git init
git add .
git commit -m "文字切切 v3.16: block schema, slimmer saves, virtualized canvas"
git branch -M main
git remote add origin https://github.com/south520/qeqewenzi.git
git push -u origin main
```

然后把 `release\文字切切.exe` 与便携版 zip 作为 **Release assets** 上传（它们已在 `.gitignore` 里，不进仓库）：仓库页 → Releases → Draft a new release → Tag `v3.16` → 拖入两个文件 → Publish。

> 附件名只收 ASCII——GitHub 会把中文直接抹掉（`文字切切.exe` 变成 `default.exe`）。脚本因此统一上传成 `wenziqieqie.exe` 与 `wenziqieqie_v3.16_2026-12-14.zip`；便携版解压出来的 exe 仍然是「文字切切.exe」。

## 许可

MIT，见 [LICENSE](LICENSE)。软件名「文字切切」、图标与两份话本文字版权归作者 qeqexia 所有。

## 致谢

界面双语化、英文话本《The Rift Chronicles》、本 README 的英文版，以及 v3.9 长块拆分缺陷的定位与压测，均与 **豆包 AI** 协作完成。