// Subscription limits of the Claude Code and Codex CLIs: pure parsing and formatting for main.js.
// Adapted from nozikov/herdr-usage-limits (MIT, Copyright (c) 2026 Anton Nozikov).
// A report: { status: "ok" | "error", message, plan, at (epoch s), fromLog?, windows: [{ id, short, long, percent, resetsAt (epoch s) }] }.

const HOUR = 3600;

const win = (id, short, long, percent, resetsAt) => ({
  id, short, long, percent: Math.round(Number(percent)), resetsAt: resetsAt == null ? null : Math.floor(Number(resetsAt)),
});
const err = (message, now) => ({ status: "error", message, plan: null, at: now, windows: [] });
const ok = (windows, plan, at) => ({ status: "ok", message: null, plan: plan ?? null, at, windows });

function toEpoch(v) {
  if (v == null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? Math.floor(v) : null;
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

function jsonLines(text) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const s = line.trim();
    if (!s.startsWith("{")) continue;
    try { out.push(JSON.parse(s)); } catch { /* not a JSON line */ }
  }
  return out;
}

function fromLimit(l) {
  const kind = String(l.kind ?? "limit");
  const scope = l.scope?.model?.display_name || l.scope?.surface || null;
  const resetsAt = toEpoch(l.resets_at);
  if (kind === "session") return win("session", "5h", "5-hour", l.percent, resetsAt);
  if (kind === "weekly_all") return win("weekly_all", "wk", "Weekly", l.percent, resetsAt);
  if (kind === "weekly_scoped" && scope) return win(`weekly_scoped:${scope}`, scope, `Weekly · ${scope}`, l.percent, resetsAt);
  const name = scope ?? kind.replace(/_/g, " ");
  return win(scope ? `${kind}:${scope}` : kind, name, name, l.percent, resetsAt);
}

function legacy(rl) {
  const out = [];
  if (rl.five_hour?.utilization != null) out.push(win("session", "5h", "5-hour", rl.five_hour.utilization, toEpoch(rl.five_hour.resets_at)));
  if (rl.seven_day?.utilization != null) out.push(win("weekly_all", "wk", "Weekly", rl.seven_day.utilization, toEpoch(rl.seven_day.resets_at)));
  for (const m of Array.isArray(rl.model_scoped) ? rl.model_scoped : []) {
    if (m?.display_name && m.utilization != null) out.push(win(`weekly_scoped:${m.display_name}`, m.display_name, `Weekly · ${m.display_name}`, m.utilization, toEpoch(m.resets_at)));
  }
  return out;
}

// stdout of helpers/claude-usage.sh: the control_response line of Claude Code's internal `get_usage` request.
export function parseClaude(text, now) {
  const msg = jsonLines(text).find((m) => m.type === "control_response");
  if (!msg) return err("No reply from the claude CLI", now);
  const res = msg.response ?? {};
  if (res.subtype !== "success") return err(String(res.error ?? "claude CLI could not read usage"), now);
  const body = res.response ?? {};
  const rl = body.rate_limits ?? {};
  const windows = Array.isArray(rl.limits) ? rl.limits.filter((l) => l && l.percent != null).map(fromLimit) : legacy(rl);
  return windows.length ? ok(windows, body.subscription_type, now) : err("No subscription limits", now);
}

const LONG = { 300: "5-hour", 10080: "Weekly" };
const SHORT = { 300: "5h", 10080: "wk" };

function slots(limitId, limitName, list) {
  const prefix = limitId === "codex" ? null : (limitName || limitId);
  const out = [];
  for (const [slot, w] of list) {
    if (!w || w.usedPercent == null) continue;
    const mins = Number(w.windowDurationMins) || null;
    const short = SHORT[mins] ?? (mins ? `${Math.round(mins / 60)}h` : slot);
    const long = LONG[mins] ?? (mins ? `${Math.round(mins / 60)}-hour` : slot);
    out.push(win(`${limitId}:${slot}`, prefix ? `${prefix} ${short}` : short, prefix ? `${prefix} · ${long}` : long, w.usedPercent, toEpoch(w.resetsAt)));
  }
  return out;
}

// stdout of helpers/codex-limits.sh: the app-server reply (id 2), or { snapshot } from the newest session log.
export function parseCodex(text, now) {
  for (const m of jsonLines(text)) {
    if (m.id === 2 && m.result) {
      const by = m.result.rateLimitsByLimitId ?? (m.result.rateLimits ? { [m.result.rateLimits.limitId ?? "codex"]: m.result.rateLimits } : {});
      const ids = Object.keys(by).sort((a, b) => Number(b === "codex") - Number(a === "codex"));
      const windows = ids.flatMap((id) => slots(id, by[id].limitName, [["primary", by[id].primary], ["secondary", by[id].secondary]]));
      return windows.length ? ok(windows, m.result.rateLimits?.planType ?? by[ids[0]]?.planType, now) : err("No limits in Codex reply", now);
    }
    if (m.id === 2 && m.error) return err(String(m.error.message ?? "Codex error"), now);
    if (m.snapshot) {
      const r = m.snapshot.payload?.rate_limits ?? {};
      const at = toEpoch(m.snapshot.timestamp);
      const camel = (w) => w && { usedPercent: w.used_percent, windowDurationMins: w.window_minutes, resetsAt: w.resets_at };
      const windows = slots(r.limit_id ?? "codex", r.limit_name, [["primary", camel(r.primary)], ["secondary", camel(r.secondary)]]);
      if (at == null || !windows.length) return err("Codex app-server didn't answer", now);
      return { ...ok(windows, r.plan_type, at), fromLog: true };
    }
  }
  return err("No reply from Codex", now);
}

// The state kept per provider: the latest report and the last good one. Errors keep the last good reading.
// A log reading older than the last good app-server reading does not replace it.
export function nextState(prev, report, installed) {
  const lastGood = prev?.lastGood ?? null;
  if (!installed) return { report: null, lastGood, installed: false };
  if (report.status === "ok" && report.fromLog && lastGood && !lastGood.fromLog && lastGood.at >= report.at) {
    return { report: err("Codex app-server didn't answer", report.at), lastGood, installed: true };
  }
  if (report.status === "ok") return { report, lastGood: report, installed: true };
  return { report, lastGood, installed: true };
}

export const STALE_S = 15 * 60;

// What the bar draws for one provider, without tooltip text: a plain object, compared as JSON to skip needless redraws.
// null: hidden. Colours are names: "blocked", "ansi3", "muted".
export function barModel(state, now) {
  if (!state || state.installed === false) return null;
  const rep = state.report;
  if (!rep) return { items: [], wait: true };
  const shown = rep.status === "ok" ? rep : state.lastGood;
  const failed = rep.status === "error";
  const items = [];
  for (const w of shown?.windows ?? []) {
    if (w.short !== "5h" && w.short !== "wk") continue;
    const over = w.resetsAt != null && w.resetsAt <= now;
    const color = over ? "muted" : w.percent >= 90 ? "blocked" : w.percent >= 75 ? "ansi3" : "muted";
    items.push({ short: w.short, text: over ? "—" : `${w.percent}%`, fill: over ? 0 : Math.max(0, Math.min(100, w.percent)), color });
  }
  items.sort((a, b) => (a.short === "wk") - (b.short === "wk")); // 5h first, then the week
  return { items, failed, dim: Boolean(shown && (shown.fromLog || now - shown.at > STALE_S)) || (failed && Boolean(shown)) };
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const pad = (n) => String(n).padStart(2, "0");

function resetText(at, now) {
  if (at == null) return "";
  const s = at - now;
  if (s <= 0) return "reset";
  if (s >= 24 * HOUR) { const d = new Date(at * 1000); return `resets ${DAYS[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`; }
  const m = Math.max(1, Math.round(s / 60));
  return `resets in ${m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`}`;
}

export function ageText(at, now) {
  const m = Math.max(0, Math.round((now - at) / 60));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)}h ${m % 60}m ago`;
}

// The tooltip of a provider group: every window of the reading, the plan, its age; on error the message.
export function tipText(name, state, now) {
  if (!state?.report) return `${name}: reading usage…`;
  const rep = state.report;
  const shown = rep.status === "ok" ? rep : state.lastGood;
  const lines = [name + (shown?.plan ? ` (${shown.plan})` : "")];
  for (const w of shown?.windows ?? []) {
    const over = w.resetsAt != null && w.resetsAt <= now;
    lines.push(`${w.long}: ${over ? "—" : `${w.percent}%`}${w.resetsAt != null ? ` · ${resetText(w.resetsAt, now)}` : ""}`);
  }
  if (shown) lines.push(`Read ${ageText(shown.at, now)}${shown.fromLog ? " (from the Codex session log)" : ""}`);
  if (rep.status === "error") lines.push(`Error: ${rep.message}`);
  lines.push("Click to refresh");
  return lines.join("\n");
}
