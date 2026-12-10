# CHANGELOG

All notable changes to 文字切切. Version numbers are `vMAJOR.MINOR` with a build date.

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
