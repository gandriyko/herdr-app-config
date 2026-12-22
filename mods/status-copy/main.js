import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, HoverCard } from "gpui-base";
import { withStatus } from "./status.js";
import { spaces, panes, agents, theme, run, window, keys, exec, shared, setShared, openOverlay, closeOverlay, props, watchFolder, appHome } from "herdr";

import { formatShortcut } from "./shortcut.js";
import { parseClaude, parseCodex, nextState, barModel, cardModel } from "./limits.js";

// Subscription limits: one shared state for every window's bar; a copy asks only when its 5 min lease ran out.
// { claude: { report, lastGood, installed }, codex: {...}, askedAt: { claude, codex } } (ms)
const LIMITS = "status-copy.limits";
const PROVIDERS = {
  claude: { name: "Claude", icon: "claude.svg", helper: "claude-usage.sh", parse: parseClaude },
  codex: { name: "Codex", icon: "codex.svg", helper: "codex-limits.sh", parse: parseCodex },
};
const LIMITS_EVERY = 5 * 60000, LIMITS_MISSING_EVERY = 60 * 60000, LIMITS_COOLDOWN = 30000;
const LIMIT_COLORS = (t) => ({ blocked: t.red, ansi3: t.yellow, muted: t.accent }); // bar fill in status colours (status.js); "muted" text stays foreground

// Keep the computer awake; the display may still sleep. macOS: `caffeinate -ims` (no idle, disk or on-power sleep);
// Linux: `systemd-inhibit --what=idle:sleep` around a `sleep`. Neither found (no systemd, Windows): no button.
const KEEPERS = {
  caffeinate: (secs) => `caffeinate -ims -t ${secs}`,
  "systemd-inhibit": (secs) => `systemd-inhibit --what=idle:sleep --who=Herdr --why='Keep awake' sleep ${secs}`,
};
// The choice is shared state, so the menu popup (another copy of this mod) and the bar agree:
// { mode: "off" | "agents" | "timed", until } — "agents": while any agent is working; "timed": until `until` (ms).
const AWAKE = "status-copy.awake";
const AWAKE_MENU = { width: 230, height: 204 };
const AGENT_SPAN = 600; // s: one caffeinate in "agents" mode; a fresh one replaces it a minute before it ends
const awakeChoice = () => shared(AWAKE) ?? { mode: "off" };
const left = (until) => {
  const min = Math.max(1, Math.ceil((until - Date.now()) / 60000));
  return min >= 60 ? `${Math.floor(min / 60)}h${min % 60 ? ` ${min % 60}m` : ""}` : `${min}m`;
};
// Ends one keeper of ours: only if that pid still is one (a stale pid may be another process by now).
// Linux cuts comm to 15 chars ("systemd-inhibit" fits); its `sleep` child outlives it but holds no lock.
const stop = (pid) => pid ? exec("/bin/sh", ["-c", `case "$(ps -p ${Number(pid)} -o comm=)" in *caffeinate|*systemd-inhibit) kill ${Number(pid)};; esac`]).catch(() => {}) : null;

// Where a space works now: its focused terminal's folder, else the first known one,
// else where the space was made (the same rule the spaces list uses).
function place(sp, ps) {
  const tabs = new Set((sp?.tabs ?? []).map(c => c.id));
  return ps.find(p => p.focused && tabs.has(p.tab))?.cwd
    ?? ps.find(p => tabs.has(p.tab) && p.cwd)?.cwd ?? sp?.folder ?? null;
}
const keyOf = (sp, ps) => JSON.stringify([sp?.machine ?? null, place(sp, ps)]);

const PICKER = { width: 460, height: 560 };
// Git dir paths that move a branch or ahead/behind: any HEAD (also worktrees/<name>/HEAD), local and remote refs.
const REFS = /(^|\/)(HEAD|packed-refs)$|\/refs\/(heads|remotes)\//;

// One limit window: five segments (20 % each, lit by use); the percent is in the tooltip.
function limitCell(it, t, ink) {
  const lit = Math.ceil(it.fill / 20);
  const segs = h_flex().gap(2).items_center();
  for (let i = 0; i < 5; i++) segs.child(div().w(5).h(5).rounded(1).bg(i < lit ? ink : t.border));
  return segs;
}

export default class WorkspaceStatus extends View {
  init(_props, cx) {
    this.menu = props()?.overlay ?? null; // opened as the keep-awake menu popup: no git, no caffeinate
    if (this.menu) return;
    // The caffeinate this bar runs: { pid, ends (ms) }. One left by a reload or crash is ended first.
    this.caff = null; this.label = null;
    let old = null; try { old = localStorage.getItem("caffPid"); } catch {}
    if (old) stop(old);
    this.keeper = null; // the keep-awake program found on this computer; until then no button
    cx.spawn(async (cx) => {
      const r = await exec("/bin/sh", ["-c", "if command -v caffeinate >/dev/null; then echo caffeinate; elif command -v systemd-inhibit >/dev/null; then echo systemd-inhibit; fi"]).catch(() => null);
      const name = r?.stdout.trim();
      if (KEEPERS[name]) { this.keeper = name; cx.notify(); }
    });
    this.git = {}; // keyOf -> { branch, ahead, behind }, null: not a repo
    this.checked = {}; // keyOf -> when it was last asked
    // The active space's branch: asked when the space or its folder moves, after a checkout in the
    // branch picker, when its git refs move (watch()), and every 30 s. From a timer, not render(): a task spawned with render's cx never runs.
    // ponytail: a 1 s compare of a string and a number, no exec unless something changed.
    // One git at a time, and a place is asked again only 30 s after the last ask, answered or not:
    // a hung or failing git (an unreachable machine) must not start a new one every second.
    this.limitBusy = {}; // provider -> a helper of this copy runs
    this.limitsShown = null; // JSON of what the limits block drew last
    const tick = (cx) => {
      this.awake(cx); // runs unseen too: caffeinate matters most with the display off
      this.limitsTick(cx);
      if (this.asking || window()?.visible === false) return;
      const key = keyOf(spaces().find(p => p.active), panes());
      if (!JSON.parse(key)[1]) return;
      const at = this.checked[key];
      // contract: branch.switched is written by branch-picker, changes-copy; optional, falls back to 0 (no forced refresh) when missing
      if (at === undefined || Date.now() - at > 30000 || Number(shared("branch.switched") ?? 0) > at) this.ask(key, cx);
    };
    tick(cx);
    cx.timer.every(2000, tick);
  }

  // From the 2 s tick, bar copy only. Unseen window: no fetch. A provider is asked when its lease (askedAt) is
  // older than 5 min (60 min when not installed); the lease is written before the helper starts, so other windows skip.
  limitsTick(cx) {
    if (window()?.visible === false) return;
    const now = Date.now();
    for (const [p, def] of Object.entries(PROVIDERS)) {
      const cur = shared(LIMITS) ?? {};
      const every = cur[p]?.installed === false ? LIMITS_MISSING_EVERY : LIMITS_EVERY;
      if (this.limitBusy[p] || now - (cur.askedAt?.[p] ?? 0) < every) continue;
      this.limitBusy[p] = true;
      setShared(LIMITS, { ...cur, askedAt: { ...cur.askedAt, [p]: now } });
      cx.spawn(async () => {
        let r = null;
        try { r = await exec("sh", [`${appHome()}/mods/status-copy/helpers/${def.helper}`], { timeout: 20000 }); } catch { /* timeout: counts as no reply */ }
        const at = Math.floor(Date.now() / 1000);
        const installed = r?.code !== 127;
        let report;
        try { report = def.parse(r?.stdout ?? "", at); } catch { report = { status: "error", message: "Unreadable reply", plan: null, at, windows: [] }; }
        this.limitBusy[p] = false;
        const latest = shared(LIMITS) ?? {};
        const next = nextState(latest[p], report, installed);
        if (JSON.stringify(next) !== JSON.stringify(latest[p])) setShared(LIMITS, { ...latest, [p]: next }); // setShared redraws
      });
    }
    // Ages and passed resets change what is drawn without any event: redraw only when the drawn text differs.
    if (JSON.stringify(this.limitsModel(now)) !== this.limitsShown) cx.notify();
  }

  limitsModel(now) {
    const st = shared(LIMITS) ?? {};
    return Object.keys(PROVIDERS).map((p) => barModel(st[p], Math.floor(now / 1000)));
  }

  // Asks a provider again on the next tick, at most every 30 s.
  refreshLimits(p) {
    const cur = shared(LIMITS) ?? {};
    if (Date.now() - (cur.askedAt?.[p] ?? 0) >= LIMITS_COOLDOWN) setShared(LIMITS, { ...cur, askedAt: { ...cur.askedAt, [p]: 0 } });
  }

  // The bar: per installed provider its icon and two rows of segments (5-hour on top, weekly below).
  // Resting the pointer on it opens a card with the details; null when no provider is shown.
  limitsBlock(t) {
    const now = Date.now(), nowS = Math.floor(now / 1000), st = shared(LIMITS) ?? {}, colors = LIMIT_COLORS(t);
    const model = this.limitsModel(now);
    this.limitsShown = JSON.stringify(model);
    const shown = Object.entries(PROVIDERS).filter((_e, i) => model[i]);
    if (!shown.length) return null;
    const trigger = h_flex().id("limits").h(20).px(4).gap(8).items_center().rounded(5).hover((s) => s.bg(t.hover));
    for (const [p, def] of shown) {
      const m = model[Object.keys(PROVIDERS).indexOf(p)];
      const g = h_flex().gap(6).items_center().child(image(`mods/status-copy/icons/${def.icon}`).size(13).flex_none());
      if (m.wait) g.child("…");
      else {
        const rows = v_flex().gap(3).justify_center().when(m.dim, (el) => el.opacity(0.55));
        for (const it of m.items) rows.child(limitCell(it, t, colors[it.color]));
        g.child(rows);
      }
      if (m.failed) g.child(div().text_color(t.blocked).child("!"));
      trigger.child(g);
    }
    const card = v_flex().w(340).p(12).gap(10).bg(t.popover).border_1().border_color(t.border).rounded(8).text_size(12).text_color(t.foreground);
    shown.forEach(([p, def], i) => {
      if (i) card.child(div().h(1).bg(t.border));
      card.child(this.limitsSection(p, def, cardModel(st[p], nowS), t, colors));
    });
    return HoverCard.new("limits-card").anchor("bottom_right").open_delay(250).close_delay(300)
      .trigger(trigger).content(card);
  }

  // One provider in the card: icon, name and plan and a refresh button; then a row per window
  // (name, a long bar, percent, reset); an error last.
  limitsSection(p, def, c, t, colors) {
    const head = h_flex().gap(8).items_center()
      .child(image(`mods/status-copy/icons/${def.icon}`).size(16).flex_none())
      .child(div().font_weight(600).child(def.name))
      .when(Boolean(c.plan), (el) => el.child(div().text_color(t.dim).child(c.plan)))
      .child(div().flex_1())
      .child(h_flex().id(`limits-refresh-${p}`).size(22).items_center().justify_center().rounded(5).cursor_pointer()
        .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Refresh")
        .on_click(() => this.refreshLimits(p))
        .child(svg("mods/status-copy/icons/refresh.svg").size(13)));
    const box = v_flex().gap(7).child(head);
    if (c.wait) return box.child(div().text_color(t.dim).child("Reading usage…"));
    for (const r of c.rows) {
      const ink = colors[r.color];
      box.child(h_flex().gap(10).items_center()
        .child(div().w(112).truncate().text_color(t.muted).child(r.long))
        .child(div().flex_1().h(6).rounded(3).bg(t.border).child(div().h_full().rounded(3).w(`${r.fill}%`).bg(ink)))
        .child(div().w(36).text_right().text_color(r.color === "muted" ? t.foreground : ink).child(r.text))
        .child(div().w(86).text_size(11).text_color(t.dim).child(r.reset)));
    }
    if (c.error) box.child(div().text_size(11).text_color(t.blocked).child(c.error));
    return box;
  }

  // Runs or ends caffeinate to match the choice; from the 2 s tick. Each caffeinate has its own -t, so one left
  // behind ends by itself. One start or stop at a time.
  awake(cx) {
    if (this.caffBusy || !this.keeper) return;
    let c = awakeChoice();
    if (c.mode === "timed" && Date.now() >= c.until) { setShared(AWAKE, c = { mode: "off" }); }
    const want = c.mode === "timed" || (c.mode === "agents" && agents().some((a) => a.status === "working"));
    const label = c.mode === "timed" ? left(c.until) : null;
    if (label !== this.label) { this.label = label; cx.notify(); } // the time left in the bar, redrawn once a minute
    const ends = c.mode === "timed" ? c.until : Date.now() + AGENT_SPAN * 1000;
    const fresh = this.caff && (c.mode === "timed" ? Math.abs(this.caff.ends - c.until) < 5000 : this.caff.ends - Date.now() > 60000);
    if (want === Boolean(this.caff) && (!want || fresh)) return;
    this.caffBusy = true;
    const old = this.caff;
    cx.spawn(async (cx) => {
      try {
        if (want) {
          const secs = Math.max(1, Math.round((ends - Date.now()) / 1000));
          const r = await exec("/bin/sh", ["-c", `${KEEPERS[this.keeper](secs)} >/dev/null 2>&1 & echo $!`]);
          const pid = parseInt(r.stdout, 10);
          this.caff = pid ? { pid, ends } : null;
        } else this.caff = null;
        try { this.caff ? localStorage.setItem("caffPid", String(this.caff.pid)) : localStorage.removeItem("caffPid"); } catch {}
        if (old) await stop(old.pid);
      } finally { this.caffBusy = false; }
      cx.notify(); // the icon shows whether caffeinate runs now
    });
  }

  async close() {
    this.watchGen = (this.watchGen ?? 0) + 1;
    if (this.caff) await stop(this.caff.pid);
  }

  // The keep-awake button: lit while caffeinate runs; click opens the menu above the bar.
  awakeButton(t) {
    const c = awakeChoice(), on = Boolean(this.caff);
    const tip = c.mode === "timed" ? `Keeping the computer awake for ${left(c.until)} more`
      : c.mode === "agents" ? `Keeping the computer awake while an agent works${on ? " (one is working now)" : " (none working now)"}`
      : "The computer may sleep — click to keep it awake";
    return h_flex().id("awake").h(20).px(6).gap(4).items_center().rounded(5).cursor_pointer()
      .text_color(on ? t.working : c.mode === "agents" ? t.foreground : t.dim).hover((s) => s.bg(t.hover))
      .tooltip(tip)
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "status-copy", kind: "popup", ...AWAKE_MENU,
          at: { x: Math.max(8, e.position.x - AWAKE_MENU.width + 24), y: Math.max(8, e.position.y - AWAKE_MENU.height - 14) } });
      })
      .child(svg("mods/status-copy/icons/coffee.svg").size(13))
      .when(Boolean(this.label), (el) => el.child(this.label));
  }

  // The popup: pick how long to stay awake. Writes the shared choice; the bar acts on it.
  menuView() {
    const t = withStatus(theme()), c = awakeChoice();
    const item = (id, text, choice, current) => h_flex().id(id).h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click(() => { setShared(AWAKE, choice()); closeOverlay(this.menu); })
      .child(div().size(14).flex_none().child(current ? svg("mods/status-copy/icons/check.svg").size(14).text_color(t.accent) : ""))
      .child(text);
    const hours = (h) => item(`awake-${h}h`, `${h} hour${h > 1 ? "s" : ""}`, () => ({ mode: "timed", until: Date.now() + h * 3600000 }), false);
    return v_flex().size_full().p(6).gap(1).bg(t.popover).text_size(12).text_color(t.foreground)
      .child(item("awake-off", "Allow sleep", () => ({ mode: "off" }), c.mode === "off"))
      .child(item("awake-agents", "While an agent is working", () => ({ mode: "agents" }), c.mode === "agents"))
      .child(div().h(1).mx(4).my(2).bg(t.border))
      .children([1, 2, 3, 5].map(hours))
      .when(c.mode === "timed", (el) => el.child(div().px(8).pt(2).text_size(10).text_color(t.dim).child(`${left(c.until)} left`)));
  }

  // One place's branch and ahead/behind, read-only (no index writes, no locks:
  // the same shape the spaces list uses). A machine away keeps the last answer.
  ask(key, cx) {
    this.checked[key] = Date.now();
    this.asking = true;
    cx.spawn(async (cx) => {
      const [on, cwd] = JSON.parse(key), before = JSON.stringify([this.git[key]]);
      try {
        const r = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch", "-uno"], { cwd, on });
        if (r.code !== 0) this.git[key] = null;
        else {
          const info = { branch: null, ahead: 0, behind: 0 };
          for (const line of r.stdout.split("\n")) {
            if (line.startsWith("# branch.head ")) info.branch = line.slice(14);
            else if (line.startsWith("# branch.ab ")) {
              const [a, b] = line.slice(12).split(" ");
              info.ahead = Math.abs(parseInt(a, 10)) || 0;
              info.behind = Math.abs(parseInt(b, 10)) || 0;
            }
          }
          this.git[key] = info;
          if (!on && this.watching !== key) this.watch(key, cwd, cx);
        }
      } catch { /* couldn't ask: keep what it showed, the timer asks again in 30 s */ }
      this.asking = false;
      // A redraw is the whole window: only when the branch or ahead/behind changed.
      if (JSON.stringify([this.git[key]]) !== before) cx.notify();
    });
  }

  // A pull, commit or checkout from anywhere (a terminal, a popup closed before its pull ended) moves a ref:
  // watch the active local repo's git dir and let the next tick ask again. The common dir holds every
  // worktree's HEAD and the shared refs. One watch at a time: the older one is cancelled, and its loop ends.
  // ponytail: recursive on macOS (objects too), but a batch only clears a timestamp; the 2 s tick coalesces.
  watch(key, cwd, cx) {
    this.watching = key;
    const gen = this.watchGen = (this.watchGen ?? 0) + 1;
    this.folderWatch?.cancel();
    cx.spawn(async () => {
      const r = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, timeout: 5000 }).catch(() => null);
      const dir = r?.code === 0 ? r.stdout.trim() : null;
      try {
        while (dir && this.watchGen === gen) {
          const paths = await (this.folderWatch = watchFolder(dir));
          if (this.watchGen === gen && paths?.some((p) => p === dir || REFS.test(p))) delete this.checked[key];
        }
      } catch { /* no watch: the 30 s ask still runs */ }
      if (this.watchGen === gen) this.watching = null;
    });
  }

  // The palette key as actually bound, not a hardcoded one; without a
  // binding the hint stays useful ("commands") instead of lying.
  hint(t) {
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const key = formatShortcut(b?.keys, window()?.platform === "macos");
    return key ? `${key}  commands` : "commands";
  }

  // The branch: click opens the branch picker just above the status bar.
  branchButton(space, t) {
    const g = this.git[keyOf(space, panes())];
    const branch = g?.branch ?? space?.branch; // Herdr's own until git answers
    if (!branch) return null;
    const ab = g && (g.ahead || g.behind) ? `${g.ahead ? `↑${g.ahead}` : ""}${g.behind ? ` ↓${g.behind}` : ""}`.trim() : "";
    return h_flex().id("branch").h(20).px(6).gap(6).items_center().rounded(5).cursor_pointer()
      .hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(`Branch ${branch}${ab ? ` · ${ab}` : ""} — click to switch`)
      // A mouse down has the pointer's window position; the popup opens upward from it.
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        openOverlay({ mod: "branch-picker", kind: "popup", ...PICKER, props: { space: space.id },
          at: { x: Math.max(8, e.position.x - 16), y: Math.max(8, e.position.y - PICKER.height - 14) } });
      })
      .child(svg("mods/status-copy/icons/branch.svg").size(13))
      .child(div().max_w(260).truncate().child(branch))
      .when(Boolean(ab), el => el.child(div().text_color(t.dim).child(ab)));
  }

  render() {
    if (this.menu) return this.menuView();
    const t = withStatus(theme()); // status colours (./status.js)
    const space = spaces().find(s => s.active);
    const list = agents();
    const needs = list.filter(a => a.status === "blocked").length;
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/status-copy/icons/${icon}.svg`).size(13)).child(text);
    const branch = this.branchButton(space, t);
    const limits = this.limitsBlock(t);
    return h_flex().size_full().px(14).gap(16).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(branch), el => el.child(branch))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} agent${list.length === 1 ? "" : "s"}`)
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`· ${needs} needs you`))))
      .child(div().flex_1())
      .when(Boolean(limits), (el) => el.child(limits))
      .when(Boolean(this.keeper), el => el.child(this.awakeButton(t)))
      .child(div().id("palette").text_color(t.dim).on_click(() => run("app.palette")).child(this.hint(t)));
  }
}
