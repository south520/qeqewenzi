# 文字切切 · 切多人对话稿的一把刀

**v4.0 正式版 · 2026-12-26**　｜　作者：**qeqexia**　｜　致谢：**豆包 AI**

**关键词**：多人对话稿 · 切稿 · 话轮拆分 · 提词器 · 剧本分场 · 联机同步 · 桌面小工具

[English README](README_EN.md)

---

## 这是什么

一份两万字的活动串词、一场圆桌记录、十几个人交叉说话的稿子，在 Word 里改一句就找不到下一句在哪。

文字切切把这种人名开头的多人稿切成一个个**话轮块**，再按发言人码进各自**泳道**：纵向是文档顺序，横向是谁在说。改字、并稿、拆稿、连线、冻结、导出、现场提词和局域网联机同步，全在同一张画布上完成。

- **原稿只读**：导入的文件原样躺在磁盘里，所有编辑都发生在工作副本上；
- **不联网**：桌面版数据全在本机 `%APPDATA%\文字切切\`，不上传、不统计；
- **中英双语**：标题条 `中 / EN` 一键切换；
- **三视图**：泳道（L）看人、串行（R）改顺序、全览（O）看结构；全览窗口可单独快捷选择、方向键联动预览定位；
- **几百块也跟手**：v3.53 起泳道/串行虚拟化与点选路径重构，点选延迟降至原来的约 1/4～1/5，滚动长帧基本清零；
- **正式版收口（v4.0）**：
  - 全览窗口支持连线块联动选中、文字小标签、反向全选、切标签回初始位置；
  - 无标题标签页自动以文件名补齐第一个标题块；
  - 查找 / 替换二级页支持「全部标签页」（默认关闭）；
  - 中键容器切刀在放大编辑窗内先以颜色预览，可撤回，退出切刀后才生效，支持连续切刀预览；
  - 选中段落时预览不跳动，支持字重、阅读配色方案与预览「置顶 / 回中 / 到底」；
  - 右键菜单自动适应窗口高度，长菜单可内部滚动；
  - 发言人识别库升级：时间码前缀、VTT/SRT、嵌套括号、破折号、角色词等；
  - 修复长文档「原稿逐字核对中」卡死、导入 / 导出与队列导出问题。

## 提词器与联机同步

- PC 提词器对齐手机端界面与设置面板，同时保留 PC 特色功能；
- 支持**沉浸式锁定**（隐藏底部控件与状态提示）与主页面快捷开关；
- 减速到最低速度后继续点减速 → 进入**平滑回退定位**；按加速键平滑回正继续播放；
- 提示全面静默，不遮挡画面；
- 支持 **PC ↔ PC、PC ↔ 安卓、安卓 ↔ 安卓** 局域网联机同步，包含主 / 从角色、房间码与断线重连。

## 下载

到 [Releases](../../releases) 下载最新版（本版 `v4.0`）：

| 文件（GitHub 附件名） | 平台 | 说明 |
| --- | --- | --- |
| `wenziqieqie_v4.0_official.exe` | Windows 10 / 11 | PC 单文件正式版（需 WebView2），下载后可改名为 `文字切切_v4.0_正式版.exe` 运行 |
| `wenziqieqie_prompter_v1.3.12.apk` | Android | 文字切切提词器 v1.3.12 |
| `wenziqieqie_remote_v1.1.11.apk` | Android | 文字切切遥控器 v1.1.11 |

> 本次发布**不包含 Win7 版本**。

本地 `release/` 目录保留对应中文文件名：`文字切切_v4.0_正式版.exe`、`文字切切提词器_v1.3.12.apk`、`文字切切遥控_v1.1.11.apk`。

## 三分钟上手

1. 双击 `文字切切_v4.0_正式版.exe`；
2. 首屏自带教学话本「示例 · 切切侠外传」，跟着第〇回折卡、解冻、拆分、组合走一遍即可上手；
3. 把自己的稿子拖进来（`Ctrl+O`）；
4. 改完 `Ctrl+Shift+S` 另存，或导出 Word 纯净版 / 彩色版 / TXT / Markdown / 工作副本。

## 主要能力

| 能力 | 说明 |
| --- | --- |
| 识别成块 | 人名＋冒号切块并自动建发言人；支持时间码前缀、VTT/SRT、嵌套括号、破折号与角色词 |
| 三视图 | 泳道看人、串行改顺序、全览看结构；支持缩放、全览方向键联动定位 |
| 块与容器 | 合并、组合、拆分、折叠成目录行；中键切刀预览切割与撤回、连续切割 |
| 上下文连线 | 拖出口到入口连线；全览中带连线的块联动选中 |
| 冻结 / 争议 | 冻结＝只读，批量替换、合并、删除、提词全部跳过 |
| 快照 | 结构操作自动打点，可回滚为旧快照的新副本 |
| 剪切板 | 迷你 CopyQ：单击复制、双击插入、置顶、监听系统复制 |
| 预览与配色 | 选中不跳段、字号字重、多套阅读配色、置顶 / 回中 / 到底 |
| 查找 / 替换 | 二级页面，可选全部标签页（默认关闭） |
| 导出 | Word 纯净 / Word 彩色 / 署名 TXT / Markdown / 工作副本 JSON，支持队列导出 |
| 提词器 | PC 与安卓双端：沉浸式锁定、静默提示、回退定位、时间码、联机同步 |
| 手机配套 | 安卓提词器 `v1.3.12`、安卓蓝牙遥控器 `v1.1.11` |
| 双语 | 中 / EN 胶囊切换，软件名与稿件正文保持原样 |

## 文档

- [文字切切 v4.0 正式版说明](docs/文字切切_v4.0_正式版说明.md)
- [更新日志 CHANGELOG](CHANGELOG.md)
- [使用说明 v3.10（基础操作；v3.11 起改动见 CHANGELOG）](docs/文字切切_v3.10_使用说明.md) ／ [docx](docs/文字切切_v3.10_使用说明.docx)
- [User Manual v3.10 (English)](docs/文字切切_v3.10_使用说明_EN.md) ／ [docx](docs/文字切切_v3.10_使用说明_EN.docx)
- [识别器规则 v3.62](docs/文字切切_识别器规则_v3.62.md)
- 教学话本：[中文](docs/文字切切_话本_切切侠外传.md) ／ [English](docs/文字切切_话本_切切侠外传_EN.md)

## 目录结构

```
.
├─ src/                  源码：主界面 / 提词器 / 时间码 / 双语词典 / pywebview 外壳
│  └─ assets/            图标与启动图
├─ docs/                 说明、更新说明、识别器规则与教学话本
├─ screenshots/          截图
├─ tools/                维护脚本：注入话本、生成 docx、CDP 调试
├─ release/              发布附件（exe 与两个 APK，不进 git，见 Releases）
├─ version.json          当前发布版本与附件清单（发布脚本读取）
├─ release-notes.md      GitHub Release 正文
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

## 一键打包与发布到 GitHub

### 一键打包（本地）

在项目根目录双击 `一键打包.bat`，工具会自动：

1. 读取当前版本（PC 主程序 / 提词器 APK / 遥控器 APK）；
2. 用 PyInstaller 构建 PC 单文件正式版 exe；
3. 同步最新源码与说明到 `文字切切_GitHub\src`；
4. 清空旧版 release 附件，只放入 **PC 最新版 + 两个手机 APK**（自动排除 Win7 版本）；
5. 更新 `version.json`，生成 `dist400\..._一键上传包_2026-12-26.zip`（含最新版、两个 APK、全部说明文件与上传清单）。

可带参数：`-SkipBuild`（复用已构建 exe）、`-Publish`（打包后直接调用发布脚本）。

### 一键发布（不用装 git）

双击 `文字切切_GitHub\一键发布.bat`，按提示粘贴 GitHub Token（账号 `south520`、仓库 `qeqewenzi` 已预置）。脚本读取 `version.json` 与 `release-notes.md`，验证身份、上传仓库文件，并创建 `v4.0` 正式 Release，把三个附件按 ASCII 名上传：

- `wenziqieqie_v4.0_official.exe`
- `wenziqieqie_prompter_v1.3.12.apk`
- `wenziqieqie_remote_v1.1.11.apk`

> GitHub 附件名只收 ASCII，中文文件名会被直接抹掉，所以发布脚本按 `version.json` 的映射上传英文附件名；本地 `release\` 中仍是中文文件名。
>
> Token 只在内存里使用，不落盘。Fine-grained token 请在 Repository access 选中本仓库，并给 Contents 与 Administration 读写权限。

## 许可

MIT，见 [LICENSE](LICENSE)。软件名「文字切切」、图标与话本文字版权归作者 qeqexia 所有。

## 致谢

界面双语化、英文话本《The Rift Chronicles》、本 README 的英文版，以及多个版本的测试与重构，均与 **豆包 AI** 协作完成。