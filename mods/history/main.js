import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, TextView, Input, InputState } from "gpui-base";
import { exec, home, theme, spaces, panes, focused, readTextFile, run, notify, props, closeOverlay, openOverlay, shared, window, setShared, layoutOptions } from "herdr";
import { modelFor, runModel, describe, USE, PROJECT } from "./ai.js";
import { Markdown, pasteToAgent } from "./markdown.js";
import { leaveBackground } from "./claude-bg.js";

// Past agent sessions (Claude, Codex, OpenCode, ...) from human-history (`human-history`, github.com/gandriyko/human-history).
// Typing searches prompts and answers; an empty query lists the latest sessions. Results are limited to the
// active space's project (git repo, all its worktrees). Click opens the conversation as Markdown, with
// Resume (a new tab in the session's folder); right-click copies the session id.
const LIMIT = 50;
const PAGE = 30; // messages rendered per "Show more": long sessions have hundreds

// How each agent reopens a session: human-history's own table (src/resume.rs, resume_argv).
// ponytail: a Hermes session from a profile database also needs `-p <profile>`; add it if one shows up.
const RESUME = {
  claude: (id) => ["claude", "--resume", id],
  codex: (id) => ["codex", "resume", "--no-daemon", id], // as Herdr starts codex: the shared daemon runs outside Herdr
  opencode: (id) => ["opencode", "--session", id],
  copilot: (id) => ["copilot", `--resume=${id}`], // the value is optional: `--resume <id>` may not bind
  pi: (id) => ["pi", "--session", id],
  hermes: (id) => ["hermes", "--resume", id, "--no-restore-cwd"],
};
const BIN = "human-history"; // the human-history CLI binary (src/cli.rs: name = "human-history")
// Herdr started from the Dock/Finder has a short PATH without ~/.cargo/bin, where `cargo install` puts it.
const CARGO_BIN = "/.cargo/bin/" + BIN;
const REPO ="https://github.com/gandriyko/human-history";
const INSTALL = `cargo install --git ${REPO}`; // README: built from source, needs a Rust toolchain
const SAFE_ID =/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/; // as human-history: never an option-looking id in argv

// The agent's logo, copied from Herdr's icons/ (LobeHub, Lucide; see icons/LICENSES.md there). Claude and Codex
// keep their colors (Codex has its white square removed); the rest are one-color glyphs tinted with the text color (pi's is white, so never as-is).
const COLOR_ICONS = new Set(["claude", "codex"]);
const TINT_ICONS = new Set(["opencode", "copilot", "pi", "hermes"]);
const agentIcon = (agent, size) => COLOR_ICONS.has(agent) ? image(`mods/history/icons/agents/${agent}.svg`).size(size)
  : svg(`mods/history/icons/agents/${TINT_ICONS.has(agent) ? agent : "agent"}.svg`).size(size);

const tabName = (title) => {
  const t = (title ?? "").trim().replace(/\s+/g, " ");
  return t.length > 40 ? t.slice(0, 40).replace(/\s+\S*$/, "") + "…" : t;
};

// A session's conversation in its own tab, one per space: the one shown before is closed. The new tab gets the
// session in its props, so it loads in init().
// history.nav: space id -> { list: sessions opened there (the last 20), at: the one shown }, for the mouse's
// back / forward. Shared state, since every conversation is a new copy of this mod.
const NAV = "history.nav", NAV_MAX = 20;

const spaceId = () => spaces().find((p) => p.active)?.id;

// The panes of this space's conversation tab (the list itself is not in a tab).
function conversations() {
  const ids = new Set((spaces().find((p) => p.active)?.tabs ?? []).map((c) => c.id));
  return panes().filter((p) => p.mod === "history" && ids.has(p.tab));
}

function saveNav(space, nav) {
  const known = new Set(spaces().map((p) => p.id));
  const all = Object.fromEntries(Object.entries(shared(NAV) ?? {}).filter(([id]) => known.has(id)));
  setShared(NAV, { ...all, [space]: nav });
}

function showConversation(session) {
  const space = spaceId(), old = conversations(), all = panes();
  // The new tab first: closing a space's last tab would close the space.
  run("tab.new", { name: tabName(session.title) || "History", mod: "history", space, props: { session } });
  for (const p of old) {
    // Beside other panes in its tab: only the pane goes.
    if (all.some((x) => x.tab === p.tab && x.pane !== p.pane)) run("pane.close", { pane: p.pane });
    else run("tab.close", { id: p.tab, confirmed: true });
  }
}

function openConversation(s) {
  const space = spaceId();
  const { session_id, key, agent, title, cwd, branch, repo, worktree, updated_at, favorite } = s;
  const session = { session_id, key, agent, title, cwd, branch, repo, worktree, updated_at, favorite };
  const nav = shared(NAV)?.[space] ?? { list: [], at: -1 };
  // A new one ends the forward history, as in browsers.
  const list = nav.list.slice(0, nav.at + 1);
  if (list.at(-1)?.key !== key) list.push(session);
  else list[list.length - 1] = session;
  const kept = list.slice(-NAV_MAX);
  saveNav(space, { list: kept, at: kept.length - 1 });
  showConversation(session);
  // Opened as a dialog: the tab would be behind it.
  if (props()?.overlay) closeOverlay(props().overlay);
}

// Mouse back (-1) / forward (1). Back with nowhere left to return to closes the conversation tab (not the
// space's only tab: that would close the space). With the tab closed, forward reopens the last one shown.
function navConversation(dir) {
  const space = spaceId(), nav = shared(NAV)?.[space], open = conversations();
  if (!open.length) {
    if (dir > 0 && nav?.list[nav.at]) showConversation(nav.list[nav.at]);
    return;
  }
  const at = (nav?.at ?? 0) + dir;
  if (nav?.list[at]) {
    saveNav(space, { list: nav.list, at });
    showConversation(nav.list[at]);
  } else if (dir < 0) {
    const all = panes(), tabs = spaces().find((p) => p.id === space)?.tabs.length ?? 0;
    for (const p of open) {
      if (all.some((x) => x.tab === p.tab && x.pane !== p.pane)) run("pane.close", { pane: p.pane });
      else if (tabs > 1) run("tab.close", { id: p.tab, confirmed: true });
    }
  }
}

async function resume(s) {
  const argv = RESUME[s.agent]?.(s.session_id);
  if (!argv || !SAFE_ID.test(s.session_id)) {
    notify({ title: "Can't resume", body: `${s.agent} session ${s.session_id}`, level: "error" });
    return false;
  }
  // The session's own folder, so the agent finds its history; the active space keeps it with this project.
  let folder = s.cwd || null;
  // A removed worktree leaves sessions whose folder is gone (tab.new then fails with "cannot start /bin/zsh"):
  // resume in the main checkout of the active space's repo instead.
  if (folder && !(await ok("test", ["-d", folder]))) {
    const moved = await mainCheckout(s);
    if (!moved) {
      notify({ title: "Can't resume: folder is gone", body: folder, level: "error" });
      return false;
    }
    // Claude looks a session up only under its folder's project dir (~/.claude/projects/<path, non-alnum → "-">),
    // so copy the conversation there; other agents find a session by id from anywhere.
    // ponytail: ignores CLAUDE_CONFIG_DIR; subagent transcripts (<id>/) are not copied.
    if (s.agent === "claude" && !(await ok("/bin/sh", ["-c",
      'src=$(ls "$HOME"/.claude/projects/*/"$1".jsonl 2>/dev/null | head -n 1); [ -n "$src" ] || exit 1; ' +
      'dst="$HOME/.claude/projects/$2"; mkdir -p "$dst" && { [ -e "$dst/$1.jsonl" ] || cp "$src" "$dst/"; }',
      "sh", s.session_id, moved.replace(/[^A-Za-z0-9]/g, "-")]))) {
      notify({ title: "Can't resume: conversation file not found", body: `claude session ${s.session_id}`, level: "error" });
      return false;
    }
    notify({ title: "Resumed in the main checkout", body: `${folder} is gone; opened in ${moved}. Its uncommitted changes are lost.` });
    folder = moved;
  }
  const bg = s.agent === "claude" ? await leaveBackground(s.session_id) : null;
  if (bg) { notify({ ...bg, level: "error" }); return false; }
  // Named after the session: an unnamed tab shows its number until the agent sets a terminal title, if ever.
  // With the layout option `auto_title` (mod auto-title, optional) its service names the tab instead, and a
  // name given here would read to it as the user's, so the tab stays unnamed.
  const name = layoutOptions()?.auto_title === true ? "" : tabName(s.title);
  const space = await spaceFor(s);
  // The session and its folder are on this computer: with no space here for it and another machine's space shown, a new
  // space on this computer ("") takes it, never a tab over there.
  if (!space && awayFromHere()) run("space.new", { machine: "", argv, ...(name ? { tab: name } : {}), ...(folder ? { folder } : {}) });
  else run("tab.new", { argv, ...(name ? { name } : {}), ...(folder ? { folder } : {}), ...(space ? { space } : {}) });
  // Opened as a dialog (e.g. the jira mod's "Find in history"): the new tab is what the user wanted, so get out of its way.
  if (props()?.overlay) closeOverlay(props().overlay);
  return true;
}

// ---- AI mode: Claude Code answers a question about past sessions through `human-history mcp` ----
// No built-in tools (--tools ""), only these MCP tools (query: read-only SQL over the index, enforced by human-history),
// and no user settings (--setting-sources ""): no hooks or CLAUDE.md, so a question costs cents, not dimes.
const AI_TOOLS = ["mcp__human-history__search_sessions", "mcp__human-history__read_session", "mcp__human-history__query"];
const AI_SESSIONS = 8; // sessions listed under an answer
const AI_TIMEOUT = 600000;
const aiPrompt = (q, where, repo) => [
  "Answer the user's question about their past conversations with coding agents, using the human-history tools.",
  where ? `The user is working in ${where}. Search ONLY this project: search_sessions with project_dir="${where}"` +
    (repo ? `, and in query always filter sessions.repo = '${repo.replace(/'/g, "''")}'` : `, and in query always filter sessions.cwd under it`) +
    ". Never use or name sessions of other projects." : null,
  `Today is ${new Date().toISOString().slice(0, 10)}.`,
  "Use query for what plain search can't do: FTS5 OR, NEAR, word-form prefixes (word*), counts, dates. " +
    "Read a session with read_session before you quote it.",
  "Answer briefly, in Markdown, in the language of the question. Name the sessions you rely on.",
  `End with one line exactly: SESSIONS: <session_id> <session_id> ... (full ids, at most ${AI_SESSIONS}, most relevant first; ` +
    "only \"SESSIONS:\" when none).",
  "",
  `Question: ${q}`,
].filter((l) => l !== null).join("\n");
// claude with stdin closed (else -p waits 3 s for piped input). Herdr started from the Dock has a short PATH, so
// a claude that isn't on it is run through the interactive shell, as lib/ai.js does (fish keeps its own syntax).
const NO_STDIN = 'exec "$0" "$@" </dev/null';
const VIA_SHELL = `case "\${SHELL##*/}" in fish) exec "$SHELL" -ic '$argv </dev/null' "$0" "$@" ;; *) exec "\${SHELL:-/bin/sh}" -ic '"$0" "$@" </dev/null' "$0" "$@" ;; esac`;
async function runClaude(cmd, args, cwd) {
  const r = await exec("/bin/sh", ["-c", NO_STDIN, cmd, ...args], { cwd, timeout: AI_TIMEOUT });
  if (r.code !== 127) return r;
  const s = await exec("/bin/sh", ["-c", VIA_SHELL, cmd, ...args], { cwd, timeout: AI_TIMEOUT });
  if (s.code === 127) throw new Error(`\`${cmd}\` isn't installed (not even in your interactive shell): AI mode runs Claude Code`);
  return s;
}

// The model for AI mode: "History AI" in the AI models window (wb-ai), shared through ai.js.
// contract: wb.ai.use / wb.ai.project / wb.ai.models are written by wb-ai; all optional. Nothing picked for
// history (or the keys missing): Claude sonnet (haiku missed sessions a plain search found), not modelFor's
// first-model fallback (often Opus, more cost for the same answers).
const BUILTIN = { id: "builtin", name: "Claude sonnet", provider: "claude", command: "claude", model: "sonnet" };
const aiModel = () => ((shared(USE) ?? {}).history || shared(PROJECT)?.["*"]?.history?.model ? modelFor("history", "*") : null) ?? BUILTIN;
const openAiSettings = () => openOverlay({ mod: "wb-ai", kind: "dialog", width: 560, props: { use: "history", project: "*", projectName: "All projects" } });
// A TOML basic string for codex -c (JSON escapes are valid TOML ones for paths).
const toml = (s) => JSON.stringify(String(s));

// One question to the model, with only the human-history MCP server. → { text, cost?, turns? }
async function askModel(m, prompt, bin, cwd) {
  if (m.provider === "codex") {
    // codex: -c replaces the mcp_servers table, so the person's own servers stay out; read-only sandbox (ai.js).
    // ponytail: no cost or turn count from codex (-o keeps only the final message).
    const text = await runModel(m, prompt, { cwd, extra: ["-c", `mcp_servers={${toml("human-history")}={command=${toml(bin)},args=["mcp"]}}`] });
    return { text };
  }
  if (m.provider !== "claude") throw new Error(`${m.name}: History AI needs a CLI that calls MCP tools (Claude or Codex), not a ${m.provider} model`);
  const mcp = JSON.stringify({ mcpServers: { "human-history": { command: bin, args: ["mcp"] } } });
  const r = await runClaude(m.command || "claude", ["-p", prompt, ...(m.model ? ["--model", m.model] : []), "--mcp-config", mcp, "--strict-mcp-config", "--tools", "",
    // --no-session-persistence: each question was saved as a Claude session, which human-history then indexed and
    // searches found ("Answer the user's question about their past conversations…" rows).
    "--setting-sources", "", "--no-session-persistence", "--output-format", "json", "--allowedTools", ...AI_TOOLS], cwd);
  let out;
  try { out = JSON.parse(r.stdout); } catch { throw new Error((r.stderr || r.stdout || "claude gave no answer").trim().slice(-300)); }
  if (out.is_error || r.code !== 0) throw new Error(String(out.result || r.stderr || "claude failed").trim().slice(0, 300));
  return { text: String(out.result ?? ""), cost: out.total_cost_usd, turns: out.num_turns };
}

const ok = async (cmd, args) =>(await exec(cmd, args, { timeout: 5000 }).catch(() => ({ code: 1 }))).code === 0;

// A folder's shared git dir (all worktrees have the same one), as human-history stores it in sessions.repo; else "".
async function repoOf(folder) {
  const r = await exec("git", ["-C", folder, "rev-parse", "--path-format=absolute", "--git-common-dir"], { timeout: 5000 }).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() : "";
}

// Is the shown space on another machine? Sessions are always this computer's.
const awayFromHere = () => Boolean(spaces().find((p) => p.active)?.machine);

// The active space's repo, its main worktree (the parent of the shared .git dir); else the active folder. With another
// machine's space shown, its paths mean nothing here: the session's own repo, if it is still there.
async function mainCheckout(s) {
  if (awayFromHere()) {
    const main = s.repo?.endsWith("/.git") ? s.repo.slice(0, -5) : null;
    return main && (await ok("test", ["-d", main])) ? main : null;
  }
  const at = place();
  if (!at) return null;
  const git = await repoOf(at);
  return git.endsWith("/.git") ? git.slice(0, -5) : at;
}

// The space a session belongs to: the active one when it works in the session's repo (or folder), else the first
// local space that does; null when none (then the active space, or a new one here when that is on another machine). Runs only on Resume.
// ponytail: one git call per local space folder; fine for tens of spaces.
async function spaceFor(s) {
  const all = spaces().filter((p) => !p.machine), ps = panes();
  const folders = (sp) => {
    const tabs = new Set((sp.tabs ?? []).map((c) => c.id));
    return [...new Set([...ps.filter((p) => tabs.has(p.tab) && p.cwd).map((p) => p.cwd), sp.folder].filter(Boolean))];
  };
  const inFolder = (f) => s.cwd && (s.cwd === f || s.cwd.startsWith(f + "/"));
  for (const sp of [...all.filter((p) => p.active), ...all.filter((p) => !p.active)]) {
    for (const f of folders(sp)) if (s.repo ? (await repoOf(f)) === s.repo : inFolder(f)) return sp.id;
  }
  return null;
}

// Where the active space works now: its focused terminal's folder, else the first known one (as tabs-copy).
// ponytail: a space on another machine still searches this machine's history with its remote path.
// props().folder (a block in another mod's dialog, e.g. jira's Start session) pins it to that folder instead.
function place() {
  if (props()?.folder) return props().folder;
  const sp = spaces().find((p) => p.active), ps = panes();
  const tabs = new Set((sp?.tabs ?? []).map((c) => c.id));
  return ps.find((p) => p.focused && tabs.has(p.tab))?.cwd ?? ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd ?? sp?.folder ?? null;
}

// How long ago, for the list: "<1m", "40m", "5h" within a day, else "3d".
const ago = (iso) => {
  const min = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
  return min < 1 ? "<1m" : min < 60 ? `${min}m` : min < 1440 ? `${Math.floor(min / 60)}h` : `${Math.floor(min / 1440)}d`;
};

// Local time: today as "13:04", else "2026-10-20" (or "2026-10-20 13:04" with `time`).
const day = (iso, time = false) => {
  const d = new Date(iso), pad = (n) => String(n).padStart(2, "0");
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  if (d.toDateString() === new Date().toDateString()) return hm;
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return time ? `${date} ${hm}` : date;
};

export default class History extends View {

  init(_props, cx) {
    this.bin = BIN; this.found = false;
    // Conversations drawn as GitHub does. No pictures: a transcript is agent output, and fetching its URLs
    // could send data out. Links open only with ⌘ held (see detail).
    // ponytail: measured against one TextView per message on a 182-message, 76k-char session: no footprint difference
    // above the ~10 MB noise; opening all 182 took 1.3 s of CPU instead of 1.1 s; idle CPU unchanged.
    this.md = new Markdown({
      mod: "history", source: () => null,
      // Redraw only when the "To agent" button appears or goes.
      selected: (text, cx) => { const had = Boolean(this.picked); this.picked = text; if (had !== Boolean(text)) cx.notify(); },
      allow: () => Boolean(this.cmd),
      relative: (path) => { if (path.startsWith("/")) exec("open", [path]).catch(() => {}); },
      // While ⌘ is held, each link gets an accent fill: it opens now. Ranges are in the Markdown source
      // (UTF-16, as JS strings index): [label](url), <url> and bare URLs.
      decorate: (view, md) => !this.cmd ? view
        : [...md.matchAll(/\[[^\]]*\]\([^)\s]+\)|<https?:\/\/[^>\s]+>|https?:\/\/[^\s<>)\]]+/g)]
          .reduce((v, l) => v.highlight_range(l.index, l.index + l[0].length, theme().accent + "40"), view),
    });
    // A conversation's tab (openConversation): no list, search or timers.
    this.tab = props()?.session ?? null;
    if (this.tab) {
      this.open = { session: this.tab, messages: [], shown: PAGE, loading: true };
      cx.spawn(async (cx) => { await this.locate(); this.show(this.tab, cx); });
      return;
    }
    this.results = []; this.error = null; this.loading = false; this.seq = 0;
    this.open = null; // { session, messages, shown, error }
    // human-history -s: titles only, or prompts + answers; "ai": a question for Claude instead of a search.
    const scope = localStorage.getItem("scope");
    this.scope = scope === "title" || scope === "ai" ? scope : "both";
    this.ai = null; this.aiSeq = 0; // { q, loading, answer, sessions, error, cost, turns } of the last question
    this.question = InputState.new({ placeholder: "Ask about past sessions, press Enter" });
    this.question.on("submit", (_e, cx) => this.ask(cx));
    // The clear button shows only with text: redraw when the field turns empty or not, not on every key.
    this.typed = false;
    this.question.on("change", (_e, cx) => { const v = Boolean(this.question.value()); if (v !== this.typed) { this.typed = v; cx.notify(); } });
    this.where = undefined; // the folder the results were asked for; render re-asks when the space moves
    // Opened as a dialog with props().query (the jira mod passes a task key): start with that search.
    this.search = InputState.new({ value: String(props()?.query ?? ""), placeholder: "Search sessions" });
    this.search.on("change", (_e, cx) => {
      const seq = ++this.seq;
      cx.timer.after(250, (cx) => { if (seq === this.seq) this.find(cx); });
    });
    this.search.on("submit", (_e, cx) => this.find(cx));
    this.reindex(cx);
    cx.timer.every(5 * 60 * 1000, (cx) => { if (window()?.visible === false) this.missed = true; else this.reindex(cx); });
    // Another space (or its terminal moved to another folder): search there. Not from render():
    // a task spawned with render's cx never ran, which left the spinner on until the next re-index.
    // ponytail: a 2 s string compare, no exec; nothing to subscribe to for "the place changed".
    // Each tick copies spaces/panes from the host, so not every 500 ms.
    cx.timer.every(2000, (cx) => {
      if (window()?.visible === false) return;
      if (this.missed) { this.missed = false; this.reindex(cx); }
      if (!this.missing && place() !== this.where) this.find(cx);
      this.track(cx);
    });
    this.current = null; this.term = undefined; // the focused agent's session id, highlighted in the list
    this.track(cx);
  }

  // The session of the agent in the focused terminal, highlighted in the list. Claude Code only: it writes
  // ~/.claude/sessions/<pid>.json (sessionId) for each running process; `hc get` gives the terminal's foreground pid.
  // ponytail: other agents keep no such file. Asked on a focus change or a new list (`force`), not every tick:
  // a Claude started (or /clear) in the same terminal shows after the next list refresh.
  track(cx, force = false) {
    const term = focused()?.terminal;
    if (!term || (!force && term === this.term)) return; // a mod pane or no focus: keep the last one
    this.term = term;
    cx.spawn(async (cx) => {
      let id = null;
      try {
        const r = await exec("hc", ["get", term, "--json"], { timeout: 5000 });
        const pid = r.code === 0 ? JSON.parse(r.stdout).foreground?.pid : null;
        if (Number.isInteger(pid)) id = JSON.parse(await readTextFile(`${home()}/.claude/sessions/${pid}.json`) ?? "{}").sessionId ?? null;
      } catch { /* hc missing, not Claude, or no file: nothing to highlight */ }
      if (term === this.term && id !== this.current) { this.current = id; cx.notify(); }
    });
  }

  // The panel goes: a running recording stops.

  // PATH first, then ~/.cargo/bin; this.bin is what every call runs, this.found says one of them exists.
  async locate() {
    const test = async (sh) => (await exec("/bin/sh", ["-c", sh]).catch(() => ({ code: 1 }))).code === 0;
    this.found = true;
    // this.binPath: the full path, for the MCP server claude starts (its PATH may differ from ours).
    const r = await exec("/bin/sh", ["-c", `command -v ${BIN}`]).catch(() => null);
    if (r?.code === 0) { this.bin = BIN; this.binPath = r.stdout.trim(); return; }
    const path = home() + CARGO_BIN;
    if (await test(`test -x '${path}'`)) { this.bin = this.binPath = path; return; }
    this.bin = this.binPath = BIN; this.found = false;
  }

  reindex(cx) {
    if (this.indexing) return; // one human-history index at a time: clicks or the timer while one runs wait for it
    this.indexing = true; this.loading = true; cx.notify();
    cx.spawn(async (cx) => {
      // exec rejects when human-history can't start (or times out); `command -v` tells "not installed" apart.
      await this.locate();
      const r = await exec(this.bin, ["index"], { timeout: 120000 }).catch((e) => ({ code: -1, stderr: String(e.message ?? e) }));
      this.indexing = false;
      this.missing = r.code === -1 && !this.found;
      if (this.missing || r.code !== 0) {
        this.error = this.missing ? null : `human-history index: ${(r.stderr || r.stdout).trim()}`;
        this.results = []; this.loading = false; cx.notify(); return;
      }
      this.find(cx);
    });
  }

  find(cx) {
    // AI mode searches only on Enter (ask); keep the folder current for the project line and the next question.
    if (this.scope === "ai") {
      // reindex() set loading for the search it hands over to; none follows here, so the header spinner stops.
      const where = place();
      if (where !== this.where || this.loading) { this.where = where; this.loading = false; cx.notify(); }
      return;
    }
    const seq = ++this.seq, query = this.search.value().trim();
    // Never global: human-history -f repository takes the project (git repo, all its worktrees; else that folder)
    // from its working directory, the active space's folder. No folder: nothing to search.
    const where = place();
    // Another project: never leave the old one's sessions under the new folder while this one loads.
    if (where !== this.where) this.results = [];
    this.where = where;
    if (this.missing) return; // the install hint stays until refresh finds human-history
    if (!where) { this.results = []; this.error = null; this.loading = false; return; }
    this.loading = true;
    cx.spawn(async (cx) => {
      cx.notify();
      try {
        // human-history takes the project from HH_CWD before its working directory (cli.rs cwd()); the human-history Herdr
        // plugin sets HH_CWD, so a stray one would pick another project. Set it to ours.
        const r = await exec("/usr/bin/env", [`HH_CWD=${where}`, this.bin, "search", query, "--json", "-s", this.scope, "-f", "repository", "--limit", String(LIMIT)], { cwd: where, timeout: 120000 });
        if (seq !== this.seq) return; // a newer query is on its way
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        this.results = JSON.parse(r.stdout); this.error = null;
        this.track(cx, true);
      } catch (e) {
        if (seq === this.seq) { this.error = String(e.message ?? e); this.results = []; }
      } finally {
        if (seq === this.seq) { this.loading = false; cx.notify(); }
      }
    });
  }

  // AI mode: Claude answers the question with the human-history MCP tools; the sessions it names (last line
  // "SESSIONS: <id> ...") are listed under the answer, opened like search results. A newer question wins.
  // ponytail: an older claude still runs to its end (exec can't be cancelled); only its answer is dropped.
  ask(cx) {
    const q = this.question.value().trim(), where = place();
    if (!q || this.missing) return;
    const seq = ++this.aiSeq;
    const ai = this.ai = { q, model: aiModel(), loading: true, answer: "", sessions: [], error: null };
    this.open = null; cx.notify();
    cx.spawn(async (cx) => {
      try {
        // The project: its shared git dir (all worktrees), else the folder itself. Sessions outside it are dropped
        // below even if Claude names them, so the answer's rows (and Resume) stay in this project.
        const repo = where ? await repoOf(where) : "";
        const mine = (s) => !where || (repo ? s.repo === repo : s.cwd === where || s.cwd?.startsWith(where + "/"));
        const out = await askModel(ai.model, aiPrompt(q, where, repo), this.binPath || this.bin, where || home());
        if (seq !== this.aiSeq) return;
        const text = out.text.trim();
        const m = text.match(/^\s*SESSIONS:(.*)$/m);
        ai.answer = (m ? text.slice(0, m.index) : text).trim() || "(no answer)";
        ai.cost = out.cost; ai.turns = out.turns;
        cx.notify();
        const ids = [...new Set((m?.[1] ?? "").split(/[\s,]+/).map((id) => id.replace(/^[a-z]+:/, "")) // haiku sometimes writes "claude:<id>"
          .filter((id) => SAFE_ID.test(id)))].slice(0, AI_SESSIONS);
        for (const id of ids) {
          // Only the session row is kept; the messages `show` returns are dropped here.
          const s = await exec(this.bin, ["show", id, "--json"], { timeout: 30000 }).catch(() => null);
          if (seq !== this.aiSeq) return;
          try { const row = s?.code === 0 && JSON.parse(s.stdout).session; if (row && mine(row)) ai.sessions.push(row); } catch { /* a bad id: skip it */ }
        }
      } catch (e) {
        if (seq === this.aiSeq) ai.error = String(e.message ?? e);
      }
      if (seq === this.aiSeq) { ai.loading = false; cx.notify(); }
    });
  }

  aiView(t) {
    const ai = this.ai, m = ai?.model ?? aiModel();
    // The model in use; a click opens its pick ("History AI" in the AI models window of the wb-ai mod).
    const modelLine = div().id("ai-model").px(4).text_size(11).text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
      .tooltip("Pick the model for History AI (wb-ai mod)").on_click(() => openAiSettings())
      .child(`${m.name} · ${describe(m)} ⚙`);
    if (!ai) return v_flex().gap(4).child(modelLine).child(div().p(8).text_color(t.dim).child("Ask about past sessions in your own words and press Enter. "
      + "The model searches the history (full text and SQL over the index) and answers with the sessions it used."));
    return v_flex().gap(6)
      .child(div().px(4).pt(2).text_size(12).text_color(t.muted).child(ai.q))
      .child(modelLine)
      .when(ai.loading && !ai.answer, (e) => e.child(h_flex().p(8).gap(6).items_center().text_color(t.dim)
        .child(svg("mods/history/icons/refresh.svg").size(12).spin(900)).child(`${m.name} is searching the history…`)))
      .when(Boolean(ai.error), (e) => e.child(div().p(8).text_color(t.ansi1).child(ai.error)))
      .when(Boolean(ai.answer), (e) => e.child(div().p(8).rounded(8).bg(t.raised).border_1().border_color(t.border).text_size(this.md.size)
        .child(TextView.markdown(`ai-answer-${this.aiSeq}`, ai.answer).selectable(true))))
      .when(ai.cost != null, (e) => e.child(div().px(4).text_size(11).text_color(t.dim)
        .child([`${ai.turns} turns`, `$${Number(ai.cost).toFixed(2)}`, ai.loading ? "loading sessions…" : null].filter(Boolean).join(" · "))))
      .children(ai.sessions.map((s) => this.row(s, t)));
  }

  show(session, cx) {
    this.md.reset(); this.picked = null;
    this.open = { session, messages: [], shown: PAGE, loading: true };
    cx.notify();
    cx.spawn(async (cx) => {
      const open = this.open;
      try {
        // {"session": {...}, "messages": [{role: "user" | "assistant", ts, text}]}, text as the agent wrote it.
        const r = await exec(this.bin, ["show", session.session_id, "--json"], { timeout: 120000 });
        if (r.code !== 0) {
          const message = (r.stderr || r.stdout).trim();
          // human-history before `show --json` (human-history 33a0d84) rejects the flag.
          throw new Error(/--json/.test(message) ? `This human-history is too old for the panel: update it (${INSTALL})` : message);
        }
        open.messages = JSON.parse(r.stdout).messages.filter((m) => m.text?.trim());
      } catch (e) { open.error = String(e.message ?? e); }
      open.loading = false; cx.notify();
    });
  }

  // Favorite star, on every session: filled when it's a favorite (human-history lists those first), an outline
  // otherwise; a click toggles it. Its own mouse down stops there, so the row doesn't open.
  star(s, t, id) {
    return div().id(id).size(18).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
      .text_color(s.favorite ? t.ansi3 : t.dim).hover((st) => st.bg(t.hover).text_color(t.ansi3))
      .tooltip(s.favorite ? "Remove from favorites" : "Add to favorites")
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.toggleFavorite(s, cx); })
      .child(svg(`mods/history/icons/${s.favorite ? "star" : "star-outline"}.svg`).size(12));
  }

  // human-history favorite / unfavorite (idempotent, exit 1 on no or an ambiguous match). The star flips at once;
  // a failure flips it back. Then the list is asked again: favorites move to the top.
  toggleFavorite(s, cx) {
    const want = !s.favorite;
    const set = (v) => { for (const x of [s, ...(this.results ?? []), ...(this.ai?.sessions ?? []), this.open?.session]) if (x?.key === s.key) x.favorite = v; };
    set(want); cx.notify();
    cx.spawn(async (cx) => {
      const r = await exec(this.bin, [want ? "favorite" : "unfavorite", s.session_id]).catch((e) => ({ code: -1, stderr: String(e.message ?? e) }));
      if (r.code !== 0) {
        set(!want);
        notify({ title: `Couldn't ${want ? "add to" : "remove from"} favorites`, body: (r.stderr || r.stdout || "").trim(), level: "error" });
      }
      if (!this.tab) this.find(cx);
    });
  }

  row(s, t) {
    const snippet = (s.snippet ?? "").replace(/\s+/g, " ").trim();
    const where = s.worktree ?? s.cwd ?? "";
    // Left: agent, title, snippet, details. Right: how long ago, the favorite star under it.
    // The focused agent's own session: selected look, as in the other lists.
    const current = Boolean(this.current) && s.session_id === this.current;
    return h_flex().id(`s-${s.key}`).flex_none().px(8).py(6).gap(8).items_start().rounded(6).cursor_pointer()
      .when(current, (e) => e.bg(t.selected)).hover((st) => st.bg(t.hover)).tooltip(`${s.agent} · ${where}${s.branch ? ` · ${s.branch}` : ""}`)
      // A double-click resumes: its second press lands on the same row.
      .on_mouse_down("left", (e) => { if (e.click_count === 2) this.resumeSession(s); else if (e.click_count === 1) openConversation(s); })
      .on_mouse_down("right", (_e, cx) => cx.write_to_clipboard(s.session_id))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(6).items_center()
          .child(div().flex_none().text_color(t.muted).child(agentIcon(s.agent, 14)))
          .child(div().flex_1().min_w(0).truncate().child(s.title || "(untitled)")))
        // At most two lines of the snippet: gpui has no line_clamp, so cap the height.
        .when(Boolean(snippet), (e) => e.child(div().text_size(12).text_color(t.muted).max_h(34).overflow_hidden().child(snippet)))
        .child(div().text_size(11).text_color(t.dim).truncate()
          // The project is the panel's own (shown above the list), so only what differs per session.
          .child([s.branch, `${s.user_count}↔${s.assistant_count}`, s.hits ? `${s.hits} hits` : null].filter(Boolean).join(" · "))))
      .child(v_flex().flex_none().gap(2).items_end()
        .child(div().text_size(11).text_color(t.dim).tooltip(day(s.updated_at, true)).child(ago(s.updated_at)))
        .child(h_flex().gap(2).items_center()
          .when(Boolean(RESUME[s.agent]), (e) => e.child(div().id(`resume-${s.key}`).size(18).flex_none().flex().items_center().justify_center()
            .rounded(4).cursor_pointer().text_color(t.dim).hover((st) => st.bg(t.hover).text_color(t.accent)).tooltip("Resume in a new tab")
            // As the star: its own press stops there, so the row doesn't open.
            .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.resumeSession(s); })
            .child(svg("mods/history/icons/play.svg").size(12))))
          .child(this.star(s, t, `star-${s.key}`))));
  }

  detail(t, cx) {
    const { session: s, messages: list, shown } = this.open;
    const message = (m, i) => {
      const user = m.role === "user";
      const text = m.text.trim();
      return v_flex().flex_none().gap(4).p(8).rounded(8)
        .bg(user ? t.raised : t.background).border_1().border_color(t.border)
        .child(h_flex().gap(6).text_size(11)
          .child(div().font_semibold().text_color(user ? t.accent : t.muted).child(user ? "USER" : s.agent.toUpperCase()))
          .when(Boolean(m.ts), (e) => e.child(div().text_color(t.dim).child(day(m.ts, true)))))
        // Only ⌘-click opens a link: the first message sits where the clicked row was, and a missed click
        // on it should not open the browser. The handler gets no modifiers, so this.cmd is the last seen state.
        .child(this.md.element(`msg-${s.key}-${i}`, text, t, cx));
    };
    const trackCmd = (on, cx) => { if (on !== Boolean(this.cmd)) { this.cmd = on; cx.notify(); } };
    return v_flex().gap(6)
      .on_mouse_move((e, cx) => trackCmd(e.modifiers.platform, cx))
      .on_modifiers_changed((e, cx) => trackCmd(e.modifiers.platform, cx))
      .on_hover((on, cx) => { if (!on) trackCmd(false, cx); })
      .on_mouse_down("left", (e, cx) => trackCmd(e.modifiers.platform, cx))
      .child(v_flex().gap(2).px(2)
        .child(h_flex().gap(4).items_center()
          .child(this.star(s, t, "star-open"))
          .child(div().flex_1().min_w(0).font_semibold().text_size(13).child(s.title || "(untitled)")))
        .child(div().text_size(11).text_color(t.dim).child(`${s.agent} · ${s.cwd ?? ""}${s.branch ? ` · ${s.branch}` : ""} · ${day(s.updated_at)}`)))
      .when(this.open.loading, (e) => e.child(div().p(8).text_color(t.dim).child("Loading…")))
      .when(Boolean(this.open.error), (e) => e.child(div().p(8).text_color(t.ansi1).child(this.open.error)))
      .children(list.slice(0, shown).map(message))
      .when(list.length > shown, (e) => e.child(div().id("more").h(28).flex().items_center().justify_center().rounded(7).cursor_pointer()
        .bg(t.raised).hover((st) => st.bg(t.hover)).text_size(13)
        .on_click((_e, cx) => { this.open.shown += PAGE; cx.notify(); })
        .child(`Show more (${list.length - shown} left)`)));
  }

  async resumeSession(s) {
    if (!RESUME[s.agent] || this.resuming) return;
    this.resuming = true;
    try { await resume(s); } finally { this.resuming = false; }
  }

  button(t, id, label, primary, onClick) {
    return div().id(id).h(28).px(12).flex().items_center().justify_center().rounded(7).cursor_pointer().text_size(13)
      .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground).hover((s) => s.opacity(0.9)).on_click(onClick).child(label);
  }

  // human-history isn't on PATH: where to get it. Refresh checks again after installing.
  installHint(t) {
    const button = (...a) => this.button(t, ...a);
    return v_flex().p(8).gap(8).text_color(t.muted)
      .child(div().text_color(t.foreground).font_semibold().child("human-history is not installed"))
      .child(div().child("This panel searches past agent sessions with the human-history command. Install it (needs a Rust toolchain from rustup.rs):"))
      .child(div().p(8).rounded(7).bg(t.raised).border_1().border_color(t.border)
        .child(TextView.markdown("install-cmd", "`" + INSTALL + "`").selectable(true)))
      .child(h_flex().gap(6)
        .child(button("open-repo", "Open repository", true, () => exec("open", [REPO])))
        .child(button("copy-install", "Copy command", false, (_e, cx) => cx.write_to_clipboard(INSTALL))))
      .child(div().text_size(12).text_color(t.dim).child("Then press the refresh button above to look for human-history again."));
  }

  render(cx) {
    const picked = this.picked; // for "To agent": the press may clear the selection before its handler runs
    const t = theme(), open = this.open;
    // Header icon button, the PR panel's look; `spin` turns the icon while loading.
    const iconButton = (id, icon, tip, onClick, spin = false) => div().id(id).size(24).flex().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(onClick)
      .child(svg(`mods/history/icons/${icon}.svg`).size(14).when(spin, (s) => s.spin(900)));
    // Icon toggle, the same look as the Changes panel's (changes-copy segment()).
    const iconSegment = (key, options) => h_flex().flex_none().rounded(6).border_1().border_color(t.border).overflow_hidden()
      .children(options.map(([value, icon, tip]) => div().id(`${key}-${value}`).w(26).h(20).flex().items_center().justify_center().cursor_pointer().tooltip(tip)
        .text_color(this[key] === value ? t.foreground : t.muted)
        .when(this[key] === value, (e) => e.bg(t.selected)).when(this[key] !== value, (e) => e.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => { if (this[key] === value) return; this[key] = value; localStorage.setItem(key, value); this.find(cx); cx.notify(); })
        .child(svg(`mods/history/icons/${icon}.svg`).size(13))));
    const aiMode = this.scope === "ai";
    const empty = aiMode ? null : this.error ?? (!this.where ? "No project folder in this space"
      : !this.results.length ? (this.loading ? "Loading…" : "No sessions found") : null);
    // props().embedded: a block inside another mod's dialog (jira's Start session), so no frame of its own, only a top rule.
    const embedded = Boolean(props()?.embedded);
    return v_flex().id("history").size_full().min_h(0).overflow_hidden().bg(t.background).border_color(t.border).text_color(t.foreground).text_size(13)
      .when(embedded, (e) => e.border_t(1)).when(!embedded, (e) => e.rounded(10).border_1())
      // Not in a dialog (its own, or the block in jira's): the conversation tab would open behind it.
      .when(!embedded && !props()?.overlay, (e) => e.on_mouse_down("back", () => navConversation(-1)).on_mouse_down("forward", () => navConversation(1)))
      .child(h_flex().h(42).flex_none().px(14).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().font_semibold().text_size(13).child("History"))
        .when(!open, (e) => e.child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(11).text_color(t.muted).child(String(aiMode ? this.ai?.sessions.length ?? 0 : this.results.length))))
        .child(div().flex_1())
        // Mouse down, not click: pressing elsewhere clears the selection first.
        .when(Boolean(open && picked), (e) => e.child(div().id("to-agent").h(24).px(10).flex().items_center().rounded(6).cursor_pointer()
          .border_1().border_color(t.border).hover((s) => s.bg(t.hover))
          .tooltip("Paste the selected text into this space's agent (no Enter)")
          .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); pasteToAgent(picked, cx); }).child("To agent")))
        .when(Boolean(open), (e) => e
          .child(iconButton("copy-id", "copy", "Copy the session id", (_e, cx) => cx.write_to_clipboard(open.session.session_id)))
          .when(Boolean(RESUME[open.session.agent]), (e) => e.child(div().id("resume").h(24).px(10).flex().items_center().rounded(6).cursor_pointer()
            .bg(t.solid).text_color(t.solid_foreground).hover((s) => s.opacity(0.9))
            .tooltip(`Resume in a new tab: ${RESUME[open.session.agent](open.session.session_id).join(" ")}`)
            .on_click(() => this.resumeSession(open.session)).child("Resume"))))
        .when(!open, (e) => e.child(iconButton("refresh", "refresh", "Re-index and search again", (_e, cx) => this.reindex(cx), this.loading))))
      .when(!open, (e) => e.child(h_flex().flex_none().px(8).pt(8).gap(6).items_center()
        .child(div().id("search").flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(7).border_1().border_color(t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(aiMode ? this.question : this.search).flex_1().h_full().text_size(13).text_color(t.foreground))
          .when(Boolean((aiMode ? this.question : this.search).value()), (s) => s.child(div().id("search-clear").size(18).flex_none().flex().items_center()
            .justify_center().rounded(4).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip(aiMode ? "Clear question" : "Clear search")
            .on_click((_e, cx) => {
              if (aiMode) { this.question.set_value(""); this.typed = false; cx.notify(); } else { this.search.set_value(""); this.find(cx); }
            }).child(svg("mods/history/icons/close.svg").size(10)))))
        .child(iconSegment("scope", [
          ["both", "messages", "Search prompts and answers"],
          ["title", "title", "Search session titles only"],
          ["ai", "sparkles", "Ask Claude about past sessions (Enter sends the question)"]]))))
      .when(!open && Boolean(this.where), (e) => e.child(div().flex_none().px(10).pt(6).truncate().text_size(12).text_color(t.dim)
        .child(this.where.replace(/^\/Users\/[^/]+/, "~"))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id(open ? `session-${open.session.key}` : "results").absolute().inset_0().overflow_y_scroll().p(6).gap(2)
          .when(Boolean(open), (e) => e.child(this.detail(t, cx)))
          .when(!open && this.missing, (e) => e.child(this.installHint(t)))
          .when(!open && !this.missing && Boolean(empty), (e) => e.child(div().p(8).text_color(this.error ? t.ansi1 : t.dim).child(empty)))
          .when(!open && !this.missing && aiMode, (e) => e.child(this.aiView(t)))
          .when(!open && !aiMode, (e) => e.children(this.results.map((s) => this.row(s, t)))))
        .child(Scrollbar.vertical(open ? `session-${open.session.key}` : "results").absolute().inset_0()));
  }
}
