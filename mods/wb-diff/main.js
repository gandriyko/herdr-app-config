// PhpStorm/Zed-style diff, opened as a tab in the main area when a changed file is clicked in the
// Changes panel. The panel sends { root, on, path, against, files, ... } through props (first open) and
// shared("wb.diff.request") (later clicks), so one diff tab serves the space. All listed files are shown
// one after another in one scroll (each under its own header); a click on another file of the same set
// only scrolls to it. Side-by-side or unified rows; hunk separators reveal more context lines.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, Popover, RadioGroup, Radio, Checkbox } from "gpui-base";
import { languageFor, nextOpen, editorHighlight, codePalette } from "./highlight.js";
import { FIND_CAP, findAll, findRegex } from "./find.js";
import { scrollbar, follow } from "./scrollbar.js";
import { firstRequest } from "./tab-request.js";
import { props, shared, setShared, spaces, panes, theme, settings, exec, readTextFile, run, notify, appHome, layoutOptions } from "herdr";

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false", "-c", "core.quotepath=false"];
// The code's text size is the terminal font size (settings().font_size, as Herdr's Changes uses); ROW is a code line's
// height (22 at 13 px), HEAD a file header's. render() refreshes them, so a settings change applies on the next frame.
const HEAD = 32;
// Each file is a card: PAD around the cards (PAD_TINY in a narrow split), CAP the card's rounded bottom edge.
const PAD = 12, PAD_TINY = 6, CAP = 8;
// Bold text is drawn twice, this many px apart: a code font may have no bold face (Monaco), and its columns stay in place.
const BOLD = 0.6;
// NUM_W is a line-number column's width: 4.5 characters, so four digits fit.
let FONT = 14, ROW = 24, CHAR_W = FONT * 0.6, NUM_W = 38;
const setFont = () => { FONT = settings().font_size ?? 14; ROW = Math.round(FONT * 22 / 13); CHAR_W = FONT * 0.6; NUM_W = Math.round(CHAR_W * 4.5); };
// Caps: lines per file, lines in all, files per view; STEP context lines per reveal click; SMALL: a hidden run this short is shown instead of a separator.
const MAX_LINES = 20000, MAX_TOTAL = 100000, MAX_FILES = 300, STEP = 20, SMALL = 5;

// The hunks of one file's unified diff (lines from its first @@ on). os/ns: first line of each side
// (a side with no lines sits after line o/n), oe/ne: one past its last.
function parseHunks(lines) {
  const hunks = [];
  let cur = null;
  for (const line of lines) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)/.exec(line);
    if (m) {
      const oc = m[2] === undefined ? 1 : +m[2], nc = m[4] === undefined ? 1 : +m[4];
      const os = oc ? +m[1] : +m[1] + 1, ns = nc ? +m[3] : +m[3] + 1;
      hunks.push((cur = { os, ns, oe: os + oc, ne: ns + nc, head: m[5].trim(), lines: [] }));
    } else if (cur && (line[0] === " " || line[0] === "-" || line[0] === "+")) cur.lines.push(line);
    // "\ No newline at end of file" and other noise is skipped
  }
  return hunks;
}

// `diff --git a/X b/X` → X (renames are off, so both halves match).
function headerPath(line) {
  const rest = line.slice(11), half = (rest.length - 1) / 2;
  if (!Number.isInteger(half)) return null;
  const a = rest.slice(0, half), b = rest.slice(half + 1);
  return a.startsWith("a/") && b === "b/" + a.slice(2) ? a.slice(2) : null;
}

// A multi-file `git diff` cut per file: path → its lines.
function splitFiles(out) {
  const map = new Map();
  let buf = null, path = null, inHunks = false;
  for (const line of out.split("\n")) {
    if (line.startsWith("diff --git ")) { buf = []; inHunks = false; path = headerPath(line); if (path !== null) map.set(path, buf); continue; }
    if (!buf) continue;
    if (line.startsWith("@@")) inHunks = true;
    // A path with spaces that splits ambiguously: take it from the ---/+++ lines.
    if (path === null && !inHunks && /^(\+\+\+ b\/|--- a\/)/.test(line)) { path = line.slice(6).replace(/^"|"$/g, ""); map.set(path, buf); }
    buf.push(line);
  }
  return map;
}

// The request's file list ([path, status, fresh, add, del] from changes-copy), or just its own file.
function fileList(req) {
  const own = { path: req.path, status: req.status ?? "M", fresh: Boolean(req.fresh) };
  if (req.commit || !Array.isArray(req.files) || !req.files.length) return [own];
  const list = req.files.slice(0, MAX_FILES).map((f) => (Array.isArray(f) ? { path: f[0], status: f[1] ?? "M", fresh: Boolean(f[2]), add: f[3], del: f[4] } : f));
  return list.some((f) => f.path === req.path) ? list : [own];
}

// The request's files asked again from git, for Refresh: files made or reverted since the panel sent the list.
// Same rule as changes-copy: tracked changes against `against` (or the status before the first commit), plus
// untracked files. Known files keep their order, new ones follow by path. Null for a commit (it doesn't change).
async function relist(req) {
  if (req.commit) return null;
  const git = (args) => exec("git", [...READ, ...args], { cwd: req.root, on: req.on, timeout: 60000 });
  const st = await git(["status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"]);
  if (st.code !== 0) throw new Error(st.stderr.trim() || "git status failed");
  let entries = st.stdout.split("\0").filter(Boolean);
  if (req.against) {
    const ns = await git(["diff", req.against, "--name-status", "-z", "--no-renames"]);
    if (ns.code !== 0) throw new Error(ns.stderr.trim() || "git diff failed");
    const parts = ns.stdout.split("\0"), tracked = [];
    for (let i = 0; i + 1 < parts.length; i += 2) tracked.push(`${parts[i][0] === "U" ? "UU" : parts[i][0] + " "} ${parts[i + 1]}`);
    entries = [...tracked, ...entries.filter((e) => e.startsWith("??"))];
  }
  const found = new Map();
  for (const e of entries) {
    const xy = e.slice(0, 2), path = e.slice(3), fresh = xy === "??";
    const s = xy.includes("U") || xy === "AA" || xy === "DD" ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
    found.set(path, { path, status: s, fresh });
  }
  const known = fileList(req).map((f) => f.path).filter((p) => found.has(p)), seen = new Set(known);
  const added = [...found.keys()].filter((p) => !seen.has(p)).sort();
  return [...known, ...added].slice(0, MAX_FILES).map((p) => found.get(p));
}

// Same set of files, same contents (by their line counts), same comparison: only scroll, don't reload.
const keyOf = (req, mode) => JSON.stringify([req.root, req.on, req.against, req.commit, mode, fileList(req).map((f) => [f.path, f.fresh, f.add, f.del])]);

// The changed parts of a removed line `a` and its added counterpart `b`, as [from, to) character ranges of
// each, by a token LCS. Null when the lines share too little (then the whole row is the change) or are long.
function wordDiff(a, b) {
  if (a === b || a.length > 500 || b.length > 500) return null;
  const tok = (s) => s.match(/\w+|\s+|[^\w\s]/g) ?? [];
  const x = tok(a), y = tok(b), n = x.length, m = y.length;
  if (!n || !m || n * m > 40000) return null;
  const L = new Uint16Array((n + 1) * (m + 1)), at = (i, j) => i * (m + 1) + j;
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[at(i, j)] = x[i] === y[j] ? L[at(i + 1, j + 1)] + 1 : Math.max(L[at(i + 1, j)], L[at(i, j + 1)]);
  const ra = [], rb = [];
  const add = (rs, from, to) => { const last = rs[rs.length - 1]; if (last && last[1] === from) last[1] = to; else rs.push([from, to]); };
  let i = 0, j = 0, pa = 0, pb = 0, same = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) { same += x[i].length; pa += x[i++].length; pb += y[j++].length; }
    else if (j < m && (i >= n || L[at(i, j + 1)] >= L[at(i + 1, j)])) { add(rb, pb, pb + y[j].length); pb += y[j++].length; }
    else { add(ra, pa, pa + x[i].length); pa += x[i++].length; }
  }
  // Mostly rewritten: marking words would just paint everything.
  if (same < 0.4 * Math.max(a.length, b.length)) return null;
  return [ra, rb];
}

// Highlighted spans cut at the range edges, the parts inside a range given background `bg`.
function markSpans(spans, ranges, bg) {
  if (!ranges?.length) return spans;
  const out = [];
  let pos = 0;
  for (const p of spans) {
    let s = p.text, at = pos;
    while (s.length) {
      const r = ranges.find((r) => r[1] > at);
      const inside = r && r[0] <= at, edge = !r ? Infinity : inside ? r[1] : r[0];
      const take = Math.min(s.length, edge - at);
      out.push(inside ? { ...p, text: s.slice(0, take), bg } : { ...p, text: s.slice(0, take) });
      s = s.slice(take); at += take;
    }
    pos += p.text.length;
  }
  return out;
}

const STATUS = { A: "ansi2", D: "ansi1", U: "ansi5", M: "ansi3" };

// Readable colors for code on any theme, from its background/foreground (WCAG contrast).
const rgb = (c) => {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/i.exec(c ?? "");
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((x) => x + x).join("") : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
};
const hex = (v) => "#" + v.map((x) => Math.round(x).toString(16).padStart(2, "0")).join("");
const lum = (v) => { const [r, g, b] = v.map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const mix = (a, b, w) => a.map((x, i) => x * w + b[i] * (1 - w)); // w of a, the rest b
// `c` moved toward `fg` just enough to reach `min` contrast on `bg`.
const lift = (c, fg, bg, min) => { for (let w = 0; w <= 1.0001; w += 0.05) { const v = mix(fg, c, w); if (contrast(v, bg) >= min) return v; } return fg; };
// The theme with code colors fixed up: dim (comments) ≥ 4.5:1, syntax ansi ≥ 4.5:1 (the normal or bright
// variant, whichever contrasts more), plus `lineNo` ≥ 3:1 for gutters and `hunkText` ≥ 4.5:1 on the separators' own background. `prev`: the last result, reused while the colors match.
// A theme may name its own diff colours (DIFF_KEYS, themes/github-*.json); they are taken as they are, not mixed or lifted.
const DIFF_KEYS = ["diff_add", "diff_del", "diff_add_word", "diff_del_word", "diff_add_num", "diff_del_num", "diff_hunk"];
const MD_KEYS = ["md_comment", "md_keyword", "md_string", "md_constant", "md_function", "md_tag", "md_variable", "md_tip", "md_caution", "md_warning"];
function palette(t, prev) {
  const key = [t.background, t.foreground, t.dim, t.chrome, t.accent, ...DIFF_KEYS.map((k) => t[k]), ...MD_KEYS.map((k) => t[k]), ...Array.from({ length: 15 }, (_, i) => t[`ansi${i}`])].join();
  if (prev?.key === key) return prev;
  const bg = rgb(t.background), fg = rgb(t.foreground);
  let p = t;
  if (bg && fg) {
    p = { ...t, dim: hex(lift(bg, fg, bg, 4.5)), lineNo: hex(lift(bg, fg, bg, 3)) };
    for (let i = 1; i <= 6; i++) {
      // The normal or bright variant, whichever stands out more on this background.
      const cs = [rgb(t[`ansi${i}`]), rgb(t[`ansi${i + 8}`])].filter(Boolean).sort((a, b) => contrast(b, bg) - contrast(a, bg));
      if (cs.length) p[`ansi${i}`] = hex(lift(cs[0], fg, bg, 4.5));
    }
    // Changed rows: a clear red/green wash; the changed words inside them: a stronger one. Light themes take less.
    const dark = lum(bg) < lum(fg);
    const del = rgb(p.ansi1), add = rgb(p.ansi2);
    const [row, word] = dark ? [0.34, 0.62] : [0.24, 0.46];
    Object.assign(p, { delBg: hex(mix(del, bg, row)), addBg: hex(mix(add, bg, row)), delWord: hex(mix(del, bg, word)), addWord: hex(mix(add, bg, word)) });
    // Separators: a light wash of the theme's accent, as GitHub's hunk headers.
    const tint = rgb(t.accent);
    if (tint) p.hunkBg = hex(mix(tint, bg, dark ? 0.2 : 0.14));
  } else p = { ...t, lineNo: t.dim, delBg: t.ansi1 + "30", addBg: t.ansi2 + "30", delWord: t.ansi1 + "70", addWord: t.ansi2 + "70" };
  // The theme's own diff colours: rows, changed words, the line numbers' strip, separators, and +/- counts and status letters.
  if (t.diff_add && t.diff_del) Object.assign(p, { addBg: t.diff_add, delBg: t.diff_del, addWord: t.diff_add_word ?? t.diff_add, delWord: t.diff_del_word ?? t.diff_del,
    addNum: t.diff_add_num, delNum: t.diff_del_num, hunkBg: t.diff_hunk ?? p.hunkBg, dim: t.dim, lineNo: t.dim,
    ansi1: t.md_caution ?? p.ansi1, ansi2: t.md_tip ?? p.ansi2, ansi3: t.md_warning ?? p.ansi3 });
  const hunk = rgb(p.hunkBg), dim = rgb(p.dim);
  if (fg && hunk && dim) p.hunkText = hex(lift(dim, fg, hunk, 4.5));
  // Behind the file cards: the side panels' colour, always opaque (it masks the code under the rounded corners).
  const chrome = rgb(t.chrome);
  p = { ...p, page: chrome ? hex(chrome) : t.background };
  p.syntax = {}; // codePalette() per language mode, filled by spans()
  return { key, p };
}

export default class DiffView extends View {

  // The tab on screen, if it is a diff tab (it holds a wb-diff pane); else null. Asked at the moment of use:
  // a tab id remembered at start is the wrong one when the tab was made while another was shown.
  shownTab() {
    const tab = spaces().find((s) => s.active)?.tabs.find((t) => t.active);
    return tab && panes().some((p) => p.mod === "wb-diff" && p.tab === tab.id) ? tab.id : null;
  }

  init(_props, cx) {
    // contract: wb.diff.request is written by changes-copy; optional, falls back to null (nothing shown) when missing
    const own = props()?.path ? firstRequest(props(), shared("wb.diff.request"), spaces()) : null;
    this.req = own ?? shared("wb.diff.request") ?? null;
    this.mode = "diff"; // "diff": hunks with context; "file": whole files, changes highlighted
    this.files = []; this.rows = []; this.heads = []; this.targets = []; this.scrollY = 0; this.viewH = 400;
    // Paths of files folded to their header (not remembered across tabs; pruned to the shown files on load).
    this.collapsed = new Set();
    // Remembered: hunks or whole files, wrap long lines (rows get as tall as they need, `cols` characters a line) and the layout.
    this.wrap = false; this.layout = "unified"; this.menu = false;
    try {
      // The layout option `wrap_lines` is where a tab starts, and the gear menu then changes this tab only.
      this.wrapOption = layoutOptions()?.wrap_lines;
      this.wrap = this.wrapOption ?? (localStorage.getItem("wb-diff.wrap") ?? localStorage.getItem("wrap")) === "1";
      if (localStorage.getItem("wb-diff.layout") === "split") this.layout = "split";
      if (localStorage.getItem("wb-diff.mode") === "file") this.mode = "file";
    } catch {}
    this.viewW = 1200; this.cols = 100; this.geoCache = null;
    this.leftW = 300; this.rightW = 300; this.uniW = 300; this.error = null; this.loading = false;
    this.gen = 0; this.loadedKey = null; this.loadingKey = null; this.target = null;
    // Mouse back / forward: the requests shown before. changes-copy.nav ({ space, dir, ts }) is the same from the
    // Changes panel (contract: written by changes-copy; optional).
    this.back = []; this.fwd = []; this.navApplied = shared("changes-copy.nav")?.ts ?? 0;
    // A tab opened with its own file must not be overwritten by an older request still sitting in shared state.
    this.applied = Math.max(this.req?.ts ?? 0, props()?.path ? shared("wb.diff.request")?.ts ?? 0 : 0); this.thumbDrag = null;
    this.sel = null; this.selecting = false;
    // Find row under the toolbar (hidden until ⌘F, Ctrl+F or the search button; Esc hides it): list = hits { i: row, side, a, b, k } in row order, cur = the current one, fmap = "row:side" → its hits.
    this.find = { open: false, q: "", list: [], cur: 0, capped: false, rows: null, case: false, word: false, regex: false, bad: false };
    try { Object.assign(this.find, JSON.parse(localStorage.getItem("wb-diff.find") ?? "{}")); } catch {} this.fmap = null;
    this.findInput = InputState.new({ placeholder: "Find in diff" });
    this.findInput.on("change", (_e, cx) => { this.find.q = this.findInput.value(); this.find.cur = 0; this.runFind(cx, true); });
    this.findInput.on("submit", (e, cx) => this.stepFind(e?.shift ? -1 : 1, cx));
    this.handle = cx.focus_handle();
    // Once its tab is really on screen it takes the keyboard (Alt+↑/↓ and Esc work without a click first).
    cx.timer.after(300, () => { if (this.shownTab()) this.handle.focus(); });
    // A copy starts the first time it shows, so the active space/tab now are its own.
    const sp = spaces().find((s) => s.active);
    this.space = own?.space ?? sp?.id ?? null;
    if (this.req) this.load(this.req, cx);
  }

  // A newer request (another file clicked in Changes): render() reruns when shared state changes, so no
  // poll. Same files as shown: just scroll there. Else the load runs from a timer callback, because a task
  // spawned with render's cx never runs.
  pickRequest(cx) {
    // contract: wb.diff.request is written by changes-copy; optional, ignored when missing
    const req = shared("wb.diff.request");
    // Requests are per space: another space's Changes panel doesn't swap this tab's file.
    if (!req || req.ts === this.applied || (req.space && req.space !== this.space)) return;
    this.applied = req.ts;
    if (this.req && this.req.path !== req.path) { this.back.push(this.here()); if (this.back.length > 20) this.back.shift(); this.fwd = []; }
    this.req = req;
    const key = keyOf(req, this.mode);
    if (key === this.loadingKey) { this.target = req.path; return; }
    if (key === this.loadedKey) { this.unfold(req.path); this.scrollToFile(req.path); return; }
    cx.timer.after(0, (acx) => this.load(req, acx));
  }

  here() { return { req: this.req, top: this.scrollY }; }

  pickNav(cx) {
    const nav = shared("changes-copy.nav");
    if (!nav || nav.ts <= this.navApplied || nav.space !== this.space) return;
    this.navApplied = nav.ts;
    cx.timer.after(0, (acx) => this.step(nav.dir, acx));
  }

  // dir -1: back, 1: forward. The same files as shown: the exact place; else they load again, at that file.
  step(dir, cx) {
    const [from, to] = dir < 0 ? [this.back, this.fwd] : [this.fwd, this.back];
    const prev = from.pop();
    // Back with nowhere left to return to closes the diff.
    if (!prev && dir < 0) return this.closeViewer();
    if (!prev || !this.req) return;
    to.push(this.here());
    this.req = prev.req;
    const key = keyOf(prev.req, this.mode);
    if (key === this.loadedKey && !this.loading) { this.unfold(prev.req.path); this.scrollY = prev.top; }
    else this.load(prev.req, cx);
    const tab = this.shownTab();
    if (tab) run("tab.rename", { id: tab, name: prev.req.title ?? prev.req.path.split("/").pop() });
    cx.notify();
  }

  // The space's only tab stays: closing it would close the space.
  closeViewer() {
    const space = spaces().find((s) => s.active), ids = new Set((space?.tabs ?? []).map((t) => t.id)), all = panes();
    const me = all.find((p) => p.mod === "wb-diff" && ids.has(p.tab));
    if (!me) return;
    if (all.some((p) => p.tab === me.tab && p.pane !== me.pane)) run("pane.close", { pane: me.pane });
    else if (space.tabs.length > 1) run("tab.close", { id: me.tab, confirmed: true });
  }

  // `fresh`: Refresh, which asks git for the file list again and keeps the folds and the scroll offset within `target`.
  load(req, cx, target = req.path, fresh = null) {
    const gen = ++this.gen, mode = this.mode;
    this.loading = true; this.error = null; this.loadingKey = keyOf(req, mode); this.target = target;
    cx.spawn(async (cx) => {
      try {
        const { root, on, against, commit } = req;
        let list = fileList(req);
        if (fresh) {
          const now = await relist(req);
          if (gen !== this.gen) return;
          if (now) {
            list = now;
            const path = now.some((f) => f.path === target) ? target : now[0]?.path ?? req.path;
            req = this.req = { ...req, path, status: now.find((f) => f.path === path)?.status ?? req.status, files: now.map((f) => [f.path, f.status, f.fresh ? 1 : 0]) };
            this.loadingKey = keyOf(req, mode); this.target = path;
          }
        }
        const tracked = list.filter((f) => !f.fresh || commit).map((f) => f.path);
        let byPath = new Map();
        if (tracked.length) {
          // Full-file mode: huge context so git emits whole files, aligned, with changes tinted.
          // `commit`: that commit's own change (from the Git panel), not the working tree's.
          const r = await exec("git", [...READ, "diff", ...(commit ? [`${commit}^!`] : against ? [against] : []), "--no-ext-diff", "--no-color", "--no-renames", ...(mode === "file" ? ["-U1000000"] : ["-U3", `--inter-hunk-context=${SMALL}`]), "--", ...tracked], { cwd: root, on, timeout: 60000 });
          if (r.code !== 0) throw new Error(r.stderr.trim() || "git diff failed");
          byPath = splitFiles(r.stdout);
        }
        const files = [];
        let total = 0;
        for (const f of list) {
          const file = { path: f.path, status: f.status, fresh: f.fresh && !commit, lang: languageFor(f.path), hunks: [], note: null, text: null, up: [], down: [], tail: false, plus: 0, minus: 0 };
          files.push(file);
          if (total >= MAX_TOTAL) { file.note = "Not shown: too many changed lines in this view"; continue; }
          let lines;
          if (file.fresh) {
            const text = await readTextFile(`${root}/${f.path}`, { on }).catch(() => null);
            if (text === null) { file.note = "Cannot read this file (binary, too large, or unreadable)"; continue; }
            const all = text.replace(/\n$/, "").split("\n").slice(0, MAX_LINES);
            lines = [`@@ -0,0 +1,${all.length} @@`, ...all.map((l) => "+" + l)];
          } else {
            const d = byPath.get(f.path);
            if (!d) { file.note = "No text changes"; continue; }
            const at = d.findIndex((l) => l.startsWith("@@"));
            if (at < 0) { file.note = "Binary file: no text diff"; continue; }
            lines = d.slice(at, at + MAX_LINES);
          }
          file.hunks = parseHunks(lines);
          total += lines.length;
          for (const h of file.hunks) for (const l of h.lines) { if (l[0] === "+") file.plus++; else if (l[0] === "-") file.minus++; }
          // Three trailing context lines in -U3: the file may go on below the last hunk (fewer: it ends there).
          const last = file.hunks[file.hunks.length - 1];
          if (mode === "diff" && !file.fresh && last) {
            let k = 0;
            for (let j = last.lines.length - 1; j >= 0 && last.lines[j][0] === " "; j--) k++;
            file.tail = k >= 3;
          }
        }
        // A few lines above the first change: git doesn't give them, so read those files (the first 50) to show them.
        if (mode === "diff") await Promise.all(files.filter((f) => f.hunks.length && f.hunks[0].ns > 1 && f.hunks[0].ns <= SMALL + 1).slice(0, 50)
          .map(async (f) => { f.text = await this.readNew(req, f.path); }));
        if (gen !== this.gen) return;
        this.files = files; this.loadedKey = this.loadingKey; this.loadingKey = null;
        // The file asked for is always shown open; folds of files no longer listed are dropped.
        this.collapsed = new Set(files.map((f) => f.path).filter((p) => (fresh || p !== this.target) && this.collapsed.has(p)));
        this.build();
        this.scrollToFile(this.target);
        if (fresh && this.target === target) this.scrollY += fresh.delta;
        this.loading = false;
      } catch (e) {
        if (gen !== this.gen) return;
        this.error = String(e); this.loading = false; this.loadingKey = null; this.files = []; this.build();
      }
      cx.notify();
    });
  }

  // Rows for all files in the current layout, with the revealed context. Rebuilt on load, reveal and layout
  // change only. Kinds: G page between cards (`cap`: with the bottom edge of the card above), F file header, N note, @ separator (hidden lines), " " context, x changed pair
  // (split), - / + (unified).
  build() {
    const rows = [], heads = [], targets = [], split = this.layout === "split";
    let lw = 20, rw = 20, uw = 20;
    const gap = (fi) => rows.push({ kind: "G", fi: Math.max(0, fi), cap: fi >= 0 && !this.collapsed.has(this.files[fi].path) });
    this.files.forEach((f, fi) => {
      // The space above the first card, else below the card before (it belongs to that file).
      gap(fi - 1);
      heads.push(rows.length);
      rows.push({ kind: "F", fi });
      if (this.collapsed.has(f.path)) return;
      if (f.note) { rows.push({ kind: "N", fi, text: f.note }); return; }
      const out = [];
      const ctx = (from, to, off) => { for (let k = from; k < to; k++) out.push({ t: " ", o: k + off, n: k, text: f.text?.[k - 1] ?? "" }); };
      let prevNe = 1, prevOff = 0;
      f.hunks.forEach((h, hi) => {
        // The unchanged gap before this hunk: lines shown below the previous one, a separator, lines above this one.
        const gap = Math.max(0, h.ns - prevNe);
        let down = hi ? Math.min(f.down[hi - 1] ?? 0, gap) : 0;
        const up = Math.min(f.up[hi] ?? 0, gap - down);
        if (f.text && gap - down - up <= SMALL) down = gap - up; // too few left to hide
        if (down) ctx(prevNe, prevNe + down, prevOff);
        if (gap - down - up > 0) out.push({ sep: true, hi, hidden: gap - down - up, head: h.head });
        if (up) ctx(h.ns - up, h.ns, h.os - h.ns);
        let o = h.os, n = h.ns;
        for (const l of h.lines) {
          const t = l[0];
          out.push({ t, o: t === "+" ? null : o, n: t === "-" ? null : n, text: l.slice(1) });
          if (t !== "+") o++;
          if (t !== "-") n++;
        }
        prevNe = h.ne; prevOff = h.oe - h.ne;
      });
      // Below the last hunk: known once the file's text is read, else offered when the file may go on.
      const last = f.hunks.length - 1;
      if (last >= 0 && f.text) {
        const gap = Math.max(0, f.text.length + 1 - prevNe);
        let down = Math.min(f.down[last] ?? 0, gap);
        if (gap - down <= SMALL) down = gap;
        if (down) ctx(prevNe, prevNe + down, prevOff);
        if (gap > down) out.push({ sep: true, hi: last + 1, hidden: gap - down });
      } else if (last >= 0 && f.tail) out.push({ sep: true, hi: last + 1, hidden: null });

      // The docstring open at each line's start, old and new side apart: after a separator from the whole new file
      // when it was read, else none. ponytail: a hunk that starts inside a docstring shows plain until the file is read.
      if (f.lang?.triple) {
        const opens = f.text ? [null] : null;
        if (opens) for (const l of f.text) opens.push(nextOpen(l, f.lang, opens[opens.length - 1]));
        let o = null, n = null, fresh = true;
        for (const e of out) {
          if (e.sep) { fresh = true; continue; }
          if (fresh) { o = n = opens?.[e.n - 1] ?? null; fresh = false; }
          e.openOld = o; e.open = e.t === "-" ? o : n;
          if (e.t !== "+") o = nextOpen(e.text, f.lang, o);
          if (e.t !== "-") n = nextOpen(e.text, f.lang, n);
        }
      }

      for (let i = 0; i < out.length;) {
        const e = out[i];
        if (e.sep) { rows.push({ kind: "@", fi, hi: e.hi, hidden: e.hidden, head: e.head ?? "" }); i++; continue; }
        if (e.t === " ") {
          uw = Math.max(uw, e.text.length); lw = Math.max(lw, e.text.length); rw = Math.max(rw, e.text.length);
          rows.push(split ? { kind: " ", fi, left: { num: e.o, text: e.text, open: e.openOld }, right: { num: e.n, text: e.text, open: e.open } } : { kind: " ", fi, o: e.o, n: e.n, text: e.text, open: e.open });
          i++; continue;
        }
        // A run of changes: one jump target. Split pairs removals with additions line by line, like PhpStorm.
        targets.push(rows.length);
        if (split) {
          const dels = [], adds = [];
          while (i < out.length && out[i].t === "-") { dels.push({ num: out[i].o, text: out[i].text, open: out[i].open }); lw = Math.max(lw, out[i].text.length); i++; }
          while (i < out.length && out[i].t === "+") { adds.push({ num: out[i].n, text: out[i].text, open: out[i].open }); rw = Math.max(rw, out[i].text.length); i++; }
          for (let k = 0; k < Math.max(dels.length, adds.length); k++) rows.push({ kind: "x", fi, left: dels[k] ?? null, right: adds[k] ?? null });
        } else {
          // The k-th removed line pairs with the k-th added one for word highlighting.
          const run = [];
          while (i < out.length && (out[i].t === "-" || out[i].t === "+")) { const c = out[i]; uw = Math.max(uw, c.text.length); run.push({ kind: c.t, fi, o: c.o, n: c.n, text: c.text, open: c.open }); i++; }
          const dels = run.filter((r) => r.kind === "-"), adds = run.filter((r) => r.kind === "+");
          for (let k = 0; k < Math.min(dels.length, adds.length); k++) { dels[k].pair = adds[k]; adds[k].pair = dels[k]; }
          rows.push(...run);
        }
      }
    });
    if (this.files.length) gap(this.files.length - 1);
    this.rows = rows; this.heads = heads; this.targets = targets; this.geoCache = null;
    this.leftW = Math.min(2400, lw * CHAR_W + NUM_W + 30); this.rightW = Math.min(2400, rw * CHAR_W + NUM_W + 30);
    this.uniW = Math.min(2400, uw * CHAR_W + 2 * NUM_W + 50);
  }

  scrollToFile(path) {
    const fi = this.files.findIndex((f) => f.path === path);
    if (fi >= 0) this.scrollY = this.headTop(fi);
  }

  // Open a folded file (a click on it in the Changes panel must show its rows).
  unfold(path) { if (this.collapsed.delete(path)) this.build(); }

  // Fold or open one file from its header. A pinned header (scrolled past) moves the view back to the file's top.
  toggleFile(fi, cx) {
    const p = this.files[fi]?.path;
    if (p === undefined) return;
    if (!this.collapsed.delete(p)) this.collapsed.add(p);
    this.build();
    this.scrollY = Math.min(this.scrollY, this.headTop(fi));
    cx.notify();
  }

  // The lines of a file's new side (working tree, or the commit's version); null when it can't be read.
  async readNew(req, path) {
    let text = null;
    if (req.commit) {
      const r = await exec("git", [...READ, "show", `${req.commit}:${path}`], { cwd: req.root, on: req.on, timeout: 30000 }).catch(() => null);
      if (r?.code === 0) text = r.stdout;
    } else text = await readTextFile(`${req.root}/${path}`, { on: req.on }).catch(() => null);
    return text === null ? null : text.replace(/\n$/, "").split("\n");
  }

  // Reveal hidden lines at separator `hi` of file `fi`: "down" below the previous hunk, "up" above the next,
  // "all" the whole gap. Reads the file's text once (the new side: working tree, or the commit's version).
  reveal(fi, hi, dir, hidden, cx) {
    const f = this.files[fi], req = this.req;
    if (!f || !req) return;
    const apply = () => {
      const n = dir === "all" ? hidden ?? 1e9 : STEP;
      if (dir === "up" || (dir === "all" && hi < f.hunks.length)) f.up[hi] = (f.up[hi] ?? 0) + n;
      else f.down[hi - 1] = (f.down[hi - 1] ?? 0) + n;
      this.build();
    };
    if (f.text) { apply(); cx.notify(); return; }
    const gen = this.gen;
    cx.spawn(async (cx) => {
      const text = await this.readNew(req, f.path);
      if (gen !== this.gen || text === null) return;
      f.text = text;
      apply();
      cx.notify();
    });
  }

  // Row geometry: file headers are HEAD tall, page rows PAD (plus CAP under an open card), other rows ROW, wrapped text rows as many ROWs as their
  // longer side needs. Offsets are prefix sums, cached per (rows, cols).
  geo() {
    const cols = this.wrap ? this.cols : 0, c = this.geoCache;
    if (c && c.rows === this.rows && c.cols === cols && c.row === ROW) return c;
    const n = this.rows.length, ys = new Array(n + 1), hs = new Array(n);
    const lines = (s) => (cols ? Math.max(1, Math.ceil(((s ?? "").length || 1) / cols)) : 1);
    let y = 0;
    for (let i = 0; i < n; i++) {
      const r = this.rows[i];
      hs[i] = r.kind === "F" ? HEAD : r.kind === "G" ? PAD + (r.cap ? CAP : 0) : r.kind === "@" || r.kind === "N" ? ROW : (r.left !== undefined ? Math.max(lines(r.left?.text), lines(r.right?.text)) : lines(r.text)) * ROW;
      ys[i] = y; y += hs[i];
    }
    ys[n] = y;
    return (this.geoCache = { rows: this.rows, cols, row: ROW, ys, hs });
  }
  yOf(i) { return this.geo().ys[Math.max(0, Math.min(i, this.rows.length))]; }
  // Where file fi starts for scrolling: its header, the first one with the page's space above it.
  headTop(fi) { return fi === 0 ? 0 : this.yOf(this.heads[fi]); }
  totalH() { return this.geo().ys[this.rows.length]; }
  // The row under vertical offset y.
  indexAt(y) {
    const g = this.geo();
    let lo = 0, hi = this.rows.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (g.ys[mid + 1] <= y) lo = mid + 1; else hi = mid; }
    return lo;
  }
  // Where a jump to change run k puts the scroll (three rows of context above it).
  targetY(k) { return Math.max(0, this.yOf(this.targets[k]) - 3 * ROW); }

  // ---- find ----

  openFind(cx) {
    if (!this.rows.length) return;
    const sel = this.selectedText(); // a selection (one line) becomes the query
    if (sel && !sel.includes("\n") && sel.length < 200 && sel !== this.find.q) { this.findInput.set_value(sel); this.find.q = sel; this.find.cur = 0; }
    this.find.open = true; this.findInput.focus(); this.runFind(cx, Boolean(this.find.q));
  }
  // Esc, × or the search button: the row hides, its text is cleared and the keyboard goes back to the diff.
  closeFind(cx) { this.find.open = false; this.findInput.set_value(""); this.find.q = ""; this.find.cur = 0; this.runFind(cx, false); this.handle.focus(); }
  // Hits over the shown rows' code (headers, separators and notes excluded). A split row of unchanged code shows the same
  // text on both sides: one hit, drawn on both. Rerun by render() when the rows are rebuilt (cached by `rows`); jump moves the view.
  runFind(cx, jump) {
    const f = this.find, q = findRegex(f.q, f), split = this.layout === "split";
    f.bad = Boolean(f.q) && !q;
    f.list = []; f.capped = false; this.fmap = null; f.rows = this.rows;
    if (f.open && q) {
      const raw = [];
      for (let i = 0; i < this.rows.length && raw.length <= FIND_CAP; i++) {
        const r = this.rows[i];
        for (const side of split ? (r.kind === " " ? ["left"] : ["left", "right"]) : ["unified"]) {
          const text = this.textOf(i, side);
          if (text) for (const [a, b] of findAll(text, q)) raw.push({ i, side, a, b });
        }
      }
      f.capped = raw.length > FIND_CAP; f.list = raw.slice(0, FIND_CAP);
      this.fmap = new Map();
      f.list.forEach((m, k) => {
        m.k = k;
        for (const key of m.side === "left" && this.rows[m.i].kind === " " && split ? [`${m.i}:left`, `${m.i}:right`] : [`${m.i}:${m.side}`]) {
          if (!this.fmap.has(key)) this.fmap.set(key, []);
          this.fmap.get(key).push(m);
        }
      });
      f.cur = Math.min(f.cur, Math.max(0, f.list.length - 1));
    }
    if (jump) this.goFind(cx); else if (cx) cx.notify();
  }
  stepFind(dir, cx) {
    const f = this.find, n = f.list.length;
    if (!n) return;
    f.cur = (f.cur + dir + n) % n; this.goFind(cx);
  }
  // The current hit in the middle of the view.
  goFind(cx) {
    const m = this.find.list[this.find.cur];
    if (m) this.scrollY = Math.max(0, this.yOf(m.i) - (this.viewH - ROW) / 2);
    cx.notify();
  }
  findBar(t) {
    const f = this.find, n = f.list.length;
    const btn = (id, label, tip, act) => div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
      .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => act(cx)).child(label);
    // Search options (remembered): one joined, bordered group; each cell toggles a flag (active tinted) and searches again.
    const opt = (id, label, tip, flag, first) => div().id(id).w(26).h(20).flex().items_center().justify_center().text_size(11).tooltip(tip)
      .when(!first, (e) => e.border_l(1).border_color(t.border))
      .text_color(f[flag] ? t.foreground : t.dim).when(Boolean(f[flag]), (e) => e.bg(t.selected)).when(!f[flag], (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { f[flag] = !f[flag]; try { localStorage.setItem("wb-diff.find", JSON.stringify({ case: f.case, word: f.word, regex: f.regex })); } catch {} f.cur = 0; this.runFind(cx, true); }).child(label);
    const options = h_flex().flex_none().rounded(6).border_1().border_color(t.border).overflow_hidden()
      .child(opt("diff-find-case", "Aa", "Match case", "case", true)).child(opt("diff-find-word", "W", "Whole word", "word")).child(opt("diff-find-re", ".*", "Regular expression", "regex"));
    return h_flex().h(34).flex_none().px(12).gap(6).items_center().border_b(1).border_color(t.border)
      .child(div().id("diff-find").h(24).flex_1().min_w(80).max_w(360).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_key_down((e, cx) => { if (e.keystroke === "escape") { this.closeFind(cx); cx.stop_propagation(); } })
        .child(Input.new(this.findInput).flex_1().h_full().text_size(12).text_color(t.foreground))
        // Inside the field, so it isn't read as a second tab close.
        .child(div().id("diff-find-close").size(18).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Close find (Esc)")
          .on_click((_e, cx) => this.closeFind(cx)).child(svg("mods/wb-diff/icons/close.svg").size(10))))
      .child(options)
      .child(div().flex_none().text_size(11).text_color(f.bad ? t.ansi1 : t.dim).child(f.bad ? "Invalid regex" : f.q ? (n ? `${f.cur + 1}/${n}${f.capped ? "+" : ""}` : "No results") : ""))
      .child(btn("diff-find-prev", "↑", "Previous (⇧Enter)", (cx) => this.stepFind(-1, cx)))
      .child(btn("diff-find-next", "↓", "Next (Enter)", (cx) => this.stepFind(1, cx)));
  }

  // Next / previous change across all files, wrapping around.
  jump(dir, cx) {
    const n = this.targets.length;
    if (!n) return;
    const at = this.scrollY;
    let k;
    if (dir > 0) { k = this.targets.findIndex((_, j) => this.targetY(j) > at + 1); if (k < 0) k = 0; }
    else { k = n - 1; while (k >= 0 && this.targetY(k) >= at - 1) k--; if (k < 0) k = n - 1; }
    this.scrollY = this.targetY(k);
    cx.notify();
  }

  // Next / previous file header.
  jumpFile(dir, cx) {
    if (!this.heads.length) return;
    const fi = this.rows[this.indexAt(this.scrollY)]?.fi ?? 0;
    const atHead = this.headTop(fi) >= this.scrollY - 1;
    const to = dir > 0 ? Math.min(this.heads.length - 1, fi + 1) : atHead ? Math.max(0, fi - 1) : fi;
    this.scrollY = this.headTop(to);
    cx.notify();
  }

  // One source line as colored spans, in Files' (the editor's) colours; plain when long or unknown.
  // `src`: { lang, path, open } — the file's language and path, the docstring open at the line's start.
  spans(text, src, t, marks) { return markSpans(!src.lang || text.length > 600 ? [{ text }] : editorHighlight(text, src.lang, (t.syntax[src.lang.mode] ??= codePalette(t, src.lang)), src.path, src.open), marks?.ranges, marks?.bg); }
  span(p) { return div().when(Boolean(p.color), (e) => e.text_color(p.color)).when(Boolean(p.bg), (e) => e.bg(p.bg)).child(p.text)
    .when(Boolean(p.bold), (e) => e.relative().child(div().absolute().top(0).left(BOLD).child(p.text))); }
  // The selected [a, b) of a line of `len` chars as a box behind the text. A box, not a cut into spans: cutting
  // breaks ligatures and kerning, so the text jumped as the selection moved. b Infinity also shades the newline.
  selBox(a, b, len, t) {
    const end = Math.min(b, len), w = (end - a) * CHAR_W + (b === Infinity ? CHAR_W / 2 : 0);
    return w > 0 ? div().absolute().top(0).bottom(0).left(a * CHAR_W).w(w).bg(t.selection) : null;
  }
  // A find hit as a box behind the text, the current one stronger.
  hitBox(a, b, k, t) { return div().absolute().top(0).bottom(0).left(a * CHAR_W).w((b - a) * CHAR_W).rounded(2).bg(t.ansi3 + (k === this.find.cur ? "99" : "44")); }
  cell(text, src, t, marks, sel, hits) {
    const box = sel && this.selBox(sel[0], sel[1], sel[2], t);
    return h_flex().flex_1().min_w(0).h_full().items_center().overflow_hidden().whitespace_nowrap().relative()
      .children((hits ?? []).map((h) => this.hitBox(h.a, h.b, h.k, t)))
      .when(Boolean(box), (e) => e.child(box))
      .children(this.spans(text, src, t, marks).map((p) => this.span(p)));
  }

  // The same line, cut into lines of `cols` characters (colors kept), each its own ROW-tall line.
  wrapCell(text, src, t, marks, sel, hits) {
    const cols = this.cols, lines = [];
    let cur = [], n = 0;
    for (const p of this.spans(text, src, t, marks)) {
      let s = p.text;
      while (s.length) {
        const take = Math.min(s.length, cols - n);
        cur.push({ ...p, text: s.slice(0, take) }); n += take; s = s.slice(take);
        if (n >= cols) { lines.push(cur); cur = []; n = 0; }
      }
    }
    if (cur.length || !lines.length) lines.push(cur);
    // Each wrapped line L holds chars [L*cols, (L+1)*cols) and gets its own part of the selection box.
    const box = (L) => {
      if (!sel) return null;
      const s = L * cols, last = L === lines.length - 1;
      const a = Math.max(sel[0], s), b = last ? sel[1] : Math.min(sel[1], s + cols);
      return a < b ? this.selBox(a - s, b - s, Math.max(0, Math.min(cols, sel[2] - s)), t) : null;
    };
    const hitBoxes = (L) => (hits ?? []).flatMap((h) => { const s = L * cols, a = Math.max(h.a, s), b = Math.min(h.b, s + cols); return a < b ? [this.hitBox(a - s, b - s, h.k, t)] : []; });
    return v_flex().flex_1().min_w(0).children(lines.map((l, L) => { const bx = box(L); return h_flex().h(ROW).items_center().whitespace_nowrap().relative()
      .children(hitBoxes(L))
      .when(Boolean(bx), (e) => e.child(bx))
      .children(l.length ? l.map((p) => this.span(p)) : [div().child(" ")]); }));
  }

  // `sel`: [start, end) of the line's selection (end may be Infinity); its real length is added for the box.
  code(text, src, t, marks, sel, hits) {
    const s = sel && [sel[0], sel[1], (text ?? "").length];
    return this.wrap ? this.wrapCell(text || " ", src, t, marks, s, hits) : this.cell(text || " ", src, t, marks, s, hits);
  }

  // Text selection: a drag in one code column (unified, left or right) from `a` to `b`, each { i: row, c: char };
  // ⌘C copies it. Dropped when the rows are rebuilt (another file, a fold, a reveal, the layout).
  // Code text of row i in a column; null for headers, separators, notes and a split row's empty side.
  textOf(i, side) {
    const r = this.rows[i];
    if (!r || r.kind === "G" || r.kind === "F" || r.kind === "@" || r.kind === "N") return null;
    return side === "unified" ? r.text ?? "" : r[side]?.text ?? null;
  }
  // The character under a point of a column's content (x, y in px, y already scrolled).
  // ponytail: columns from CHAR_W (monospace estimate, as the wrap width uses); off by a char if the font is wider.
  // `floor`: the char the pointer is on (for a word), not the nearest gap between chars.
  posAt(x, y, side, floor = false) {
    const n = this.rows.length, i = Math.min(n - 1, this.indexAt(y)), text = this.textOf(i, side) ?? "";
    const col = Math.max(0, Math[floor ? "floor" : "round"]((x - (side === "unified" ? 2 * NUM_W + 20 : NUM_W + 10)) / CHAR_W)); // past the line numbers and gaps
    const sub = this.wrap ? Math.floor((y - this.geo().ys[i]) / ROW) : 0;
    return { i, c: Math.min(text.length, this.wrap ? sub * this.cols + Math.min(col, this.cols) : col) };
  }
  // The selection in order, or null when there is none (or it belongs to rows no longer shown).
  selection() {
    const s = this.sel;
    if (!s || s.rows !== this.rows || (s.a.i === s.b.i && s.a.c === s.b.c)) return null;
    const [from, to] = s.a.i < s.b.i || (s.a.i === s.b.i && s.a.c <= s.b.c) ? [s.a, s.b] : [s.b, s.a];
    return { side: s.side, from, to };
  }
  // Row i's selected [start, end) in a column; end Infinity runs to the line's end.
  selRange(sel, i, side) {
    if (!sel || sel.side !== side || i < sel.from.i || i > sel.to.i) return null;
    const a = i === sel.from.i ? sel.from.c : 0, b = i === sel.to.i ? sel.to.c : Infinity;
    return a < b ? [a, b] : null;
  }
  selectedText() {
    const sel = this.selection();
    if (!sel) return "";
    const out = [];
    for (let i = sel.from.i; i <= sel.to.i; i++) {
      const text = this.textOf(i, sel.side);
      if (text !== null) out.push(text.slice(i === sel.from.i ? sel.from.c : 0, i === sel.to.i ? sel.to.c : undefined));
    }
    return out.join("\n");
  }
  // `on`: a changed row whose numbers stand on the theme's own strip (numStrip), in the text colour as on GitHub.
  num(n, t, on) { return div().w(NUM_W).flex_none().text_right().text_size(FONT).text_color(on ? t.foreground : t.lineNo).child(n === null || n === undefined ? "" : String(n)); }

  // The darker strip behind a changed row's line numbers, `w` wide, up to the middle of the gap before the code.
  numStrip(color, w) { return div().absolute().top(0).bottom(0).left(0).w(w).bg(color); }

  // One row of a code column. Headers, notes and separators leave a blank of their height here: the
  // overlay draws them across the whole view.
  row(i, t, name, width, h, sel) {
    const r = this.rows[i];
    if (r.kind === "G" || r.kind === "F" || r.kind === "@" || r.kind === "N") return div().w(width).h(h).flex_none();
    const f = this.files[r.fi], sr = this.selRange(sel, i, name);
    const src = (open) => ({ lang: f?.lang, path: f?.path ?? "", open });
    // Changed rows get a red/green wash; the words that changed inside a removed/added pair a stronger one.
    // The word ranges are worked out the first time a row shows, and kept on it.
    if (name === "unified") {
      const del = r.kind === "-", add = r.kind === "+";
      if ((del || add) && r.pair && r.words === undefined) { const w = wordDiff(del ? r.text : r.pair.text, del ? r.pair.text : r.text); r.words = w ? w[del ? 0 : 1] : null; r.pair.words = w ? w[del ? 1 : 0] : null; }
      const strip = del ? t.delNum : add ? t.addNum : null;
      return h_flex().relative().w(width).h(h).flex_none().gap(10).when(del || add, (e) => e.bg(del ? t.delBg : t.addBg))
        .when(Boolean(strip), (e) => e.child(this.numStrip(strip, 2 * NUM_W + 15)))
        .child(this.num(r.o, t, strip)).child(this.num(r.n, t, strip))
        .child(this.code(r.text, src(r.open), t, r.words ? { ranges: r.words, bg: del ? t.delWord : t.addWord } : null, sr, this.fmap?.get(`${i}:unified`)));
    }
    const c = r[name], left = name === "left";
    if (r.kind === "x" && r.left && r.right && r.words === undefined) r.words = wordDiff(r.left.text, r.right.text);
    const on = r.kind === "x" && c;
    const strip = on ? (left ? t.delNum : t.addNum) : null;
    return h_flex().relative().w(width).h(h).flex_none().gap(10).when(Boolean(on), (e) => e.bg(left ? t.delBg : t.addBg))
      .when(Boolean(strip), (e) => e.child(this.numStrip(strip, NUM_W + 5)))
      .child(this.num(c?.num, t, strip))
      .child(this.code(c ? c.text : "", src(c?.open), t, on && r.words ? { ranges: r.words[left ? 0 : 1], bg: left ? t.delWord : t.addWord } : null, sr, this.fmap?.get(`${i}:${name}`)));
  }

  // A file header: fold chevron, status, name, folder, added/removed counts, Open in Files. A click folds or opens the file.
  fileHead(fi, t) {
    const f = this.files[fi], slash = f.path.lastIndexOf("/"), folded = this.collapsed.has(f.path), gone = f.status === "D";
    // Opens this file in files-copy; a deleted file has nothing to open. Its clicks don't reach the header's fold.
    const open = div().id(`open-${fi}`).w(22).h(18).flex_none().flex().items_center().justify_center().rounded(4)
      .text_color(gone ? t.lineNo : t.muted).tooltip(gone ? "Deleted: nothing to open" : `Open ${f.path.slice(slash + 1)} in Files`)
      .when(!gone, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); if (!gone) this.openInFiles(f.path, cx); })
      .child(svg("mods/wb-diff/icons/open-file.svg").size(13));
    // The page colour behind it shows at the rounded corners. A folded card is only its header.
    return div().size_full().bg(t.page).child(h_flex().id(`head-${fi}`).size_full().px(12).gap(8).items_center().bg(t.raised)
      .border_1().border_color(t.border).map((e) => (folded ? e.rounded(CAP) : e.rounded_t(CAP))).cursor_pointer()
      .tooltip(folded ? "Show this file's changes" : "Fold this file")
      .on_click((_e, cx) => this.toggleFile(fi, cx))
      .child(svg(`mods/wb-diff/icons/${folded ? "chevron-right" : "chevron-down"}.svg`).size(12).flex_none().text_color(t.muted))
      .child(div().w(12).flex_none().text_size(11).font_semibold().text_color(t[STATUS[f.status] ?? "ansi3"] ?? t.muted).child(f.status ?? "M"))
      .child(div().flex_none().max_w(360).truncate().font_semibold().text_size(13).child(f.path.slice(slash + 1)))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(slash > 0 ? f.path.slice(0, slash) : ""))
      .when(f.plus > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.ansi2).child(`+${f.plus}`)))
      .when(f.minus > 0, (e) => e.child(div().flex_none().text_size(11).text_color(t.ansi1).child(`−${f.minus}`)))
      .child(open));
  }

  // Opens the file in files-copy's tab for this space. Contract: the request goes through files-copy's
  // shared key `files-copy.open` ({ space, root, on, path, ts }), as its panel does; files-copy may be absent.
  openInFiles(path, cx) {
    const req = this.req;
    if (!req) return;
    cx.spawn(async () => {
      const there = await readTextFile(`${appHome()}/mods/files-copy/mod.json`).catch(() => null);
      if (!there) { notify({ title: "Files isn't installed", body: "Copy mods/files-copy to open files from the diff", level: "warning" }); return; }
      const space = spaces().find((s) => s.id === this.space) ?? spaces().find((s) => s.active);
      const open = { space: space?.id ?? null, root: req.root, on: req.on ?? null, path, ts: Date.now() };
      const ids = new Set((space?.tabs ?? []).map((tb) => tb.id));
      const existing = panes().find((p) => p.mod === "files-copy" && ids.has(p.tab));
      const name = path.split("/").pop();
      setShared("files-copy.open", open);
      if (existing) { run("tab.select", { id: existing.tab }); run("tab.rename", { id: existing.tab, name }); }
      else run("tab.new", { name, mod: "files-copy", props: open, space: space?.id ?? undefined });
    });
  }

  // A separator: hidden unchanged lines, with buttons that reveal them (STEP at a time, or all).
  separator(r, t) {
    const f = this.files[r.fi], first = r.hi === 0, tail = r.hi >= f.hunks.length;
    const btn = (dir, icon, tip) => div().id(`sep-${r.fi}-${r.hi}-${dir}`).w(26).h(18).flex_none().flex().items_center().justify_center().rounded(4)
      .text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => this.reveal(r.fi, r.hi, dir, r.hidden, cx))
      .child(svg(`mods/wb-diff/icons/${icon}.svg`).size(12));
    const small = r.hidden !== null && r.hidden <= STEP;
    // Below the last hunk before the file is read, the rest's length is unknown: one button reads it and shows
    // STEP lines (or all, when fewer are left); a longer rest then gets its exact count and both buttons.
    const btns = r.hidden === null ? [btn("down", "expand-down", `Show up to ${STEP} more lines`)]
      : small ? [btn("all", "expand-all", `Show ${r.hidden} hidden ${r.hidden === 1 ? "line" : "lines"}`)]
      : [!first && btn("down", "expand-down", `Show ${STEP} more lines below the change above`),
        !tail && btn("up", "expand-up", `Show ${STEP} more lines above the change below`),
        tail && btn("all", "expand-all", "Show the rest of the file")].filter(Boolean);
    const label = r.hidden === null ? "more lines below" : `${r.hidden} hidden ${r.hidden === 1 ? "line" : "lines"}`;
    return h_flex().size_full().px(8).gap(4).items_center().bg(t.hunkBg ?? t.raised).text_color(t.hunkText ?? t.dim).text_size(FONT).overflow_hidden().whitespace_nowrap()
      .children(btns).child(div().flex_none().pl(4).child(label))
      .when(Boolean(r.head), (e) => e.child(div().flex_1().min_w(0).pl(8).truncate().child(r.head)));
  }

  overlayRow(i, t) {
    const r = this.rows[i];
    if (r.kind === "G") return div().size_full().bg(t.page)
      .when(r.cap, (e) => e.child(div().w_full().h(CAP).bg(t.background).rounded_b(CAP).border_x(1).border_b(1).border_color(t.border)));
    if (r.kind === "F") return this.fileHead(r.fi, t);
    if (r.kind === "@") return this.separator(r, t);
    return h_flex().size_full().px(12).items_center().text_size(11).text_color(t.dim).child(r.text);
  }

  // The row at the top stays there.
  toggleWrap() {
    const top = this.indexAt(this.scrollY);
    this.wrap = !this.wrap;
    this.scrollY = this.yOf(top);
  }

  render(cx) {
    setFont();
    this.pickRequest(cx); this.pickNav(cx);
    this.pal = palette(theme(), this.pal);
    const t = this.pal.p;
    const r = this.req, split = this.layout === "split";
    const z = settings().zoom || 1, H = this.viewH || 400;
    // Wrapped, a side is as wide as its half of the card (unified: the whole card), in characters.
    const pad = this.viewW < 560 ? PAD_TINY : PAD, cardW = this.viewW - 2 * pad;
    const colW = split ? Math.max(200, (cardW - 1) / 2) : Math.max(300, cardW);
    this.cols = Math.max(10, Math.floor((colW - (split ? NUM_W + 26 : 2 * NUM_W + 36)) / CHAR_W));
    const wrapOption = layoutOptions()?.wrap_lines;
    if (wrapOption !== this.wrapOption) { this.wrapOption = wrapOption; if (wrapOption !== undefined && wrapOption !== this.wrap) this.toggleWrap(); }
    const g = this.geo(), total = this.totalH(), max = Math.max(0, total - H);
    const off = Math.min(this.scrollY, max);
    const first = this.indexAt(off), n = this.rows.length;
    let last = first;
    while (last < n && g.ys[last] < off + H) last++;
    const scroll = (to) => { this.scrollY = Math.max(0, Math.min(max, to)); };
    // The file at the top of the view, and how far through the changes the view is.
    const fi = this.rows[first]?.fi ?? -1, cf = this.files[fi];
    // The file the toolbar names. Scrolled to the end, short last files can't reach the top, so the top
    // row is still an earlier file's: then it's the requested file if its header is in view, else the last header in view.
    let ci = fi;
    if (max > 0 && off >= max - 1) {
      const shown = this.files.map((_, i) => i).filter((i) => this.heads[i] >= first && this.heads[i] < last);
      ci = shown.find((i) => this.files[i].path === r?.path) ?? shown.at(-1) ?? fi;
    }
    const top = this.files[ci];
    let passed = 0;
    while (passed < this.targets.length && this.targetY(passed) <= off + 1) passed++;
    // Like the Changes panel's icon toggle groups: joined 26x20 cells in one bordered box, the active one tinted.
    const stop = (_e, cx) => cx.stop_propagation();
    const group = (cells) => h_flex().flex_none().rounded(6).border_1().border_color(t.border).overflow_hidden().children(cells);
    const cell = (id, icon, tip, on, enabled, act) => div().id(id).w(26).h(20).flex().items_center().justify_center().tooltip(tip)
      .text_color(on ? t.foreground : enabled ? t.muted : t.lineNo)
      .when(on, (e) => e.bg(t.selected)).when(!on && enabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)))
      .on_mouse_down("left", stop).on_click((_e, cx) => { if (enabled) act(cx); })
      .child(svg(`mods/wb-diff/icons/${icon}.svg`).size(13));
    const setMode = (m) => (cx) => { if (this.mode !== m && this.req) { this.mode = m; try { localStorage.setItem("wb-diff.mode", m); } catch {} this.load(this.req, cx, cf?.path ?? this.req.path); cx.notify(); } };
    const setLayout = (l) => (cx) => {
      if (this.layout === l) return;
      // Keep the file on top where it was, as near as the other layout's rows allow.
      const delta = fi >= 0 ? off - this.headTop(fi) : 0;
      this.layout = l;
      try { localStorage.setItem("wb-diff.layout", l); } catch {}
      this.build();
      if (fi >= 0) this.scrollY = this.headTop(fi) + delta;
      cx.notify();
    };
    // Reload the diff, with the file list asked again from git (the panel's list was taken when the file was clicked).
    const refresh = (cx) => {
      if (!this.req || this.loading) return;
      this.load(this.req, cx, cf?.path ?? this.req.path, { delta: fi >= 0 ? Math.max(0, off - this.headTop(fi)) : 0 });
      cx.notify();
    };
    const toggleWrap = (cx) => {
      this.toggleWrap();
      if (this.wrapOption === undefined) try { localStorage.setItem("wb-diff.wrap", this.wrap ? "1" : "0"); } catch {}
      cx.notify();
    };
    // A single new, untracked file is one block of added lines: nothing to switch or jump between.
    const whole = this.files.length === 1 && this.files[0].fresh;
    // The view's settings, in a menu under the gear as on GitHub: layout, what is shown, line wrap.
    // A Radio reports nothing when it is already checked, so a press on the current choice leaves the menu open.
    const item = (Kind, id, label, on, act) => Kind.new(id).checked(on).flex().h(28).mx(4).px(8).gap(8).items_center().rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
      .on_mouse_down("left", stop).on_change((_v, cx) => { this.menu = false; this.handle.focus(); act(cx); cx.notify(); }) // the view's keys work right after a pick
      .child(div().w(14).flex_none().when(on, (e) => e.child(svg("mods/wb-diff/icons/check.svg").size(14).text_color(t.muted))))
      .child(div().flex_1().truncate().child(label));
    const title = (text) => div().h(24).px(12).flex().items_center().text_size(11).font_semibold().text_color(t.dim).child(text);
    const rule = () => div().h(1).my(4).bg(t.border);
    const menu = v_flex().w(220).py(4).rounded(8).border_1().border_color(t.border).bg(t.popover ?? t.background).shadow_lg().text_size(13).text_color(t.foreground)
      .child(title("Layout"))
      .child(RadioGroup.new("layout-group").accessibility_label("Layout").flex().flex_col()
        .child(item(Radio, "layout-unified", "Unified", !split, setLayout("unified")))
        .child(item(Radio, "layout-split", "Split", split, setLayout("split"))))
      .when(!whole, (e) => e.child(rule()).child(title("Show"))
        .child(RadioGroup.new("mode-group").accessibility_label("Show").flex().flex_col()
          .child(item(Radio, "mode-diff", "Changed hunks", this.mode === "diff", setMode("diff")))
          .child(item(Radio, "mode-file", "Whole files", this.mode === "file", setMode("file")))))
      .child(rule())
      .child(item(Checkbox, "wrap", "Wrap long lines", this.wrap, toggleWrap));
    const settingsMenu = Popover.new("diff-settings").anchor("top_right").open(this.menu)
      .on_open_change((open, cx) => { this.menu = open; cx.notify(); })
      .trigger(h_flex().flex_none().rounded(6).border_1().border_color(t.border).overflow_hidden()
        .child(div().id("diff-settings-btn").w(26).h(20).flex().items_center().justify_center().cursor_pointer().tooltip("View settings")
          .text_color(this.menu ? t.foreground : t.muted).when(this.menu, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
          .child(svg("mods/wb-diff/icons/settings.svg").size(13))))
      .content(menu);
    // Rows span at least the whole column, so tints don't stop where the longest line ends.
    // A drag over a column selects its text; local positions are inside the horizontally scrolled content.
    const sel = this.selection();
    if (this.find.open && this.find.rows !== this.rows) this.runFind(null, false); // rows rebuilt (fold, reveal, layout, reload)
    const at = (e, name, floor) => this.posAt(e.local_position.x / z, e.local_position.y / z + off, name, floor);
    const column = (name, w) => { const width = Math.max(w, colW); return div().id(`diff-${name}`).flex_1().min_w(0).h_full().overflow_x_scrollbar()
      .child(div().min_w(width).h_full().relative().cursor_text()
        .on_mouse_down("left", (e, cx) => {
          if (!e.local_position) return;
          const p = at(e, name, e.click_count >= 2), s = this.sel;
          // Double click: the word under the pointer; triple: the whole line. No drag after either.
          if (e.click_count >= 2) {
            const text = this.textOf(p.i, name) ?? "";
            let a = 0, b = text.length;
            if (e.click_count === 2) {
              const word = /[\p{L}\p{N}_$]/u, c = Math.min(p.c, Math.max(0, text.length - 1));
              const same = word.test(text[c] ?? "") ? (ch) => word.test(ch) : (ch) => ch === text[c];
              a = b = c;
              while (a > 0 && same(text[a - 1])) a--;
              while (b < text.length && same(text[b])) b++;
            }
            this.sel = { rows: this.rows, side: name, a: { i: p.i, c: a }, b: { i: p.i, c: b } };
            this.selecting = false; cx.notify();
            return;
          }
          this.sel = e.modifiers.shift && s && s.rows === this.rows && s.side === name ? { ...s, b: p } : { rows: this.rows, side: name, a: p, b: p };
          this.selecting = true; cx.notify();
        })
        .on_mouse_move((e, cx) => {
          if (!this.selecting || this.sel?.side !== name || this.sel.rows !== this.rows) return;
          const p = at(e, name);
          if (p.i !== this.sel.b.i || p.c !== this.sel.b.c) { this.sel.b = p; cx.notify(); }
        })
        .child(v_flex().absolute().left(0).top(g.ys[first] - off).children(Array.from({ length: Math.max(0, last - first) }, (_, k) => this.row(first + k, t, name, width, g.hs[first + k], sel))))); };
    // Headers, notes and separators across both columns, at their rows' places.
    // `overlay`: separators and notes; `frame` over them: the cards' side edges, then headers and the page between cards.
    const overlay = [], side = () => div().absolute().top(0).bottom(0).w(1).bg(t.border), frame = [side().left(0), side().right(0)];
    if (total - off < H) frame.push(div().absolute().left(0).right(0).top(total - off).bottom(0).bg(t.page));
    for (let i = first; i < last; i++) {
      const k = this.rows[i].kind;
      if (k === "G" || k === "F" || k === "@" || k === "N") (k === "G" || k === "F" ? frame : overlay).push(div().absolute().left(0).right(0).top(g.ys[i] - off).h(g.hs[i]).child(this.overlayRow(i, t)));
    }
    // The top file's header stays pinned while its rows scroll, pushed up by its card's end.
    if (fi >= 0 && g.ys[this.heads[fi]] < off) {
      const end = (this.heads[fi + 1] ?? n) - 1, top = Math.min(0, g.ys[end] - off - HEAD);
      frame.push(div().absolute().left(0).right(0).top(top).h(HEAD).child(this.fileHead(fi, t)));
    }
    const nf = this.files.length;
    // The toolbar on a small screen: compact (a tab on a 14" MacBook between the side panels) tightens the spacing;
    // tiny (a split there) also drops the change counter and the icon.
    const compact = this.viewW < 900, tiny = this.viewW < 560, nt = this.targets.length;
    const count = nt ? `${passed}/${nt}` : "";
    return v_flex().id("diff-view").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13).track_focus(this.handle)
      .on_key_down((e, cx) => {
        const down = e.key === "down", up = e.key === "up";
        if ((down || up) && e.modifiers.alt && e.modifiers.shift) { this.jumpFile(down ? 1 : -1, cx); cx.stop_propagation(); }
        else if ((down || up) && e.modifiers.alt) { this.jump(down ? 1 : -1, cx); cx.stop_propagation(); }
        else if (e.key === "c" && e.modifiers.platform) { const s = this.selectedText(); if (s) { cx.write_to_clipboard(s); cx.stop_propagation(); } }
        else if (e.key === "f" && (e.modifiers.platform || e.modifiers.control)) { this.openFind(cx); cx.stop_propagation(); }
        // The gear menu closes itself on Esc while it has the keyboard; here when the view kept it.
        else if (e.key === "escape" && this.menu) { this.menu = false; cx.stop_propagation(); cx.notify(); }
        else if (e.key === "escape" && this.find.open) { this.closeFind(cx); cx.stop_propagation(); }
        // Esc closes the diff tab on screen, and only a diff tab: anywhere else the key is left alone.
        else if (e.key === "escape") { const tab = this.shownTab(); if (tab) { run("tab.close", { id: tab, confirmed: true }); cx.stop_propagation(); } }
      })
      .on_mouse_down("back", (_e, cx) => this.step(-1, cx)).on_mouse_down("forward", (_e, cx) => this.step(1, cx))
      // Takes the keyboard on any press, so Alt+↑/↓ reach it.
      .on_mouse_down("left", () => this.handle.focus())
      .child(h_flex().h(42).flex_none().px(compact ? 8 : 12).gap(compact ? 4 : 6).items_center().border_b(1).border_color(t.border)
        .when(!tiny, (e) => e.child(svg("mods/wb-diff/icons/diff.svg").size(14).flex_none().text_color(t.muted)))
        .child(div().flex_shrink(1).min_w(60).max_w(260).truncate().font_semibold().child((top?.path ?? r?.path)?.split("/").pop() ?? "Diff"))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(nf > 1 && ci >= 0 ? `file ${ci + 1} of ${nf}` : (top?.path ?? r?.path ?? "").includes("/") ? (top?.path ?? r.path).replace(/\/[^/]*$/, "") : ""))
        .when(n > 0, (e) => e.child(group([cell("diff-find-toggle", "search", "Find in diff (⌘F)", this.find.open, true, (cx) => this.find.open ? this.closeFind(cx) : this.openFind(cx))])))
        .when(whole, (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child("new file")))
        .when(Boolean(r), (e) => e.child(group([cell("refresh", "refresh", r.commit ? "Reload the diff" : "Refresh: reload the diff and pick up new or reverted files", false, !this.loading, refresh)])))
        .when(!whole, (e) => e
          .when(!tiny, (e) => e.child(div().id("diff-count").flex_none().text_size(11).text_color(t.dim).tooltip("Change at the top of the view, of all changes").child(count)))
          .child(group([cell("diff-prev", "chevron-left", "Previous change (Alt+↑; previous file: Alt+Shift+↑)", false, this.targets.length > 0, (cx) => this.jump(-1, cx)),
            cell("diff-next", "chevron-right", "Next change (Alt+↓; next file: Alt+Shift+↓)", false, this.targets.length > 0, (cx) => this.jump(1, cx))])))
        .child(settingsMenu)
        .child(div().id("diff-close").w(26).h(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Close").on_mouse_down("left", stop).on_click(() => { const tab = this.shownTab(); if (tab) run("tab.close", { id: tab, confirmed: true }); }).child(svg("mods/wb-diff/icons/close.svg").size(12))))
      .when(n > 0 && this.find.open, (e) => e.child(this.findBar(t)))
      .child(div().id("diff-body").bg(t.page).flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(FONT)
        .on_size_change((s, cx) => { const h = s.height / z, w = s.width / z; if (h !== this.viewH || w !== this.viewW) { this.viewH = h; this.viewW = w; cx.notify(); } })
        .on_hover((hovered, cx) => {
          if (hovered !== Boolean(this.overView)) { this.overView = hovered; cx.notify(); } // the scrollbar shows while it is over the view
          if (!hovered) this.selecting = false;
        })
        .on_mouse_up("left", () => { this.selecting = false; })
        .map((e) => follow(e, this.thumbDrag, z, (to, cx) => { if (to !== this.scrollY) { this.scrollY = to; cx.notify(); } }, (cx) => { this.thumbDrag = null; cx.notify(); }))
        .on_scroll_wheel((ev, cx) => {
          if (Math.abs(ev.delta.y) < Math.abs(ev.delta.x)) return;
          scroll(off - ev.delta.y / z); cx.stop_propagation(); cx.notify();
        })
        .when(n > 0, (e) => e.child(div().absolute().top(0).bottom(0).left(pad).right(pad).overflow_hidden().bg(t.background)
          .child(split ? h_flex().size_full()
            .child(column("left", this.wrap ? colW : this.leftW))
            .child(div().w(1).h_full().flex_none().bg(t.border))
            .child(column("right", this.wrap ? colW : this.rightW))
            : h_flex().size_full().child(column("unified", this.wrap ? colW : this.uniW)))
          .children(overlay).children(frame)))
        .when(!n, (e) => e.child(div().p(12).text_color(t.dim).child(this.error || (this.loading ? "Loading diff…" : r ? "No text changes" : "Open a changed file from the Changes panel"))))
        // The scrollbar (./scrollbar.js, copy of lib/scrollbar.js), shown while the pointer is over the view or the
        // thumb is dragged.
        .map((e) => {
          const bar = (this.overView || this.thumbDrag) && scrollbar({ id: "diff-vbar", axis: "y", t, track: H, view: H, total, offset: off, z,
            start: (drag, cx) => { this.thumbDrag = drag; scroll(drag.offset); cx.notify(); } });
          return bar ? e.child(bar.absolute().right(0).top(0)) : e;
        }));
  }
}
