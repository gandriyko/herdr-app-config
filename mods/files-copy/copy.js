// Right-click menu on a file or folder: opens it in its default app, shows its diff (wb-diff) or shows it in the file
// manager, sends it to the space's agent, makes a new file or folder, duplicates it, renames it, moves it to the Trash (these ask in a dialog, fileops.js), or copies
// its name, relative or full path (sub-items of Copy).
// A popup of this same mod with props { copy }. ↑/↓ move, Enter runs, hovering Copy (or → / ←) shows its sub-menu beside it, Esc closes.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { openOverlay, closeOverlay, theme, window, exec, notify, spaces, panes, run, setShared, readTextFile, appHome } from "herdr";
import { openFileDialog, duplicate } from "./fileops.js";
import { pasteToAgent } from "./markdown.js";

const ROW = 31, SEP = 9, PAD = 12, WIDTH = 220, SUB = 160; // PAD: a card's padding and border
// The system's "open with the default app" program. Linux: in the background, as xdg-open may wait for the app to exit.
const OPENERS = {
  macos: 'open "$1"',
  linux: 'command -v xdg-open >/dev/null || { echo "xdg-open is not installed" >&2; exit 127; }; xdg-open "$1" >/dev/null 2>&1 &',
};

// This system's key in OPENERS; null where a file can't be opened (another machine's, Windows).
export function opener(on) {
  const platform = window()?.platform;
  return !on && OPENERS[platform] ? platform : null;
}

// The file manager with the item selected (macOS), or its folder (Linux).
const REVEALERS = {
  macos: 'open -R "$1"',
  linux: 'command -v xdg-open >/dev/null || { echo "xdg-open is not installed" >&2; exit 127; }; xdg-open "$(dirname "$1")" >/dev/null 2>&1 &',
};

// Opens a full local path in its default app; a failure posts a notification. Call from a task (cx.spawn).
export async function openExternal(path, scripts = OPENERS) {
  const platform = opener();
  if (!platform) return;
  try {
    const r = await exec("sh", ["-c", scripts[platform], "files-open", path], { timeout: 10000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `exit code ${r.code}`);
  } catch (e) { notify({ title: "Cannot open the file", body: String(e), level: "error" }); }
}

// The file's diff against HEAD in wb-diff's tab for this space, one per space as the Changes panel keeps it.
// git: { top, status, fresh }. Call from a task. wb-diff may be absent.
async function openDiff(full, on, git) {
  if (!await readTextFile(`${appHome()}/mods/wb-diff/mod.json`).catch(() => null)) {
    notify({ title: "wb-diff isn't installed", body: "Copy mods/wb-diff to see diffs", level: "warning" });
    return;
  }
  const space = spaces().find(s => s.active), ids = new Set((space?.tabs ?? []).map(t => t.id));
  const path = full.slice(git.top.length + 1), name = path.split("/").pop(), ts = Date.now();
  // The file's added and removed line counts, as the request's list carries them: they change with the file, so
  // wb-diff loads it again. An untracked file is compared with nothing (git then exits 1).
  const stat = await exec("git", ["--no-optional-locks", "diff", "--numstat", "--no-renames", ...(git.fresh ? ["--no-index", "--", "/dev/null", path] : ["HEAD", "--", path])], { cwd: git.top, on, timeout: 10000 }).catch(() => null);
  const [add, del] = (stat?.stdout ?? "").split("\t").map(n => Number(n) || 0);
  const req = { space: space?.id ?? null, root: git.top, on, path, against: "HEAD", status: git.status, fresh: git.fresh, files: [[path, git.status, git.fresh ? 1 : 0, add ?? 0, del ?? 0]], ts };
  const existing = panes().find(p => p.mod === "wb-diff" && ids.has(p.tab));
  setShared("wb.diff.request", req); // contract: read by wb-diff (the Changes panel writes it too)
  if (existing) { run("tab.select", { id: existing.tab }); run("tab.rename", { id: existing.tab, name }); }
  else run("tab.new", { name, mod: "wb-diff", props: req, space: space?.id ?? undefined });
}

// root: the folder `path` is relative to (path === root: the root itself); an absolute `path` outside it has no relative
// form, and nothing is changed there from here. on: the files' machine; another machine's file can't be opened or
// trashed here. at: the press's window position. floor: the panel's bottom edge in the window, when known. git: { top, status, fresh } of a changed file, for Show Diff.
export function copyMenu(root, path, on, at, dir = false, git = null, floor = null) {
  const base = String(root ?? "").replace(/\/+$/, "");
  const full = path.startsWith("/") ? path : `${base}/${path}`;
  const rel = full.startsWith(`${base}/`) ? full.slice(base.length + 1) : null;
  const local = Boolean(opener(on)), writes = Boolean(on) || window()?.platform !== "windows";
  const copy = { full, rel, name: full.split("/").pop(), dir, on: on ?? null, git,
    opens: local, makes: writes && (rel !== null || full === base), renames: writes && rel !== null, trashes: local && rel !== null };
  const items = menuItems(copy);
  // The popup holds both cards, the menu and the sub-menu beside it, so it has no frame of the app's (the room around
  // them stays transparent). The sub-menu goes left when it fits there (the panel is usually at the window's right
  // edge, and the window's width isn't known here), else right; its bottom is the menu's, next to Copy, the last item,
  // so the popup is no taller than the menu. A menu that doesn't fit below the press opens upwards from it (the
  // window's height isn't known either: the panel's bottom stands for it).
  const left = at.x >= SUB;
  const height = items.length * ROW + items.filter(i => i.sep).length * SEP + PAD;
  const up = floor !== null && at.y + height > floor && at.y >= height;
  openOverlay({ mod: "files-copy", kind: "popup", frame: "none", width: WIDTH + SUB, height,
    at: { x: left ? at.x - SUB : at.x, y: up ? at.y - height : at.y }, props: { copy, left } });
}

// kind: "open" | "diff" | "reveal" | "agent" | "duplicate" | "newfile" | "newfolder" | "rename" | "delete" | "sub" (opens `sub`) | "copy";
// value: the path to act on or the text to copy; sep: a line above (between groups).
function menuItems({ full, rel, name, git, opens, makes, renames, trashes }) {
  const groups = [
    [opens && { label: "Open", icon: "expand", kind: "open", value: full },
      git && { label: "Show Diff", icon: "columns", kind: "diff", value: full },
      opens && { label: window()?.platform === "macos" ? "Reveal in Finder" : "Show in File Manager", icon: "folder", kind: "reveal", value: full },
      { label: "Send to Agent", icon: "send", kind: "agent", value: full }],
    [makes && { label: "New File…", icon: "file", kind: "newfile", value: full },
      makes && { label: "New Folder…", icon: "folder", kind: "newfolder", value: full }],
    [renames && { label: "Rename…", icon: "square-pen", kind: "rename", value: full },
      renames && { label: "Duplicate", icon: "duplicate", kind: "duplicate", value: full },
      trashes && { label: "Move to Trash…", icon: "trash", kind: "delete", value: full }],
    [{ label: "Copy", icon: "md-copy", kind: "sub", sub: [
      { label: "Name", kind: "copy", value: name },
      rel !== null && { label: "Relative path", kind: "copy", value: rel },
      { label: "Full path", kind: "copy", value: full },
    ].filter(Boolean) }],
  ].map(g => g.filter(Boolean)).filter(g => g.length);
  return groups.flatMap((g, i) => g.map((item, k) => ({ ...item, sep: i > 0 && k === 0 })));
}

export class CopyMenu {
  constructor(p, cx) {
    this.overlay = p.overlay; this.copy = p.copy; this.left = p.left;
    this.items = menuItems(p.copy);
    this.at = 0; this.open = false; this.subAt = -1; // subAt: the sub-menu's highlighted row, -1: the keys are in the menu
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  sub() { return this.items.find(i => i.sub).sub; }

  choose(item, cx) {
    if (!item) return;
    const { kind, value } = item, { full, name, dir, on, git } = this.copy;
    if (kind === "sub") { this.open = true; this.subAt = 0; cx.notify(); return; }
    if (kind === "copy") { cx.write_to_clipboard(value); closeOverlay(this.overlay); return; }
    if (kind === "agent") {
      // `@path ` into the agent's input, not submitted; the full path, as the agent may sit in another folder.
      const path = dir ? `${full}/` : full;
      let closed = false;
      const close = () => { closed = true; closeOverlay(this.overlay); };
      pasteToAgent(/\s/.test(path) ? `@"${path}" ` : `@${path} `, cx, close);
      if (!closed) close();
      return;
    }
    if (kind === "rename" || kind === "delete") { closeOverlay(this.overlay); openFileDialog({ kind, full, name, dir, on }); return; }
    if (kind === "newfile" || kind === "newfolder") {
      // On a folder: inside it; on a file: beside it.
      const parent = dir ? full : full.slice(0, full.lastIndexOf("/"));
      closeOverlay(this.overlay);
      openFileDialog({ kind, full: parent, name: "", dir: true, on });
      return;
    }
    if (this.busy) return;
    this.busy = true;
    // Closed after the program returns: a closed view's task never finishes.
    cx.spawn(async () => {
      if (kind === "diff") await openDiff(full, on, git);
      else if (kind === "duplicate") await duplicate({ full, name, dir, on });
      else await openExternal(full, kind === "reveal" ? REVEALERS : OPENERS);
      closeOverlay(this.overlay);
    });
  }

  key(e, cx) {
    const sub = this.sub(), inSub = this.open && this.subAt >= 0, n = inSub ? sub.length : this.items.length;
    const into = this.left ? "left" : "right", back = this.left ? "right" : "left";
    if (e.key === "down" || e.key === "up") {
      const step = e.key === "down" ? 1 : n - 1;
      if (inSub) this.subAt = (this.subAt + step) % n; else { this.at = (this.at + step) % n; this.open = false; }
    } else if (e.key === "enter") this.choose(inSub ? sub[this.subAt] : this.items[this.at], cx);
    else if (e.key === into && !inSub && this.items[this.at].sub) { this.open = true; this.subAt = 0; }
    else if (e.key === back && this.open) { this.open = false; this.subAt = -1; }
    else if (e.key === "escape") closeOverlay(this.overlay);
    else return;
    cx.notify();
  }

  render() {
    const t = theme();
    const card = width => v_flex().flex_none().w(width).p(5).bg(t.popover).border_1().border_color(t.border).rounded(10)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_mouse_down("right", (_e, cx) => cx.stop_propagation());
    const row = (id, item, active, over) => h_flex().id(id).h(ROW).flex_none().px(8).gap(9).items_center().rounded(7).cursor_pointer()
      .when(item.kind === "delete", el => el.text_color(t.ansi1))
      .when(active, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).when(Boolean(item.value), el => el.tooltip(item.value ?? ""))
      .on_hover((on, cx) => { if (on) { over(); cx.notify(); } })
      .on_click((_e, cx) => this.choose(item, cx))
      .when(Boolean(item.icon), el => el.child(svg(`mods/files-copy/${item.icon}.svg`).size(14).flex_none().text_color(item.kind === "delete" ? t.ansi1 : t.muted)))
      .child(div().flex_1().child(item.label))
      .when(item.kind === "sub", el => el.child(svg(`mods/files-copy/chevron-${this.left ? "left" : "right"}.svg`).size(12).flex_none().text_color(t.dim)));
    const menu = card(WIDTH).children(this.items.map((item, i) => v_flex().flex_none()
      .when(Boolean(item.sep), el => el.child(div().h(1).mx(6).my(4).bg(t.border)))
      .child(row(`files-copy-${i}`, item, i === this.at, () => { this.at = i; this.open = Boolean(item.sub); this.subAt = -1; }))));
    const side = v_flex().flex_none().w(SUB).h_full().justify_end()
      .when(this.open, el => el.child(card(SUB).children(this.sub().map((item, i) => row(`files-copy-sub-${i}`, item, i === this.subAt, () => { this.subAt = i; })))));
    // A press on the transparent room around the cards is a press beside the menu.
    return h_flex().id("files-copy-menu").track_focus(this.handle).size_full().items_start().text_color(t.foreground).text_size(12.8)
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_down("left", () => closeOverlay(this.overlay)).on_mouse_down("right", () => closeOverlay(this.overlay))
      .children(this.left ? [side, menu] : [menu, side]);
  }
}
