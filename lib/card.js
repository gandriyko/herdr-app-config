// Copy of lib/card.js (agents-copy, agents-board): edit lib/card.js, then run scripts/sync-lib.
// Pieces of an agent card: time in state, program icon, status glyph, PR colours and filters, a sub-agent's
// status, and opening a sub-agent that has no pane.
import { div, svg, image } from "gpui-kit";
import { run, panes, shared, setShared } from "herdr";

// Tells the jira mod which keys the Jira pills show, so it can ask for the status of the ones it doesn't load (an
// issue QA took over, a done one). contract: `<mod>.jiraKeys` = sorted keys (≤ 50), read by the jira mod; written
// only when the set changed. keys: the pills' keys (nulls are dropped).
export function shareJiraKeys(mod, keys) {
  const list = [...new Set(keys.filter(Boolean))].sort().slice(0, 50);
  if (list.join(",") !== (shared(`${mod}.jiraKeys`) ?? []).join(",")) setShared(`${mod}.jiraKeys`, list);
}

// A Jira key's status for its pill: { name, color } or null when the jira mod hasn't loaded that issue.
// contract: `jira.statuses` is written by the jira mod ({ [key]: { name, cat, summary } }, cat: Jira's statusCategory
// key: new, indeterminate, done), for the issues it loads (mine, project backlogs) and the keys of shareJiraKeys; optional.
// The status colours (status.js, `t` from withStatus): to do grey, in progress yellow, QA / review / test and done
// green (handed over: the user's work on it is finished).
export function jiraStatus(t, key) {
  const s = shared("jira.statuses")?.[key];
  if (!s?.name) return null;
  const color = s.cat === "done" ? t.green : s.cat === "indeterminate" ? (/qa|review|test/i.test(s.name) ? t.green : t.yellow) : t.grey;
  return { name: s.name, color };
}
// The issue's summary from the same key, or "": the headline of a card whose name is only the Jira key.
export const jiraSummary = (key) => (key && shared("jira.statuses")?.[key]?.summary) || "";

// A terminal's status word as a card status: error is blocked, done is idle (a sub-agent reports to its
// parent, so the parent's done is the news). Other words stay as they are.
export const termStatus = (s) => (s === "error" ? "blocked" : s === "done" ? "idle" : s);

// Gives a sub-agent without a pane one (terminal.keep, which the core may apply a moment later), then
// focuses it. One-shot checks at 0.4 s and 1.6 s, no loop. before(cx) runs right before the focus.
// fail(message) runs when the keep throws (its first line) or no pane appears (null).
export function keepAndFocus(addr, cx, { alive, fail, before = () => {} }) {
  try {
    run("terminal.keep", { terminal: addr });
  } catch (e) {
    return fail(String(e?.message ?? e).split("\n")[0]);
  }
  const attempt = (n) =>
    cx.timer.after(n ? 1200 : 400, (cx) => {
      if (!alive()) return;
      if (panes().some((p) => p.terminal === addr)) {
        before(cx);
        run("pane.focus", { terminal: addr });
      } else if (n) fail(null);
      else attempt(1);
    });
  attempt(0);
}

// The PR filter's choices; "failing" means the head commit's checks fail.
export const PR_FILTERS = [
  { id: "any", label: "Any" },
  { id: "with", label: "Has PR" },
  { id: "failing", label: "Checks failing" },
  { id: "none", label: "No PR" },
];

export function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
export function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// "waiting" (on another person, waiting.js) has no theme colour of its own: sand, apart from working's yellow.
// ponytail: one fixed colour for light and dark themes; a theme key when a theme needs its own.
export const SAND = "#d4a85a";
// The colour of a status.
export const statusColor = (t, s) => (s === "waiting" ? SAND : t[s] ?? t.dim);

// A working card's time: a yellow pill.
export const workingTime = (t, text) => div().flex_none().px(5).rounded(5).bg(t.working + "29").text_color(t.working).text_size(11).line_height("16px").font_semibold().whitespace_nowrap().child(text);
// The agent's icon with a yellow dot on its bottom right corner. bg: the card's fill, for the ring that parts the two.
export const withDot = (t, pic, bg) => div().relative().flex_none().child(pic)
  .child(div().absolute().right(-4).bottom(-4).size(11).rounded(6).border(2).border_color(bg).bg(t.working));

// The card's status glyph: pulsing "?" (blocked), hourglass (waiting on another person), check (unseen done),
// nothing (working, idle). A working card is marked by a dashed yellow outline, withDot and workingTime instead, without animation.
// dir: the mod's own folder ("mods/<name>/") holding check.svg, hourglass.svg and flask.svg.
// wait: waiting.js's waitOf(agent), what it waits on.
export function glyph(t, status, dir, wait = { icon: "hourglass", label: "Waiting on someone else" }) {
  // Waiting: an hourglass (a person) or a flask (QA) in a sand circle, the same size as the "?" and the check.
  if (status === "waiting") return div().flex_none().size(16).rounded(8).bg(SAND).text_color(t.background).flex().items_center().justify_center().tooltip(wait.label).child(svg(`${dir}${wait.icon}.svg`).size(10));
  if (status === "blocked") return div().flex_none().size(16).rounded(8).bg(t.blocked).text_color(t.background).text_size(11).font_bold().flex().items_center().justify_center().loop("opacity", { from: 1, to: 0.55, period: 1400 }).child("?");
  // Unread: a check in an accent circle (same size as the "?"), the only mark that sets it apart from a seen card.
  if (status === "done") return div().flex_none().size(16).rounded(8).bg(t.accent).text_color(t.background).flex().items_center().justify_center().tooltip("Finished, not seen yet").child(svg(dir + "check.svg").size(11));
  return null;
}
