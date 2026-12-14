# 文字切切 — a knife for multi-speaker scripts

**v3.16 · 2026-12-14**　|　Author: **qeqexia**　|　With thanks to **Doubao AI**

**Keywords**: dialogue splitter · script splitter · teleprompter · screenplay breakdown · Windows desktop app

![English UI](screenshots/02-english-ui-lanes.png)

[中文说明](README.md)

---

## What it is

A 20,000-character event script, a roundtable transcript, a dozen people talking over each other — one edit in Word and you have lost the next line.

文字切切 cuts that kind of name-prefixed script into **turn blocks** and lays them out on each speaker's **lane**: time runs down, speakers run across. Rewriting, merging, splitting, linking, freezing, exporting and prompting on stage all happen on the same canvas.

- **Source files are read-only** — imports stay untouched on disk, every edit lives in a working copy;
- **No network** — the desktop build keeps everything in `%APPDATA%\文字切切\` on your machine;
- **Bilingual UI** — one `中 / EN` pill on the title bar (v3.8);
- **Live character counts** — select a few blocks and the action bar and Stats panel report `已选 N · 共 X 字`; the prompter reports the whole run and the current segment (v3.9). The product name stays 文字切切 in both languages; script text is never translated.
- **A teleprompter that answers your hands** — pressing "slower" while paused walks the text backwards immediately and keeps accelerating as you tap; the bottom bar only appears when the pointer comes near; jump size (segment / page / 3 lines / 1 line) and what happens after a jump (keep rolling / stop) are both yours to set (v3.10).
- **Lanes now narrow and fold** — middle-click 「收窄」 squeezes every lane to 168px at once, 「折叠」 follows your selection (pick one, fold one; pick nothing, fold all), and a folded lane becomes a 32px strip that keeps its colour bar and vertical name. The speaker list on the left is the same switch, so folding a row folds that lane too; `Shift` + click 「▾」 folds or unfolds them all (v3.11).
- **Fold it, lose the line**: a folded block keeps its link data, but its ports go dark and nothing is drawn — a link appears only when both ends are unfolded (v3.12).
- **Hundreds of blocks stay smooth**: off-screen cards collapse to their colour bar plus a same-height plate and materialise when scrolled back in; the stats strip is pinned above the snapshot rail; each tab counts its own blocks and keeps an amber 「增」 badge once you add any (v3.13).
- **Clean exit**: a normal quit archives the working copies (last 5 kept), so the next launch starts on the sample script again; `_template.json` caches it and skips the one-second re-parse on cold start (v3.14).
- **Click the paper, land on the block**: a click on the preview jumps the canvas to that card, serial view included, and edits show up immediately; display numbers are de-duplicated globally with a ledger in the left rail (v3.15).
- **The block shape has one table**: nineteen block fields live in a single schema, and saves omit anything equal to the default — the sample template drops from 157 KB to 82 KB, and older files still load (v3.16).

## Three minutes to get it

1. Double-click `release\文字切切.exe` (or the exe inside the portable folder);
2. The first launch ships a teaching playbook, *Sample · Rift the Cutter*. **Chapter Zero is three gates**: fold a card, thaw a frozen block, break a container apart — do those three and you know the tool;
3. Drop your own script in (`Ctrl+O`) and look at the lanes: is one person "saying the whole thing"?
4. When it's clean, `Ctrl+Shift+S` → Word (clean) and hand it over.

## Features

| Feature | What it does |
| --- | --- |
| Block recognition | Splits on "name + colon", creates speakers; ordinal lines (step one / point 2) never become fake names |
| Three views | Lanes (L) by speaker, Serial (R) for reordering, Overview (O) for structure |
| Blocks and containers | Merge, group, split, fold a container into a table-of-contents row; containers edit paragraph by paragraph |
| Context links | Drag an exit onto an entry to link without reordering; "Hold" carries a block to a distant target |
| Freeze / disputed | Frozen = read-only: replace, merge, delete and the teleprompter all skip it |
| Snapshots | Every structural action snapshots; rollback copies the old state forward, history only grows |
| Clipboard | A mini CopyQ: click to copy, double-click to insert, pin, watch the system clipboard |
| Export | Word clean / Word colour / credited TXT / Markdown / working-copy JSON, with a batch queue |
| Teleprompter | Separate window, drag to the venue screen, F11 fullscreen; per-paragraph scroll, mirror, reverse, "only my part" |
| Timecode overlay | An always-on-top clock with **scroll timer** (follows reading) and **total timer** (runs until reset), switchable |
| Bilingual | `中 / EN` pill; the wordmark and your script stay exactly as written |

## Screenshots

| English UI · lanes | English UI · serial |
| --- | --- |
| ![](screenshots/02-english-ui-lanes.png) | ![](screenshots/03-english-ui-serial.png) |

| Chapter Zero · fold | · freeze | · split |
| --- | --- | --- |
| ![](screenshots/05-gate1-fold.png) | ![](screenshots/06-gate2-freeze.png) | ![](screenshots/07-gate3-split.png) |

| Teleprompter editing | Timecode · total | Timecode · scroll |
| --- | --- | --- |
| ![](screenshots/08-teleprompter-edit.png) | ![](screenshots/09-timecode-total.png) | ![](screenshots/10-timecode-scroll.png) |

| v3.9 · selected character count | v3.9 · long blocks split cleanly |
| v3.10 · prompter panel (jump size / after jump) | v3.10 · no snap-back when editing |
| v3.11 · speaker rows fold with their lanes | v3.11 · no gaps in overview after folding |
| --- | --- |
| ![](screenshots/11-selected-word-count.png) | ![](screenshots/12-long-block-split.png) |
| ![](screenshots/13-lane-fold-sync.png) | ![](screenshots/14-overview-after-fold.png) |

## Layout

```
.
├─ src/                  sources: main window / teleprompter / timecode / i18n / pywebview shell
│  └─ assets/            icons and splash
├─ docs/                 manual and teaching playbooks (zh + en, md and docx)
├─ screenshots/          screenshots used above
├─ tools/                maintenance: inject playbook, build docx, CDP debugging
├─ release/              builds (exe / portable zip — gitignored, attach to Releases)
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

Build the single-file exe (the i18n dictionary must be bundled, or none of the three windows can translate):

```powershell
python -m PyInstaller --noconfirm --clean --onefile --windowed --name "文字切切" `
  --icon "assets\app.ico" `
  --add-data "文字切切.html;." --add-data "提词器.html;." --add-data "时间码.html;." `
  --add-data "i18n.js;." --add-data "assets;assets" `
  --hidden-import pystray --hidden-import pystray._win32 --hidden-import olefile app.py
```

## Documentation

- [User Manual v3.10 (English — the v3.11+ delta lives in CHANGELOG)](docs/文字切切_v3.10_使用说明_EN.md) ／ [docx](docs/文字切切_v3.10_使用说明_EN.docx)
- [使用说明 v3.10（中文）](docs/文字切切_v3.10_使用说明.md) ／ [docx](docs/文字切切_v3.10_使用说明.docx)
- Playbook: [English](docs/文字切切_话本_切切侠外传_EN.md) ／ [中文](docs/文字切切_话本_切切侠外传.md)

## Publishing to GitHub

**One click (no git required)**

Double-click `一键发布.bat` and paste a token — that is the only step. The account `south520` and the repo `qeqewenzi` are pre-filled; press Enter and it verifies the token, uploads every file, opens the `v3.16` release and attaches the exe and the portable zip as assets.

> Repo: https://github.com/south520/qeqewenzi
> An empty repo is fine — the script creates the first commit; later runs only overwrite what changed.

> GitHub stopped accepting account passwords over the API in 2021, so a personal access token takes its place. The script opens the token page for you: tick `repo`, generate, copy the `ghp_…` string back. The token lives in memory only and is never written to disk.

**Manual (if you already have git)**

```powershell
cd 文字切切_GitHub
git init
git add .
git commit -m "文字切切 v3.16: block schema, slimmer saves, virtualized canvas"
git branch -M main
git remote add origin https://github.com/<you>/<repo>.git
git push -u origin main
```

Then attach `release\文字切切.exe` and the portable zip as **Release assets** (they are gitignored): Releases → Draft a new release → tag `v3.16` → drop both files → Publish.

> Asset names must be ASCII — GitHub silently drops non-ASCII characters (`文字切切.exe` becomes `default.exe`). The script therefore uploads `wenziqieqie.exe` and `wenziqieqie_v3.16_2026-12-14.zip`; the exe inside the portable zip is still named 文字切切.exe.

## Licence

MIT, see [LICENSE](LICENSE). The name 文字切切, the icon and both playbooks remain © qeqexia.

## Thanks

The bilingual UI, the English playbook *The Rift Chronicles* and this README were produced together with **Doubao AI**.