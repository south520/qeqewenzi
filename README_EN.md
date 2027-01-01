# 文字切切 · A knife for cutting multi-speaker scripts

**v5.0 Official · 2026-12-27**　|　**Pre-release: v6.44 Beta · 2027-01-02**　|　Author: **qeqexia**　|　With thanks to **Doubao AI**

**Keywords**: multi-speaker script · dialogue splitter · turn splitting · teleprompter · script editor · LAN sync · Windows utility

[中文 README](README.md)

---

## What it is

A 20,000-character event script, a roundtable transcript, or a dozen people talking over each other — in Word, editing one line means losing the next one.

文字切切 splits name-prefixed dialogue into **turn blocks** and lays them out in **lanes** by speaker: document order vertically, who is speaking horizontally. Edit, merge, split, link, freeze, export, prompt live and sync over LAN on one canvas.

- **Read-only source**: imported files stay untouched; all edits live in the working copy.
- **Local-only data**: desktop data stays in `%APPDATA%\文字切切\` — no uploads, no telemetry.
- **Bilingual UI**: one `中 / EN` switch on the title bar.
- **Three views**: Lanes (L) by speaker, Serial (R) for order, Overview (O) for structure; the Overview has its own quick-selection and arrow-key preview navigation.
- **Smooth at hundreds of blocks**: since v3.53, lane/serial selection and virtualization were rebuilt — selection latency dropped to roughly 1/4–1/5 and long scroll frames are essentially gone.
- **v5.0 official update (data safety / rule library / Canvas overview / game feel)**:
  - close-tab confirmation and recently-closed restore; single-snapshot delete; project-level backup bundle (multi-tab + settings + history + closed tabs);
  - editable recognizer rule library (12 built-in patterns + whitelist + second-pass merge + custom rules / regex) with re-recognize current script;
  - command bus + 7 modules; Canvas hybrid overview enabled by default, 1000 / 2000-block stress runs in the 60fps range;
  - unified link routing across all three views (edge ports / rounded routing / lanes / shared colours), press rebound and selection pulse; fixed overview wheel blank area, preview-to-overview focus/dim and Ctrl / Shift multi-select;
  - PC prompter v3.60 DOM hot-path tuning (O(1) current segment, binary `idxAt`, batched read-only `measure`); sync protocol unchanged.
- **v4.2 official update (hint placement & overlap guard)**:
  - removed the Overview top hint strip — no more overlap with cards or toolbar buttons;
  - moved the snapshot preview bar to the bottom HUD stack together with cut / pin / isolate bars and toasts;
  - added a bottom HUD overlap guard: five hint layers stack without overlapping, auto-raise above the snapshot drawer / menus / context menus and sit above dialog footers;
  - removed the Overview-hint toggle from Settings; legacy preferences are ignored automatically; diagnostics now reports hint overlap count.
- **v4.1 official update (settings / shortcuts / toasts)**:
  - unified Settings Center with five tabs, JSON export/import, two-step reset and runtime diagnostics;
  - new switch to merge adjacent turns from the same speaker (on by default; turn each into its own block when off);
  - 32 actions with rebindable shortcuts: keycap recording, search, conflict prompts, overwrite-and-unbind, reset all;
  - all notifications unified into fixed bottom pill toasts with icon/progress, max 2 at once, cleared and muted when the UI is collapsed;
  - new Low-overhead look / Reduce motion switches, dead-code cleanup, stress test and health check.
- **v4.0 official polish**:
  - Overview: linked blocks select together, text mini-labels, reverse select-all, reset scroll when switching tabs;
  - title-less tabs automatically prepend the filename as the first title block;
  - Find / Replace subpage can search all tabs (off by default);
  - middle-click container knife previews cuts in colour in the zoom editor, supports undo and continuous cuts, and commits only when leaving the knife;
  - preview keeps its position when selecting paragraphs; font weight, reading colour themes, and preview Top / Centre / Bottom controls;
  - context menus adapt to the window and scroll internally when tall;
  - speaker recognizer upgrade: timecode prefixes, VTT/SRT, nested brackets, dashes, role words;
  - fixed the long-document proofreading stall and import/export queue regressions.

## Teleprompter & LAN sync

- The PC teleprompter follows the Android visual language and settings panel while keeping PC-only features;
- **Immersive lock** hides bottom controls and status hints, with a quick toggle on the main page;
- keep pressing slower at minimum speed to enter **smooth rewind positioning**; press faster to ease back to the original speed and keep rolling;
- all prompts are silent and unobtrusive;
- **PC ↔ PC, PC ↔ Android, Android ↔ Android** LAN sync with host/guest roles, room codes and reconnect, including fixes for pause/rewind desync.

## Download

Get the latest builds from [Releases](../../releases). **`v5.0` is the official Latest release**; **`v6.44-beta`** is the current Pre-release:

**v6.44 Beta (Pre-release)**

| Asset (GitHub name) | Platform | Notes |
| --- | --- | --- |
| `wenziqieqie_v6.44_beta_full.exe` | Windows 10 / 11 | Full build (~116 MB, bundled female + enhanced male voice models) |
| `wenziqieqie_v6.44_beta_slim.exe` | Windows 10 / 11 | Slim build (~34 MB, without voice models; downloaded on demand) |
| `wenziqieqie_prompter_v1.4.4.apk` | Android phone / tablet | Prompter v1.4.4 (in-place editing / highlight / annotation / export) |
| `wenziqieqie_remote_v1.1.11.apk` | Android | Bluetooth remote v1.1.11 (unchanged) |
| `wenziqieqie_prompter_tv_v1.0.3.apk` | Android TV | TV Prompter v1.0.3 (separate package, works alongside the phone app) |

**v5.0 Official (Latest)**

| Asset (GitHub name) | Platform | Notes |
| --- | --- | --- |
| `wenziqieqie_v5.0_official.exe` | Windows 10 / 11 | Single-file PC official build (WebView2 required); rename to `文字切切_v5.0_正式版.exe` if you like |
| `wenziqieqie_prompter_v1.3.12.apk` | Android | 文字切切 Prompter v1.3.12 |
| `wenziqieqie_remote_v1.1.11.apk` | Android | 文字切切 Remote v1.1.11 |

> No Win7 build is uploaded in this release.

Local files in `release/` keep Chinese names: `文字切切_v6.44_测试版_完整版.exe`, `文字切切_v6.44_测试版_精简版.exe`, `文字切切提词器_v1.4.4.apk`, `文字切切遥控_v1.1.11.apk`, `文字切切提词器TV_v1.0.3.apk`.

## Quick start

1. Double-click `文字切切_v6.44_测试版_完整版.exe` (or the slim build);
2. The built-in sample playbook “切切侠外传” walks through fold, unfreeze, split and group;
3. Drop in your own script (`Ctrl+O`);
4. Save (`Ctrl+Shift+S`) or export Word clean / coloured, TXT, Markdown or working-copy JSON.

## Main capabilities

| Capability | Notes |
| --- | --- |
| Recognition | Name + colon turn splitting with 12 built-in patterns (timecode / VTT / SRT / nested brackets / dashes / role words / Markdown bold / trailing time); editable rule library + whitelist + second-pass merge |
| Three views | Lanes by speaker, Serial for order, Overview for structure, with zoom and arrow-key preview sync |
| Blocks & containers | Merge, group, split, fold to a directory row; middle-click knife preview / undo / continuous cuts |
| Links | Port-to-port context links; linked blocks select together in Overview |
| Freeze / dispute | Frozen blocks are read-only and skipped by replace/merge/delete/prompt |
| Snapshots & backup | Structure edits auto-snapshot; single-snapshot delete; project-level backup bundle (multi-tab + settings + history + closed tabs) |
| Clipboard | Mini CopyQ: click to copy, double-click to insert, pin, watch system clipboard |
| Preview & themes | No jump on selection, font weight, reading colour palettes, Top / Centre / Bottom |
| Find / Replace | Subpage with optional all-tabs scope (off by default) |
| Export | Word clean / Word coloured / signed TXT / Markdown / working-copy JSON, with export queue |
| Teleprompter | PC & Android: immersive lock, silent prompts, rewind positioning, timecode, LAN sync |
| Mobile companions | Android prompter `v1.4.4` (phone / tablet, in-place edit / highlight / annotation / export), Bluetooth remote `v1.1.11`, TV prompter `v1.0.3` |
| Bilingual | `中 / EN` switch; product name and script text stay as authored |

## Documentation

- [Release notes v5.0](release-notes.md)
- [v5.0 official notes (Chinese)](docs/文字切切_v5.0_正式版说明.md)
- [v4.2 official notes (Chinese)](docs/文字切切_v4.2_正式版说明.md)
- [v4.1 official notes (Chinese)](docs/文字切切_v4.1_正式版说明.md)
- [CHANGELOG](CHANGELOG.md)
- [User Manual v3.10 (English; v3.11+ delta in CHANGELOG)](docs/文字切切_v3.10_使用说明_EN.md) ／ [docx](docs/文字切切_v3.10_使用说明_EN.docx)
- [使用说明 v3.10（中文）](docs/文字切切_v3.10_使用说明.md) ／ [docx](docs/文字切切_v3.10_使用说明.docx)
- [Recognizer rules v3.62 (Chinese)](docs/文字切切_识别器规则_v3.62.md)
- Playbooks: [English](docs/文字切切_话本_切切侠外传_EN.md) ／ [中文](docs/文字切切_话本_切切侠外传.md)

## Layout

```
.
├─ src/                  main window / prompter / timecode / i18n / pywebview shell
│  ├─ modules/           recognizer / block model / renderers / links / export / history / sync
│  └─ assets/            icons and splash
├─ docs/                 manuals, release notes, recognizer rules, playbooks
├─ screenshots/          screenshots
├─ tools/                maintenance scripts
├─ release/              release assets (exe + two APKs; gitignored, attached to Releases)
├─ version.json          release version and asset manifest (read by publish script)
├─ release-notes.md      GitHub Release body
├─ README.md / README_EN.md
├─ CHANGELOG.md
├─ LICENSE
└─ .gitignore
```

## Run it yourself

Windows with the WebView2 runtime (bundled with Win10/11), Python 3.9+:

```powershell
pip install pywebview pystray pillow olefile
cd src
python app.py
```

Build the single-file exe (the i18n dictionary must be bundled):

```powershell
python -m PyInstaller --noconfirm --clean --onefile --windowed --name "文字切切" `
  --icon "assets\app.ico" `
  --add-data "文字切切.html;." --add-data "提词器.html;." --add-data "时间码.html;." `
  --add-data "i18n.js;." --add-data "assets;assets" `
  --hidden-import pystray --hidden-import pystray._win32 --hidden-import olefile app.py
```

## One-click build & GitHub publishing

In the project root, double-click `一键打包.bat` to build the latest PC exe, sync sources and docs into `文字切切_GitHub`, place exactly the **PC official exe + two mobile APKs** into `release/` (Win7 builds are excluded automatically), and create the one-click upload bundle. Run `一键打包.bat -Publish` to package and publish in one go.

To publish separately, double-click `文字切切_GitHub\一键发布.bat` and paste a GitHub personal access token (the account `south520` and repo `qeqewenzi` are pre-filled). The script reads `version.json` and `release-notes.md`, uploads repo files, creates the `v5.0` official release, and attaches:

- `wenziqieqie_v5.0_official.exe`
- `wenziqieqie_prompter_v1.3.12.apk`
- `wenziqieqie_remote_v1.1.11.apk`

> GitHub release asset names only accept ASCII, so the publisher maps the Chinese local filenames to the ASCII names above through `version.json`. The token is kept in memory and never written to disk. For fine-grained tokens, grant Contents and Administration read/write on this repository.

## Licence

MIT, see [LICENSE](LICENSE). The name 文字切切, the icon and the playbooks remain © qeqexia.

## Thanks

The bilingual UI, the English playbook *The Rift Chronicles*, testing and the refactors were produced together with **Doubao AI**.