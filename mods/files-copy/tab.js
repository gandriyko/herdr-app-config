// The file tab: one file, full height, to view or edit (opened by the panel with props.path; main.js delegates
// init, render and close to it). Go to definition runs the jedi script GOTO.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, Editor, Input, InputState, EditorState } from "gpui-base";
import { spaces, panes, exec, readTextFile, writeTextFile, theme, settings, window, run, shared, setShared, props, openOverlay, layoutOptions } from "herdr";
import { languageFor, nextOpen, editorHighlight, editorSyntax, codePalette } from "./highlight.js";
import { Markdown, mdVisible, mixHex } from "./markdown.js";
import { FIND_CAP, findAll, findRegex } from "./find.js";
import { REQUEST, PLACE, NAV } from "./open.js";
import { wrapRows } from "./wraprows.js";
import { copyMenu } from "./copy.js";
import { changesSince, moved } from "./fileops.js";
import { scrollbar, follow } from "./scrollbar.js";

const PY = languageFor("x.py");
// ponytail: CHAR_W assumes a monospace font at 0.6 em (JetBrains Mono, Menlo, SF Mono); another font puts the underline off.
// The view is drawn to match the built-in editor (measured from screenshots): row 21 at 13 px, gutter numbers at the code's
// size, code 49 px from the left for a 2-digit gutter, faint indent guides every 2 columns, the editor's syntax colours.
// The code's size is the terminal font size (settings().font_size, as Herdr's Files uses); render() refreshes it.
let FONT = 14, ROW = 23, CHAR_W = FONT * 0.6;
const setFont = () => { FONT = settings().font_size ?? 14; ROW = Math.round(FONT * 21 / 13); CHAR_W = FONT * 0.6; };
// argv: project root, file, line (1-based), column. Prints [{path, line, col}]; uses the project's .venv/venv when present.
const GOTO = `import sys, os, json, jedi
root, path, line, col = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
env = None
for d in (".venv", "venv"):
    if os.path.isdir(os.path.join(root, d)):
        try: env = jedi.create_environment(os.path.join(root, d), safe=False); break
        except Exception: pass
# Imports resolve from the folder above the file's top package (the first parent without __init__.py),
# e.g. src/ or a service folder inside the repo; the repo root stays on sys.path.
top = os.path.dirname(path)
while os.path.isfile(os.path.join(top, "__init__.py")) and os.path.dirname(top) != top: top = os.path.dirname(top)
project = jedi.Project(top, added_sys_path=[root] if top != root else [])
s = jedi.Script(path=path, project=project, environment=env)
names = s.goto(line, col, follow_imports=True, follow_builtin_imports=True) or s.infer(line, col)
print(json.dumps([{"path": str(n.module_path), "line": n.line, "col": n.column} for n in names if n.module_path and n.line]))`;
// The identifier around offset, as a range to select (empty at a non-name).
const wordAt = (text, offset) => {
  let start = offset, end = offset;
  while (start > 0 && /\w/.test(text[start - 1])) start--;
  while (end < text.length && /\w/.test(text[end])) end++;
  return { start, end };
};
// A request's 1-based line:col (from a terminal link) as open()'s 0-based position, or null.
// A `path:12-20` range adds end (0-based, last line included).
const lineAt = req => (req?.line ? { line: req.line - 1, col: Math.max(0, (req.col ?? 1) - 1), end: req.end > req.line ? req.end - 1 : null } : null);
// Image files are shown as pictures (drawn from copies, see markdown.js).
const RASTER = /\.(png|jpe?g|gif|webp|bmp|ico|tiff?)$/i;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
// ---- find in the tab (FIND_CAP, findRegex, findAll: ./find.js) ----

// The layout option `auto_save` (Settings > Look); without it the header has its own Auto-save button.
const autoSaveOption = () => layoutOptions()?.auto_save;

export class FileTab {
  constructor(p, cx) {
    this.changed = Date.now(); // renames and deletes (fileops.js) newer than this are still to be applied
    this.tab = true; this.back = []; this.fwd = []; this.space = p.space ?? null;
    this.handle = cx.focus_handle(); this.viewH = 400; this.viewW = 800;
    // Find row under the header (shown by the search button or ⌘F, hidden by Esc or ×; the query is kept): list = hits in the shown view (lines, editor offsets, or Markdown blocks), cur = the current one.
    this.find = { open: false, q: "", list: [], cur: 0, mode: null, capped: false, case: false, word: false, regex: false, bad: false };
    try { Object.assign(this.find, JSON.parse(localStorage.getItem("files-copy.find") ?? "{}")); } catch {}
    this.fmap = null; this.mdHits = new Set(); this.mdScroll = ScrollHandle.new(); this.md = this.makeMarkdown();
    this.hold = false;
    this.findInput = InputState.new({ placeholder: "Find in file" });
    this.findInput.on("change", (_e, cx) => { this.find.q = this.findInput.value(); this.find.cur = 0; this.runFind(cx, true); });
    this.findInput.on("submit", (e, cx) => this.stepFind(e?.shift ? -1 : 1, cx));
    this.rulerH = 300; this.gotoOpen = false; this.gotoInput = InputState.new({ placeholder: "Line number" });
    this.gotoInput.on("submit", (_e, cx) => this.goLine(cx));
    this.confirmRevert = false; this.autoGen = 0; this.checking = false;
    try { this.autosave = localStorage.getItem("files-copy.autosave") === "1"; } catch { this.autosave = false; }
    // Line wrap, in the view and the editor; unwrapped, both scroll sideways. The layout option `wrap_lines` is where a tab
    // starts, and the header button then changes this tab only; without the option the button's choice is remembered.
    this.wrapOption = layoutOptions()?.wrap_lines;
    try { this.wrap = this.wrapOption ?? localStorage.getItem("files-copy.wrap") === "1"; } catch { this.wrap = false; }
    // Ctrl-F in the editor (⌘F stays the app's terminal search): the editor's own binding for it (and its automatic
    // marking of the selection's hits) would otherwise take the key, so it is bound here in the editor's context, deeper
    // than this tab; the action reaches this tab's root, and elsewhere nothing handles it.
    cx.bind_keys([{ keystroke: "ctrl-f", action: "files-copy.find", context: "Editor" }, { keystroke: "ctrl-f", action: "files-copy.find", context: "Editor && FilesCopyTab" }]);
    this.replaceOpen = false; this.replaceInput = InputState.new({ placeholder: "Replace with" }); // shown while editing; Enter replaces the current hit
    this.replaceInput.on("submit", (_e, cx) => this.replaceOne(cx));
    this.applied = Math.max(p.ts ?? 0, shared(REQUEST)?.ts ?? 0); this.navApplied = shared(NAV)?.ts ?? 0;
    this.open(p, cx, lineAt(p));
    // Another program (or a git checkout) changing the open file: noticed every 3 s while this tab is on screen.
    cx.timer.every(3000, acx => this.checkDisk(acx));
  }

  // The shown file (or a folder above it) was renamed: the path changes in place, so unsaved edits stay and are
  // saved to the new name. Deleted: only said, the text stays on screen. Returns true after a rename.
  tabChanges() {
    const list = changesSince(this.changed);
    if (!list.length || !this.req) return false;
    this.changed = list.at(-1).ts;
    let renamed = false;
    for (const c of list) {
      const follow = place => {
        if ((place.on ?? null) !== c.on) return false;
        const root = `${String(place.root).replace(/\/+$/, "")}/`;
        const full = moved(place.path.startsWith("/") ? place.path : root + place.path, c);
        if (!full) return full === null;
        place.path = full.startsWith(root) ? full.slice(root.length) : full;
        return false;
      };
      for (const place of [...this.back, ...this.fwd]) follow(place);
      const before = this.req.path;
      if (follow(this.req)) this.status = "This file was moved to the Trash";
      else if (this.req.path !== before) renamed = true;
    }
    return renamed;
  }

  // A newer request (another file clicked in the panel): render() reruns when shared state changes, so no
  // poll. The load runs from a timer callback, because a task spawned with render's cx never runs.
  pickRequest(cx) {
    const req = shared(REQUEST);
    if (!req?.path || req.ts <= this.applied || (req.space && req.space !== this.space)) return;
    this.applied = req.ts;
    if (this.req) this.remember(); // another file (or another place in this one): back returns here
    cx.timer.after(0, acx => this.open(req, acx, lineAt(req)));
  }

  // The panel's mouse back / forward (open.js navigate). From a timer: a task started in render() never runs.
  pickNav(cx) {
    const nav = shared(NAV);
    if (!nav || nav.ts <= this.navApplied || nav.space !== this.space) return;
    this.navApplied = nav.ts;
    cx.timer.after(0, acx => nav.dir < 0 ? this.mouseBack(acx) : this.goForward(acx));
  }

  here() { return { root: this.req.root, on: this.req.on, path: this.req.path, top: this.scrollY, mark: this.mark }; }
  // ponytail: the last 50 places; a new one ends the forward history, as in browsers.
  remember() { this.back.push(this.here()); if (this.back.length > 50) this.back.shift(); this.fwd = []; }

  // req: { root, on, path } (path relative to root, or absolute: a definition outside the folder).
  // at: { line, col } (0-based) to centre and mark, or { top, mark } when going back.
  open(req, cx, at = null) {
    // Unsaved edits are saved before another file replaces them (as IDEs do); a failed save keeps the file open.
    if (this.dirty) { this.save(cx, (ok, acx) => { if (ok) this.open(req, acx, at); }); return; }
    this.code?.release(); this.code = null; this.req = req; this.fileError = null; this.status = null; this.dirty = false; this.editable = false; this.offer = false; this.lang = null;
    // Markdown and SVG open rendered; View shows the text. A search hit or a `path:line` opens the text: only there
    // is the line marked and the very words tinted.
    this.preview = /\.(md|markdown|svg)$/i.test(req.path) && !req.find?.q && !req.line;
    this.text = null; this.lines = null; this.bar = null; this.spans = []; this.hover = null; this.mark = null; this.scrollY = 0; this.scrollX = 0; this.centre = null; this.longest = undefined;
    this.caret = this.anchor = { line: 0, col: 0 }; this.dragging = false; // the selection runs from anchor to caret
    this.md.reset(); // pictures are copied again per opened file: an edited one shows anew
    // Markdown stays covered until its pictures are in and the text has settled, so nothing pops in (see mdPane).
    this.hold = this.preview && /\.(md|markdown)$/i.test(req.path);
    if (this.hold) cx.timer.after(3000, acx => { if (this.req === req) this.uncover(acx); }); // a slow picture can't keep it hidden
    this.find.list = []; this.fmap = null; this.mdHits = new Set(); this.mdGoto = req.anchor ?? null; this.find.cur = 0; this.confirmRevert = false; this.diskChanged = null;
    // A hit from the panel's search in files: the find row opens with its query and options (not remembered).
    if (req.find?.q) { Object.assign(this.find, { q: req.find.q, open: true, case: Boolean(req.find.case), word: Boolean(req.find.word), regex: Boolean(req.find.regex) }); this.findInput.set_value(req.find.q); }
    // A picture is shown, not read as text (local files only: the app draws from its own folder).
    this.raster = RASTER.test(req.path);
    if (this.raster) { if (req.on) this.fileError = "Images on another machine can't be shown"; else this.loadPictures(cx); cx.notify(); return; }
    cx.spawn(async cx => {
      try {
        let text = await readTextFile(this.full(req.path), { on: req.on });
        if (this.req !== req) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        // Editable when whole and on this machine (writeTextFile writes local files only).
        this.editable = text.length <= 400000 && !req.on;
        this.text = text = text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text;
        // ponytail: a tab drawn as 4 spaces; jedi's column on such a line is off by 3 per tab (Python code rarely has them).
        this.lines = text.split("\n").map(l => l.replace(/\r$/, "").replace(/\t/g, "    "));
        // History entries carry `top` (their mark may be null: a file opened from the panel has none).
        if (at && "top" in at) { this.mark = at.mark; this.scrollY = at.top || 0; }
        else if (at?.end != null) { // a range: its lines selected, the first one centred
          const e = Math.min(at.end, this.lines.length - 1);
          this.anchor = { line: at.line, col: 0 }; this.caret = { line: e, col: this.lines[e].length }; this.centre = at.line;
        }
        else if (at) { this.mark = { line: at.line, ...wordAt(this.lines[at.line] ?? "", at.col) }; this.centre = at.line; }
        this.caretToMark();
        this.handle.focus();
        this.loadPictures(cx);
        if (!this.md.imgBusy) this.settle(cx); // nothing to wait for
        if (req.edit && this.editable) this.editFile(cx); // props.edit: open straight in the editor
      } catch { if (this.req === req) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally {
        if (this.req === req && this.find.open) {
          this.runFind(cx, false);
          // The clicked hit is the current one (its line is already centred).
          if (req.find && at && "line" in at) { const k = this.find.list.findIndex(m => m.line === at.line); if (k >= 0) this.find.cur = k; }
        }
        cx.notify();
      }
    });
  }

  // Every text file opens in the mod's own view (read-only; it can tint search hits, and ⌘-click jumps in Python). The Edit button
  // switches to the editor (View comes back); nothing is typed into this view.

  caretToMark() { if (this.mark && this.lines?.[this.mark.line] !== undefined) this.caret = this.anchor = { line: this.mark.line, col: this.mark.start }; }

  // The pointer as a caret position: the nearest gap between characters.
  // The view's screen rows (wraprows.js), worked out once per text and width.
  layout() {
    const cols = this.wrap ? Math.max(20, Math.floor((this.viewW - this.gutter - 14) / CHAR_W)) : 0;
    const c = this.rowsOf;
    if (c?.lines !== this.lines || c.cols !== cols) this.rowsOf = { lines: this.lines, cols, rows: wrapRows(this.lines, cols) };
    return this.rowsOf.rows;
  }

  // The caret position `col` characters into screen row v (a row that goes on keeps the caret before its break).
  inRow(v, col) {
    const s = this.layout().at(v);
    return { line: s.line, col: Math.max(s.from, Math.min(s.last ? s.to : s.to - 1, s.from + col)) };
  }

  posAt() {
    const m = this.mouse, v = Math.max(0, Math.min(this.layout().n - 1, Math.floor((m.y + this.scrollY) / ROW)));
    return this.inRow(v, Math.round((m.x - this.gutter + this.scrollX) / CHAR_W));
  }

  // { s, e } in reading order, or null when nothing is selected.
  selection() {
    const a = this.anchor, c = this.caret;
    if (a.line === c.line && a.col === c.col) return null;
    return a.line < c.line || (a.line === c.line && a.col < c.col) ? { s: a, e: c } : { s: c, e: a };
  }

  selectedText() {
    const sel = this.selection();
    if (!sel) return "";
    const { s, e } = sel, L = this.lines;
    if (s.line === e.line) return L[s.line].slice(s.col, e.col);
    return [L[s.line].slice(s.col), ...L.slice(s.line + 1, e.line), L[e.line].slice(0, e.col)].join("\n");
  }

  // Scrolls just enough to show the caret.
  reveal() {
    const { line, col } = this.caret, H = this.viewH, W = this.viewW - this.gutter - 12, rows = this.layout(), v = rows.row(line, col);
    const x = (col - rows.at(v).from) * CHAR_W;
    if (v * ROW < this.scrollY) this.scrollY = v * ROW;
    else if ((v + 1) * ROW > this.scrollY + H) this.scrollY = (v + 1) * ROW - H;
    if (x < this.scrollX) this.scrollX = Math.max(0, x - 4 * CHAR_W);
    else if (x > this.scrollX + W - CHAR_W) this.scrollX = x - W + 4 * CHAR_W;
  }

  // Typing in a read-only view (View, rendered Markdown, an SVG's picture) shows an offer to switch to the editor;
  // Enter takes it, Esc hides it. key_char is what the key types in any keyboard layout. True: the key was used here.
  offerKey(e, cx) {
    if (this.text === null || this.raster) return false;
    const m = e.modifiers, combo = m.platform || m.control || m.alt || m.function, k = e.key.toLowerCase();
    if (this.offer && !combo && (k === "enter" || k === "escape")) {
      if (k === "enter") this.startEdit(cx); else { this.offer = false; cx.notify(); }
    } else {
      const char = e.key_char ?? (k === "space" || [...k].length === 1 ? k : "");
      if (combo || !char || /[\x00-\x1f\x7f\uf700-\uf8ff]/.test(char)) return false;
      if (this.editable) { if (!this.offer) { this.offer = true; cx.notify(); } }
      else {
        const why = this.req.on ? "Read-only: files on another machine can't be edited here" : "Read-only: the file is too large to edit here";
        if (this.status !== why) { this.status = why; cx.notify(); }
      }
    }
    cx.stop_propagation();
    return true;
  }
  startEdit(cx) {
    this.offer = false;
    if (!this.code) return this.editFile(cx);
    this.preview = false; this.code.focus();
    if (this.find.open) this.runFind(cx, true); else cx.notify();
  }
  // Right under the header, in the yellow of the search hits, so it is noticed while typing.
  offerRow(t) {
    const btn = (id, label, primary, act) => div().id(id).flex_none().px(10).h(22).flex().items_center().rounded(5).border_1().cursor_pointer()
      .border_color(primary ? t.ansi3 : t.ansi3 + "88").when(primary, el => el.bg(t.ansi3).text_color(t.background).font_semibold()).hover(s => s.opacity(0.88))
      .on_click((_e, cx) => act(cx)).child(label);
    return h_flex().h(38).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.ansi3).bg(t.ansi3 + "33").text_size(13)
      .child(svg("mods/files-copy/square-pen.svg").size(14).flex_none().text_color(t.ansi3))
      .child(div().flex_1().min_w(0).truncate().font_semibold().child("This view is read-only. Switch to editing?"))
      .child(btn("files-offer-edit", "Edit (Enter)", true, cx => this.startEdit(cx)))
      .child(btn("files-offer-hide", "Not now (Esc)", false, cx => { this.offer = false; cx.notify(); }));
  }

  // Read-only keys: caret moves (Shift extends the selection), ⌘A, ⌘C, Ctrl+- back. Nothing edits.
  key(e, cx) {
    if (this.offerKey(e, cx)) return;
    const m = e.modifiers, k = e.key.toLowerCase(), L = this.lines, n = L.length, { line, col } = this.caret;
    const at = (l, c) => { l = Math.max(0, Math.min(n - 1, l)); return { line: l, col: Math.max(0, Math.min(L[l].length, c)) }; };
    const page = Math.max(1, Math.floor(this.viewH / ROW) - 2);
    // ↑/↓ go by screen rows, keeping the column in the row.
    const vertical = d => { const rows = this.layout(), v = rows.row(line, col); return this.inRow(Math.max(0, Math.min(rows.n - 1, v + d)), col - rows.at(v).from); };
    const moves = m.platform
      ? { left: () => at(line, L[line].length - L[line].trimStart().length), right: () => at(line, L[line].length), up: () => at(0, 0), down: () => at(n - 1, L[n - 1].length) }
      : { left: () => col > 0 ? at(line, col - 1) : at(line - 1, line > 0 ? L[line - 1].length : 0),
          right: () => col < L[line].length ? at(line, col + 1) : line < n - 1 ? at(line + 1, 0) : at(line, col),
          up: () => vertical(-1), down: () => vertical(1), pageup: () => vertical(-page), pagedown: () => vertical(page),
          home: () => at(line, 0), end: () => at(line, L[line].length) };
    if (m.platform && k === "c") { const s = this.selectedText(); if (s) cx.write_to_clipboard(s); }
    else if (m.platform && k === "a") { this.anchor = { line: 0, col: 0 }; this.caret = at(n - 1, L[n - 1].length); cx.notify(); }
    // Back: ⌘[ or Ctrl+-; forward: ⌘] or Ctrl+Shift+-. Mouse side buttons reach a mod only when mapped to these
    // (the mod API reports left, right and middle buttons only).
    else if ((m.platform && k === "[") || (m.control && !m.shift && k === "-")) this.goBack(cx);
    else if ((m.platform && k === "]") || (m.control && m.shift && (k === "-" || k === "_"))) this.goForward(cx);
    else if (moves[k]) {
      const sel = this.selection();
      // ←/→ without Shift on a selection lands on its start/end, as editors do.
      this.caret = sel && !m.shift && !m.platform && (k === "left" || k === "right") ? (k === "left" ? sel.s : sel.e) : moves[k]();
      if (!m.shift) this.anchor = this.caret;
      this.reveal(); cx.notify();
    }
    else return;
    cx.stop_propagation();
  }

  press(e, cx) {
    this.handle.focus();
    const z = settings().zoom || 1;
    if (e.local_position) this.mouse = { x: e.local_position.x / z, y: e.local_position.y / z };
    const w = e.modifiers.platform && this.wordUnder();
    if (w) return this.definition(w, cx);
    if (!this.mouse) return;
    const p = this.posAt(), text = this.lines[p.line];
    if (e.click_count === 2) { const r = wordAt(text, p.col); this.anchor = { line: p.line, col: r.start }; this.caret = { line: p.line, col: r.end }; }
    else if (e.click_count >= 3) { this.anchor = { line: p.line, col: 0 }; this.caret = p.line + 1 < this.lines.length ? { line: p.line + 1, col: 0 } : { line: p.line, col: text.length }; }
    else { this.caret = p; if (!e.modifiers.shift) this.anchor = p; this.dragging = true; }
    cx.notify();
  }

  // The file in the built-in editor: editable when `editable`, ⌘S (or the Save button) writes it.
  makeEditor(focus = true) {
    const t = theme(), path = this.req.path, name = path.split("/").pop(), ext = name.includes(".") ? name.split(".").pop() : "txt";
    // .env while editing: the bash grammar (KEY=value is its assignment). A grammar spans lines, so one unbalanced
    // quote would colour the rest of the file as a string: such a file opens as plain text.
    // ponytail: quotes counted per line, so a multi-line quoted value (a PEM key) also falls back to plain text.
    const even = (l, q) => l.split(q).length % 2 === 1;
    const balanced = (s) => s.split("\n").every(l => /^\s*#/.test(l) || (even(l, "'") && even(l, '"')));
    const language = name.startsWith(".env") || ext === "env" ? (balanced(this.text) ? "bash" : "text") : LANG[ext] ?? ext;
    this.code = EditorState.new({ language, readonly: !this.editable, value: this.text,
      font_family: settings().font_family, font_size: FONT, soft_wrap: this.wrap,
      syntax: editorSyntax(codePalette(t, languageFor(path))) });
    this.code.on("change", (_e, cx) => {
      const dirty = this.code.value() !== this.text;
      if (dirty !== this.dirty) { this.dirty = dirty; if (dirty) this.status = null; cx.notify(); }
      if (this.find.open && this.find.q && this.findMode() === "editor") this.runFind(cx, false);
      // Auto-save: 1.5 s after the last edit.
      if ((autoSaveOption() ?? this.autosave) && dirty) { const g = ++this.autoGen; cx.timer.after(1500, acx => { if (g === this.autoGen && this.dirty && this.code) this.save(acx); }); }
    });
    if (focus) this.code.focus();
  }

  // The own view's (line, col) as an offset in the file's text: its lines dropped \r and drew a tab as 4 columns.
  offsetOf({ line, col }) {
    const orig = this.text.split("\n");
    let at = 0;
    for (let i = 0; i < line; i++) at += (orig[i] ?? "").length + 1;
    const s = orig[line] ?? "";
    for (let i = 0, w = 0; i < s.length && w < col; i++, at++) w += s[i] === "\t" ? 4 : 1;
    return at;
  }
  // Edit: the editor takes over with the same selection (or caret).
  editFile(cx) {
    const sel = this.selection() ?? { s: this.caret, e: this.caret }, start = this.offsetOf(sel.s), end = this.offsetOf(sel.e);
    this.lines = null; this.spans = []; this.preview = false; this.makeEditor();
    this.code.set_selected_range({ start, end });
    if (this.find.open) this.runFind(cx, false);
    cx.notify();
  }
  // View: back to the own view (only with nothing unsaved), at the editor's caret.
  showView(cx) {
    if (!this.code || this.dirty) return;
    const text = this.code.value(), before = text.slice(0, this.code.selected_range().start).split("\n");
    this.lines = text.split("\n").map(l => l.replace(/\r$/, "").replace(/\t/g, "    "));
    this.code?.release(); this.code = null; this.spans = []; this.longest = undefined; this.lang = null; this.mark = null;
    this.caret = this.anchor = { line: before.length - 1, col: before.at(-1).length }; this.centre = this.caret.line; this.scrollX = 0;
    if (this.find.open) this.runFind(cx, false);
    cx.notify();
  }

  // Writes the editor's text, only if the file on disk is still what was read (else says so and keeps the edits).
  // then(ok, cx) runs after.
  save(cx, then) {
    this.tabChanges();
    if (!this.code || !this.dirty || this.saving) { then?.(!this.dirty, cx); return; }
    const req = this.req, value = this.code.value();
    this.saving = true; cx.notify();
    cx.spawn(async cx => {
      let ok = false;
      try { await writeTextFile(this.full(req.path), value, this.text); ok = true; }
      catch (e) { this.status = `Not saved: ${String(e).includes("stale") ? "the file changed on disk since it was opened" : e}`; }
      this.saving = false;
      if (ok && this.req === req) { this.text = value; this.dirty = this.code?.value() !== value; this.status = "Saved"; this.md.imgs.delete(this.full(req.path)); this.loadPictures(cx); }
      cx.notify();
      then?.(ok, cx);
    });
  }

  full(path) { return path.startsWith("/") ? path : `${this.req.root}/${path}`; }

  // Opens another file in this tab and names the tab after it (no id: the tab in front, which is this one).
  jump(path, cx, at, anchor = null) {
    this.open({ ...this.req, path, anchor }, cx, at);
    run("tab.rename", { name: path.split("/").pop() });
  }

  // The name under the pointer, from fixed row height and character width (monospace).
  wordUnder() {
    const m = this.mouse;
    if (!m || !this.lines || !this.req.path.endsWith(".py")) return null; // definitions: Python only
    const rows = this.layout(), v = Math.floor((m.y + this.scrollY) / ROW), x = m.x - this.gutter + this.scrollX;
    if (v < 0 || v >= rows.n || x < 0) return null;
    const s = rows.at(v), line = s.line, col = s.from + Math.floor(x / CHAR_W), text = this.lines[line];
    if (col >= s.to || !/\w/.test(text[col] ?? "")) return null;
    const w = wordAt(text, col);
    return /^\d/.test(text.slice(w.start, w.end)) ? null : { line, ...w };
  }

  // With ⌘ held the name under the pointer is underlined; redraws only when that name changes.
  track(cmd, cx) {
    const hover = cmd ? this.wordUnder() : null;
    if (JSON.stringify(hover) !== JSON.stringify(this.hover) || cmd !== Boolean(this.cmd)) { this.hover = hover; this.cmd = cmd; cx.notify(); }
  }

  definition(word, cx) {
    if (this.finding) return;
    const req = this.req, { root, on, path } = req;
    this.back.push(this.here());
    this.mark = word; this.hover = null; // the clicked name stays marked while jedi looks
    this.finding = true; this.status = null; cx.notify();
    cx.spawn(async cx => {
      try {
        // ponytail: one jedi process per jump (~0.3–2 s); a long-lived language server if that gets slow.
        const r = await exec("uvx", ["--with", "jedi", "python", "-c", GOTO, root, this.full(path), String(word.line + 1), String(word.start)], { cwd: root, on, timeout: 20000 });
        if (this.req !== req) return;
        const hit = r.code === 0 ? JSON.parse(r.stdout || "[]")[0] : null;
        if (!hit) { this.back.pop(); this.status = r.code === 0 ? "No definition found" : (r.stderr.trim().split("\n").pop() || "jedi failed"); return; }
        this.fwd = []; // a new jump ends the forward history, as in browsers
        const target = hit.path.startsWith(root + "/") ? hit.path.slice(root.length + 1) : hit.path, at = { line: hit.line - 1, col: hit.col };
        if (target === path && !this.lines && this.code) { // editor: the caret goes to the definition
          const all = this.code.value().split("\n"); let off = 0;
          for (let i = 0; i < at.line; i++) off += all[i].length + 1;
          this.code.set_selected_range({ start: off + at.col, end: off + at.col }); this.code.focus();
        }
        else if (target === path) { this.mark = { line: at.line, ...wordAt(this.lines[at.line] ?? "", at.col) }; this.centre = at.line; this.caretToMark(); }
        else this.jump(target, cx, at);
      } catch (e) { if (this.req === req) { this.back.pop(); this.status = String(e); } }
      finally { this.finding = false; cx.notify(); }
    });
  }

  // Back/forward through jumps: each step saves where it leaves onto the other stack.
  goBack(cx) { this.step(this.back, this.fwd, cx); }
  goForward(cx) { this.step(this.fwd, this.back, cx); }

  // The mouse's back button: with nowhere left to return to, it closes the viewer (unsaved edits ask first, see
  // close()). Not the space's only tab: that would close the space.
  mouseBack(cx) {
    if (this.back.length) return this.goBack(cx);
    const me = this.myPane();
    if (me?.split) run("pane.close", { pane: me.pane });
    else if (me && me.space?.tabs.length > 1) run("tab.close", { id: me.tab, confirmed: true });
  }
  step(from, to, cx) {
    const prev = from.pop();
    if (!prev) return;
    to.push(this.here());
    const same = prev.path === this.req.path && prev.root === this.req.root && prev.on === this.req.on;
    if (same && this.lines) { this.scrollY = prev.top; this.mark = prev.mark; this.caretToMark(); cx.notify(); return; }
    this.open({ ...this.req, root: prev.root, on: prev.on, path: prev.path, anchor: null, find: null, edit: false }, cx, { top: prev.top, mark: prev.mark });
    run("tab.rename", { name: prev.path.split("/").pop() });
  }

  scroll(dy, dx, cx) {
    const maxY = Math.max(0, (this.layout().n + 2) * ROW - this.viewH);
    const maxX = this.wrap ? 0 : Math.max(0, this.longest * CHAR_W + this.gutter + 40 - this.viewW);
    this.scrollY = Math.max(0, Math.min(maxY, this.scrollY + dy));
    this.scrollX = Math.max(0, Math.min(maxX, this.scrollX + dx));
    this.track(Boolean(this.cmd), cx); cx.notify();
  }

  // The triple quote open at the start of line i (a docstring over several lines), worked out once per text.
  openAt(i, lang) {
    if (this.opensOf !== this.lines) {
      const opens = [null];
      for (const l of this.lines) opens.push(nextOpen(l, lang, opens[opens.length - 1]));
      this.opens = opens; this.opensOf = this.lines; // set last: a render Herdr interrupts must not leave half a list
    }
    return this.opens[i];
  }

  // One line's colored pieces: the hovered name underlined, the marked one and the find hits tinted.
  lineSpans(i, t, from = 0, to = Infinity) {
    const lang = this.lang ??= languageFor(this.req.path) ?? (/\.(py|md|markdown)$/i.test(this.req.path) || this.req.path.split("/").pop().startsWith(".env") ? PY : null);
    const spans = this.spans[i] ??= !lang || this.lines[i].length > 1000 ? [{ text: this.lines[i] }] : editorHighlight(this.lines[i], lang, codePalette(t, lang), this.req.path, this.openAt(i, lang));
    const ms = this.fmap?.get(i) ?? [], cuts = [this.hover, this.mark].filter(w => w?.line === i).concat(ms);
    const inside = (w, a, b) => w?.line === i && a >= w.start && b <= w.end;
    const out = [];
    let pos = 0;
    for (const s of spans) {
      const end = pos + s.text.length;
      // Split the piece at every word edge inside it.
      const lo = Math.max(pos, from), hi = Math.min(end, to);
      if (lo >= hi) { pos = end; continue; }
      const edges = [lo, ...cuts.flatMap(w => [w.start, w.end]).filter(e => e > lo && e < hi).sort((a, b) => a - b), hi];
      for (let k = 0; k + 1 < edges.length; k++) {
        const a = edges[k], b = edges[k + 1], hov = inside(this.hover, a, b);
        out.push(div().flex_none().text_color(hov ? t.accent : s.color ?? t.foreground)
          .when(hov, el => el.underline()).when(inside(this.mark, a, b), el => el.bg(t.accent + "44").rounded(2))
          // The current hit: solid yellow with the background colour as text (syntax colours, often yellow strings, vanish on it).
          .when(Boolean(ms.length) && ms.some(m => a >= m.start && b <= m.end), el => ms.find(m => a >= m.start && b <= m.end).k === this.find.cur
            ? el.bg(t.ansi3).text_color(t.background).rounded(2) : el.bg(t.ansi3 + "55").rounded(2))
          .child(s.text.slice(a - pos, b - pos))
          // Bold: drawn twice, 0.6 px apart. A code font may have no bold face (Monaco), and its columns stay in place.
          .when(Boolean(s.bold), el => el.relative().child(div().absolute().top(0).left(0.6).child(s.text.slice(a - pos, b - pos)))));
      }
      pos = end;
    }
    return out;
  }

  // The selection on the screen row of line i's characters [from, to), as a box behind the text (`end`: the line's last
  // row, so a selection running past it shades the newline too). A box, not a cut into pieces: cutting the text there
  // shifts it a little, and it jumped as the selection moved (as in wb-diff).
  selectionBox(sel, i, from, to, end, t) {
    if (!sel || i < sel.s.line || i > sel.e.line) return null;
    const a = Math.max(from, i === sel.s.line ? sel.s.col : 0);
    const b = i === sel.e.line ? Math.min(sel.e.col, to) : end ? to + 0.5 : to;
    return b > a ? div().absolute().top(0).h(ROW).left((a - from) * CHAR_W - this.scrollX).w((b - a) * CHAR_W).bg(t.selection) : null;
  }

  // Faint vertical lines at every 2nd column inside a line's indent (from column 0), as the editor draws them.
  guides(i, t) {
    const l = this.lines[i], ind = l.length - l.trimStart().length, out = [];
    for (let k = 0; k * 2 < ind && k < 40; k++) out.push(div().absolute().left(k * 2 * CHAR_W - 2.5).top(0).w(1).h(ROW).bg(t.border));
    return out;
  }
  // The view's scrollbars (./scrollbar.js, copy of lib/scrollbar.js), shown while the pointer is over the view or a
  // thumb is dragged (this.bar): vertical at the right, horizontal at the bottom while some line is wider than the view.
  scrollbars(el, t, total, H) {
    if (!this.overView && !this.bar) return el;
    const z = settings().zoom || 1, start = (drag, cx) => { this.bar = drag; this.setScroll(drag, drag.offset, cx); cx.notify(); };
    const v = scrollbar({ id: "files-vbar", axis: "y", t, track: H, view: H, total, offset: this.scrollY, z, start });
    const visible = this.viewW - this.gutter, wide = this.longest * CHAR_W + this.gutter + 40 - this.viewW;
    const h = this.wrap ? null : scrollbar({ id: "files-hbar", axis: "x", t, track: visible - 12, view: visible, total: visible + Math.max(0, wide), offset: this.scrollX, z, start });
    return el.when(Boolean(v), e => e.child(v.absolute().right(0).top(0))).when(Boolean(h), e => e.child(h.absolute().left(this.gutter).bottom(0)));
  }
  setScroll(drag, to, cx) {
    if (to === (drag.axis === "y" ? this.scrollY : this.scrollX)) return;
    if (drag.axis === "y") this.scrollY = to; else this.scrollX = to;
    cx.notify();
  }

  // The view keeps the line at its top.
  setWrap(on) {
    const view = !this.code && this.lines && this.gutter ? this.layout() : null;
    const top = view?.n ? view.at(Math.min(view.n - 1, Math.floor(this.scrollY / ROW))).line : null;
    this.wrap = on;
    this.code?.set_soft_wrap(on);
    if (top !== null) { this.scrollX = 0; this.scrollY = this.layout().row(top, 0) * ROW; }
  }

  toggleWrap(cx) {
    this.setWrap(!this.wrap);
    if (this.wrapOption === undefined) try { localStorage.setItem("files-copy.wrap", this.wrap ? "1" : "0"); } catch {}
    cx.notify();
  }

  codeView(t) {
    const n = this.lines.length, H = this.viewH;
    this.gutter = Math.max(2, String(n).length) * CHAR_W + 33.5;
    this.longest ??= this.lines.reduce((m, l) => Math.max(m, l.length), 0);
    const view = this.layout(), total = (view.n + 2) * ROW;
    if (this.wrap) this.scrollX = 0;
    if (Number.isInteger(this.centre) && this.sized) { // the found line in the middle of the view
      const v = view.row(this.centre, this.caret.line === this.centre ? this.caret.col : 0);
      this.scrollY = Math.max(0, Math.min(total - H, v * ROW - (H - ROW) / 2)); this.centre = null;
    }
    // A narrower or wider wrap has fewer or more rows; not before the real size is known (a restored place would be lost).
    if (this.sized) this.scrollY = Math.max(0, Math.min(this.scrollY, Math.max(0, total - H)));
    const first = Math.floor(this.scrollY / ROW), last = Math.min(view.n, first + Math.ceil(H / ROW) + 1);
    const rows = [], sel = this.selection();
    for (let v = first; v < last; v++) {
      const { line: i, from, to, last: end } = view.at(v), box = this.selectionBox(sel, i, from, to, end, t);
      rows.push(h_flex().h(ROW).flex_none().items_center().whitespace_nowrap()
        .when(this.mark?.line === i, el => el.bg(t.hover))
        .child(div().w(this.gutter - 25.6).mr(25.6).flex_none().text_right().text_size(FONT).text_color(this.fmap?.has(i) ? t.ansi3 : this.caret.line === i ? t.foreground : mixHex(t.foreground, t.background, 0.6)).when(Boolean(this.fmap?.has(i)), e => e.font_semibold()).child(from ? "" : String(i + 1)))
        .child(h_flex().flex_1().min_w(0).h(ROW).relative().overflow_hidden().items_center()
          .when(Boolean(box), el => el.child(box))
          .child(h_flex().relative().left(-this.scrollX).children([...(from ? [] : this.guides(i, t)), ...this.lineSpans(i, t, from, end ? Infinity : to)]))));
    }
    const caretRow = view.row(this.caret.line, this.caret.col);
    const z = () => settings().zoom || 1, caretX = this.gutter + (this.caret.col - view.at(caretRow).from) * CHAR_W - this.scrollX;
    return div().id("files-py").flex_1().min_h(0).relative().overflow_hidden().track_focus(this.handle)
      .font_family(settings().font_family ?? "JetBrains Mono").text_size(FONT)
      .when(Boolean(this.hover), el => el.cursor_pointer()).when(!this.hover, el => el.cursor_text())
      .on_size_change((s, cx) => { const h = s.height / z(), w = s.width / z(); if (h !== this.viewH || w !== this.viewW || !this.sized) { this.viewH = h; this.viewW = w; this.sized = true; cx.notify(); } })
      .on_mouse_move((e, cx) => {
        this.mouse = { x: e.local_position.x / z(), y: e.local_position.y / z() };
        if (this.bar) return; // a scrollbar drag: follow() below moves the view
        if (this.dragging) { const p = this.posAt(); if (p.line !== this.caret.line || p.col !== this.caret.col) { this.caret = p; cx.notify(); } }
        this.track(e.modifiers.platform, cx);
      })
      .on_modifiers_changed((e, cx) => this.track(e.modifiers.platform, cx))
      .on_hover((hovered, cx) => {
        if (hovered !== Boolean(this.overView)) { this.overView = hovered; cx.notify(); } // the scrollbars show while it is over the view
        if (!hovered) { this.mouse = null; this.dragging = false; this.track(false, cx); }
      })
      .on_mouse_down("left", (e, cx) => this.press(e, cx))
      .on_mouse_up("left", () => { this.dragging = false; })
      .map(el => follow(el, this.bar, z(), (to, cx) => this.setScroll(this.bar, to, cx), cx => { this.bar = null; cx.notify(); }))
      .on_scroll_wheel((e, cx) => { this.scroll(-e.delta.y / z(), -e.delta.x / z(), cx); cx.stop_propagation(); })
      .on_key_down((e, cx) => this.key(e, cx))
      .child(v_flex().absolute().left(0).right(0).top(first * ROW - this.scrollY).children(rows))
      .when(caretX >= this.gutter, el => el.child(div().absolute().left(caretX).top(caretRow * ROW - this.scrollY + 1.5).w(1.5).h(ROW - 3).bg(t.foreground)))
      .map(el => this.scrollbars(el, t, total, H));
  }

  // ---- tab: images ----

  // Rendered Markdown: pictures and links relative to the open file (remote: web pictures only).
  makeMarkdown() {
    return new Markdown({
      mod: "files-copy", scroll: this.mdScroll,
      loaded: (cx) => this.settle(cx),
      source: (src) => {
        if (/^https?:\/\//i.test(src)) return src;
        if (/^[a-z][a-z0-9+.-]*:/i.test(src) || this.req.on) return null;
        let p = src.split(/[?#]/)[0];
        try { p = decodeURIComponent(p); } catch {}
        return p.startsWith("/") ? p : `${this.full(this.req.path).replace(/\/[^/]*$/, "")}/${p}`;
      },
      // A linked file opens in this tab (⌘[ goes back), scrolled to its #anchor once shown (mdPane).
      relative: (path, anchor, cx) => {
        const parts = [], root = this.req.root;
        for (const p of (path.startsWith("/") ? `${root}${path}` : this.full(this.req.path).replace(/[^/]*$/, "") + path).split("/")) {
          if (p === "..") parts.pop(); else if (p && p !== ".") parts.push(p);
        }
        const full = `/${parts.join("/")}`;
        this.remember();
        this.jump(full.startsWith(`${root}/`) ? full.slice(root.length + 1) : full, cx, null, anchor);
      },
      refused: (url, cx) => { this.status = `Link not opened: ${url}`; cx.notify(); },
    });
  }
  // Fetches what the shown file draws as pictures. Called when its text arrives or changes, never from render().
  loadPictures(cx) {
    const path = this.req.path;
    if (this.raster || /\.svg$/i.test(path)) { if (!this.req.on) this.md.load([this.full(path)], cx); }
    else if (/\.(md|markdown)$/i.test(path)) { const text = this.code ? this.code.value() : this.text; if (text !== null) this.md.prefetch([text], cx); }
  }
  // The pictures are in: lift the cover once the text has settled.
  settle(cx) {
    const req = this.req;
    if (this.hold && this.text !== null) cx.timer.after(150, acx => { if (this.req === req && !this.md.imgBusy) this.uncover(acx); });
  }
  // Shows the rendered view and scrolls to the #anchor a link asked for.
  uncover(cx) {
    if (!this.hold) return;
    this.hold = false; cx.notify();
    const anchor = this.mdGoto, req = this.req;
    this.mdGoto = null;
    if (anchor) cx.timer.after(50, acx => { if (this.req === req) this.md.scrollToAnchor(anchor, acx); });
  }
  mdBlocksOf(text) { return this.md.blocks(this.req.path, text); }
  mdView(text, t, cx) {
    const marks = Boolean(this.find.q) && this.find.mode === "md", cur = this.find.list[this.find.cur]?.block;
    const els = this.md.view(this.req.path, text, t, cx, marks ? cur : undefined);
    // The block holding the current hit is shaded, blocks holding others get a thin accent edge (TextView can't mark words).
    return !marks ? els : els.map((el, i) => div().pl(10).border_l(2).border_color(i === cur ? t.accent : this.mdHits.has(i) ? t.accent + "55" : t.background)
      .when(i === cur, e => e.bg(t.accent + "18")).child(el));
  }
  // The rendered view with a cover over it until it is complete: the first frame lays everything out under the
  // cover, so the text and pictures are already in place when it lifts (one redraw, not one per picture).
  mdPane(t, cx) {
    const blocks = this.mdView(this.code ? this.code.value() : this.text, t, cx);
    const hold = this.hold;
    return v_flex().id("files-md-pane").flex_1().min_w(0).min_h(0).relative().track_focus(this.handle).on_key_down((e, cx) => this.offerKey(e, cx))
      .child(div().id("files-md").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.mdScroll).px(24).py(16).text_size(this.md.size).children(blocks))
      .when(hold, el => el.child(div().absolute().inset_0().flex().items_center().justify_center().bg(t.background).text_color(t.dim).child("Loading…")));
  }
  // A picture file, scaled down to the view's width (the view scrolls when it's taller).
  imageView(t, cx) {
    const file = this.fileError ? false : this.md.want(this.full(this.req.path));
    return div().id("files-img").track_focus(this.handle).on_key_down((e, cx) => this.offerKey(e, cx)).flex_1().min_h(0).overflow_y_scrollbar().p(16)
      .child(file ? image(file).max_w_full() : div().text_color(t.dim).child(this.fileError || (file === null ? "Loading image…" : "Cannot show this image")));
  }

  // ---- tab: editing helpers ----

  // Reads the file again every few seconds: untouched in the tab, it reloads; with unsaved edits it only says so.
  // ponytail: a read per 3 s of the one open local file (≤ 400,000 chars) while its tab is on screen.
  checkDisk(cx) {
    this.retitle(this.tabChanges(), cx);
    const req = this.req;
    if (!req || req.on || this.raster || this.saving || this.checking || this.text === null || this.fileError || window()?.visible === false || !this.shownTab()) return;
    this.checking = true;
    cx.spawn(async cx => {
      try {
        let t = await readTextFile(this.full(req.path), { on: req.on });
        if (this.req !== req || t === null || this.saving || t.includes("\0")) return;
        if (t.length > 400000) t = t.slice(0, 400000) + "\n… (file truncated)";
        if (t === this.text) return;
        if (!this.dirty) this.open(req, cx, { top: this.scrollY, mark: this.mark });
        else if (this.diskChanged !== t) { this.diskChanged = t; this.status = "The file changed on disk · Revert loads that version"; cx.notify(); }
      } catch {}
      finally { this.checking = false; }
    });
  }

  // A renamed file renames its tab (not a tab it shares with terminals).
  retitle(renamed, cx) {
    if (!renamed) return;
    cx.timer.after(0, () => { const me = this.myPane(); if (me && !me.split) run("tab.rename", { id: me.tab, name: this.req.path.split("/").pop() }); });
  }

  // Revert: asks twice (the second click within 3 s), then loads the file from disk and drops the edits.
  revert(cx) {
    if (!this.confirmRevert) {
      this.confirmRevert = true; cx.notify();
      const req = this.req;
      cx.timer.after(3000, acx => { if (this.req === req && this.confirmRevert) { this.confirmRevert = false; acx.notify(); } });
      return;
    }
    this.confirmRevert = false; this.dirty = false; this.autoGen++;
    this.open(this.req, cx);
  }

  // Go to line (⌘L or Ctrl+G): the line in the middle of the view, the caret at its start.
  openGoto(cx) { if (!(this.code || this.lines) || this.preview) return; this.gotoOpen = true; this.gotoInput.focus(); cx.notify(); }
  goLine(cx) {
    const text = this.code ? this.code.value() : this.text ?? "", all = text.split("\n");
    const n = Math.max(1, Math.min(all.length, parseInt(this.gotoInput.value(), 10) || 1)) - 1;
    if (this.code) { let at = 0; for (let i = 0; i < n; i++) at += all[i].length + 1; this.code.set_selected_range({ start: at, end: at }); this.code.focus(); }
    else if (this.lines) { this.centre = n; this.caret = this.anchor = { line: n, col: 0 }; this.handle.focus(); }
    this.gotoOpen = false; cx.notify();
  }
  gotoRow(t) {
    return h_flex().h(34).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().id("files-goto").h(24).w(160).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_key_down((e, cx) => { if (e.keystroke === "escape") { this.gotoOpen = false; (this.code ?? this.lines) && (this.code ? this.code.focus() : this.handle.focus()); cx.notify(); cx.stop_propagation(); } })
        .child(Input.new(this.gotoInput).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .child(div().text_size(11).text_color(t.dim).child("Enter: go to line"));
  }

  // F12 in the editor on a Python name: its definition (jedi reads the saved file: auto-save keeps it current).
  editorDefinition(cx) {
    const text = this.code.value(), at = this.code.selected_range().start, before = text.slice(0, at).split("\n");
    const line = before.length - 1, lineText = text.split("\n")[line] ?? "", w = wordAt(lineText, before[line].length);
    if (w.start === w.end || /^\d/.test(lineText.slice(w.start, w.end))) { this.status = "No name under the caret"; cx.notify(); return; }
    this.definition({ line, ...w }, cx);
  }

  // ---- tab: find ----

  // Which view a search runs over: the mod's line view, the editor, or the rendered Markdown (null: nothing to search).
  findMode() {
    if (this.raster) return null;
    if (this.preview) return /\.svg$/i.test(this.req.path) || !(this.code || this.lines) ? null : "md";
    return this.code ? "editor" : this.lines ? "lines" : null;
  }
  openFind(cx) {
    if (!this.findMode()) return;
    // A selection (one line) becomes the query; the field shows it.
    const sel = this.code ? this.code.value().slice(this.code.selected_range().start, this.code.selected_range().end) : this.selectedText();
    if (sel && !sel.includes("\n") && sel.length < 200 && sel !== this.find.q) { this.findInput.set_value(sel); this.find.q = sel; this.find.cur = 0; }
    this.find.open = true; this.findInput.focus(); this.runFind(cx, Boolean(this.find.q));
  }
  // Esc or ×: the row hides (its hits go, the query stays for next time) and the keyboard goes back to the view.
  closeFind(cx) {
    this.find.open = false; this.replaceOpen = false; this.find.cur = 0; this.runFind(cx, false);
    if (this.lines && !this.preview) this.handle.focus(); else if (this.code) this.code.focus();
  }
  // Recomputes the hits for the shown view (not from render); jump moves the view to the current one.
  runFind(cx, jump) {
    const f = this.find, mode = this.findMode(), re = findRegex(f.q, f), q = re;
    f.bad = Boolean(f.q) && !re;
    f.mode = mode; f.list = []; f.capped = false; this.fmap = null; this.mdHits = new Set();
    if (f.open && q && mode) {
      let raw = [];
      if (mode === "editor") {
        const text = this.code.value(), starts = [0];
        for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
        f.nLines = starts.length;
        raw = findAll(text, q).map(([s, e]) => { // its line, for the ruler (binary search over line starts)
          let lo = 0, hi = starts.length - 1;
          while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= s) lo = mid; else hi = mid - 1; }
          return { s, e, line: lo };
        });
      }
      else if (mode === "lines") this.lines.forEach((l, line) => { if (raw.length <= FIND_CAP) for (const [start, end] of findAll(l, q)) raw.push({ line, start, end }); });
      else this.mdBlocksOf(this.code ? this.code.value() : this.text).forEach((b, block) => { if (raw.length <= FIND_CAP) for (const [start] of findAll(mdVisible(b.md ?? ""), q)) raw.push({ block, start }); });
      f.capped = raw.length > FIND_CAP; f.list = raw.slice(0, FIND_CAP);
      if (mode === "lines") { this.fmap = new Map(); f.list.forEach((m, k) => { m.k = k; if (!this.fmap.has(m.line)) this.fmap.set(m.line, []); this.fmap.get(m.line).push(m); }); }
      if (mode === "md") this.mdHits = new Set(f.list.map(m => m.block));
      f.cur = Math.min(f.cur, Math.max(0, f.list.length - 1));
    }
    if (jump) this.goFind(cx); else cx.notify();
  }
  stepFind(dir, cx) {
    const f = this.find, n = f.list.length;
    if (!n) return;
    f.cur = (f.cur + dir + n) % n; this.goFind(cx);
  }
  goFind(cx) {
    const f = this.find, m = f.list[f.cur];
    if (m) {
      if (f.mode === "lines") { this.centre = m.line; this.caret = this.anchor = { line: m.line, col: m.start }; }
      else if (f.mode === "editor") this.code.set_selected_range({ start: m.s, end: m.e });
      else if (f.mode === "md") this.mdScroll.scroll_to_item(m.block);
    }
    cx.notify();
  }
  // Replace (editor mode, editable file): the current hit, or every hit (case-insensitive, one edit through set_value).
  replaceOne(cx) {
    const f = this.find, m = f.list[f.cur];
    if (!m || f.mode !== "editor" || !this.editable) return;
    const rv = this.replaceInput.value();
    const re = findRegex(f.q, f);
    if (!re) return;
    // A regular expression may use $1, $& in the replacement: worked out on the hit's own text.
    const one = f.regex ? this.code.value().slice(m.s, m.e).replace(new RegExp(re.source, re.flags.replace("g", "")), rv) : rv;
    this.code.set_selected_range({ start: m.s, end: m.e });
    this.code.replace(one);
    // A replacement that holds the query again would be found again: step past it.
    if (findRegex(f.q, f)?.test(rv)) f.cur++;
    this.runFind(cx, true);
  }
  replaceAll(cx) {
    const f = this.find;
    if (!f.q || !f.list.length || f.mode !== "editor" || !this.editable) return;
    const rv = this.replaceInput.value(), text = this.code.value();
    const re = findRegex(f.q, f);
    if (!re) return;
    this.code.set_value(text.replace(re, f.regex ? rv : () => rv));
    f.cur = 0; this.runFind(cx, false);
  }
  // The hits as ticks down a strip beside the editor (which has no way to mark text): position = line / lines,
  // the current hit stronger; a click goes to the nearest hit. Ticks share a pixel row, so at most `height` are drawn.
  ruler(t) {
    const f = this.find, H = this.rulerH, n = Math.max(1, f.nLines || 1), z = settings().zoom || 1, ticks = new Map();
    f.list.forEach((m, k) => { const y = Math.round((m.line + 0.5) / n * H); ticks.set(y, ticks.get(y) || k === f.cur); });
    return div().id("files-ruler").w(14).h_full().flex_none().relative().bg(t.background).border_l(1).border_color(t.border).cursor_pointer()
      .on_size_change((sz, cx) => { const h = sz.height / z; if (Math.abs(h - this.rulerH) > 1) { this.rulerH = h; cx.notify(); } })
      .on_mouse_down("left", (e, cx) => {
        if (!e.local_position) return;
        const line = e.local_position.y / z / H * n; let best = 0;
        f.list.forEach((m, k) => { if (Math.abs(m.line - line) < Math.abs(f.list[best].line - line)) best = k; });
        f.cur = best; this.goFind(cx);
      })
      .children([...ticks].map(([y, cur]) => div().absolute().left(2).right(2).top(y - (cur ? 2 : 1)).h(cur ? 4 : 2).rounded(1).bg(cur ? t.accent : t.ansi3 + "bb")));
  }
  // The editor, with the strip of hits beside it while a search has hits.
  editorPane(t) {
    return h_flex().flex_1().min_w(0).min_h(0)
      // 8 px at the left, as the read-only view has: the editor puts its line numbers right at its edge.
      .child(div().flex_1().min_w(0).h_full().relative().child(Editor.new(this.code).absolute().top(0).bottom(0).right(0).left(8)))
      .when(this.find.mode === "editor" && this.find.list.length > 0, el => el.child(this.ruler(t)));
  }
  findBar(t) {
    const f = this.find, n = f.list.length;
    const btn = (id, label, tip, act) => div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click((_e, cx) => act(cx)).child(label);
    // Search options (remembered): one joined, bordered group; each cell toggles a flag (active tinted) and searches again.
    const opt = (id, label, tip, flag, first) => div().id(id).w(26).h(20).flex().items_center().justify_center().text_size(11).tooltip(tip)
      .when(!first, e => e.border_l(1).border_color(t.border))
      .text_color(f[flag] ? t.foreground : t.dim).when(Boolean(f[flag]), e => e.bg(t.selected)).when(!f[flag], e => e.cursor_pointer().hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { f[flag] = !f[flag]; try { localStorage.setItem("files-copy.find", JSON.stringify({ case: f.case, word: f.word, regex: f.regex })); } catch {} f.cur = 0; this.runFind(cx, true); }).child(label);
    const options = h_flex().flex_none().rounded(6).border_1().border_color(t.border).overflow_hidden()
      .child(opt("files-find-case", "Aa", "Match case", "case", true)).child(opt("files-find-word", "W", "Whole word", "word")).child(opt("files-find-re", ".*", "Regular expression", "regex"));
    return h_flex().h(34).flex_none().px(14).gap(6).items_center().border_b(1).border_color(t.border)
      .child(div().id("files-find").h(24).flex_1().min_w(80).max_w(360).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_key_down((e, cx) => { if (e.keystroke === "escape") { this.closeFind(cx); cx.stop_propagation(); } })
        .child(Input.new(this.findInput).flex_1().h_full().text_size(12).text_color(t.foreground))
        // Closes the find row: inside the field (as the panel's filter clear), so it isn't read as a second tab close.
        .child(div().id("files-find-close").size(18).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
          .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Close find (Esc)")
          .on_click((_e, cx) => this.closeFind(cx)).child(svg("mods/files-copy/close.svg").size(10))))
      .child(options)
      .child(div().flex_none().text_size(11).text_color(f.bad ? t.ansi1 : t.dim).child(f.bad ? "Invalid regex" : f.q ? (n ? `${f.cur + 1}/${n}${f.capped ? "+" : ""}` : "No results") : ""))
      .child(btn("files-find-prev", "↑", "Previous (⇧Enter)", cx => this.stepFind(-1, cx)))
      .child(btn("files-find-next", "↓", "Next (Enter)", cx => this.stepFind(1, cx)))
      .when(f.mode === "editor" && this.editable, el => el.child(btn("files-replace-toggle", "⇄", "Replace (shows the replace row)", cx => { this.replaceOpen = !this.replaceOpen; cx.notify(); })
        .when(this.replaceOpen, e => e.bg(t.selected).text_color(t.foreground))));
  }
  // The tab on screen if it is a file tab of this mod (else null), asked at the moment of use.
  shownTab() {
    const tab = spaces().find(s => s.active)?.tabs.find(t => t.active);
    return tab && panes().some(p => p.mod === "files-copy" && p.tab === tab.id) ? tab.id : null;
  }

  // This viewer's pane (one per space, reused by the panel): { pane, tab, split } where split = beside other panes.
  myPane() {
    const space = spaces().find(s => s.id === this.space) ?? spaces().find(s => s.active);
    const ids = new Set((space?.tabs ?? []).map(t => t.id));
    const me = panes().find(p => p.mod === "files-copy" && ids.has(p.tab));
    return me ? { pane: me.pane, tab: me.tab, split: panes().some(p => p.tab === me.tab && p.pane !== me.pane), space } : null;
  }

  // Tab ⇄ pane: saves first, opens the same file the other way, closes this one.
  move(cx) {
    const me = this.myPane();
    if (!me) return;
    this.save(cx, (ok, acx) => {
      if (!ok) return;
      const req = { ...this.req, ts: Date.now() };
      if (me.split) {
        setShared(PLACE, "tab");
        run("tab.new", { name: req.path.split("/").pop(), mod: "files-copy", props: req, space: me.space?.id });
        run("pane.close", { pane: me.pane });
        return;
      }
      // Beside a terminal: of the tab the file was opened from, else of the space's first terminal tab.
      const others = (me.space?.tabs ?? []).map(t => t.id).filter(id => id !== me.tab);
      const order = [req.from, ...others].filter(id => id && others.includes(id));
      const target = order.map(id => panes().find(p => p.tab === id && p.terminal)).find(Boolean);
      if (!target) { this.status = "No terminal tab in this space to open beside"; acx.notify(); return; }
      setShared(PLACE, "pane");
      run("tab.select", { id: target.tab });
      run("pane.split", { pane: target.pane, direction: "right", mod: "files-copy", props: req });
      run("tab.close", { id: me.tab, confirmed: true });
    });
  }
  // The replace row under the header: shown by the ⇄ button, only while editing.
  replaceRow(t) {
    const n = this.find.list.length;
    const act = (id, label, tip, run) => div().id(id).flex_none().px(8).h(22).flex().items_center().rounded(5).border_1().border_color(t.border).text_size(11)
      .text_color(n ? t.foreground : t.border).when(n > 0, e => e.cursor_pointer().hover(s => s.bg(t.hover))).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { if (n) run(cx); }).child(label);
    return h_flex().h(34).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().id("files-replace").h(24).w(260).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_key_down((e, cx) => { if (e.keystroke === "escape") { this.replaceOpen = false; cx.notify(); cx.stop_propagation(); } })
        .child(Input.new(this.replaceInput).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .child(act("files-replace-one", "Replace", "Replace the current hit (Enter in the field)", cx => this.replaceOne(cx)))
      .child(act("files-replace-all", "All", "Replace every hit", cx => this.replaceAll(cx)));
  }

  // The mode group in the header (as the find options): the active mode is tinted, an unavailable one dimmed.
  modeGroup(t, path, isSvg) {
    const hasPreview = /\.(md|markdown|svg)$/i.test(path), editing = Boolean(this.code) && !this.preview;
    const cell = (id, icon, tip, on, enabled, act) => div().id(id).h(22).w(28).flex().items_center().justify_center().tooltip(tip)
      .when(id !== "files-mode-first", e => e.border_l(1).border_color(t.border))
      .text_color(on ? t.foreground : enabled ? t.muted : t.border).when(on, e => e.bg(t.selected))
      .when(!on && enabled, e => e.cursor_pointer().hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { if (enabled && !on) act(cx); }).child(svg(`mods/files-copy/${icon}.svg`).size(13));
    const rerun = (cx) => { if (this.find.open) this.runFind(cx, true); else cx.notify(); };
    const cells = [];
    if (hasPreview) cells.push(["files-mode-first", "eye", isSvg ? "Preview: the picture (as saved)" : "Preview: the rendered Markdown (read-only)", this.preview, true, cx => { this.preview = true; this.loadPictures(cx); rerun(cx); }]);
    cells.push([hasPreview ? "files-mode-view" : "files-mode-first", "file-text", "View: the read-only text (search hits are tinted here)", !this.preview && !this.code, Boolean(this.lines) || (Boolean(this.code) && !this.dirty),
      cx => { this.preview = false; if (this.code) this.showView(cx); else rerun(cx); }]);
    cells.push(["files-mode-edit", "square-pen", "Edit this file (⌘-click definitions are off while editing)", editing, this.editable,
      cx => this.startEdit(cx)]);
    return h_flex().flex_none().rounded(6).border_1().border_color(t.border).overflow_hidden().children(cells.map(c => cell(...c)));
  }

  renderTab(t, cx) {
    const path = this.req.path, py = path.endsWith(".py"), isSvg = /\.svg$/i.test(path);
    // Header buttons are icons (mods/files-copy/<icon>.svg) with a tooltip; on: toggled on (tinted), color: overrides the icon's.
    const button = (id, icon, tip, act, on = false, color = null) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .cursor_pointer().text_color(color ?? (on ? t.foreground : t.muted)).when(on, e => e.bg(t.selected)).hover(s => s.bg(t.hover).text_color(color ?? t.foreground))
      .tooltip(tip).on_click((_e, cx) => act(cx)).child(svg(`mods/files-copy/${icon}.svg`).size(14));
    const me = this.myPane();
    return v_flex().id("files-tab").key_context("FilesCopyTab").on_action("files-copy.find", (_e, cx) => this.openFind(cx))
      // The mouse's back / forward buttons, as ⌘[ / ⌘].
      .on_mouse_down("back", (_e, cx) => this.mouseBack(cx)).on_mouse_down("forward", (_e, cx) => this.goForward(cx)).size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.modifiers.platform && e.key.toLowerCase() === "s" && this.code) { this.save(cx); cx.stop_propagation(); }
        else if ((e.modifiers.platform || e.modifiers.control) && e.key.toLowerCase() === "f" && this.findMode()) { this.openFind(cx); cx.stop_propagation(); }
        // ⌘G / F3: next hit, with Shift previous. ⌘L or Ctrl+G: go to line. F12: definition of the name at the caret (Python, editor).
        else if (((e.modifiers.platform && e.key.toLowerCase() === "g") || e.key === "f3") && this.find.list.length) { this.stepFind(e.modifiers.shift ? -1 : 1, cx); cx.stop_propagation(); }
        else if (((e.modifiers.platform && e.key.toLowerCase() === "l") || (e.modifiers.control && e.key.toLowerCase() === "g")) && (this.code || this.lines)) { this.openGoto(cx); cx.stop_propagation(); }
        else if (e.key === "f12" && this.code && path.endsWith(".py")) { this.editorDefinition(cx); cx.stop_propagation(); }
      })
      .child(h_flex().h(36).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(this.back.length > 0 || this.fwd.length > 0, el => el
          .child(div().id("files-back").w(20).text_color(this.back.length ? t.muted : t.border).when(this.back.length > 0, e => e.cursor_pointer())
            .tooltip("Back (⌘[ or Ctrl+-)").on_click((_e, cx) => this.goBack(cx)).child("←"))
          .child(div().id("files-fwd").w(20).text_color(this.fwd.length ? t.muted : t.border).when(this.fwd.length > 0, e => e.cursor_pointer())
            .tooltip("Forward (⌘] or Ctrl+Shift+-)").on_click((_e, cx) => this.goForward(cx)).child("→")))
        // A click on the path copies the file's full path (green for 1.5 s).
        .child(h_flex().flex_1().min_w(0).child(div().id("files-copy-path").min_w(0).truncate().text_size(12).cursor_pointer()
          .text_color(this.copied ? t.ansi2 : t.dim).hover(s => s.text_color(this.copied ? t.ansi2 : t.foreground))
          .tooltip(this.copied ? "Copied" : "Click to copy the full path, right-click to open or copy")
          .on_mouse_down("right", e => copyMenu(this.req.root, path, this.req.on, e.position))
          .on_click((_e, cx) => {
            cx.write_to_clipboard(this.full(path)); this.copied = true; cx.notify();
            cx.timer.after(1500, acx => { this.copied = false; acx.notify(); });
          })
          .child(this.copied ? "Copied" : path + (this.dirty ? " ●" : ""))))
        .when(Boolean(this.findMode()), el => el.child(button("files-find-toggle", "search", "Find in file (⌘F)", cx => this.find.open ? this.closeFind(cx) : this.openFind(cx), this.find.open)))
        .when(this.dirty, el => el.child(button("files-revert", "undo", this.confirmRevert ? "Click again to discard the edits" : "Revert: drop the edits and load the file from disk (click twice)",
          cx => this.revert(cx), this.confirmRevert, this.confirmRevert ? t.ansi1 : null)))
        .when(Boolean(this.code) && this.editable && autoSaveOption() === undefined, el => el.child(button("files-auto", "clock", this.autosave ? "Auto-save on: saves 1.5 s after the last edit" : "Auto-save off (click to save 1.5 s after the last edit)",
          cx => { this.autosave = !this.autosave; try { localStorage.setItem("files-copy.autosave", this.autosave ? "1" : "0"); } catch {} if (this.autosave && this.dirty) this.save(cx); cx.notify(); }, this.autosave)))
        .when(Boolean(this.code || this.lines) && !this.preview && !this.raster, el => el.child(button("files-wrap", "wrap", this.wrap ? "Line wrap on (click to scroll long lines sideways)" : "Wrap long lines",
          cx => this.toggleWrap(cx), this.wrap)))
        .when(this.dirty, el => el.child(button("files-save", "save", this.saving ? "Saving…" : "Save (⌘S)", cx => this.save(cx), false, t.accent)))
        // One mode group for every file: View (the read-only text), Edit (the editor), and for Markdown and SVG also Preview
        // (rendered / the picture as saved; with unsaved edits as typed). View is off while edits are unsaved.
        .when(Boolean(this.code || this.lines) && !this.raster, el => el.child(this.modeGroup(t, path, isSvg)))
        .when(this.finding, el => el.child(div().id("files-finding").flex_none().text_color(t.accent).tooltip("Finding definition…")
          .child(svg("mods/files-copy/spinner.svg").size(12).spin(900))))
        // The ⌘-click hint shows only while ⌘ is held over a Python view.
        .when(!this.finding && py && !this.code && Boolean(this.cmd), el => el.child(div().flex_none().text_size(11).text_color(t.accent).child("⌘-click: definition")))
        .child(button("files-move", me?.split ? "expand" : "panel-right",
          me?.split ? "Open in its own tab" : "Open beside the terminal", cx => this.move(cx)))
        // Closes this tab or pane (unsaved edits ask first, see close()), always the last thing in the header.
        .child(div().id("files-close").size(26).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.dim)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Close")
          .on_click(() => { if (me?.split) run("pane.close", { pane: me.pane }); else { const tab = this.shownTab(); if (tab) run("tab.close", { id: tab, confirmed: true }); } }).child(svg("mods/files-copy/close.svg").size(12))))
      .when(Boolean(this.offer) && (this.preview || !this.code) && !this.fileError, el => el.child(this.offerRow(t)))
      .when(this.find.open && Boolean(this.findMode()), el => el.child(this.findBar(t)))
      .when(this.gotoOpen && !this.preview && Boolean(this.code || this.lines), el => el.child(this.gotoRow(t)))
      .when(this.replaceOpen && this.find.mode === "editor" && this.editable && !this.preview, el => el.child(this.replaceRow(t)))
      .child(this.raster || (isSvg && this.preview && (this.code || this.lines)) ? this.imageView(t, cx)
        : this.preview && (this.code || this.lines) ? this.mdPane(t, cx)
        // A fixed box (absolute, inset 0) instead of flex sizing: sized by flex the editor grew with its text,
        // so nothing overflowed and the wheel didn't scroll (as with the Changes list).
        : this.code ? this.editorPane(t)
        : this.lines ? this.codeView(t)
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…"))
      .when(Boolean(this.status), el => el.child(div().flex_none().px(14).py(6).border_t(1).border_color(t.border).text_size(11).text_color(t.dim).truncate().child(this.status)));
  }

  render(cx) {
    setFont();
    const t = theme();
    // Another theme: the cached coloured lines are redone in its colours. The open editor keeps its colours
    // until the file is opened again (its syntax is fixed when it is made).
    const themeKey = [t.foreground, t.dim, t.ansi1, t.ansi2, t.ansi3, t.ansi4, t.ansi5, t.ansi6, t.md_comment, t.md_keyword, t.md_string, t.md_constant, t.md_function, t.md_tag, t.md_variable].join();
    if (themeKey !== this.themeKey) { this.themeKey = themeKey; this.spans = []; }
    this.retitle(this.tabChanges(), cx); this.pickRequest(cx); this.pickNav(cx);
    const wrap = layoutOptions()?.wrap_lines;
    if (wrap !== this.wrapOption) { this.wrapOption = wrap; if (wrap !== undefined && wrap !== this.wrap) this.setWrap(wrap); }
    return this.renderTab(t, cx);
  }

  // Closing the tab with unsaved edits asks (main.js saveDialog: the "Save changes?" dialog).
  close() {
    this.tabChanges();
    if (!this.dirty || !this.code) return;
    openOverlay({ mod: "files-copy", kind: "dialog", width: 440, height: 150,
      props: { unsaved: { path: this.full(this.req.path), text: this.code.value(), expected: this.text } } });
  }
}
