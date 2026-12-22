// The log: Git Graph's table without the graph (description, date, author,
// commit) for the focused pane's repository, or `props.folder` when opened as
// a pane. Labels take double-clicks (checkout) and right-clicks (menus).
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list, Input, InputState } from "gpui-base";
import { spaces, panes, focused, layout, exec, watchFolder, readTextFile, theme, settings, props, shared, setShared, openOverlay, home, notify, knownAgents, updates, run, appHome, window as hostWindow } from "herdr";
import { treeRows } from "./file-tree.js";
import { READ, LABEL, logArgs, parseLog, labelsOf, hitLabel, menuFor, menuHeight, fileArgs, joinFiles, searchArgs, hashArgs } from "./git.js";
import { perform, openDialog } from "./act.js";
import { icon } from "./menu.js";
import { depthOf, unsearched, findArgs, parseFound, REPO_STATUS, LATEST_TAG, FETCH, REMOTES, fetchable, parseRepoStatus, parseRemotes, webUrl, syncOf } from "./repos.js";

// The frame the shown tab's panes are drawn in, so the panel beside them takes the
// same corner radius; Herdr's own pane mod walks the same one (mods/pane/main.js).
function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab) return node.content.pane ?? null;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter((child) => !child.hidden);
    children = [visible.find((child) => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) { const frame = paneFrame(child); if (frame) return frame; }
  return null;
}

// A pane without a folder (the wb-diff tab a file click opens, any mod pane) has the focus after a click:
// then the panel stays on the last place it knew in this space (as changes-copy), instead of falling back to
// the space's folder and dropping the selected commit. `places`: the view's own map (space id -> { cwd, on }).
const PLACES_MAX = 50;
function location(folder, places) {
  if (folder) return { cwd: folder, on: null };
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const cwd = pane?.cwd || f?.cwd;
  if (cwd) {
    places.delete(space?.id); places.set(space?.id, { cwd, on });
    if (places.size > PLACES_MAX) places.delete(places.keys().next().value);
    return { cwd, on };
  }
  return places.get(space?.id) ?? { cwd: space?.folder, on };
}

const PAGE = 300, ROW = 24;
// A commit's file rows match changes-copy's list (ITEM, INDENT, GAP and its status icon colors).
const FILE_ROW = 28, TREE_INDENT = 18, FILE_GAP = 7;
const FILE_STATUS = { A: "Added", M: "Modified", D: "Deleted", R: "Renamed", C: "Copied", T: "Type changed", U: "Conflict" };
const FILE_STATUS_COLOR = { A: "ansi2", M: "ansi4", D: "ansi1", U: "ansi5" };
// a > b for versions like v1.2.3.
function newer(a, b) {
  const parts = (v) => String(v).replace(/^v/, "").split(".").map((n) => parseInt(n, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
// Herdr 0.1.12 zooms a list itself ("Lists in mods follow the zoom"): its row
// heights are layout units there, where before they were screen pixels.
// Asked once: the version doesn't change while running.
let zoomedLists;
const listsZoom = () => zoomedLists ??= (() => { try { const v = updates()?.app?.version; return Boolean(v) && !newer("0.1.12", v); } catch { return false; } })();
// The commit details strip: a height the person dragged to, or (before any drag) the room the
// commit list leaves, so a short history doesn't leave the strip a fixed 320 with a gap above it.
// It always leaves the list room for DETAIL_ROWS commits.
const DETAIL_DEFAULT = 320, DETAIL_MIN = 120, DETAIL_ROWS = 3;
// Above the list and the strip: the header (42), the toolbar (34) and the column headings (24), plus the border.
const CHROME_H = 102;
// side: which way a drag widens it (each handle is on its column's left edge).
const COLUMNS = { date: { width: 62, min: 36, max: 240, side: -1 },
  author: { width: 120, min: 50, max: 400, side: -1 }, hash: { width: 66, min: 40, max: 200, side: -1 } };
const withDefaults = (saved) => ({ ...Object.fromEntries(Object.entries(COLUMNS).map(([k, c]) => [k, c.width])), ...saved });
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad2 = (n) => String(n).padStart(2, "0");
// Label and author colors: a name always gets the same one (hashOf).
const laneColors = (t) => [t.ansi4, t.ansi2, t.ansi5, t.ansi3, t.ansi6, t.ansi1, t.ansi12, t.ansi10, t.ansi13, t.ansi11, t.ansi14, t.ansi9];
const isRefChange = (p) => /\/(HEAD|packed-refs)$|\/refs\//.test(p);

// Is the "git-graph" block shown: not hidden, no hidden ancestor, the active child of every stack above it.
// null when no block holds it (a pane mod): the caller treats that as shown (as prs's shownIn).
function shownIn(node) {
  if (!node) return null;
  if (node.content?.mod === "git-graph") return !node.hidden;
  for (const c of node.children ?? []) {
    const r = shownIn(c);
    if (r !== null) return r && !node.hidden && (node.type !== "stack" || !node.active || node.active === c.id);
  }
  return null;
}

function ago(seconds) {
  const s = Date.now() / 1000 - seconds;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)}d`;
  const d = new Date(seconds * 1000);
  return d.getFullYear() === new Date().getFullYear() ? `${MONTHS[d.getMonth()]} ${d.getDate()}` : `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function stamp(seconds) {
  const d = new Date(seconds * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

const tilde = (path, on) => (!on && path?.startsWith(home()) ? "~" + path.slice(home().length) : path);
const brief = (c) => ({ hash: c.hash, subject: c.subject, parents: c.parents });
// Two letters for an author: first and last word's initials ("Andrii Kozii" → AK), else a one-word name's first two.
const initials = (name) => {
  const words = String(name ?? "").trim().split(/[\s._-]+/).filter(Boolean);
  if (!words.length) return "?";
  return (words.length > 1 ? words[0][0] + words[words.length - 1][0] : words[0].slice(0, 2)).toUpperCase();
};
// A stable color index per author name.
const hashOf = (s) => { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h; };
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const scopeOf = ({ all, remotes }) => `${all} ${remotes}`;
// Folders kept as they were last read, and commits' details (a commit never changes).
const SEEN = 24, DETAILS = 200;
const keep = (map, key, value, max) => { map.delete(key); map.set(key, value); if (map.size > max) map.delete(map.keys().next().value); };

// What belongs to one folder: a new folder starts from this, and leaving one keeps it.
// workspace: the repositories under a folder that isn't one (Manygit), their
// statuses, and the one opened from that list (its graph shows until Back).
const folderState = () => ({
  state: "loading", root: null, on: null, cwd: null, error: null,
  workspace: null, statuses: new Map(), opened: null, skipped: false,
  base: [], commits: [], labels: new Map(), index: new Map(), hasMore: false, limit: PAGE, ctx: null,
  head: null, current: null, branches: [], remoteNames: [], signature: null, scope: null, moreAsked: null,
  selected: null, details: null,
});

// Everything the table shows for a folder, in one round of git calls: each answers from any subfolder.
// No `git status`: uncommitted changes are the Changes panel's.
// query: the search box's text: commits whose message or author (name, email) holds it, or whose hash starts with
// it, over the whole history in scope (not only the loaded page); the same paging applies to the matches.
async function readFolder(cwd, on, { all, remotes, limit, query = "" }) {
  const git = (args) => exec("git", [...READ, ...args], { cwd, on });
  const scope = { all, remotes, limit: limit + 1 };
  // -z logs end each record with NUL, so the searches' outputs join into one log (deduplicated below).
  const search = async () => {
    const runs = await Promise.all([git(searchArgs(scope, "message", query)), git(searchArgs(scope, "author", query)),
      /^[0-9a-f]{4,64}$/i.test(query) ? git(hashArgs(query.toLowerCase())) : null]);
    const failed = runs.find((r) => r && r.code !== 0 && r !== runs[2]);
    return failed ?? { code: 0, stdout: runs.map((r) => (r?.code === 0 ? r.stdout : "")).join("") };
  };
  const [top, log, head, current, branches, remoteNames] = await Promise.all([
    // One commit past the page says whether there are more, as Git Graph asks.
    exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }), query ? search() : git(logArgs(scope)),
    git(["rev-parse", "--verify", "-q", "HEAD"]), git(["symbolic-ref", "-q", "--short", "HEAD"]),
    git(["for-each-ref", "--format=%(refname)", "refs/heads"]), git(["remote"])]);
  if (top.code !== 0) return { state: "norepo", cwd, on };
  // A log that fails without a HEAD is a repository with no commits yet.
  if (log.code !== 0 && head.code === 0) throw new Error(log.stderr.trim());
  let base = log.code === 0 ? parseLog(log.stdout) : [];
  if (query) {
    const seen = new Set();
    base = base.filter((c) => !seen.has(c.hash) && seen.add(c.hash)).sort((a, b) => b.time - a.time);
  }
  return {
    root: top.stdout.trim(), on, cwd, base: base.slice(0, limit), limit, hasMore: base.length > limit,
    head: head.code === 0 ? head.stdout.trim() : null, current: current.code === 0 ? current.stdout.trim() : null,
    branches: branches.stdout.split("\n").filter(Boolean).map((r) => r.replace(/^refs\/heads\//, "")),
    remoteNames: remoteNames.stdout.split("\n").filter(Boolean),
    signature: [query, log.stdout, head.stdout, current.stdout, branches.stdout, remoteNames.stdout].join("\0"), scope: scopeOf({ all, remotes }),
  };
}

// A row's status: one git call (with the newest tag beside it when tags show),
// and `git remote` only when the branch has no upstream.
async function readRepo(path, on, tags) {
  const [r, tag] = await Promise.all([exec("git", REPO_STATUS, { cwd: path, on }), tags ? exec("git", LATEST_TAG, { cwd: path, on }) : null]);
  if (r.code !== 0) return { error: (r.stderr || "git status failed").trim().split("\n").pop() };
  const st = parseRepoStatus(r.stdout);
  if (tag?.code === 0 && tag.stdout.trim()) st.tag = tag.stdout.trim();
  if (!st.upstream) st.hasRemote = Boolean((await exec("git", [...READ, "remote"], { cwd: path, on })).stdout.trim());
  return st;
}

// Runs fn over items, at most `limit` at a time (manygit's 8).
async function pool(items, limit, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (next < items.length) await fn(items[next++]); }));
}
const depthSetting = () => depthOf(shared("git-graph.depth"));
const tagsShown = () => shared("git-graph.tags") === true;


export class Graph {
  init(cx) {
    this.folder = props()?.folder ?? null;
    this.places = new Map();
    this.fileView = (() => { try { return localStorage.getItem("fileView") === "list" ? "list" : "tree"; } catch { return "tree"; } })();
    this.folded = new Set();
    this.query = "";
    this.search = InputState.new({ placeholder: "Search commits" });
    this.search.on("change", (_e, cx) => {
      const has = Boolean(this.search.value());
      // The ✕ shows or hides at once, not after the search's 300 ms wait: a redraw only when that flips.
      if (has !== this.hasText) { this.hasText = has; cx.notify(); }
      this.setQuery(this.search.value(), cx);
    });
    // A scrollbar finds its list by name: each copy (panel, pane) needs its own.
    this.listId = `graph-rows-${Math.random().toString(36).slice(2)}`;
    this.all = true; this.remotes = true; this.wide = false; this.scale = null;
    this.watchToken = 0; this.seenChange = shared("git-graph.changed");
    this.cols = withDefaults(); this.drag = null;
    this.detail = Number(shared("git-graph.details")) || 0; this.seenDetail = this.detail;
    this.seen = new Map(); this.commitDetails = new Map();
    // Fetch all: its progress for one Manygit folder, and each repository's last failure.
    this.fetchAll = null; this.fetchErrors = new Map();
    // Manygit's .git watchers by repository path, kept while it's listed (see watchRepos).
    this.watched = new Map();
    // Herdr's agents per machine, for a row's "New … tab" (as its + menu lists them).
    this.agents = new Map();
    this.handle = cx.focus_handle();
    this.reset();
    this.refresh(cx);
    // Remote spaces can't be watched: poll them gently, while the panel is shown (refresh skips otherwise).
    // The Manygit list re-reads too: edits in a working tree don't touch .git.
    // No reading ahead of other spaces' folders (upstream's warm): a folder is read when the panel shows it.
    cx.timer.every(15000, (cx) => { if (!this.watching || this.state === "workspace") this.refresh(cx, true); });
  }

  // A panel in a hidden column, another stack child, or a hidden window reads nothing.
  shown() { return Boolean(this.folder) || (hostWindow()?.visible !== false && shownIn(layout()) !== false); }

  key() { return JSON.stringify(location(this.folder, this.places)); }

  reset() {
    Object.assign(this, folderState());
    this.watchToken++; this.watching = null; this.picking = false;
    this.folderWatch?.cancel(); // its loop wakes and ends
  }

  // Leaving a folder keeps it as it was; coming back shows that at once, while refresh reads it again.
  enter(context) {
    if (this.context && ["ready", "empty", "norepo", "workspace"].includes(this.state)) {
      keep(this.seen, this.context, Object.fromEntries(Object.keys(folderState()).map((k) => [k, this[k]])), SEEN);
    }
    this.context = context; this.reset(); this.loading = null;
    const kept = this.seen.get(context);
    if (kept && (kept.state === "workspace" || (kept.state === "norepo" ? !kept.warmed : kept.scope === scopeOf(this)))) {
      Object.assign(this, kept);
      // A folder read ahead has its history but no table yet.
      if (this.root && !this.commits.length) this.build();
    }
    this.unwatchRepos();
  }

  // A load belongs to its folder: a new folder starts at once, and a slower
  // load for the old one finds itself stale and drops its result.
  // timer: the 15 s re-read, which doesn't search a folder again that held no repositories.
  // Hidden: nothing runs; render() asks again once the panel shows (stale).
  refresh(cx, timer = false) {
    if (!this.shown()) { this.stale = true; return; }
    this.stale = false;
    const { cwd, on } = location(this.folder, this.places), context = this.key();
    if (context !== this.context) this.enter(context);
    if (!cwd) { this.state = "nofolder"; return; }
    // A repository opened from the Manygit list loads in place of the folder.
    const { all, remotes, limit, query } = this, opened = this.opened;
    const loadKey = JSON.stringify([context, opened]);
    if (this.loading?.key === loadKey) { this.again = true; return; }
    // Each load has its own id: opening a repository and coming back can't revive an older one.
    const id = this.loadSeq = (this.loadSeq ?? 0) + 1;
    this.loading = { key: loadKey, id }; this.again = false;
    const stale = () => this.loadSeq !== id || this.key() !== context;
    cx.spawn(async (cx) => {
      try {
        const read = await readFolder(opened ?? cwd, on, { all, remotes, limit, query });
        if (stale()) return;
        if (read.state === "norepo") {
          if (opened) { this.state = "error"; this.error = `${tilde(opened, on)} isn't a git repository any more.`; return; }
          await this.scan(cwd, on, stale, cx, timer); return;
        }
        if (!opened) this.workspace = null;
        if (!on) this.watch(read.root, context, cx);
        // A second look that finds nothing new leaves the table as it is.
        const shown = this.state === "ready" || this.state === "empty";
        if (shown && read.signature === this.signature && read.scope === this.scope) return;
        Object.assign(this, read);
        this.build();
      } catch (e) {
        if (!stale()) { this.state = "error"; this.error = String(e?.message ?? e); }
      } finally {
        this.unwatchRepos();
        if (this.loading?.id === id) {
          this.loading = null; cx.notify();
          if (this.again) this.refresh(cx);
        }
      }
    });
  }

  // Manygit: find the repositories under cwd, then read each one's status.
  async scan(cwd, on, stale, cx, timer) {
    const depth = depthSetting();
    if (timer && this.state === "norepo" && this.cwd === cwd) return;
    if (unsearched(cwd, on ? null : home())) { this.reset(); Object.assign(this, { state: "norepo", cwd, on, skipped: true }); return; }
    const found = await exec("find", findArgs(cwd, depth), { on }).catch(() => ({ stdout: "" }));
    if (stale()) return;
    const repos = parseFound(cwd, found.stdout);
    if (!repos.length) { this.reset(); Object.assign(this, { state: "norepo", cwd, on }); return; }
    // The same list keeps its rows' statuses while they're read again.
    const same = this.workspace?.root === cwd, statuses = same ? this.statuses : new Map();
    if (!same) this.reset();
    this.workspace = { root: cwd, depth, repos }; this.statuses = statuses; this.cwd = cwd; this.on = on; this.state = "workspace";
    if (!on) { this.watching = "workspace"; this.watchRepos(repos, cx); }
    cx.notify();
    await pool(repos, 8, (repo) => this.readStatus(repo.path, on, stale, cx));
  }

  // on: the machine the list was read on, never whatever the panel shows by the time it runs.
  async readStatus(path, on, stale, cx) {
    if (stale()) return;
    const st = await readRepo(path, on, tagsShown()).catch((e) => ({ error: String(e?.message ?? e) }));
    if (stale() || !this.workspace) return;
    if (JSON.stringify(st) !== JSON.stringify(this.statuses.get(path))) { this.statuses.set(path, st); cx.notify(); }
  }

  // A commit, checkout or fetch in any listed repository updates its row (local
  // folders). One loop per repository, whoever asks: opening one and coming back
  // keeps them, and unwatchRepos ends the loop of a repository no longer listed.
  listed(path) { return !this.on && Boolean(this.workspace?.repos.some((r) => r.path === path)); }
  unwatchRepos() { for (const [path, w] of this.watched) if (!this.listed(path)) w?.cancel(); }
  watchRepos(repos, cx) {
    for (const { path } of repos) {
      if (this.watched.has(path)) continue;
      this.watched.set(path, null);
      cx.spawn(async (cx) => {
        try {
          while (this.listed(path)) {
            const w = watchFolder(`${path}/.git`);
            this.watched.set(path, w);
            const paths = await w;
            if (!this.listed(path)) break;
            const root = this.workspace.root;
            if (paths.some((p) => isRefChange(p.replace(/\\/g, "/")) || /[/\\]index$/.test(p))) await this.readStatus(path, null, () => this.workspace?.root !== root, cx);
          }
        } catch {} // a worktree's .git is a file: its row updates with the list
        this.watched.delete(path);
      });
    }
  }

  // Manygit's fetch: every repository with a remote, 8 at a time, each row
  // updated as its fetch ends. It goes on in the background if you open a repository.
  fetchEvery(cx) {
    const ws = this.workspace;
    if (!ws || this.fetchAll?.root === ws.root) return;
    const repos = ws.repos.filter((r) => fetchable(this.statuses.get(r.path))), on = this.on;
    const run = this.fetchAll = { root: ws.root, done: 0, total: repos.length, failed: 0 };
    const stale = () => this.workspace?.root !== run.root;
    cx.spawn(async (cx) => {
      await pool(repos, 8, async (r) => {
        const out = await exec("env", FETCH, { cwd: r.path, on }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
        if (out.code === 0) this.fetchErrors.delete(r.path);
        else { run.failed++; this.fetchErrors.set(r.path, (out.stderr || "git fetch failed").trim().split("\n").pop()); }
        run.done++;
        await this.readStatus(r.path, on, stale, cx);
        cx.notify();
      });
      if (this.fetchAll === run) this.fetchAll = null;
      const repositories = (n) => `${n} ${n === 1 ? "repository" : "repositories"}`;
      notify(run.failed ? { title: `Fetched ${run.total - run.failed} of ${repositories(run.total)}`, body: "The failed ones show git's error on their row.", level: "warning" }
        : { title: `Fetched ${repositories(run.total)}`, level: "success", timeout: 3000 });
      cx.notify();
    });
    cx.notify();
  }

  // A row's right-click: its remotes and the machine's agents are read first
  // (one quick git call), then the menu opens at the pointer.
  repoMenu(r, cx) {
    const st = this.statuses.get(r.path), on = this.on, where = on ?? "";
    cx.spawn(async (cx) => {
      const [remotes, agents] = await Promise.all([
        exec("git", REMOTES, { cwd: r.path, on }).then((o) => parseRemotes(o.stdout)).catch(() => []),
        // Herdr's + menu keeps the same list: use it at once rather than wait for the shell.
        this.agents.get(where) ?? shared("new-menu.agents")?.[where] ?? knownAgents({ on }).catch(() => []),
      ]);
      const installed = agents.filter((a) => a.installed);
      this.agents.set(where, agents);
      const web = webUrl((remotes.find((x) => x.name === "origin") ?? remotes[0])?.url ?? "");
      const ctx = { root: r.path, on, current: st?.detached ? null : st?.branch ?? null, head: st?.head ?? null, branches: [], remotes: remotes.map((x) => x.name) };
      const target = { kind: "repo", path: r.path, status: st, agents: installed, web };
      openOverlay({ mod: "git-graph", kind: "popup", at: "pointer", width: 268, height: menuHeight(menuFor(target, ctx)), props: { role: "menu", target, ctx } });
      // Ask again in the background, so a newly installed agent shows next time.
      knownAgents({ on }).then((a) => this.agents.set(where, a)).catch(() => {});
    });
  }

  open(path, cx) {
    const { workspace, statuses, cwd, on } = this;
    this.reset(); Object.assign(this, { workspace, statuses, cwd, on, opened: path, state: "loading" });
    this.refresh(cx); cx.notify();
  }

  back(cx) {
    const { workspace, statuses, cwd, on } = this;
    this.reset(); Object.assign(this, { workspace, statuses, cwd, on, state: "workspace" });
    this.refresh(cx); cx.notify();
  }

  build() {
    const commits = this.base;
    this.commits = commits;
    this.labels = new Map(commits.map((c) => [c.hash, labelsOf(c, this.remotes)]));
    this.index = new Map(commits.map((c, i) => [c.hash, i]));
    this.ctx = { root: this.root, on: this.on, current: this.current, head: this.head, branches: this.branches, remotes: this.remoteNames };
    // A search with no match stays "ready": the toolbar (and its search box) must stay to change or clear it.
    this.state = commits.length || this.query ? "ready" : "empty"; this.error = null;
    if (this.selected && !this.index.has(this.selected)) { this.selected = null; this.details = null; }
  }

  // Only ref moves (commit, checkout, fetch, rebase, reset) reload the history: the watch is on the git dir, never
  // the working tree (no uncommitted row here; the Changes panel shows those). The common dir holds the refs and,
  // for a linked worktree, its own HEAD under worktrees/<name>/, so one watch serves both.
  watch(root, context, cx) {
    if (this.watching === root) return;
    this.watching = root;
    const token = this.watchToken;
    cx.spawn(async (cx) => {
      try {
        const common = (await exec("git", [...READ, "rev-parse", "--git-common-dir"], { cwd: root })).stdout.trim();
        const dir = /^([a-zA-Z]:)?[\\/]/.test(common) ? common : `${root}/${common}`;
        if (token !== this.watchToken || this.key() !== context) return;
        while (token === this.watchToken) {
          // Windows reports backslashes; the ref checks read slashes.
          const paths = (await (this.folderWatch = watchFolder(dir))).map((p) => p.replace(/\\/g, "/"));
          if (token !== this.watchToken) return;
          if (paths.some(isRefChange)) this.refresh(cx);
        }
      } catch { if (token === this.watchToken) this.watching = null; }
    });
  }

  loadMore(cx) { this.limit += PAGE; this.refresh(cx); cx.notify(); }
  setScope(all, cx) { if (this.all !== all) { this.all = all; this.limit = PAGE; this.refresh(cx); } cx.notify(); }
  setRemotes(cx) { this.remotes = !this.remotes; this.refresh(cx); cx.notify(); }

  fetch(cx) {
    if (this.fetching || !this.ctx) return;
    this.fetching = true;
    const ctx = this.ctx;
    cx.spawn(async (cx) => {
      await perform({ type: "fetch" }, {}, ctx).catch(() => {});
      this.fetching = false; this.refresh(cx); cx.notify();
    });
    cx.notify();
  }

  trailing() { return this.wide ? ["date", "author", "hash"] : ["date"]; }

  clampColumn(key, w) {
    const { min, max = (this.width ?? Infinity) * 0.7 } = COLUMNS[key];
    return Math.round(Math.max(min, Math.min(max, w)));
  }

  startDrag(key, e, cx) {
    cx.stop_propagation();
    if (e.click_count < 2) { this.drag = { key, x: e.position.x, from: this.cols[key] }; return; }
    if (this.cols[key] !== COLUMNS[key].width) { this.cols = { ...this.cols, [key]: COLUMNS[key].width }; this.saveColumns(); cx.notify(); }
  }

  moveDrag(e, cx) {
    const d = this.drag;
    if (!d) return;
    if (d.axis === "y") {
      const h = this.clampDetail(d.from - (e.position.y - d.y) / this.unit());
      if (h !== this.detail) { this.detail = h; d.moved = true; cx.notify(); }
      return;
    }
    const w = this.clampColumn(d.key, d.from + COLUMNS[d.key].side * (e.position.x - d.x) / this.unit());
    if (w !== this.cols[d.key]) { this.cols = { ...this.cols, [d.key]: w }; d.moved = true; cx.notify(); }
  }

  endDrag(cx) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.moved) { if (d.axis === "y") this.saveDetail(); else this.saveColumns(); }
    cx.notify();
  }

  saveColumns() { this.seenCols = JSON.stringify(this.cols); setShared("git-graph.columns", this.cols); }

  // The details strip's height: a dragged height, else what the list leaves.
  clampDetail(h) {
    const room = Math.max(DETAIL_MIN, (this.height ?? 900) - CHROME_H - DETAIL_ROWS * this.rowH());
    return Math.round(Math.max(DETAIL_MIN, Math.min(room, h)));
  }
  detailHeight() {
    if (this.detail > 0) return this.clampDetail(this.detail);
    // The room the history leaves: a short history hands it all to the strip, a long one keeps 320
    // and a short pane gets whatever fits rather than clipping the list.
    const rows = (this.commits.length + (this.hasMore ? 1 : 0)) * this.rowH();
    return this.clampDetail(Math.max(DETAIL_DEFAULT, (this.height ?? 900) - CHROME_H - rows));
  }
  startDetailDrag(e, cx) {
    cx.stop_propagation();
    if (e.click_count >= 2) { this.detail = 0; this.seenDetail = 0; setShared("git-graph.details", 0); cx.notify(); return; }
    this.drag = { axis: "y", y: e.position.y, from: this.detailHeight() };
  }
  saveDetail() { this.seenDetail = this.detail; setShared("git-graph.details", this.detail); }
  // Where the description column ends: labels past it are clipped, so not clickable.
  labelLimit() {
    if (!this.width) return Infinity;
    return this.width - 2 - 10 - this.trailing().reduce((n, k) => n + this.cols[k] + LABEL.GAP, 0);
  }
  // Pointer positions come in window units; layout sizes are these units times the zoom.
  unit() { return this.scale ?? settings().zoom ?? 1; }

  // A row is a whole number of screen pixels (21.6 at zoom 0.9 leaves hairline gaps between rows): rowPx is that,
  // rowH the same in the units an element's h() takes (the zoom scales it back).
  rowPx() { return Math.max(1, Math.round(ROW * (settings().zoom ?? 1))); }
  rowH() { return this.rowPx() / (settings().zoom ?? 1); }
  // The list's row height: units where Herdr zooms lists (rowH, still a whole number
  // of pixels once zoomed), screen pixels before.
  listRow() { return listsZoom() ? this.rowH() : this.rowPx(); }

  // A left press, then on release the list names the row: together, a click on a label.
  clicked(key, cx) {
    const press = this.press; this.press = null;
    if (key === "more") return this.loadMore(cx);
    const commit = this.commits[this.index.get(key)];
    if (!commit) return;
    if (press?.count >= 2) {
      const hit = hitLabel(this.labels.get(key), press.x, 0, this.labelLimit());
      if (hit) this.checkout(hit.part, cx);
      return;
    }
    this.pick(commit, cx);
  }

  checkout(part, cx) {
    const ctx = this.ctx;
    if (part.kind === "branch" && part.name !== ctx.current) cx.spawn(async () => { await perform({ type: "checkout", name: part.name }, {}, ctx); });
    else if (part.kind === "remote") {
      const branch = part.name.slice(part.name.indexOf("/") + 1);
      if (ctx.branches.includes(branch)) { if (branch !== ctx.current) cx.spawn(async () => { await perform({ type: "checkout", name: branch }, {}, ctx); }); }
      else openDialog({ type: "checkoutRemote", name: part.name, remote: part.name.slice(0, part.name.indexOf("/")), branch }, ctx);
    }
  }

  contextMenu(key, e, cx) {
    const commit = this.commits[this.index.get(key)];
    if (!commit || !this.ctx) return;
    if (e.bounds?.height) this.scale = e.bounds.height / this.rowH();
    const x = (e.local_position?.x ?? 0) / this.unit();
    // Labels start right at the row's left padding (no graph column): hitLabel's start is 0.
    const hit = hitLabel(this.labels.get(key), x, 0, this.labelLimit());
    const target = hit && hit.part.kind !== "head" ? { kind: hit.part.kind, name: hit.part.name, commit: brief(commit) }
      : { kind: "commit", commit: brief(commit) };
    const items = menuFor(target, this.ctx);
    openOverlay({ mod: "git-graph", kind: "popup", at: "pointer", width: 268, height: menuHeight(items), props: { role: "menu", target, ctx: this.ctx } });
  }

  pick(commit, cx) {
    if (this.selected === commit.hash) { this.selected = null; this.details = null; cx.notify(); return; }
    this.selected = commit.hash; this.details = null; this.folded = new Set();
    this.loadDetails(commit, cx);
    this.handle.focus();
    cx.notify();
  }

  loadDetails(commit, cx) {
    const hash = commit.hash, git = (args) => exec("git", [...READ, ...args], { cwd: this.root, on: this.on });
    const key = `${this.on}\0${this.root}\0${hash}`, known = this.commitDetails.get(key);
    if (known) { this.details = known; return; }
    cx.spawn(async (cx) => {
      try {
        const args = fileArgs(commit);
        const [body, status, numstat] = await Promise.all([git(["show", "-s", "--format=%an%x1f%ae%x1f%cn%x1f%ct%x1f%B", hash]), git(args.status), git(args.numstat)]);
        if (body.code !== 0) throw new Error(body.stderr.trim());
        const [author, email, committer, committed, message] = body.stdout.split("\x1f");
        const files = joinFiles(status.stdout, numstat.stdout);
        const details = { author, email, committer, committed: Number(committed), message: (message ?? "").trim(), files: files.slice(0, 500), more: Math.max(0, files.length - 500) };
        keep(this.commitDetails, key, details, DETAILS);
        if (this.selected === hash) this.details = details;
      } catch (e) { if (this.selected === hash) this.details = { error: String(e?.message ?? e) }; }
      cx.notify();
    });
  }

  // A clicked file opens in the wb-diff tab of this space, as a click in changes-copy does.
  // contract: `wb.diff.request` is read by wb-diff ({ space, root, on, path, status, fresh, commit, ts });
  // `commit` shows that commit's own change.
  openDiff(commit, file, cx) {
    if (!this.root) return;
    // The opened file stays highlighted, as in changes-copy.
    this.openFile = `${commit.hash}\0${file.path}`; cx.notify();
    cx.spawn(async () => {
      if (!(await readTextFile(`${appHome()}/mods/wb-diff/mod.json`).catch(() => null))) {
        notify({ title: "Diff isn't installed", body: "Copy mods/wb-diff to open files from the Git panel", level: "warning" });
        return;
      }
      const space = spaces().find((s) => s.active);
      const req = { space: space?.id ?? null, root: this.root, on: this.on ?? null, path: file.path, against: null, status: file.status ?? "M",
        fresh: false, commit: commit.hash, ts: Date.now() };
      const ids = new Set((space?.tabs ?? []).map((t) => t.id));
      const existing = panes().find((p) => p.mod === "wb-diff" && ids.has(p.tab));
      const name = file.path.split("/").pop();
      setShared("wb.diff.request", req);
      if (existing) { run("tab.select", { id: existing.tab }); run("tab.rename", { id: existing.tab, name }); }
      else run("tab.new", { name, mod: "wb-diff", props: req, space: space?.id ?? undefined });
    });
  }

  // The details' file list: flat (folder dim before the name) or a folders-first tree (lib/file-tree.js).
  // The choice lasts (localStorage); folders folded stay folded until another commit is picked.
  fileRows(files) { return this.fileView === "tree" ? treeRows(files, this.folded) : files.map((f) => ({ file: f, depth: 0 })); }
  setFileView(view, cx) {
    if (this.fileView === view) return;
    this.fileView = view;
    try { localStorage.setItem("fileView", view); } catch {}
    cx.notify();
  }
  toggleFolder(path, cx) { if (!this.folded.delete(path)) this.folded.add(path); cx.notify(); }
  viewToggle(t) {
    return h_flex().flex_none().rounded(6).border_1().border_color(t.border).overflow_hidden()
      .children([["list", "List"], ["tree", "Tree"]].map(([v, tip]) => div().id(`graph-files-${v}`).w(26).h(20).flex().items_center().justify_center().cursor_pointer()
        .tooltip(tip).accessibility_label(tip).text_color(this.fileView === v ? t.foreground : t.muted)
        .when(this.fileView === v, (e) => e.bg(t.selected)).when(this.fileView !== v, (e) => e.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => this.setFileView(v, cx)).child(svg(icon(v)).size(13))));
  }

  // ---- drawing

  label(label, color, t, mono) {
    const current = label.kind === "branch" && label.head;
    const edge = label.kind === "tag" ? t.ansi3 : label.kind === "head" ? t.accent : color;
    return h_flex().flex_none().w(label.width).h(18).rounded(5).border_1().border_color(edge).overflow_hidden()
      .when(current, (e) => e.bg(color)).when(label.kind === "head", (e) => e.bg(t.accent))
      .children(label.parts.map((part, i) => {
        const fg = current || part.kind === "head" ? t.background : part.kind === "tag" ? t.ansi3 : i > 0 ? t.muted : t.foreground;
        const glyph = part.kind === "branch" ? (part.head ? "check" : "branch") : part.kind === "tag" ? "tag" : "cloud";
        return h_flex().w(part.width).h_full().flex_none().px(LABEL.PAD).gap(3).items_center().overflow_hidden()
          .when(i > 0, (e) => e.border_l(1).border_color(edge).bg(current ? t.background + "33" : edge + "1f"))
          .when(Boolean(part.icon), (e) => e.child(svg(icon(glyph)).size(10).flex_none().text_color(fg)))
          .child(div().font_family(mono).text_size(LABEL.FONT).when(current, (e) => e.font_semibold()).text_color(fg).child(part.text));
      }));
  }

  row(i, t, colors, mono) {
    const commit = this.commits[i];
    // Merge commits are muted, as Git Graph does by default.
    const fg = commit.parents.length > 1 ? t.dim : t.foreground;
    // A label's color follows its branch name (origin/x as x), so a branch keeps one color in every row.
    const colorOf = (l) => { const n = l.parts[0].name; return colors[hashOf(l.kind === "remote" ? n.slice(n.indexOf("/") + 1) : n) % colors.length]; };
    return h_flex().id(`c-${commit.hash}`).w_full().h(this.rowH()).flex_none().pr(10).gap(LABEL.GAP).items_center().overflow_hidden()
      .when(commit.head, (e) => e.bg(t.accent + "14")).when(this.selected === commit.hash, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .pl(LABEL.GAP)
      // Labels and description clip together, so many labels never push the fixed columns out.
      .child(h_flex().flex_1().min_w(0).h_full().gap(LABEL.GAP).items_center().overflow_hidden()
        .children(this.labels.get(commit.hash).map((l) => this.label(l, colorOf(l), t, mono)))
        .child(div().flex_1().min_w(0).truncate().text_color(fg).when(commit.head, (e) => e.font_semibold()).child(commit.subject)))
      // The author as two letters in a small circle; the name and email are its tooltip.
      // Wide panels have the Author column instead.
      .when(!this.wide, (e) => e.child(div().id(`ca-${commit.hash}`).size(16).flex_none().rounded(8).flex().items_center().justify_center()
        .bg(colors[hashOf(commit.author) % colors.length] + "40").text_color(t.foreground).text_size(8.5).font_semibold()
        .tooltip(`${commit.author} <${commit.email}>`).child(initials(commit.author))))
      // Narrow: the date takes only its text's width (the gap before it was the fixed column's); wide: a column, so author and hash line up.
      .child(div().when(this.wide, (e) => e.w(this.cols.date)).when(!this.wide, (e) => e.min_w(28)).flex_none().text_right().truncate().text_color(t.dim).child(ago(commit.time)))
      .when(this.wide, (e) => e
        .child(div().w(this.cols.author).flex_none().truncate().text_color(t.muted).child(commit.author))
        .child(div().w(this.cols.hash).flex_none().font_family(mono).text_size(11).text_color(t.dim).child(commit.hash.slice(0, 8))));
  }

  // spin: the icon turns while the action runs (as jira's and prs's Refresh).
  iconButton(id, glyph, label, tip, active, action, t, spin = false) {
    return h_flex().id(id).tooltip(label).accessibility_label(label).h(24).px(6).gap(5).flex_none().items_center().rounded(6).text_size(12).cursor_pointer()
      .text_color(active ? t.foreground : t.muted).when(active, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(action)
      .child(svg(icon(glyph)).size(14).flex_none().when(spin, (s) => s.spin(900))).when(Boolean(tip), (e) => e.child(tip));
  }

  header(t) {
    const ready = this.state === "ready" || this.state === "empty", ws = this.workspace;
    const where = this.current ?? (this.head ? `detached at ${this.head.slice(0, 8)}` : null);
    // Opened from the Manygit list: "‹ Manygit" goes back to it, the repository's name
    // drops the same rows down over the graph to switch to another.
    const repo = ws && this.opened ? ws.repos.find((r) => r.path === this.opened) : null;
    const settingsShown = this.state === "workspace" || (this.state === "norepo" && !this.skipped);
    return h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .when(!repo, (e) => e.child(div().text_size(13).font_semibold().child(ws ? "Manygit" : "Git")))
      .when(Boolean(repo), (e) => e
        .child(h_flex().id("graph-back").tooltip("Back to repositories").accessibility_label("Back to repositories").h(24).pl(2).pr(6).gap(3).flex_none().items_center().rounded(6).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.back(cx))
          .child(svg(icon("back")).size(14).flex_none().text_color(t.muted)).child(div().text_size(13).font_semibold().child("Manygit")))
        .child(h_flex().id("graph-repository").tooltip("Switch repository").accessibility_label("Switch repository").h(22).px(7).gap(5).min_w(0).items_center().rounded(6).cursor_pointer()
          .bg(this.picking ? t.selected : t.raised).text_color(t.foreground).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.togglePicker(cx))
          .child(svg(icon("folder")).size(12).flex_none()).child(div().min_w(0).truncate().text_size(12).font_semibold().child(repo.name))))
      .when(ready && Boolean(where), (e) => e.child(h_flex().h(22).px(7).gap(5).min_w(0).items_center().rounded(6).bg(t.accent + "26").text_color(t.accent)
        .child(svg(icon(this.current ? "branch" : "commit")).size(12).flex_none()).child(div().min_w(0).truncate().text_size(12).font_semibold().child(where))))
      .when(this.state === "workspace", (e) => e.child(div().flex_none().text_size(12).text_color(t.dim).child(count(ws.repos.length, "repo"))))
      .child(div().flex_1())
      .when(ready && this.remoteNames?.length > 0, (e) => e.child(this.iconButton("graph-fetch", "refresh", this.fetching ? "Fetching…" : "Fetch from remote", null, false, (_e, cx) => this.fetch(cx), t, Boolean(this.fetching))))
      .when(this.state === "workspace", (e) => {
        const run = this.fetchAll?.root === ws.root ? this.fetchAll : null;
        return e.child(this.iconButton("graph-fetch-all", "refresh", "Fetch all repositories", run ? `${run.done}/${run.total}` : null, false, (_e, cx) => this.fetchEvery(cx), t, Boolean(run)));
      })
      // No Refresh button: the .git watch reloads after any ref move, remote spaces re-read every 15 s, and Fetch reloads too.
      .when(settingsShown, (e) => e.child(this.iconButton("graph-settings", "settings", "Graph settings", null, false, () => this.openSettings(), t)));
  }

  openSettings() {
    openOverlay({ mod: "git-graph", kind: "popup", at: "pointer", width: 240, height: 92, props: { role: "settings" } });
  }

  // Manygit's repository pane: grouped by folder, each row its branch, uncommitted
  // changes and how it stands against its upstream. A click opens its graph.
  repoRows(t) {
    const repos = this.workspace.repos, grouped = repos.some((r) => r.group);
    const rows = [];
    let height = 8;
    repos.forEach((r, i) => {
      if (grouped && r.group !== repos[i - 1]?.group) {
        rows.push(div().h(26).flex_none().px(14).pt(9).text_size(11).text_color(t.dim).truncate().child(r.group ? `${r.group}/` : "./"));
        height += 26;
      }
      rows.push(this.repoRow(r, i, grouped, t));
      height += 34;
    });
    return { rows, height };
  }

  workspaceList(t) {
    return v_flex().id(`${this.listId}-repos`).flex_1().min_h(0).py(4).overflow_y_scrollbar().children(this.repoRows(t).rows);
  }

  // The dropdown under the header while a repository is open: at most 260px, scrolling.
  picker(t) {
    const { rows, height } = this.repoRows(t);
    return v_flex().id(`${this.listId}-picker`).h(Math.min(height, 260)).flex_none().py(4).overflow_y_scrollbar()
      .bg(t.raised).border_b(1).border_color(t.border).children(rows);
  }

  // Opening it reads every row again, since the list stopped watching while the graph showed.
  togglePicker(cx) {
    this.picking = !this.picking;
    if (this.picking) {
      const { repos, root } = this.workspace, on = this.on;
      cx.spawn((cx) => pool(repos, 8, (r) => this.readStatus(r.path, on, () => this.workspace?.root !== root, cx)));
    }
    cx.notify();
  }

  // The name with its status right after it, the branch on the right (as PR #2's
  // picker). Under a folder heading the row steps in, to read as inside it.
  repoRow(r, i, indent, t) {
    const st = this.statuses.get(r.path), fetchError = this.fetchErrors.get(r.path), sync = syncOf(st, fetchError), here = r.path === this.opened;
    // ↑ and ↓ as Herdr's Spaces list draws them (ansi2, ansi1); in sync shows nothing.
    const counts = ["ahead", "behind", "diverged"].includes(sync.kind) && !fetchError;
    const color = { loading: t.dim, error: t.ansi1, unpushed: t.ansi1, gone: t.ansi1, local: t.dim }[sync.kind];
    const label = counts || sync.kind === "ok" ? null : fetchError ? sync.text : { unpushed: "not pushed", error: "error" }[sync.kind] ?? sync.text;
    // A failure (reading it, or its last fetch) shows git's words where the branch goes.
    const problem = st?.error ?? fetchError;
    const branch = st && !problem ? (st.detached ? "detached" : st.branch) : null, tag = !problem && tagsShown() && st?.tag;
    return h_flex().id(`graph-repo-${i}`).h(34).flex_none().pl(indent ? 28 : 14).pr(14).gap(10).items_center().cursor_pointer()
      .when(here, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { if (here) { this.picking = false; cx.notify(); } else this.open(r.path, cx); })
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); if (st && !st.error) this.repoMenu(r, cx); })
      .child(div().min_w(0).truncate().text_size(12).text_color(here ? t.accent : t.foreground).child(r.name))
      .child(h_flex().flex_none().gap(5).items_center().text_size(12)
        .when(st?.dirty > 0, (e) => e.child(h_flex().mr(2).gap(4).items_center().text_color(t.blocked)
          .child(div().size(6).rounded(3).bg(t.blocked)).child(String(st.dirty))))
        .when(counts && st.ahead > 0, (e) => e.child(div().text_color(t.ansi2).child(`\u2191${st.ahead}`)))
        .when(counts && st.behind > 0, (e) => e.child(div().text_color(t.ansi1).child(`\u2193${st.behind}`)))
        .when(Boolean(label), (e) => e.child(div().text_color(color).child(label))))
      .child(div().flex_1())
      // The newest tag, just before the branch (Show tags).
      .when(Boolean(tag), (e) => e.child(h_flex().flex_none().max_w(120).gap(4).items_center().text_color(t.dim)
        .child(svg(icon("tag")).size(11).flex_none()).child(div().min_w(0).truncate().text_size(11).child(tag))))
      .when(Boolean(branch), (e) => e.child(h_flex().flex_none().max_w(200).gap(5).items_center().text_color(t.muted)
        .child(svg(icon("branch")).size(12).flex_none()).child(div().min_w(0).truncate().text_size(11).child(branch))))
      .when(Boolean(problem), (e) => e.child(div().flex_none().max_w(200).truncate().text_size(11).text_color(t.ansi1).child(problem)));
  }


  toolbar(t) {
    // Icon buttons, as the files' List / Tree toggle: the scope pair, then Remotes on its own (on = selected).
    const button = (id, glyph, tip, on, action) => div().id(id).w(26).h(20).flex().items_center().justify_center().cursor_pointer()
      .tooltip(tip).accessibility_label(tip).text_color(on ? t.foreground : t.muted)
      .when(on, (e) => e.bg(t.selected)).when(!on, (e) => e.hover((s) => s.bg(t.hover))).on_click(action).child(svg(icon(glyph)).size(13));
    const group = (...children) => h_flex().flex_none().rounded(6).border_1().border_color(t.border).overflow_hidden().children(children);
    return h_flex().h(34).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border)
      .child(group(button("graph-all", "fork", "All branches", this.all, (_e, cx) => this.setScope(true, cx)),
        button("graph-current", "branch", "Current branch", !this.all, (_e, cx) => this.setScope(false, cx))))
      .child(group(button("graph-remotes", "cloud", this.remotes ? "Remote branches shown" : "Remote branches hidden", this.remotes, (_e, cx) => this.setRemotes(cx))))
      // Search: message, author or hash prefix (readFolder's query). Esc clears it.
      .child(h_flex().id("graph-search").flex_1().min_w(80).h(24).px(8).items_center().rounded(6).border_1().border_color(t.input).bg(t.background).cursor_text()
        .tooltip("Message, author (name or email) or hash prefix · Esc clears")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_key_down((e, cx) => { if (e.key === "escape" && this.search.value()) { this.search.set_value(""); this.setQuery("", cx); cx.stop_propagation(); } })
        .child(Input.new(this.search).flex_1().min_w(0).text_size(12).text_color(t.foreground))
        // ✕ while the box holds text (as jira's search): clears it and shows the whole log at once.
        .when(Boolean(this.search.value()), (s) => s.child(div().id("graph-search-clear").size(16).flex_none().flex().items_center().justify_center().rounded(4)
          .cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Clear search").accessibility_label("Clear search")
          .on_click((_e, cx) => { this.search.set_value(""); this.setQuery("", cx); cx.notify(); }).child(svg(icon("close")).size(10)))));
  }

  // Typing waits 300 ms of quiet, then reads again; one read in flight (refresh's own guard), the newest query wins.
  setQuery(text, cx) {
    const q = text.trim(), token = this.queryToken = (this.queryToken ?? 0) + 1;
    cx.timer.after(q ? 300 : 0, (cx) => {
      if (token !== this.queryToken || q === this.query) return;
      this.query = q; this.limit = PAGE; this.selected = null; this.details = null;
      this.refresh(cx); cx.notify();
    });
  }

  columns(t) {
    const head = (text, w) => div().when(w !== undefined, (e) => e.w(w).flex_none()).truncate().child(text);
    const titles = { date: "Date", author: "Author", hash: "Commit" };
    // Handles stand in for the rows' gaps, 1px wider each side.
    const handle = (key) => div().id(`graph-col-${key}`).w(LABEL.GAP + 2).mx(-1).h_full().flex_none().flex().justify_center().cursor_col_resize()
      .on_mouse_down("left", (e, cx) => this.startDrag(key, e, cx))
      .child(div().w(1).h_full().when(this.drag?.key === key, (e) => e.bg(t.accent)))
      .hover((s) => s.bg(t.border));
    return h_flex().h(24).flex_none().pr(10).items_center().border_b(1).border_color(t.border).text_size(11).text_color(t.dim)
      .pl(LABEL.GAP).child(div().flex_1().min_w(0).child("Description"))
      .children(this.trailing().flatMap((k) => [handle(k), head(titles[k], k === "date" && !this.wide ? undefined : this.cols[k]).when(k === "date", (e) => e.flex_none().text_right())]));
  }

  list(t, mono) {
    if (!this.commits.length) return div().flex_1().min_h(0).p(14).text_color(t.dim).child(this.loading ? "Searching…" : `No commits match "${this.query}"`);
    const colors = laneColors(t), count = this.commits.length + (this.hasMore ? 1 : 0);
    return div().flex_1().min_h(0).relative()
      .on_mouse_down("left", (e) => { this.press = { x: (e.local_position?.x ?? 0) / this.unit(), count: e.click_count }; })
      .child(v_virtual_list(this.listId, count, this.listRow(), (i) => this.commits[i]?.hash ?? "more",
        (range, cx) => {
          // Scrolling to the end loads the next page, as Git Graph does; the row also takes a click.
          if (range.end > this.commits.length && this.hasMore && !this.loading && this.moreAsked !== this.limit) {
            this.moreAsked = this.limit;
            cx.spawn(async (cx) => this.loadMore(cx));
          }
          return Array.from({ length: range.end - range.start }, (_x, k) => range.start + k).map((i) => i < this.commits.length
            ? this.row(i, t, colors, mono)
            : div().id("graph-more").h(this.rowH()).flex_none().px(14).flex().items_center().text_color(t.accent).hover((s) => s.bg(t.hover))
              .child(this.loading ? "Loading more commits…" : `Load ${PAGE} more commits`));
        })
        // Rows of a virtual list can't hold their own handlers: the list reports the row's key.
        .on_item_click((key, cx) => this.clicked(key, cx))
        .on_item_secondary_click((key, e, cx) => this.contextMenu(key, e, cx))
        .size_full())
      .child(Scrollbar.vertical(this.listId).viewport_from_layout().absolute().inset_0());
  }

  detailsPane(t, mono) {
    const commit = this.commits[this.index.get(this.selected)], d = this.details;
    if (!commit) return div();
    // The strip's top edge: drag to set its height, double-click for the automatic one.
    const grip = div().id("graph-details-grip").h(6).w_full().flex_none().border_t(1).border_color(t.border).cursor_row_resize()
      .on_mouse_down("left", (e, cx) => this.startDetailDrag(e, cx))
      .hover((s) => s.bg(t.accent));
    const top = h_flex().h(32).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border).text_size(12);
    const close = div().id("graph-details-close").px(6).py(1).rounded(4).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { this.selected = null; this.details = null; cx.notify(); }).child("×");
    // A click on the short hash copies the full one.
    const title = h_flex().gap(4).items_center().child("Commit")
      .child(div().id("graph-detail-hash").px(4).rounded(4).font_family(mono).text_color(t.accent).cursor_pointer().hover((s) => s.bg(t.hover))
        .tooltip("Copy full hash").accessibility_label("Copy full hash")
        .on_click((_e, cx) => { cx.write_to_clipboard(commit.hash); notify({ title: "Commit hash copied", body: commit.hash, level: "success", timeout: 2000 }); })
        .child(commit.hash.slice(0, 8)));
    const body = v_flex().id("graph-details").flex_1().min_h(0).overflow_y_scrollbar().px(14).py(10).gap(4);
    const pane = (content) => v_flex().flex_none().h(this.detailHeight())
      .child(grip)
      .child(top.child(div().flex_1().text_color(t.muted).child(title)).child(close))
      .child(content);
    if (d?.error) return pane(body.child(div().text_color(t.ansi1).child(d.error)));
    const meta = (k, v, color) => h_flex().gap(8).text_size(12).child(div().w(64).flex_none().text_color(t.dim).child(k)).child(div().min_w(0).truncate().text_color(color ?? t.muted).child(v));
    // The history already has the header: it shows at once, and what git adds lands below it.
    // One line: subject, author, age; the full values are the tooltips. The hash is in the strip's title.
    const head = body
      .child(h_flex().gap(8).items_center().text_size(12)
        .child(div().id("graph-detail-subject").flex_1().min_w(0).truncate().font_semibold().text_size(13).tooltip(commit.subject).child(commit.subject))
        .child(div().id("graph-detail-author").flex_none().max_w(140).truncate().text_color(t.muted).tooltip(`${commit.author} <${commit.email}>`).child(commit.author))
        .child(div().id("graph-detail-date").flex_none().text_color(t.dim).tooltip(stamp(commit.time)).child(ago(commit.time))));
    if (!d) return pane(head.child(div().pt(8).text_size(12).text_color(t.dim).child("Loading files…")));
    const add = d.files.reduce((n, f) => n + f.add, 0), del = d.files.reduce((n, f) => n + f.del, 0);
    const lines = d.message.split("\n").slice(1).join("\n").trim();
    return pane(head
      .when(Boolean(d.committer && d.committer !== d.author), (el) => el.child(meta("Committer", d.committer)))
      .when(Boolean(lines), (el) => el.child(v_flex().pt(6).children(lines.split("\n").map((line) => div().text_color(t.muted).child(line || " ")))))
      .child(h_flex().pt(8).pb(2).gap(8).items_center().text_size(12)
        .child(div().text_color(t.muted).child(count(d.files.length + d.more, "file")))
        .when(add > 0 || del > 0, (e) => e.child(div().text_color(t.ansi2).child(`+${add}`)).child(div().text_color(t.ansi1).child(`−${del}`)))
        .child(div().flex_1())
        .child(this.viewToggle(t)))
      .children(this.fileRows(d.files).map((r, i) => {
        // Rows as changes-copy draws them (height, indent, gap, radius, a file icon in the status color).
        // mx(-8): the row's highlight reaches 6 from the edge and its text starts at 14, as in Changes.
        if (r.dir) return h_flex().id(`gd-${r.path}`).h(FILE_ROW).flex_none().mx(-8).pl(8 + r.depth * TREE_INDENT).pr(8).gap(FILE_GAP).items_center().rounded(7).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.toggleFolder(r.path, cx))
          .child(svg(icon(r.open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.dim))
          .child(svg(icon("folder")).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(r.label))
          .child(div().text_size(10).text_color(t.dim).child(String(r.count)));
        const f = r.file, tree = r.name !== undefined, parts = tree ? [] : f.path.split("/"), name = tree ? r.name : parts.pop();
        // In the tree a file sits under its folder's icon: the chevron's room is left empty.
        return h_flex().id(`gf-${i}`).h(FILE_ROW).flex_none().mx(-8).pl(tree ? 8 + r.depth * TREE_INDENT + 12 + FILE_GAP : 8).pr(8).gap(FILE_GAP).items_center().rounded(7).cursor_pointer()
          .when(this.openFile === `${commit.hash}\0${f.path}`, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.openDiff(commit, f, cx))
          .child(div().id(`gs-${i}`).flex_none().tooltip(FILE_STATUS[f.status] ?? f.status)
            .child(svg(icon("file")).size(14).text_color(t[FILE_STATUS_COLOR[f.status] ?? "ansi4"])))
          .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().min_w(0).truncate().child(name)))
          .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
          .when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
      }))
      .when(d.more > 0, (e) => e.child(div().text_size(11).text_color(t.dim).child(`and ${d.more} more`))));
  }

  empty(t) {
    const s = this.state, where = tilde(this.cwd, this.on);
    const [glyph, title, body] = s === "nofolder" ? ["folder", "No folder", "Focus a terminal to see the history of the repository it's in."]
      : s === "norepo" && this.skipped ? ["folder", "Not a git repository", `${where ?? "This folder"} isn't a repository, and is too big to search for them. Focus a terminal in a repository, or in a folder that holds some.`]
      : s === "norepo" ? ["folder", "Not a git repository", `${where ?? "This folder"} isn't inside a git repository, and holds none within ${count(depthSetting(), "level")}. Focus a terminal in one, or search deeper in settings.`]
      : s === "empty" ? ["commit", "No commits yet", "Make the first commit and it shows up here."]
      : s === "error" ? ["graph", "Can't read the history", this.error]
      : ["graph", "Loading history…", ""];
    return v_flex().flex_1().min_h(0).items_center().justify_center().gap(10).px(28).pb(40)
      .child(div().size(46).rounded(12).bg(t.raised).border_1().border_color(t.border).flex().items_center().justify_center()
        .child(svg(icon(glyph)).size(22).text_color(s === "error" ? t.ansi1 : t.muted)))
      .child(div().text_size(14).font_semibold().text_color(t.foreground).child(title))
      .when(Boolean(body), (e) => e.child(div().max_w(280).text_center().text_size(12).text_color(t.muted).child(body)));
  }

  render(cx) {
    if (this.key() !== this.context || (this.stale && this.shown())) this.refresh(cx);
    const changed = shared("git-graph.changed");
    const savedCols = shared("git-graph.columns"), seen = JSON.stringify(savedCols ?? null);
    if (!this.drag && seen !== this.seenCols) { this.seenCols = seen; this.cols = withDefaults(savedCols); }
    const savedDetail = Number(shared("git-graph.details")) || 0;
    if (!this.drag && savedDetail !== this.seenDetail) { this.seenDetail = savedDetail; this.detail = savedDetail; }
    const fetched = shared("git-graph.fetched");
    if (fetched?.at !== this.seenFetched) { this.seenFetched = fetched?.at; if (fetched?.root) this.fetchErrors.delete(fetched.root); }
    // After an action (here, or from a Manygit row's menu) the graph or the list reads again.
    if (changed !== this.seenChange) { this.seenChange = changed; if (this.root || this.state === "workspace") this.refresh(cx); }
    // New settings: a depth searches again, tags read every row again.
    const setting = `${depthSetting()} ${tagsShown()}`;
    if (setting !== this.seenSetting) { const first = this.seenSetting === undefined; this.seenSetting = setting; if (!first && !this.opened) this.refresh(cx); }
    const t = theme(), mono = settings().font_family ?? "JetBrains Mono", ready = this.state === "ready";
    return v_flex().id("git-graph").size_full().min_h(0).rounded(paneFrame(layout())?.radius ?? 0).overflow_hidden().bg(t.background).border_1().border_color(t.border)
      .text_color(t.foreground).text_size(13).track_focus(this.handle)
      .on_mouse_move((e, cx) => this.moveDrag(e, cx))
      .on_mouse_up("left", (_e, cx) => this.endDrag(cx))
      .on_hover((hovered, cx) => { if (!hovered) this.endDrag(cx); })
      .on_key_down((e, cx) => {
        if (e.key !== "escape" || !(this.selected || this.opened)) return;
        // Esc closes the dropdown, then the details, then goes back to the Manygit list.
        if (this.picking) this.picking = false; else if (this.selected) { this.selected = null; this.details = null; } else this.back(cx);
        cx.stop_propagation(); cx.notify();
      })
      .on_size_change((size, cx) => {
        const width = size.width / this.unit(), wide = width >= 600;
        this.width = width;
        // The details strip fills what the history leaves, so it needs the pane's height too.
        const height = size.height / this.unit(), resized = height !== this.height && Boolean(this.selected);
        this.height = height;
        if (wide !== this.wide || resized) { this.wide = wide; cx.notify(); }
      })
      .child(this.header(t))
      .when(this.state === "workspace", (e) => e.child(this.workspaceList(t)))
      .when(Boolean(this.picking && this.workspace && this.opened), (e) => e.child(this.picker(t)))
      .when(ready, (e) => e.child(this.toolbar(t)).child(this.columns(t)).child(this.list(t, mono))
        .when(Boolean(this.selected), (el) => el.child(this.detailsPane(t, mono))))
      .when(!ready && this.state !== "workspace", (e) => e.child(this.empty(t)));
  }
}
