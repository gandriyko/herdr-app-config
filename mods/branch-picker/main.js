import { DictationInputs } from "./dictation-input.js";
// Branch picker behind the status bar's branch (status-copy): all local branches in a tree
// (groups by their `prefix/`), pinned and recently checked-out ones on top, a filter
// box. A click runs `git checkout` and nothing else — spaces, tabs and terminals
// never move. Branches that were deleted (after their merge) drop out of the
// pinned and recent lists by themselves.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, Scrollbar } from "gpui-base";
import { props, closeOverlay, theme, spaces, panes, exec, setShared, notify, appHome } from "herdr";
import * as fs from "fs/promises";

// Pins, recents (per repo) and collapsed groups live in a file of our own: localStorage is per mod copy, and
// every popup is a new copy, so it forgot them between openings.
// ponytail: last 50 repos per map; one popup at a time, so read on open and write on change is enough.
const stateDir = () => `${appHome()}/data/branch-picker`;
async function readState() {
  try { return JSON.parse(await fs.readFile(`${stateDir()}/state.json`, "utf8")); } catch { return {}; }
}
async function writeState(s) {
  const trim = (m) => Object.fromEntries(Object.entries(m ?? {}).slice(-50));
  try {
    await fs.mkdir(stateDir(), { recursive: true });
    await fs.writeFile(`${stateDir()}/state.json`, JSON.stringify({ ...s, pins: trim(s.pins), recents: trim(s.recents) }));
  } catch {}
}

// Where a space works now: its focused terminal's folder, else the first known one.
function place(sp, ps) {
  const tabs = new Set((sp?.tabs ?? []).map(c => c.id));
  return ps.find(p => p.focused && tabs.has(p.tab))?.cwd
    ?? ps.find(p => tabs.has(p.tab) && p.cwd)?.cwd ?? sp?.folder ?? null;
}

const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
const FETCH_EVERY = 5 * 60 * 1000;
const ROWS_MAX = 100; // branches drawn per section (Local, Remote); the rest are reached by the filter
// The rows up to the n-th branch row, and how many branch rows were left out.
function capRows(rows, n) {
  let k = 0;
  const i = rows.findIndex(r => r.kind === "row" && ++k > n);
  return i < 0 ? [rows, 0] : [rows.slice(0, i), rows.slice(i).filter(r => r.kind === "row").length];
}
const ago = (s) => {
  const d = Date.now() / 1000 - s;
  return d < 3600 ? `${Math.max(1, Math.round(d / 60))}m` : d < 86400 ? `${Math.round(d / 3600)}h` : d < 86400 * 60 ? `${Math.round(d / 86400)}d` : `${Math.round(d / 86400 / 30)}mo`;
};

export default class BranchPicker extends View {
  init(_props, cx) {
    this.dictation = new DictationInputs("branch-picker", cx);
    const sp = spaces().find(s => s.id === props()?.space) ?? spaces().find(s => s.active);
    this.on = sp?.machine ?? null;
    this.folder = place(sp, panes());
    this.repoName = "";
    this.branches = undefined; // undefined: loading; then [{ name, at }]
    this.current = null;
    this.recents = [];
    this.recentKey = null;
    this.error = "";
    this.busy = "";
    this.dirty = null; // { b, files }: asking what to do with uncommitted changes
    this.text = "";
    this.at = 0;
    this.pins = [];
    this.state = {};
    this.collapsed = new Set();
    this.input = this.dictation.input({ placeholder: "filter branches" });
    this.input.on("change", (_e, cx) => { this.text = this.input.value();
      // A typed filter puts the cursor on the first match that can be checked out, not on the current branch.
      const p = this.pickable();
      this.at = this.text.trim() && p.length > 1 && p[0].name === this.current ? 1 : 0;
      cx.notify(); });
    this.input.on("submit", (_e, cx) => this.pick(this.pickable()[this.at], cx));
    this.inputFocused = true;
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    this.handle = cx.focus_handle();
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    cx.spawn(async (cx) => {
      this.state = await readState();
      this.collapsed = new Set(this.state.collapsed ?? []);
      await this.load(); cx.notify(); await this.fetchIfStale(cx);
    });
  }

  // `git fetch` in the background when the repo's last fetch (any: this picker, a terminal, an IDE) is over 5 minutes
  // old, then the list and ↓N are read again. The time is FETCH_HEAD's mtime, which every fetch rewrites; no file
  // means never fetched. (localStorage is per mod copy and each popup is a new copy, so it can't keep the date.)
  async fetchIfStale(cx) {
    if (!this.recentKey) return;
    const st = await exec("sh", ["-c", 'f=$(git rev-parse --git-path FETCH_HEAD) && { stat -f %m "$f" 2>/dev/null || stat -c %Y "$f"; }'],
      { cwd: this.folder, on: this.on, timeout: 10000 }).catch(() => null);
    const last = st?.code === 0 ? Number(st.stdout.trim()) * 1000 || 0 : 0;
    if (Date.now() - last < FETCH_EVERY) return;
    this.fetching = true; cx.notify();
    const r = await exec("git", ["fetch", "--quiet"], { cwd: this.folder, on: this.on, timeout: 60000 }).catch(() => null);
    this.fetching = false;
    if (r?.code === 0 && !this.busy) await this.load();
    cx.notify();
  }

  close() {
    this.dictation?.clear();
    closeOverlay(props()?.overlay);
  }

  async load() {
    if (!this.folder) { this.branches = []; this.error = "This space has no folder to ask."; return; }
    try {
      const top = await exec("git", [...READ, "rev-parse", "--show-toplevel", "--show-prefix"], { cwd: this.folder, on: this.on });
      if (top.code !== 0) { this.branches = []; this.error = `${this.folder} is not in a git repository.`; return; }
      const lines = top.stdout.split("\n");
      const rootRaw = (lines[0] ?? "").trim();
      const prefix = (lines[1] ?? "").trim();
      this.root = rootRaw;
      this.repoName = rootRaw.replace(/\/+$/, "").split("/").pop();
      this.inSub = Boolean(prefix.trim());
      const head = await exec("git", [...READ, "status", "--porcelain=v2", "--branch"], { cwd: this.folder, on: this.on });
      this.upstream = null; this.behind = 0;
      for (const line of head.stdout.split("\n")) {
        if (line.startsWith("# branch.head ")) this.current = line.slice(14);
        else if (line.startsWith("# branch.upstream ")) this.upstream = line.slice(18);
        else if (line.startsWith("# branch.ab ")) this.behind = Math.abs(Number(line.split(" ")[3]) || 0); // as of the last fetch
      }
      const fmt = "--format=%(refname:short)%09%(committerdate:unix)";
      const local = await exec("git", [...READ, "for-each-ref", fmt, "refs/heads"], { cwd: this.folder, on: this.on });
      const list = local.stdout.split("\n").filter(Boolean)
        .map(l => { const [name, at] = l.split("\t"); return { name, at: Number(at) || 0 }; })
        .sort((a, b) => b.at - a.at);
      // Remote branches with no local one, newest first (checkout makes a local branch tracking it). All are kept
      // for the filter; rows() draws the first 100.
      const known = new Set(list.map(b => b.name));
      const rem = await exec("git", [...READ, "for-each-ref", "--sort=-committerdate", fmt, "refs/remotes"], { cwd: this.folder, on: this.on });
      const seen = new Set();
      this.remoteBranches = rem.stdout.split("\n").filter(Boolean).map(l => {
        const [remote, at] = l.split("\t");
        return { name: remote.slice(remote.indexOf("/") + 1), remote, at: Number(at) || 0 };
      }).filter(b => b.remote.includes("/") && b.name !== "HEAD" && !known.has(b.name) && !seen.has(b.name) && seen.add(b.name)).slice(0, 2000); // ponytail: the newest 2000 are searchable
      this.branches = list;
      // Pins and recents live per repo; a branch deleted after its merge leaves both lists with it.
      const key = JSON.stringify([this.on, rootRaw]);
      this.recentKey = key;
      const s = this.state;
      this.pins = (s.pins?.[key] ?? []).filter(n => known.has(n));
      this.recents = (s.recents?.[key] ?? []).filter(n => known.has(n));
      if ((s.pins?.[key]?.length ?? 0) !== this.pins.length || (s.recents?.[key]?.length ?? 0) !== this.recents.length) this.save();
    } catch (e) {
      this.branches = [];
      this.error = String(e?.message ?? e);
    }
  }

  // Rows to draw: the current branch first, the pinned section (filtered), the recent section (unfiltered),
  // then a tree of the rest.
  rows() {
    const f = this.text.trim().toLowerCase();
    const cur = this.current;
    const all = (this.branches ?? []).filter(b => b.name !== cur);
    const match = (b) => !f || b.name.toLowerCase().includes(f);
    const pinned = new Set(this.pins);
    const inRecents = new Set(this.recents);
    const out = [];
    const curB = (this.branches ?? []).find(b => b.name === cur);
    if (curB && match(curB)) {
      out.push({ kind: "head", label: "Local" });
      out.push({ kind: "row", b: curB, depth: 0 });
    }
    const pin = this.pins.map(n => all.find(b => b.name === n)).filter(b => b && match(b));
    if (pin.length) {
      out.push({ kind: "head", label: "Pinned" });
      for (const b of pin) out.push({ kind: "row", b, depth: 0 });
    }
    if (!f && this.recents.length) {
      const rec = this.recents.filter(n => !pinned.has(n)).map(n => all.find(b => b.name === n)).filter(Boolean);
      if (rec.length) {
        out.push({ kind: "head", label: "Recent" });
        for (const b of rec) out.push({ kind: "row", b, depth: 0 });
      }
    }
    const rest = all.filter(b => !pinned.has(b.name) && (f || !inRecents.has(b.name)) && match(b));
    const tops = rest.filter(b => !b.name.includes("/"));
    for (const b of tops) out.push({ kind: "row", b, depth: 0 });
    const groups = {};
    for (const b of rest) if (b.name.includes("/")) {
      const g = b.name.slice(0, b.name.indexOf("/"));
      (groups[g] ??= []).push(b);
    }
    for (const g of Object.keys(groups).sort()) {
      const open = Boolean(f) || !this.collapsed.has(g);
      out.push({ kind: "group", g, count: groups[g].length, open });
      if (open) for (const b of groups[g]) out.push({ kind: "row", b, depth: 1, rest: b.name.slice(g.length + 1) });
    }
    // ponytail: every row is a full element tree, and thousands of them overran the host's render
    // deadline ("interrupted"). Cap and ask to filter; uniform_list + on_item_click if scrolling them all matters.
    // Local and Remote are capped apart (100 branches each), so the Remote group always shows below the local ones.
    const [shown, hidden] = capRows(out, ROWS_MAX);
    if (hidden) shown.push({ kind: "more", n: hidden });
    const remote = (this.remoteBranches ?? []).filter(match);
    const [rem, remHidden] = capRows(remote.map(b => ({ kind: "row", b, depth: 0 })), ROWS_MAX);
    if (rem.length) shown.push({ kind: "head", label: "Remote" }, ...rem);
    if (remHidden) shown.push({ kind: "more", n: remHidden });
    shown.hidden = hidden + remHidden;
    return shown;
  }

  // Keyboard targets: every branch row, the current one too (the cursor starts there; ↵ on it does nothing).
  pickable() {
    return this.rows().filter(r => r.kind === "row").map(r => r.b);
  }

  toggle(g, cx) {
    if (this.collapsed.has(g)) this.collapsed.delete(g); else this.collapsed.add(g);
    this.save();
    cx.notify();
  }

  // Pin or unpin a local branch; pinned ones stay on top until unpinned or deleted.
  togglePin(name, cx) {
    cx.stop_propagation();
    this.pins = this.pins.includes(name) ? this.pins.filter(n => n !== name) : [...this.pins, name];
    this.save();
    cx.notify();
  }

  // This repo's pins and recents and the collapsed groups into state.json (moved to the end: newest repo kept).
  save() {
    const s = this.state, k = this.recentKey;
    if (k) for (const [m, v] of [["pins", this.pins], ["recents", this.recents]]) {
      s[m] ??= {}; delete s[m][k];
      if (v.length) s[m][k] = v;
    }
    s.collapsed = [...this.collapsed];
    return writeState(s);
  }

  git(args) {
    return exec("git", args, { cwd: this.folder, on: this.on });
  }

  fail(r, fallback) {
    const lines = (r.stderr || r.stdout || "").trim().split("\n").filter(Boolean);
    return lines.slice(0, 5).join("\n") || fallback;
  }

  // The row's copy button: the full branch name to the clipboard, a check mark for a moment.
  copy(name, cx) {
    cx.stop_propagation();
    cx.write_to_clipboard(name);
    this.copied = name;
    this.copyReset?.cancel();
    this.copyReset = cx.timer.after(1200, (cx) => { if (this.copied === name) this.copied = null; cx.notify(); });
    cx.notify();
  }

  // A click: if tracked files have uncommitted changes, ask what to do first.
  pick(b, cx) {
    if (!b || this.busy || b.name === this.current) return;
    this.busy = b.name;
    this.error = "";
    this.dirty = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const st = await this.git([...READ, "status", "--porcelain", "-uno"]);
        const files = st.code === 0 ? st.stdout.split("\n").filter(Boolean).map(l => l.slice(3)) : [];
        if (files.length) {
          this.busy = "";
          this.dirty = { b, files };
          cx.notify();
          return;
        }
        await this.switchTo(b, false, cx);
      } catch (e) {
        this.busy = "";
        this.error = String(e?.message ?? e);
        cx.notify();
      }
    });
  }

  // Pull the current branch: fast-forward when it can; when it diverged, rebase the local commits on top (autostash);
  // a rebase that stops on a conflict is aborted, so nothing is left half done. The picker stays open.
  // fetch + merge/rebase @{u} instead of `git pull`: pull merges what FETCH_HEAD lists, and a fetch running at the
  // same time (fetchIfStale, an IDE's autofetch) appends to that file too → "Cannot fast-forward to multiple branches".
  pull(cx) {
    if (this.busy || !this.upstream) return;
    const msg = (r) => (r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" ");
    const git = (args) => exec("git", args, { cwd: this.folder, on: this.on, timeout: 180000 });
    this.busy = this.current; this.error = ""; cx.notify();
    cx.spawn(async (cx) => {
      try {
        const head = async () => (await git(["rev-parse", "HEAD"])).stdout.trim();
        const before = await head();
        let r = await git(["fetch", "--quiet"]);
        if (r.code !== 0) throw new Error(msg(r));
        r = await git(["merge", "--ff-only", "@{u}"]);
        if (r.code !== 0 && /not possible to fast-forward|diverg/i.test(msg(r))) {
          r = await git(["rebase", "--autostash", "@{u}"]);
          if (r.code !== 0) { const m = msg(r); await git(["rebase", "--abort"]).catch(() => null); throw new Error(`rebase stopped: ${m} · rebase aborted, nothing changed`); }
        } else if (r.code !== 0) throw new Error(msg(r));
        setShared("branch.switched", Date.now()); // the header chip and the other panels ask again. contract: read by status-copy
        notify({ title: `Pulled ${this.current}`, body: await this.pullSummary(git, before, await head()), level: "info" });
        await this.load();
      } catch (e) { this.error = `Pull failed: ${e?.message ?? e}`; }
      this.busy = ""; cx.notify();
    });
  }

  // "3 commits · 5 modified, 2 added, 1 deleted" instead of git's per-file list.
  async pullSummary(git, before, after) {
    if (!before || !after || before === after) return "Up to date";
    const [c, s] = await Promise.all([git(["rev-list", "--count", `${before}..${after}`]), git(["diff", "--name-status", before, after])]);
    const n = {};
    for (const l of s.stdout.split("\n")) if (l) n[l[0]] = (n[l[0]] ?? 0) + 1;
    const commits = +c.stdout.trim() || 0;
    const parts = [["M", "modified"], ["A", "added"], ["D", "deleted"], ["R", "renamed"]].filter(([k]) => n[k]).map(([k, w]) => `${n[k]} ${w}`);
    return `${commits} commit${commits === 1 ? "" : "s"} · ${parts.join(", ") || "no file changes"}`;
  }

  // mode: "plain" (carry the changes over, git refuses on conflict) or "stash".
  doSwitch(b, mode, cx) {
    if (this.busy) return;
    this.busy = b.name;
    this.error = "";
    this.dirty = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try { await this.switchTo(b, mode === "stash", cx); }
      catch (e) { this.busy = ""; this.error = String(e?.message ?? e); cx.notify(); }
    });
  }

  async switchTo(b, stash, cx) {
    // Only git's state moves, the window stays as it is.
    if (stash) {
      const s = await this.git(["stash", "push", "-m", `branch-picker: before switching to ${b.name}`]);
      if (s.code !== 0) { this.busy = ""; this.error = this.fail(s, "git stash failed."); cx.notify(); return; }
    }
    const r = await this.git(["checkout", b.name]);
    if (r.code !== 0) {
      if (stash) await this.git(["stash", "pop"]); // put the changes back where they were
      this.busy = "";
      this.error = this.fail(r, "git checkout failed.");
      cx.notify();
      return;
    }
    if (stash) notify({ title: `Switched to ${b.name}`, body: "Your changes are stashed. Restore them with: git stash pop", level: "info" });
    this.recents = [b.name, ...this.recents.filter(n => n !== b.name)].slice(0, 10);
    await this.save(); // before close(): closing cancels the copy's unfinished work
    setShared("branch.switched", Date.now()); // the header chip re-asks on this. contract: read by status-copy
    this.close();
  }

  key(e, cx) {
    if (e.key === "escape") { if (this.dirty) { this.dirty = null; cx.stop_propagation(); return cx.notify(); } return this.close(); }
    if (this.dirty) return;
    const n = this.pickable().length;
    if (e.key === "enter") { this.pick(this.pickable()[this.at], cx); cx.stop_propagation(); return cx.notify(); }
    if ((e.key === "down" || e.key === "up") && n) { this.at = (this.at + (e.key === "down" ? 1 : n - 1)) % n; cx.stop_propagation(); return cx.notify(); }
  }

  render(cx) {
    const t = theme();
    const rows = this.rows();
    const total = (this.branches ?? []).length + (this.remoteBranches ?? []).length;
    let rowNo = -1;
    const row = (r) => {
      if (r.kind === "more") return div().flex_none().p(10).text_size(11.5).text_color(t.dim).child(`… ${r.n} more, type to filter`);
      if (r.kind === "head") {
        return h_flex().flex_none().h(24).px(10).items_center().justify_center().child(div().text_size(11).text_color(t.dim).child(r.label.toUpperCase()));
      }
      if (r.kind === "group") {
        return h_flex().id(`bg-${r.g}`).flex_none().h(28).px(10).gap(7).items_center().rounded(6).cursor_pointer()
          .hover(s => s.bg(t.hover))
          .on_click((_e, cx) => this.toggle(r.g, cx))
          .child(div().w(16).text_size(11).text_color(t.dim).child(r.open ? "▾" : "▸"))
          .child(svg("mods/branch-picker/folder.svg").size(13).text_color(t.dim))
          .child(div().text_color(t.muted).child(r.g))
          .child(div().text_size(11).text_color(t.dim).child(String(r.count)));
      }
      const cur = r.b.name === this.current;
      const i = ++rowNo; // `at` indexes pickable()
      const on = i === this.at;
      const busy = this.busy === r.b.name;
      return h_flex()
        .id(`br-${i}`)
        .flex_none()
        .h(30)
        .pl(10 + r.depth * 18)
        .pr(10)
        .gap(8)
        .items_center()
        .rounded(6)
        .cursor_pointer()
        .when(on, el => el.bg(t.selected))
        .when(!on, el => el.hover(s => s.bg(t.hover)))
        .tooltip(r.b.remote ? `${r.b.remote} · checkout makes a local branch that tracks it` : r.b.name)
        .on_hover((h, cx) => { if (h) this.hovered = r.b.name; else if (this.hovered === r.b.name) this.hovered = null; cx.notify(); })
        .on_click((_e, cx) => this.pick(r.b, cx))
        .child(svg(`mods/branch-picker/${r.depth ? "branch" : "git-branch"}.svg`).size(13).text_color(cur ? t.accent : t.dim))
        .child(div().flex_1().min_w(0).truncate().text_color(cur ? t.foreground : t.muted).child(r.rest ?? r.b.remote ?? r.b.name))
        // Pin / unpin (local branches): shown on hover, always on a pinned one; the click doesn't check out.
        .when(!r.b.remote && (on || this.hovered === r.b.name || this.pins.includes(r.b.name)), el => {
          const p = this.pins.includes(r.b.name);
          return el.child(div().id(`br-pin-${i}`).flex_none().size(20).flex().items_center().justify_center().rounded(4)
            .text_color(p ? t.accent : t.dim).hover(s => s.bg(t.hover).text_color(p ? t.accent : t.foreground))
            .tooltip(p ? "Unpin" : "Pin to the top")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => this.togglePin(r.b.name, cx))
            .child(svg("mods/branch-picker/pin.svg").size(12)));
        })
        // Copy the full name (tree rows show only the part after the folder); the click doesn't check out.
        .when(on || this.hovered === r.b.name || this.copied === r.b.name, el => el.child(div().id(`br-copy-${i}`).flex_none().size(20).flex().items_center().justify_center().rounded(4)
          .text_color(this.copied === r.b.name ? t.accent : t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip(this.copied === r.b.name ? "Copied" : `Copy “${r.b.name}”`)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => this.copy(r.b.name, cx))
          .child(svg(`mods/branch-picker/${this.copied === r.b.name ? "check" : "copy"}.svg`).size(12))))
        .when(cur && !busy, el => el.child(div().id("br-pull").flex_none().h(22).px(8).flex().items_center().gap(4).rounded(5).border(1).text_size(11.5)
          .border_color(this.upstream ? (this.behind ? t.accent : t.input) : t.border).text_color(this.upstream ? (this.behind ? t.accent : t.foreground) : t.dim)
          .when(Boolean(this.upstream), s => s.cursor_pointer().hover(h => h.bg(t.hover)))
          .tooltip(this.fetching ? "git fetch is running…" : !this.upstream ? "No upstream to pull from" : this.behind ? `git pull: ${this.behind} commit${this.behind === 1 ? "" : "s"} from ${this.upstream} (as of the last fetch)` : `git pull from ${this.upstream}`)
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.pull(cx); })
          .when(Boolean(this.fetching), s => s.child(svg("mods/branch-picker/spinner.svg").size(10).text_color(t.dim).spin(900)))
          .child(`Pull${this.behind ? ` ↓${this.behind}` : ""}`)))
        .when(cur, el => el.child(div().flex_none().text_size(11).text_color(t.accent).child("current")))
        .when(busy, el => el.child(svg("mods/branch-picker/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(!cur && !busy && r.b.at > 0, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(ago(r.b.at))));
    };
    return v_flex()
      .id("branch-picker")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .child(h_flex()
        .child(div().flex_1().font_semibold().text_color(t.foreground).child(`Branches${this.repoName ? ` of ${this.repoName}` : ""}`))
        .when(this.branches, el => el.child(div().text_size(11).text_color(t.dim).child(this.text.trim() ? `${rows.filter(r => r.kind === "row").length + rows.hidden}/${total}` : `${total}`))))
      .when(this.inSub, el => el.child(div().text_size(11).text_color(t.dim).child(`checked out inside ${this.folder.replace(this.root + "/", "")}`)))
      .when(this.branches === undefined, el => el.child(div().text_color(t.muted).child("…")))
      .when(this.branches && this.error && !this.branches.length, el => el.child(div().text_color(t.muted).child(this.error)))
      .when(this.branches && this.branches.length && this.error, el => el.child(v_flex().gap(2).text_size(11.5).text_color(t.error ?? "#d9649a").children(this.error.split("\n").map(l => div().child(l)))))
      .when(this.dirty, el => {
        const d = this.dirty;
        const btn = (id, label, primary, action) => div().id(id).h(30).px(12).flex().items_center().justify_center().rounded(6).cursor_pointer().text_size(12.5)
          .border(1).border_color(primary ? t.accent : t.input).bg(primary ? t.accent : t.background).text_color(primary ? t.accent_foreground : t.foreground)
          .hover(s => s.opacity(0.85)).on_click(action).child(label);
        return el.child(v_flex().gap(10).p(12).rounded(8).border(1).border_color(t.border).bg(t.surface)
          .child(div().text_color(t.foreground).font_semibold().child(`Uncommitted changes (${d.files.length} file${d.files.length === 1 ? "" : "s"})`))
          .child(v_flex().gap(2).text_size(11.5).text_color(t.muted)
            .children(d.files.slice(0, 6).map(f => div().truncate().child(f)))
            .when(d.files.length > 6, e2 => e2.child(div().text_color(t.dim).child(`… and ${d.files.length - 6} more`))))
          .child(div().text_size(11.5).text_color(t.dim).child(`Switching to ${d.b.name}: carry the changes along (git refuses if they conflict) or stash them first.`))
          .child(h_flex().gap(8).flex_wrap()
            .child(btn("sw-stash", "Stash and switch", true, (_e, cx) => this.doSwitch(d.b, "stash", cx)))
            .child(btn("sw-carry", "Switch anyway", false, (_e, cx) => this.doSwitch(d.b, "plain", cx)))
            .child(btn("sw-cancel", "Cancel", false, (_e, cx) => { this.dirty = null; cx.notify(); }))));
      })
      .when(this.branches && this.branches.length, el => el
        .child(Input.new(this.input).h(32).px(10).items_center().rounded(6).border(1).border_color(this.inputFocused ? t.accent : t.input).bg(t.background).text_color(t.foreground))
        .child(div().relative().h(400).min_h(0)
          .child(v_flex().id("br-list").absolute().inset_0().overflow_y_scroll().gap(1)
            .children(rows.map(row))
            .when(!rows.some(r => r.kind === "row"), el => el.child(div().p(10).text_color(t.dim).child("No matching branch."))))
          .child(Scrollbar.vertical("br-list").absolute().inset_0())))
      .child(h_flex().justify_end().text_size(11).text_color(t.dim).child("↑↓ choose · ↵ checkout · esc close"));
  }
}