import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, Textarea, Popup, InputState, TextareaState } from "gpui-base";
import { exec, theme, shared, spaces, panes, run, knownAgents, props, closeOverlay, notify, layoutOptions } from "herdr";
import { leaveBackground } from "./claude-bg.js";

// The "Start session" dialog: start an agent on a task (a Jira issue, a PR, any key + title) in a new worktree or
// the current folder, as a new session or a past one resumed. Opened by other mods (jira, prs) with
// openOverlay({ mod: "session-start", kind: "dialog", props: { start } }); see MOD.md for the `start` contract.

const timeOf = (text) => Date.parse((text ?? "").replace(/([+-]\d\d)(\d\d)$/, "$1:$2")) || 0;
const daysAgo = (text) => { const d = Math.floor((Date.now() - timeOf(text)) / 86400000); return d < 1 ? "today" : `${d}d ago`; };

// Branch for a task: "DA-123-derive-sap-item-line-account" (key + first words of the title, kebab-case).
const branchFor = (key, summary) => {
  const words = (summary ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").split("-").filter(Boolean);
  let s = "";
  for (const w of words) { if ((s + "-" + w).length > 40) break; s += "-" + w; }
  return key.replace(/^#/, "pr-") + s;
};
// Tab/space name: "DA-123 First words of the title" (whole words, about 30 chars of title).
const tabName = (key, summary) => {
  let s = "";
  for (const w of (summary ?? "").trim().split(/\s+/).filter(Boolean)) { if (s && (s + " " + w).length > 30) break; s = s ? s + " " + w : w; }
  return s ? `${key} ${s.slice(0, 40)}` : key;
};
// A worktree sits next to the main checkout: <parent>/<repo>-<branch slug>.
const worktreeSlug = (branch) => branch.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
const worktreePath = (main, branch) => `${main.replace(/\/[^/]+$/, "")}/${main.split("/").pop()}-${worktreeSlug(branch)}`;
// The PR's own branch: its head; a fork's head may clash with a local name, so it gets pr-<n>-<head> (fetched from
// pull/<n>/head).
const prBranch = (pr) => pr ? (pr.fork ? `pr-${pr.number}-${worktreeSlug(pr.headRefName ?? "")}` : pr.headRefName) : null;
const repoName = (url) => /[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(url)?.[1] ?? null;
const lastLine = (r) => (r.stderr || r.stdout || "").trim().split("\n").pop();
// Whether an upper-cased text names the key as a whole (DA-2049 is not in DA-20493).
const mentions = (text, key) => new RegExp(`(^|[^A-Z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\d)`).test(text);
// A description as one line (a newline would send the task early), comments dropped, at most 3000 chars.
const oneLine = (text) => {
  const t = String(text ?? "").replace(/<!--[\s\S]*?-->/g, " ").replace(/\s+/g, " ").trim();
  return t.length > 3000 ? t.slice(0, 2999).trimEnd() + "…" : t;
};

// The agent's first message. One line: a newline could send it early.
// ponytail: the setup steps are left to the agent and the repo's own docs (which env files, certificates, deps).
const about = (description) => (description ? ` — Task description: ${description}` : "");
// A new branch's work: in a repo with OpenSpec (an openspec/ folder) a change proposal first, then a stop for review.
const workOn = (key, openspec) => openspec
  ? `Propose an OpenSpec change for ${key} first (the repo's openspec-propose skill or /opsx:propose), then wait for my review: don't write code until I approve it.`
  : `Work on ${key}.`;
// A new session's first message on a branch that already has work (a PR's, or one naming the key): read and wait.
const readAndWait = ({ key, pr }) =>
  (pr ? `Read the issue and pull request #${pr.number} (${pr.url}): description, diff, open review threads`
    : `Read the issue and what the branch changed so far for ${key} (git log and diff against its base)`) +
  `, give a short summary, then wait for my instructions: don't run tests, builds or change code until I ask.` +
  (pr?.fork ? " This PR comes from a fork: don't push unless I ask." : "");
// A fresh branch: prepare, then work (workOn). An existing branch (a PR's): prepare, then read and wait (readAndWait).
const worktreeTask = ({ key, summary, description, path, branch, base, main, fresh, pr, openspec }) =>
  `${key}: ${summary}${about(description)} — You are in ${fresh ? "a new" : "an existing"} git worktree ${path} on branch ${branch}${fresh ? `, created from origin/${base}` : ""}; the main checkout is ${main}. ` +
  `First prepare this worktree as the repo's own docs say (CLAUDE.md, AGENTS.md, .claude/, README): copy the gitignored files it needs from the main checkout ` +
  `(env files, certificates, local config) unless they are already there, install dependencies, and list what you copied; don't change the main checkout. ` +
  `Then: ${fresh ? workOn(key, openspec) : readAndWait({ key, pr })}`;
const existingTask = ({ key, summary, description, branch, pr }) =>
  `${key}: ${summary}${about(description)} — This folder is on branch ${branch}, which already has work. ${readAndWait({ key, pr })}`;

// ── Past sessions (human-history, github.com/gandriyko/human-history): a past session on the key can be resumed
// instead of a new one, so the context isn't lost ──
// How each agent reopens a session: human-history's table (src/resume.rs).
const RESUME = {
  claude: (id) => ["claude", "--resume", id],
  codex: (id) => ["codex", "resume", "--no-daemon", id], // as Herdr starts codex: the shared daemon runs outside Herdr
  opencode: (id) => ["opencode", "--session", id],
  copilot: (id) => ["copilot", `--resume=${id}`],
  pi: (id) => ["pi", "--session", id],
  hermes: (id) => ["hermes", "--resume", id, "--no-restore-cwd"],
};
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/; // never an option-looking id in argv
// Herdr started from the Dock has a short PATH without ~/.cargo/bin, where `cargo install` puts human-history.
// human-history takes the project from HH_CWD before its working directory: set to ours ($PWD, the exec's cwd).
const HH = 'HH_CWD="$PWD" PATH="$PATH:$HOME/.cargo/bin" exec human-history "$@"';

// The past sessions on the key in the folder's repo (all its worktrees), at most `max`, newest day first (the day the
// card shows), ranked within a day: the key in both title and branch, then title only, then branch only, then my own
// prompt; then more messages naming the key (`hits`), then the latest activity. Local folders only.
// ponytail: an assistant's passing mention doesn't count; without human-history (or on failure) none is found.
async function pastSessions(key, folder, max = 5) {
  const r = await exec("/bin/sh", ["-c", HH, "sh", "search", key, "--json", "-f", "repository", "--limit", "20"],
    { cwd: folder, timeout: 30000 }).catch(() => null);
  let list = [];
  try { if (r?.code === 0) list = JSON.parse(r.stdout); } catch {}
  const rank = (s) => {
    const br = mentions((s.branch ?? "").toUpperCase(), key), ti = mentions((s.title ?? "").toUpperCase(), key);
    return br && ti ? 0 : ti ? 1 : br ? 2 : s.hit_role === "user" ? 3 : 9;
  };
  const ok = list.filter((s) => RESUME[s.agent] && SAFE_ID.test(s.session_id ?? "") && rank(s) < 9);
  const day = (s) => Math.floor((Date.now() - timeOf(s.updated_at)) / 86400000);
  return ok.sort((a, b) => day(a) - day(b) || rank(a) - rank(b) || (b.hits ?? 0) - (a.hits ?? 0)
    || String(b.updated_at).localeCompare(String(a.updated_at))).slice(0, max);
}

// The argv that resumes `past` in `folder`, or null when it can't. Claude finds a session only under its folder's
// project dir (~/.claude/projects/<path, non-alnum → "-">), so for another folder its conversation file is copied
// there first; the other agents find a session by id from anywhere.
// ponytail: ignores CLAUDE_CONFIG_DIR; subagent transcripts (<id>/) are not copied.
async function resumeArgv(past, folder) {
  if (past.agent === "claude" && past.cwd !== folder) {
    const copied = await exec("/bin/sh", ["-c",
      'src=$(ls "$HOME"/.claude/projects/*/"$1".jsonl 2>/dev/null | head -n 1); [ -n "$src" ] || exit 1; ' +
      'dst="$HOME/.claude/projects/$2"; mkdir -p "$dst" && { [ -e "$dst/$1.jsonl" ] || cp "$src" "$dst/"; }',
      "sh", past.session_id, folder.replace(/[^A-Za-z0-9]/g, "-")], { timeout: 15000 }).catch(() => null);
    if (copied?.code !== 0) return null;
  }
  return RESUME[past.agent](past.session_id);
}

// The main checkout and origin's default branch for a folder, or null when it isn't a git repo.
async function gitInfo(folder, on) {
  const git = (args) => exec("git", args, { cwd: folder, on, timeout: 15000 }).catch(() => null);
  const common = await git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common?.code !== 0) return null;
  const head = await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  return { main: common.stdout.trim().replace(/\/\.git\/?$/, ""), base: head?.code === 0 ? head.stdout.trim().replace(/^origin\//, "") : "master" };
}

// Branch -> folder of every worktree of the repo (`git worktree list --porcelain` in any of its folders).
async function worktreesOf(folder, on) {
  const r = await exec("git", ["worktree", "list", "--porcelain"], { cwd: folder, on, timeout: 15000 }).catch(() => null);
  const out = new Map();
  for (const block of (r?.stdout ?? "").split(/\n\s*\n/)) {
    const lines = block.split("\n"), path = lines.find((l) => l.startsWith("worktree "))?.slice(9);
    const branch = lines.find((l) => l.startsWith("branch refs/heads/"))?.slice(18);
    if (path && branch) out.set(branch, path);
  }
  return out;
}

// The agent to start: `want` (a knownAgents key) when given, else claude if installed, else the first installed.
// One named but not installed starts by its key, so the error shows.
async function pickAgent(want, on) {
  const all = await knownAgents({ on }).then((l) => l.filter((a) => a.installed), () => []);
  const a = want ? all.find((x) => x.key === want) : all.find((x) => x.key === "claude") ?? all[0];
  return { argv: a?.run ?? [want ?? "claude"], name: a?.name ?? a?.key ?? null };
}

// Where a repo can be picked from: every terminal folder of every space, one per folder.
function places() {
  const out = new Map(), machineOf = new Map();
  for (const s of spaces()) for (const tb of s.tabs ?? []) machineOf.set(tb.id, s.machine ?? null);
  for (const p of panes()) if (p.cwd && machineOf.has(p.tab)) out.set(`${machineOf.get(p.tab)}|${p.cwd}`, { folder: p.cwd, on: machineOf.get(p.tab) });
  return [...out.values()];
}

// A choice card: a radio dot and a title, a one-line note under it; min_w(0) lets two share the row. And a button.
const choiceCard = (t, id, on, title, note, pick) => h_flex().id(id).flex_1().min_w(0).p(10).gap(10).items_start().rounded(8).border_1().cursor_pointer()
  .border_color(on ? t.accent : t.border).bg(on ? t.selected : t.background).hover((s) => s.border_color(t.accent))
  .on_click((_e, cx) => { pick(); cx.notify(); })
  .child(div().mt(2).size(14).flex_none().flex().items_center().justify_center().rounded(7).border_1().border_color(on ? t.accent : t.muted)
    .child(div().size(6).rounded(3).bg(on ? t.accent : t.background)))
  .child(v_flex().flex_1().min_w(0).gap(2)
    .child(div().text_size(13).font_semibold().child(title))
    .child(div().text_size(12).text_color(t.dim).truncate().child(note)));
const dialogButton = (t, id, label, primary, onClick) => div().id(id).h(28).px(14).flex().items_center().justify_center().rounded(7).text_size(13)
  .cursor_pointer().bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground).hover((s) => s.opacity(0.9)).on_click(onClick).child(label);
const field = (t, id, label, state) => v_flex().gap(3)
  .child(div().text_size(11).text_color(t.dim).child(label))
  .child(div().id(id).h(28).px(8).flex().items_center().rounded(7).border_1().border_color(t.border).cursor_text()
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(state).h_full().text_size(13).text_color(t.foreground)));

export default class SessionStart extends View {

  // The dialog's facts, read once it opens: the repo (main checkout, default branch), its worktrees by branch, its
  // branches (local and origin's), the folder's branch and whether it has uncommitted changes, and the key's past
  // sessions (human-history, local folders only). The branch field starts with the PR's branch, else an existing
  // branch naming the key (local first), else a new name. "Here" is picked when the folder is already on that branch.
  init(_props, cx) {
    const s = props()?.start ?? {};
    // sessions: undefined while searching; pick: the index of the session to resume, -1 = a new one.
    this.st = { ...s, key: s.key ?? "", summary: s.summary ?? "", mode: "worktree", git: null, sessions: undefined, pick: -1, error: null, busy: false };
    this.agentName = s.agentName ?? null;
    if (!this.agentName) cx.spawn(async (cx) => { const a = await pickAgent(s.agent, s.on ?? null); if (a.name) { this.agentName = a.name; cx.notify(); } });
    this.stBranch = InputState.new({ value: prBranch(s.pr) ?? branchFor(this.st.key, this.st.summary), placeholder: "branch name" });
    this.stBase = InputState.new({ value: "", placeholder: "base branch, e.g. master" });
    for (const i of [this.stBranch, this.stBase]) i.on("submit", (_e, cx) => this.start(cx));
    // My notes for the agent: appended to its first message (a new session) or sent as one (a resumed session).
    this.stNote = TextareaState.new({ placeholder: "Notes for the agent before it starts (optional)", rows: 4 });
    this.stBranch.on("change", (_e, cx) => cx.notify());
    // The repo picker: one entry per repo of every space's terminals (plus the dialog's own folder), keyed by origin.
    // The dialog's folder stands for its repo; another repo starts from the first terminal folder in it.
    this.remotes = new Map(); this.stRepos = []; this.stGen = 0;
    cx.spawn(async (cx) => {
      const seen = new Map();
      for (const p of [{ folder: s.folder, on: s.on ?? null }, ...places()].filter((p) => p.folder)) {
        const r = await this.repoOf(p.folder, p.on);
        if (r && !seen.has(r.key)) seen.set(r.key, { ...p, key: r.key, label: r.name.split("/").pop() });
      }
      this.stRepos = [...seen.values()];
      // Outside a repo nothing is picked until the user picks one.
      if (!this.st.repo) this.st.repo = s.folder ? (await this.repoOf(s.folder, s.on ?? null))?.key ?? null : null;
      if (this.stRepos.length > 1) cx.notify();
    });
    this.loadStart(cx);
  }

  // The repo of a folder by its origin remote: `{ key, name }`, or null outside a repo. Worktrees of one repo share it.
  async repoOf(folder, on) {
    const id = `${on}|${folder}`;
    if (!this.remotes.has(id)) {
      const r = await exec("git", ["remote", "get-url", "origin"], { cwd: folder, on, timeout: 15000 }).catch(() => null);
      const name = r?.code === 0 ? repoName(r.stdout.trim()) : null;
      this.remotes.set(id, name ? { key: `${on}|${name}`, name } : null);
    }
    return this.remotes.get(id);
  }

  // Another repo picked: the dialog reads that repo's facts again; a new session is picked.
  pickRepo(r, cx) {
    const st = this.st;
    if (st.repo === r.key || st.busy) return;
    Object.assign(st, { repo: r.key, folder: r.folder, on: r.on, mode: "worktree", git: null, sessions: undefined, pick: -1, error: null });
    if (!st.pr) this.stBranch.set_value(branchFor(st.key, st.summary));
    this.loadStart(cx);
  }

  // Reads the facts of the dialog's folder (see init). A newer load (another repo picked) drops an older one.
  loadStart(cx) {
    const s = this.st, gen = ++this.stGen, live = () => gen === this.stGen;
    cx.spawn(async (cx) => {
      const git = (args) => exec("git", args, { cwd: s.folder, on: s.on, timeout: 15000 }).catch(() => null);
      const info = s.folder ? await gitInfo(s.folder, s.on) : null;
      if (!live()) return;
      if (!info) { this.st.git = false; this.st.sessions = []; cx.notify(); return; }
      const [home, wts, refs, cur, status] = await Promise.all([
        exec("sh", ["-c", 'printf %s "$HOME"'], { on: s.on }).catch(() => null),
        worktreesOf(s.folder, s.on),
        git(["for-each-ref", "--format=%(refname:short)", "refs/heads", "refs/remotes/origin"]),
        git(["rev-parse", "--abbrev-ref", "HEAD"]),
        git(["status", "--porcelain", "-uno"]),
      ]);
      if (!live()) return;
      const names = (refs?.stdout ?? "").split("\n").filter(Boolean);
      const local = new Set(names.filter((n) => !n.startsWith("origin/")));
      const remote = new Set(names.filter((n) => n.startsWith("origin/") && n !== "origin/HEAD").map((n) => n.slice(7)));
      this.st.git = { main: info.main, repo: info.main.split("/").pop(), home: home?.stdout.trim() || "~", wts, local, remote,
        cur: cur?.stdout.trim() ?? "", dirty: Boolean(status?.stdout.trim()) };
      this.stBase.set_value(info.base);
      if (!s.pr && s.key) {
        const named = [...local, ...remote].find((n) => mentions(n.toUpperCase(), s.key.toUpperCase()));
        if (named) this.stBranch.set_value(named);
      }
      if (this.st.git.cur === this.stBranch.value().trim()) this.st.mode = "here";
      cx.notify();
      // The key's past sessions in this repo (all worktrees), best first; a new session stays picked.
      const sessions = s.on || !s.key ? [] : await pastSessions(s.key.toUpperCase(), info.main);
      if (!live()) return;
      this.st.sessions = sessions;
      cx.notify();
    });
  }

  // The task description: `description` from the props, else the documented shared key `descriptionKey` names
  // ({ key, text }, written by the opener while the dialog is open; waited for up to 15 s), else "".
  async description(cx) {
    const st = this.st;
    if (st.description != null) return oneLine(st.description);
    if (!st.descriptionKey) return "";
    for (let waited = 0; ; waited += 250) {
      // contract: the opener's shared key (e.g. jira.description), optional: missing means no description.
      const d = shared(st.descriptionKey);
      if (d?.key === st.key) return oneLine(d.text);
      if (waited >= 15000) return "";
      await new Promise((resolve) => cx.timer.after(250, resolve));
    }
  }

  // Start: put the branch in place, then the agent there, in the space that already shows that folder (a new tab),
  // else a new space (worktree) or the active one (here).
  // - Worktree: the branch's worktree when it has one; else `git worktree add` next to the main checkout, from the
  //   local branch, else origin's (fetched, tracked), else a fork PR's pull/<n>/head, else a new branch from
  //   origin/<base>.
  // - Here: the folder switches to the branch (the same sources); refused while it has uncommitted changes or another
  //   worktree has the branch. Nothing to do when it is already on it.
  // - The agent: the past session resumed there (Claude's conversation file copied over when it ran in another
  //   folder), or a new one with a task (a fresh worktree: prepare it; an existing branch: read and wait; a new branch
  //   here: work on it). Outside a git repo only a new agent starts in the folder.
  start(cx) {
    const st = this.st, g = st.git;
    if (st.busy || g === null) return;
    const past = st.sessions?.[st.pick] ?? null;
    const branch = this.stBranch.value().trim(), base = this.stBase.value().trim().replace(/^origin\//, "");
    const isFork = Boolean(st.pr?.fork) && branch === prBranch(st.pr);
    const fail = (m) => { st.error = m; st.busy = false; cx.notify(); };
    if (g && (!branch || /\s/.test(branch))) return fail("Branch name without spaces");
    if (g && !g.local.has(branch) && !g.remote.has(branch) && !isFork && !base) return fail("Base branch for the new branch, e.g. master");
    const elsewhere = g && g.wts.get(branch);
    if (g && st.mode === "here" && g.cur !== branch) {
      if (g.dirty) return fail("This folder has uncommitted changes: commit or stash them, or pick Worktree");
      if (elsewhere) return fail(`${branch} is checked out in ${elsewhere}: pick Worktree to go there`);
    }
    st.busy = true; st.error = null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        const git = (cwd, args, timeout = 30000) => exec("git", args, { cwd, on: st.on, timeout });
        let folder = st.folder, fresh = false;
        if (g) {
          const isLocal = g.local.has(branch);
          let isRemote = g.remote.has(branch);
          // The newest of origin's branch (also one created since the dialog opened). A fork's head isn't on origin.
          if (!isLocal && !isFork) { const f = await git(g.main, ["fetch", "origin", branch], 120000); isRemote = f.code === 0; }
          const from = async (args) => {
            if (isLocal) return [branch];
            if (isFork) {
              const f = await git(g.main, ["fetch", "origin", `pull/${st.pr.number}/head`], 120000);
              if (f.code !== 0) throw new Error(`git fetch origin pull/${st.pr.number}/head: ${lastLine(f)}`);
              return ["-b", branch, ...args, "FETCH_HEAD"];
            }
            if (isRemote) return ["--track", "-b", branch, ...args, `origin/${branch}`];
            const f = await git(g.main, ["fetch", "origin", base], 120000);
            if (f.code !== 0) throw new Error(`git fetch origin ${base}: ${lastLine(f)}`);
            fresh = true;
            return ["-b", branch, ...args, `origin/${base}`];
          };
          if (st.mode === "worktree") {
            folder = elsewhere ?? worktreePath(g.main, branch);
            if (!elsewhere) {
              const how = await from([folder]);
              const added = await git(g.main, ["worktree", "add", ...(isLocal ? [folder, branch] : how)]);
              if (added.code !== 0) throw new Error(`git worktree add: ${lastLine(added)}`);
            }
          } else if (g.cur !== branch) {
            const done = await git(folder, ["checkout", ...(await from([]))]);
            if (done.code !== 0) throw new Error(`git checkout: ${lastLine(done)}`);
          }
        }
        const name = tabName(st.key, st.summary);
        // ponytail: one line, as the task is typed into the agent and a newline would send it early.
        const note = this.stNote.value().trim().replace(/\s*\n\s*/g, " ");
        let launch = null;
        if (past) {
          // A session that can't be resumed is an error in the dialog, never a silent new session.
          const bg = past.agent === "claude" && !st.on ? await leaveBackground(past.session_id) : null;
          if (bg) throw new Error(`${bg.title}. ${bg.body}`);
          const argv = await resumeArgv(past, folder);
          if (!argv) throw new Error(`Can't resume "${past.title || past.session_id}": its conversation file wasn't copied into this folder's project; pick New session`);
          launch = { name, argv, ...(note ? { task: note } : {}) };
          notify({ title: `Resumed ${st.key}`, body: past.title || past.session_id, level: "info" });
        }
        if (!launch) {
          const [agent, description, spec] = await Promise.all([
            pickAgent(st.agent, st.on ?? null),
            this.description(cx),
            fresh ? exec("test", ["-d", `${folder}/openspec`], { on: st.on, timeout: 15000 }).catch(() => null) : null,
          ]);
          const openspec = spec?.code === 0;
          const facts = { key: st.key, summary: st.summary, description, branch, base, pr: st.pr, openspec };
          const task = !g ? `${st.key}: ${st.summary}${about(description)}`
            : st.mode === "worktree" && (fresh || !elsewhere) ? worktreeTask({ ...facts, path: folder, main: g.main, fresh })
            : fresh ? `${st.key}: ${st.summary}${about(description)} — You are on the new branch ${branch}, created from origin/${base}. ${workOn(st.key, openspec)}`
            : existingTask(facts);
          launch = { name, argv: agent.argv, task: note ? `${task} — My notes (they come first): ${note}` : task };
        }
        // The space that already shows this folder (its own folder, or a terminal there).
        const tabSpace = new Map();
        for (const s of spaces()) if ((s.machine ?? null) === (st.on ?? null)) for (const tb of s.tabs ?? []) tabSpace.set(tb.id, s);
        const shown = [...new Set(tabSpace.values())].find((s) => s.folder === folder)
          ?? tabSpace.get(panes().find((p) => p.cwd === folder && tabSpace.has(p.tab))?.tab);
        // Layout option `auto_title` (mod auto-title, optional): its service names the tab from the agent's
        // topic, and a name given here would read to it as the user's, so the tab stays unnamed.
        const autoTitle = layoutOptions()?.auto_title === true;
        const { name: _tabName, ...unnamed } = launch;
        const tabLaunch = autoTitle ? unnamed : launch;
        if (shown) { run("space.select", { id: shown.id }); run("tab.new", { ...tabLaunch, folder }); }
        // `name` names the space only; `tab` names its first tab (else it is called "1").
        else if (st.mode === "worktree" && g) run("space.new", { ...launch, ...(autoTitle ? {} : { tab: name }), folder, machine: st.on ?? "" });
        else run("tab.new", { ...tabLaunch, ...(folder ? { folder } : {}) });
        closeOverlay(props().overlay);
      } catch (e) { fail(String(e.message ?? e)); }
    });
  }

  // The repo dropdown: the picked repo and its folder; the list opens under it (Popup, above the dialog).
  repoDropdown(t, tilde) {
    const st = this.st, cur = this.stRepos.find((r) => r.key === st.repo);
    const close = (cx) => { this.stRepoOpen = false; this.stRepoClosedAt = Date.now(); cx.notify(); };
    const line = (r) => h_flex().flex_1().min_w(0).gap(8).items_center()
      .child(div().flex_none().text_size(13).child(r?.label ?? "Pick a repository"))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(r ? tilde(r.folder) : ""));
    const trigger = h_flex().id("st-repo").w_full().h(30).px(10).gap(8).items_center().rounded(7).border_1().cursor_pointer()
      .border_color(this.stRepoOpen ? t.accent : t.border).bg(t.background).hover((s) => s.border_color(t.accent))
      .on_click((_e, cx) => {
        // A press on the trigger while open first closes the list (mouse-down-out); don't reopen it at once.
        if (Date.now() - (this.stRepoClosedAt ?? 0) < 300) return;
        this.stRepoOpen = true; cx.notify();
      })
      .child(line(cur))
      .child(svg("mods/session-start/chevron-down.svg").flex_none().size(11).text_color(t.dim));
    return Popup.new("st-repo-list", trigger).anchor("top_left").when(Boolean(this.stRepoOpen), (el) => el.content(
      v_flex().id("st-repo-menu").w(588).max_h(260).overflow_y_scroll().mt(4).p(4).gap(1)
        .rounded(8).border_1().border_color(t.border).bg(t.popover).shadow_lg()
        .on_mouse_down_out((_e, cx) => close(cx))
        .children(this.stRepos.map((r, i) => h_flex().id(`st-repo-${i}`).px(8).py(5).rounded(5).cursor_pointer()
          .bg(r.key === st.repo ? t.selected : t.popover).hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => { close(cx); this.pickRepo(r, cx); })
          .child(line(r))))));
  }

  render() {
    const t = theme(), st = this.st, g = st.git, agentName = this.agentName ?? "agent";
    const branch = this.stBranch.value().trim();
    const button = (...a) => dialogButton(t, ...a);
    const tilde = (p) => g?.home && p?.startsWith(g.home) ? "~" + p.slice(g.home.length) : p;
    const choice = (id, on, title, note, pick) => choiceCard(t, id, on, title, note, () => { pick(); st.error = null; });
    const wt = g ? g.wts.get(branch) : null;
    const isPr = Boolean(st.pr) && branch === prBranch(st.pr);
    const known = g && (g.local.has(branch) || g.remote.has(branch) || isPr);
    const kind = !g ? "" : isPr ? `PR #${st.pr.number} branch${st.pr.fork ? " (fork)" : ""}` : g.local.has(branch) ? "Existing branch"
      : g.remote.has(branch) ? "Existing branch on origin" : `New branch from origin/${this.stBase.value().trim() || "…"}`;
    const hereAbout = !g ? "" : g.cur === branch ? `${tilde(st.folder)} is on this branch`
      : g.dirty ? `${tilde(st.folder)} has uncommitted changes` : wt ? `Checked out in ${tilde(wt)}` : `Switch ${tilde(st.folder)} to it`;
    const sessions = st.sessions;
    // A past session's line: agent, age, branch, folder.
    const sessAbout = (s) => [s.agent, s.updated_at ? daysAgo(s.updated_at) : "", s.branch, tilde(s.cwd)].filter(Boolean).join(" · ");
    const section = (label) => div().text_size(11).font_semibold().text_color(t.dim).child(label.toUpperCase());
    return v_flex().id("start").size_full().bg(t.background).text_color(t.foreground).text_size(13)
      .child(v_flex().flex_none().px(16).pt(14).pb(12).gap(4).border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(14).child(`Start ${agentName} session`))
        .child(h_flex().gap(6).items_center().min_w(0)
          .child(div().flex_none().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(11).text_color(t.muted).child(st.key))
          .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(st.summary))))
      .child(v_flex().id("start-body").flex_1().min_h(0).overflow_y_scroll().px(16).py(12).gap(12)
        // The repo picker, a dropdown: shown when the spaces have more than one repo.
        .when(this.stRepos.length > 1, (e) => e.child(v_flex().gap(6)
          .child(section("Repository"))
          .child(this.repoDropdown(t, tilde))))
        .child(g === null ? div().text_color(t.dim).child("Checking the folder…")
          : g === false ? div().text_color(t.dim).child(`${tilde(st.folder) ?? "No folder"} is not a git repository: the agent starts there.`)
          : v_flex().gap(12)
            .child(h_flex().gap(8).items_end()
              .child(div().flex_1().min_w(0).child(field(t, "st-branch", `Branch · ${kind}`, this.stBranch)))
              .when(!known, (e) => e.child(div().w(150).flex_none().child(field(t, "st-base", "From origin/", this.stBase)))))
            .child(section("Where: the folder and branch the agent works in"))
            .child(h_flex().gap(8).items_stretch()
              .child(choice("mode-worktree", st.mode === "worktree", wt ? "Its worktree" : "New worktree",
                tilde(wt ?? worktreePath(g.main, branch || "…")), () => { st.mode = "worktree"; }))
              .child(choice("mode-here", st.mode === "here", `Here · ${g.repo}`, hereAbout, () => { st.mode = "here"; }))))
        // The session: a new one (first, picked) or one of the key's past sessions to resume, best first, one card each.
        .child(div().h(1).bg(t.border))
        .child(section("Session: the conversation the agent starts with"))
        .child(sessions === undefined ? div().text_size(12).text_color(t.dim).child("Looking for past sessions…")
          : v_flex().gap(6)
            .child(choice("sess-new", st.pick === -1, `New ${agentName} session`,
              sessions.length ? "Without the past context" : "No past session mentions this task", () => { st.pick = -1; }))
            .children(sessions.map((s, i) => choice(`sess-${i}`, st.pick === i, s.title || s.session_id, sessAbout(s), () => { st.pick = i; }))))
        .child(div().h(1).bg(t.border))
        .child(section("Notes: what the agent reads first"))
        .child(div().id("st-note").w_full().h(96).flex_none().overflow_hidden().px(8).py(6).rounded(7).border_1().border_color(t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Textarea.new(this.stNote).w_full().h(82).text_size(13).text_color(t.foreground)))
        .when(Boolean(st.error), (e) => e.child(div().text_size(12).text_color(t.ansi1).child(st.error))))
      .child(h_flex().flex_none().px(16).py(12).gap(8).justify_end().border_t(1).border_color(t.border)
        .child(button("st-cancel", "Cancel", false, () => closeOverlay(props().overlay)))
        .child(button("st-start", st.busy ? "Starting…" : st.pick >= 0 ? "Resume" : "Start", true, (_e, cx) => this.start(cx))));
  }
}
