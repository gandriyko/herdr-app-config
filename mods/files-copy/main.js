// A lazy file tree for the focused pane's folder. A click opens the file in a tab (this same mod, opened
// with props), one tab per space reused through shared("files-copy.open"), like changes-copy and wb-diff.
// In the tab, Python files: ⌘-click (or F12) a name to jump to its definition (jedi via uvx).
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, Input, InputState } from "gpui-base";
import { spaces, panes, focused, exec, writeTextFile, watchFolder, theme, window, shared, setShared, props, closeOverlay, notify } from "herdr";
import { REQUEST, openFile, navigate } from "./open.js";
import { SearchView } from "./search.js";
import { QueryHistory } from "./history.js";
import { CopyMenu, copyMenu, openExternal } from "./copy.js";
import { FileDialog, changesSince, moved } from "./fileops.js";
import { FileTab } from "./tab.js";
import { firstRequest } from "./tab-request.js";


const EXCLUDE = "files-copy.exclude"; // [glob]: names hidden in the tree and the filter
const REVEAL = "changes-copy.reveal";
// Dot names hidden unless "Show hidden files" is on; .gitignore is always shown.
const dotHidden = name => name.startsWith(".") && name !== ".gitignore";


function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  // A mod tab (the file tab, a diff tab) has no folder of its own (its cwd is null): the panel stays on the folder of the file
  // it shows, taken from that tab's request; any other mod tab leaves the panel where it is (null).
  if (pane?.mod) {
    // contract: wb.diff.request is written by changes-copy; optional, then the panel just stays put
    const r = pane.mod === "files-copy" ? shared(REQUEST) : pane.mod === "wb-diff" ? shared("wb.diff.request") : null;
    return r?.root ? { cwd: r.root, on: r.on ?? null, space: space?.id } : null;
  }
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const locationKey = loc => loc ? JSON.stringify(loc) : null;
const pathBase = dir => dir.replace(/^[A-Za-z]:.*|^\\\\.*/, path => path.replace(/\\/g, "/")).replace(/\/+$/, "") + "/";
const PER_FOLDER = 500, TOTAL = 5000, ALL = 20000, MATCHES = 500;
// Ignored folders the filter doesn't search inside (same names as the find -prune in loadAll).
const SKIP_DIR = /^(\.?venv.*|node_modules|\.git|__pycache__)$/;
// The panel's props.exclude: globs on a file or folder name ("__pycache__", "*.pyc"); matches are hidden in the tree and the filter.
const globs = list => (Array.isArray(list) ? list : []).map(g => new RegExp("^" + String(g).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$"));

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    const p = props();
    if (p?.copy) { this.copyMenu = new CopyMenu(p, cx); return; } // the right-click menu
    if (p?.fileop) { this.fileDialog = new FileDialog(p, cx); return; } // its Rename / Move to Trash dialog
    this.changed = Date.now(); // renames and deletes (fileops.js) newer than this are still to be applied
    if (p?.unsaved) { this.saving = false; this.saveError = null; return; } // the "Save changes?" dialog
    if (p?.path) { this.fileTab = new FileTab(firstRequest(p, shared(REQUEST), spaces()), cx); return; } // the file tab (tab.js)
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.hidden = false; try { this.hidden = localStorage.getItem("files-copy.hidden") === "1"; } catch {}
    // Masks: shared(EXCLUDE) once edited with the header's Hide button, else the layout's props.exclude.
    this.masksOpen = false; this.globs = { key: null, list: [] };
    this.masksInput = InputState.new({ placeholder: "__pycache__, *.pyc" });
    this.masksInput.on("change", () => setShared(EXCLUDE, this.masksInput.value().split(/[,\s]+/).filter(Boolean)));
    // Filter: every word must be in the file's path; the tree then shows only matches and their folders.
    this.query = ""; this.all = null; this.filtered = null;
    // Folders closed by a click in the filtered tree (all start open); cleared when the filter text changes.
    this.shut = new Set();
    // Search in files (search.js): the panel shows it instead of the tree while `searching` (per place, see refresh).
    // ponytail: each place's last answer (≤ 1,000 hits) stays in `saved` while the panel lives; cap it if places pile up.
    this.finder = new SearchView();
    this.searching = false; this.finderPlace = null;
    this.search = InputState.new({ placeholder: "Filter files" });
    // ↑/↓ in the filter move `cursor` over the matching files (in the order shown), Enter opens it.
    this.cursor = null; this.order = []; this.filterScroll = ScrollHandle.new(); this.treeScroll = ScrollHandle.new();
    // Enter (the input's submit): the file under the cursor, else the first match.
    this.search.on("submit", (_e, cx) => {
      const hit = this.query && (this.order.find(o => o.path === this.cursor) ?? this.order[0]);
      if (hit) this.pick(hit.path, cx);
    });
    this.history = new QueryHistory("files-copy.filter-history");
    this.search.on("change", (_e, cx) => {
      this.filterChanged(cx);
      const q = this.search.value();
      cx.timer.after(1500, () => { if (this.search.value() === q) this.history.paused(q); });
    });
    this.refresh(cx);
    // Every 10 s, and soon after a refresh was held back (auto()). Nothing runs while the window is not focused.
    this.quietUntil = 0; this.lastAuto = Date.now();
    cx.timer.every(2000, cx => { if (this.behindDisk || Date.now() - this.lastAuto >= 10000) this.auto(cx); });
  }

  // A refresh nobody asked for (watch, timer). Held back while the window is not focused, and after a slow load
  // for 5× its length (at most 60 s), as the stock Files panel does.
  auto(cx) {
    if (window()?.active === false || Date.now() < this.quietUntil) { this.behindDisk = true; return; }
    this.refresh(cx);
  }

  // ---- panel: the tree ----

  watch(root, cx) {
    if (this.on || this.watched === root) return;
    this.watched = root;
    const context = this.context;
    cx.spawn(async cx => {
      try { while (this.context === context) { await (this.folderWatch = watchFolder(root)); if (this.current(context)) this.auto(cx); } }
      catch { if (this.context === context) this.watched = null; }
    });
  }

  panelLocation(loc = location()) {
    const override = this.revealLocation;
    if (override && override.from === locationKey(loc) && (loc?.space ?? spaces().find(s => s.active)?.id) === override.to.space) return override.to;
    this.revealLocation = null;
    return loc;
  }

  current(context) {
    const k = locationKey(this.panelLocation());
    return this.context === context && (k === null || k === context.key);
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const loc = this.panelLocation();
    if (!loc) return; // focus is on a tab with no folder of its own: stay
    const { cwd, on } = loc, next = locationKey(loc);
    if (next !== this.context?.key) {
      // Each place (space + folder) keeps its own open folders, file and filter text.
      // The search's state is the place's only once restored there (a quick switch may come before the timer below).
      if (this.context) this.saved.set(this.context.key, { folders: this.folders, file: this.file, query: this.search.value(), searching: this.searching,
        search: this.finderPlace === this.context.key ? this.finder.state() : this.saved.get(this.context.key)?.search });
      const saved = this.saved.get(next);
      this.context = { key: next, ...loc }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.revealed = null; this.scrollTo = null;
      this.folderWatch?.cancel(); // the old folder's watch: its loop wakes and ends
      this.pending = new Set(); this.marks = {}; this.untracked = new Set(); this.top = null; this.ignored = null; this.file = saved?.file ?? null; this.watched = null; this.error = null; this.limited = false;
      this.history.setScope(null); this.finder.history.setScope(null); // the repo is asked below
      this.loading = false; this.all = null; this.filtered = null; this.quietUntil = 0; this.shut = new Set();
      const query = saved?.query ?? "";
      this.query = query.trim().toLowerCase();
      // The input is set outside render (refresh also runs from render).
      if (this.search.value() !== query) cx.timer.after(0, () => {
        if (this.context?.key === next && this.query === query.trim().toLowerCase()) this.search.set_value(query);
      });
      // Each place has its own search (query, globs, answer) and its own Files | Search mode; a new place starts on the tree.
      this.searching = saved?.searching ?? false;
      cx.timer.after(0, acx => {
        if (this.context?.key !== next) return;
        this.finder.restore(saved?.search); this.finderPlace = next;
        if (this.searching && cwd) this.finder.show(cwd, on, acx, false); // without taking the keyboard from the terminal
        acx.notify();
      });
    }
    // A filter in use follows the folder: its file list is asked again with every refresh (watch, 10 s timer).
    if (cwd && this.query && !this.listing) this.loadAll(this.context, cx);
    if (!cwd) return;
    if (this.loading) { this.behindDisk = true; return; }
    const context = this.context;
    this.loading = true; this.behindDisk = false;
    const started = this.lastAuto = Date.now();
    this.limited = false;
    cx.spawn(async cx => {
      try {
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          try { await this.loadFolder(path, context); }
          catch (e) {
            // An open folder that is gone (renamed, deleted) closes; only the root's failure is the panel's error.
            if (!path || !String(e).includes("Cannot list")) throw e;
            if (this.current(context)) { this.folders.delete(path); this.entries.delete(path); }
          }
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel", "--path-format=absolute", "--git-common-dir"], { cwd, on }).catch(() => null);
        // Lines: the worktree's root, then the git dir all worktrees of the repo share (git before 2.31 gives no absolute one).
        const found = top?.code === 0 ? top.stdout.trim().split(/\r?\n/) : [], topDir = found[0] ?? null;
        const common = /^(\/|[A-Za-z]:)/.test(found.at(-1) ?? "") ? found.at(-1) : topDir;
        const marks = {}, untracked = new Set(), ignored = new Set();
        if (top?.code === 0) {
          // Writes nothing under .git (index lock, fsmonitor cookie): the folder watch would refresh again.
          // Ignored paths, relative to cwd: an ignored folder comes as one "dir/" entry, its insides not listed.
          const [status, ig] = await Promise.all([
            exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd, on }).catch(() => null),
            exec("git", ["ls-files", "-z", "-o", "-i", "--exclude-standard", "--directory"], { cwd, on }).catch(() => null),
          ]);
          if (ig?.code === 0) for (const p of ig.stdout.split("\0")) if (p) ignored.add(p);
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            if (xy === "??") untracked.add(`${topDir}/${entry.slice(3)}`);
            marks[`${topDir}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        }
        if (!this.current(context)) return;
        // The queries' history is the repo's, whichever worktree is open; a failed git call keeps the known one.
        if (top || this.history.scope === null) { const scope = `${on ?? ""}:${common ?? cwd}`; this.history.setScope(scope); this.finder.history.setScope(scope); }
        this.marks = marks; this.untracked = untracked; this.top = topDir; this.ignored = ignored; this.error = null; this.watch(cwd, cx);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) {
          this.loading = false;
          const took = Date.now() - started;
          this.quietUntil = took < 500 ? 0 : Date.now() + Math.min(60000, 5 * took);
        }
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // Every file under the folder (git's tracked and untracked-not-ignored, else find), capped at ALL.
  loadAll(context, cx) {
    if (!context?.cwd) return;
    const { cwd, on } = context;
    this.listing = true;
    cx.spawn(async cx => {
      try {
        let r = await exec("git", ["ls-files", "-z", "-co", "--exclude-standard"], { cwd, on, timeout: 10000 }).catch(() => null);
        let paths = r?.code === 0 ? r.stdout.split("\0") : null;
        // Ignored files too (.env.local) and the inside of ignored folders (tmp/, build/): with --directory such a
        // folder comes as one "dir/" entry, listed with find. Virtualenvs and node_modules are skipped (SKIP_DIR).
        if (paths) {
          const ig = await exec("git", ["ls-files", "-z", "-o", "-i", "--exclude-standard", "--directory"], { cwd, on, timeout: 10000 }).catch(() => null);
          const entries = ig?.code === 0 ? ig.stdout.split("\0").filter(Boolean) : [];
          paths.push(...entries.filter(p => !p.endsWith("/")));
          // git lists nested ignored folders too (a/ and a/b/): keep only the outermost, or find lists a/b twice.
          const dirs = entries.filter(p => p.endsWith("/") && !p.slice(0, -1).split("/").some(n => SKIP_DIR.test(n)))
            .filter((d, _, all) => !all.some(o => o !== d && d.startsWith(o)));
          if (dirs.length) {
            const f = await exec("find", [...dirs, "-type", "d", "(", "-name", "venv*", "-o", "-name", ".venv*", "-o", "-name", "node_modules", "-o", "-name", ".git", "-o", "-name", "__pycache__", ")", "-prune", "-o", "-type", "f", "-print0"], { cwd, on, timeout: 10000 }).catch(() => null);
            if (f) paths.push(...f.stdout.split("\0").filter(Boolean).slice(0, ALL).map(p => p.replace(/\/\/+/g, "/")));
          }
        }
        if (!paths) {
          r = await exec("sh", ["-c", `find . -type f -not -path '*/.git/*' -not -path '*/node_modules/*' | head -n ${ALL}`], { cwd, on, timeout: 10000 });
          paths = r.stdout.split("\n").map(p => p.replace(/^\.\//, ""));
        }
        paths = paths.filter(Boolean);
        if (!this.current(context)) return;
        const all = { paths: paths.slice(0, ALL), capped: paths.length > ALL };
        if (JSON.stringify(all) !== JSON.stringify(this.all)) { this.all = all; this.filtered = null; cx.notify(); }
      } catch (e) { if (this.current(context)) { this.error = String(e); cx.notify(); } }
      finally { this.listing = false; }
    });
  }

  // The filtered tree: { dirs: Map(name → node), files: [name] } of the matching paths. Cached by its inputs.
  filterTree() {
    const f = this.filtered;
    const masks = this.masks().join("\n");
    if (f && f.query === this.query && f.hidden === this.hidden && f.all === this.all && f.masks === masks) return f;
    const words = this.query.split(/\s+/), root = { dirs: new Map(), files: [] };
    let count = 0, limited = false;
    for (const path of this.all?.paths ?? []) {
      const low = path.toLowerCase();
      if (!words.every(w => low.includes(w))) continue;
      const parts = path.split("/");
      // Hidden files off: a dot part still shows when the query names it (".env" or "env" finds .env.local; "build" doesn't open .github/).
      if (!this.hidden && parts.some(p => dotHidden(p) && !words.some(w => p.toLowerCase().includes(w)))) continue;
      if (parts.some(p => this.excluded(p))) continue;
      if (++count > MATCHES) { limited = true; break; }
      let node = root;
      for (const dir of parts.slice(0, -1)) node = node.dirs.get(dir) ?? node.dirs.set(dir, { dirs: new Map(), files: [] }).get(dir);
      node.files.push(parts.at(-1));
    }
    return this.filtered = { query: this.query, hidden: this.hidden, all: this.all, masks, root, count: Math.min(count, MATCHES), limited };
  }

  filteredRows(node, prefix, depth, out, t) {
    for (const name of [...node.dirs.keys()].sort((a, b) => a.localeCompare(b))) {
      const path = prefix ? `${prefix}/${name}` : name;
      const open = !this.shut.has(path);
      out.push(this.row(path, name, true, open, depth, t));
      if (open) this.filteredRows(node.dirs.get(name), path, depth + 1, out, t);
    }
    for (const name of [...node.files].sort((a, b) => a.localeCompare(b))) {
      const path = prefix ? `${prefix}/${name}` : name;
      this.order.push({ path, index: out.length });
      out.push(this.row(path, name, false, false, depth, t, path === this.cursor));
    }
    return out;
  }

  // One file or folder row; in the filtered tree folders start open and a click closes or opens one (`shut`).
  // `cur`: the filter's keyboard cursor is on it.
  // Git-ignored: the path itself (folders listed as "dir/") or a folder above it.
  isIgnored(path, dir) {
    const s = this.ignored;
    if (!s?.size) return false;
    if (s.has(dir ? `${path}/` : path)) return true;
    for (let i = path.indexOf("/"); i > 0; i = path.indexOf("/", i + 1)) if (s.has(path.slice(0, i + 1))) return true;
    return false;
  }

  row(path, name, dir, open, depth, t, cur = false) {
    const mark = this.marks[`${this.root}/${path}`], dim = this.isIgnored(path, dir);
    return h_flex().id(`file-${path}`).when(dim, el => el.text_color(t.dim).opacity(0.5)).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
      .when(!dir && path === this.file && !cur && this.revealed?.path !== path, el => el.bg(t.hover))
      .when(cur || (!dir && path === this.file && this.revealed?.path === path), el => el.bg(t.selected))
      // A double click on a file also opens it in its default app (the first click has opened it in the viewer).
      .on_click((e, cx) => {
        if (dir) return this.query ? this.toggleShut(path, cx) : this.toggle(path, cx);
        if (e.click_count !== 2) return this.pick(path, cx);
        const full = `${this.root.replace(/\/+$/, "")}/${path}`;
        if (!this.on) cx.spawn(() => openExternal(full));
      })
      .on_mouse_down("right", e => {
        const key = `${this.root}/${path}`;
        copyMenu(this.root, path, this.on, e.position, dir, !dir && mark ? { top: this.top, status: mark, fresh: this.untracked.has(key) } : null, this.floor);
      })
      .child(dir ? svg(`mods/files-copy/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
      .child(svg(`mods/files-copy/${dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(dim ? t.dim : t.muted))
      .child(div().flex_1().min_w(0).truncate().child(name))
      .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark)));
  }

  // One file tab per space: a click on another file sends it a new request through shared state.
  pick(path, cx) {
    this.revealed = null; this.scrollTo = null;
    this.file = path;
    if (this.query) this.history.add(this.search.value());
    const space = spaces().find(s => s.active);
    // from: the tab shown at the click, where "As pane" puts the viewer beside its terminal.
    openFile({ space: space?.id ?? null, root: this.root, on: this.on ?? null, path, ts: Date.now(), from: space?.tabs.find(t => t.active)?.id ?? null });
    cx.notify();
  }

  masks() { const s = shared(EXCLUDE); return Array.isArray(s) ? s : Array.isArray(props()?.exclude) ? props().exclude : []; }
  excluded(name) {
    const list = this.masks(), k = list.join("\n");
    if (this.globs.key !== k) this.globs = { key: k, list: globs(list) };
    return this.globs.list.some(r => r.test(name));
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path);
      if (!this.revealed?.visible.has(path) && ((!this.hidden && dotHidden(entry.name)) || this.excluded(entry.name))) continue;
      if (!entry.dir && path === this.scrollTo) {
        this.treeScroll.scroll_to_item(out.length);
        this.scrollTo = null;
      }
      out.push(this.row(path, entry.name, entry.dir, open, depth, t));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  panelReveal(cx) {
    // Contract: Changes sends a repo-relative path for the active space and machine.
    const req = shared(REVEAL);
    if (!req?.path || req.ts === this.revealSeen || spaces().find(s => s.active)?.id !== req.space) return;
    this.revealSeen = req.ts;
    cx.timer.after(0, acx => {
      if (shared(REVEAL)?.ts !== req.ts || spaces().find(s => s.active)?.id !== req.space) return;
      setShared(REVEAL, null);
      const focus = location(), loc = this.panelLocation(focus);
      const full = pathBase(req.root) + req.path;
      const base = loc?.cwd && pathBase(loc.cwd);
      let path = req.path;
      if (base && loc.space === req.space && (loc.on ?? null) === req.on && full.startsWith(base)) {
        path = full.slice(base.length);
      } else {
        this.revealLocation = { from: locationKey(focus), to: { cwd: req.root, on: req.on, space: req.space } };
      }
      if (this.context?.key !== locationKey(this.panelLocation())) this.refresh(acx);
      const context = this.context;
      const reveal = this.revealed = { path, visible: new Set() };
      if (this.searching) this.toggleSearch(false, acx);
      if (this.query || this.search.value()) this.clearFilter(acx);
      acx.spawn(async acx => {
        const live = () => this.revealed === reveal && this.current(context);
        try {
          let parent = "";
          const parts = path.split("/");
          for (const [index, name] of parts.entries()) {
            const dir = index < parts.length - 1;
            const contains = () => this.entries.get(parent)?.some(entry => entry.name === name && entry.dir === dir);
            if (!contains()) await this.loadFolder(parent, context);
            if (!live()) return;
            if (!contains()) throw new Error("The file is missing or outside the file tree's listing limits.");
            const entryPath = parent ? `${parent}/${name}` : name;
            reveal.visible.add(entryPath);
            if (dir) this.folders.add(entryPath);
            parent = entryPath;
          }
          this.file = path;
          this.scrollTo = path;
        } catch (e) {
          if (!live()) return;
          this.revealed = null;
          notify({ title: "Go to File", body: String(e.message ?? e), level: "warning" });
        }
        acx.notify();
      });
    });
  }

  // A change made from the menu: after a rename or delete, open folders, the marked file and the filter's list
  // follow; a new file or folder gets its parents opened, and a new file opens. Then a reload (another machine's
  // folder has no watch).
  panelChanges(cx) {
    const list = changesSince(this.changed);
    if (!list.length) return;
    this.changed = list.at(-1).ts;
    cx.timer.after(0, acx => {
      const base = `${String(this.root).replace(/\/+$/, "")}/`;
      for (const c of list) {
        if (c.on !== (this.on ?? null) || !(c.made ?? c.from).startsWith(base)) continue;
        if (c.made) {
          const rel = c.made.slice(base.length), parts = rel.split("/");
          for (let i = 1; i < parts.length; i++) this.folders.add(parts.slice(0, i).join("/"));
          if (!c.dir) { if (this.all) this.all = { ...this.all, paths: [...this.all.paths, rel] }; this.pick(rel, acx); }
          continue;
        }
        // The new relative path; null: it was under a deleted one.
        const map = p => { const full = moved(base + p, c); return full === undefined ? p : full === null ? null : full.slice(base.length); };
        const keep = p => p !== null;
        this.folders = new Set([...this.folders].map(map).filter(keep));
        this.entries = new Map([...this.entries].map(([p, e]) => [p && map(p), e]).filter(([p]) => keep(p)));
        if (this.file) this.file = map(this.file);
        this.cursor = null;
        if (this.all) this.all = { ...this.all, paths: this.all.paths.map(map).filter(keep) };
      }
      this.refresh(acx);
      if (this.searching) this.finder.run(acx);
      acx.notify();
    });
  }

  // A tab closed with unsaved edits: the app can't be stopped from closing it, so a dialog (this mod) gets the
  // edits in its props and asks whether to write them. Switching files in the tab still saves without asking.
  // ponytail: on app quit the dialog can't show and the edits are lost; save on quit if that matters.
  close() {
    this.finder?.hide();
    this.fileTab?.close();
  }

  // The dialog: Save writes the edits (only if the file is still what the tab read), Don't save / Esc drops them.
  saveDialog(t) {
    const p = props(), u = p.unsaved;
    const save = (cx) => {
      if (this.saving) return;
      this.saving = true; this.saveError = null; cx.notify();
      cx.spawn(async cx => {
        try { await writeTextFile(u.path, u.text, u.expected); closeOverlay(p.overlay); }
        catch (e) { this.saveError = `Not saved: ${e}`; }
        this.saving = false; cx.notify();
      });
    };
    const btn = (id, label, primary, act) => h_flex().id(id).h(30).px(14).items_center().rounded(7).border_1().cursor_pointer()
      .border_color(primary ? t.accent : t.border).when(primary, el => el.bg(t.accent).text_color(t.background))
      .hover(s => s.opacity(0.88)).on_click((_e, cx) => act(cx)).child(label);
    return v_flex().id("files-unsaved").size_full().p(16).gap(10).bg(t.background).text_color(t.foreground).text_size(13)
      .child(div().font_semibold().text_size(14).child(`Save changes to ${u.path.split("/").pop()}?`))
      .child(div().text_size(12).text_color(t.dim).truncate().child(u.path))
      .when(Boolean(this.saveError), el => el.child(div().text_size(12).text_color(t.ansi1).child(this.saveError)))
      .child(h_flex().flex_1().items_end().justify_end().gap(8)
        .child(btn("files-unsaved-drop", "Don't save", false, () => closeOverlay(p.overlay)))
        .child(btn("files-unsaved-save", this.saving ? "Saving…" : "Save", true, save)));
  }

  render(cx) {
    const t = theme();
    if (this.copyMenu) return this.copyMenu.render();
    if (this.fileDialog) return this.fileDialog.render(cx);
    if (props()?.unsaved) return this.saveDialog(t);
    if (this.fileTab) return this.fileTab.render(cx);
    const k = locationKey(this.panelLocation());
    if (k !== null && k !== this.context?.key) this.refresh(cx);
    this.panelChanges(cx);
    this.panelReveal(cx);
    return v_flex().id("files").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      // The panel's bottom edge, for the right-click menu (copy.js); no redraw.
      .on_mouse_move(e => { if (e.bounds) this.floor = this.finder.floor = e.bounds.y + e.bounds.height; })
      .on_mouse_down("back", () => navigate(spaces().find(s => s.active)?.id, -1))
      .on_mouse_down("forward", () => navigate(spaces().find(s => s.active)?.id, 1))
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        // Files | Search: a segmented switch between the tree and the search in files (search.js).
        .child(h_flex().flex_none().gap(2).ml(-8)
          .children([["files", "folder", "Files", "The file tree", false], ["search", "search", "Search", "Search in files: text in every file under this folder (match case, whole word, regex, Include / Exclude)", true]]
            .map(([id, icon, label, tip, on]) => h_flex().id(`files-mode-${id}`).h(24).px(8).gap(6).items_center().rounded(6).text_size(12)
              .tooltip(tip).when(this.searching === on, el => el.bg(t.selected).text_color(t.foreground).font_semibold())
              .when(this.searching !== on, el => el.cursor_pointer().text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => this.toggleSearch(on, cx)))
              .child(svg(`mods/files-copy/${icon}.svg`).size(13).flex_none()).child(label))))
        // A right click on the folder's name: the menu for the folder itself (a new file or folder at the top level).
        .child(div().id("files-root").flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim)
          .on_mouse_down("right", e => { if (this.root) copyMenu(this.root, this.root.replace(/\/+$/, ""), this.on, e.position, true); })
          .child(this.root?.split(/[\\/]/).pop() ?? "")))
      .when(this.searching, el => el.child(this.finder.render(cx, cx => this.toggleSearch(false, cx))))
      .when(!this.searching, el => el.child(h_flex().px(8).pt(8).gap(6).flex_none().items_center().child(div().id("files-search").flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(7).border_1().border_color(t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_key_down((e, cx) => {
          if (e.keystroke === "escape") return this.clearFilter(cx);
          if (e.key === "up" || e.key === "down") { this.filterArrow(e.key === "down" ? 1 : -1, cx); cx.stop_propagation(); }
        })
        .child(Input.new(this.search).flex_1().h_full().text_size(12).text_color(t.foreground))
        .when(Boolean(this.query), el => el.child(div().id("files-search-clear").size(18).flex_none().flex().items_center().justify_center().rounded(4)
          .cursor_pointer().text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Clear filter (Esc)")
          .on_click((_e, cx) => this.clearFilter(cx)).child(svg("mods/files-copy/close.svg").size(10)))))
        // Filter options: dot files and hide masks, in a section under the field.
        .child(div().id("files-settings").size(28).flex_none().flex().items_center().justify_center().rounded(7).border_1().cursor_pointer()
          .border_color(this.masksOpen ? t.input : t.border).hover(s => s.bg(t.hover).text_color(t.foreground))
          .text_color(this.masksOpen || this.hidden || this.masks().length ? t.foreground : t.dim).when(this.masksOpen, el => el.bg(t.hover))
          .tooltip("Filter options")
          .on_click((_e, cx) => { this.masksOpen = !this.masksOpen; if (this.masksOpen) this.masksInput.set_value(this.masks().join(", ")); cx.notify(); })
          .child(svg("mods/files-copy/options.svg").size(14)))))
      // A raised card, so the options don't read as tree rows.
      .when(this.masksOpen && !this.searching, el => el.child(div().px(8).pt(6).flex_none().child(v_flex().p(6).gap(6).rounded(8).border_1().border_color(t.border).bg(t.raised)
        .child(div().id("files-masks-field").h(28).px(8).flex().items_center().gap(6).rounded(7).border_1().border_color(t.border).bg(t.background).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_key_down((e, cx) => { if (e.keystroke === "escape") { this.masksOpen = false; cx.notify(); cx.stop_propagation(); } })
          .child(div().flex_none().text_size(11).text_color(t.dim).child("Exclude"))
          .child(Input.new(this.masksInput).flex_1().h_full().text_size(12).text_color(t.foreground)))
        .child(h_flex().id("files-hidden").h(24).px(6).gap(8).items_center().rounded(5).cursor_pointer().text_size(12).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { this.hidden = !this.hidden; try { localStorage.setItem("files-copy.hidden", this.hidden ? "1" : "0"); } catch {} cx.notify(); })
          .child(div().size(14).flex_none().flex().items_center().justify_center().rounded(3).border_1().text_size(10)
            .border_color(this.hidden ? t.accent : t.input).when(this.hidden, d => d.bg(t.accent).text_color(t.accent_foreground)).child(this.hidden ? "✓" : ""))
          .child("Show hidden files")))))
      .when(!this.searching, el => el.child(this.query ? this.filterView(t) : v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.treeScroll).p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))));
  }

  // A folder in the filtered tree: close it (its files leave the ↑/↓ order) or open it again.
  toggleShut(path, cx) {
    if (!this.shut.delete(path)) this.shut.add(path);
    if (this.cursor && this.shut.has(path) && this.cursor.startsWith(`${path}/`)) this.cursor = null;
    cx.notify();
  }
  filterChanged(cx) {
    const query = this.search.value().trim().toLowerCase();
    if (query !== this.query) this.shut = new Set();
    this.query = query; this.cursor = null;
    if (this.query && !this.all && !this.listing) this.loadAll(this.context, cx);
    cx.notify();
  }
  // ↑/↓ in the filter: with no file highlighted, ↑ brings back an older filter and ↓ a newer one; past the newest, ↓
  // goes into the matching files. ↑ on the first file returns to the field.
  filterArrow(dir, cx) {
    const n = this.query ? this.order.length : 0, at = n ? this.order.findIndex(o => o.path === this.cursor) : -1;
    if (at < 0) {
      const q = this.history.step(dir, this.search.value());
      if (q !== null) {
        this.search.set_value(q); this.search.set_selected_range({ start: q.length, end: q.length });
        this.filterChanged(cx);
        return;
      }
      if (dir < 0 || !n) return;
    } else if (at === 0 && dir < 0) { this.cursor = null; cx.notify(); return; }
    const next = this.order[(at + dir + n) % n];
    this.cursor = next.path; this.filterScroll.scroll_to_item(next.index); cx.notify();
  }
  clearFilter(cx) { this.search.set_value(""); this.query = ""; this.cursor = null; this.shut = new Set(); cx.notify(); }
  // The panel's body: the tree (and its filter) or the search in files, for the panel's folder.
  toggleSearch(on, cx) {
    this.searching = on;
    if (on && this.root) this.finder.show(this.root, this.on, cx); else this.finder.hide();
    cx.notify();
  }

  filterView(t) {
    const note = (text) => div().p(8).text_size(11).text_color(t.dim).child(text);
    if (!this.all) return v_flex().flex_1().child(note(this.error || "Loading file list…"));
    const f = this.filterTree();
    this.order = []; // refilled by filteredRows, in the order shown
    return v_flex().id("files-filtered").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.filterScroll).p(6).children(this.filteredRows(f.root, "", 0, [], t))
      .when(!f.count, el => el.child(note("No matching files")))
      .when(f.limited, el => el.child(note(`First ${MATCHES} matches shown`)))
      .when(this.all.capped, el => el.child(note(`Searched the first ${ALL.toLocaleString("en")} files`)));
  }
}
