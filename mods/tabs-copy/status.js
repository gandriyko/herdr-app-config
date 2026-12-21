// Copy of lib/status.js: edit lib/status.js, then run scripts/sync-lib.
// Status colours: one meaning each in every mod, whatever the theme (rules: mods/AGENTS.md, Status colours).
//   red    a problem, needs you (failed, changes requested, conflicts, blocked agent)
//   yellow in progress, or waiting on me (checks running, my review requested, working agent, issue in progress)
//   blue   done on its side, waiting for a person to look or approve (awaiting approval, finished agent)
//   green  fine, approved, finished (checks passed, approved, issue in QA or done: handed over)
//   grey   nothing yet (no checks, not run, to do)
// Fixed hues (GitHub Primer), a dark or a light set picked by the theme's background: a theme's own ANSI blue may be
// grey or equal its accent, and its `done` is blue, so theme colours blurred two states (graphite: ansi4 = accent).
// Grey is the theme's muted.
const DARK = { red: "#f85149", yellow: "#d29922", blue: "#4493f8", green: "#3fb950" };
const LIGHT = { red: "#cf222e", yellow: "#9a6700", blue: "#0969da", green: "#1a7f37" };

const isLight = (hex) => {
  const n = parseInt(String(hex ?? "#000000").slice(1, 7), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 128;
};

// The theme with the status colours added (t.red, t.yellow, t.blue, t.green, t.grey) and the agent statuses set to
// them (blocked red, working yellow, done blue), so code reading t.blocked / t.working / t.done follows the rule too.
// Wrap theme() once in render: `const t = withStatus(theme())`.
export function withStatus(t) {
  const s = isLight(t.background) ? LIGHT : DARK;
  return { ...t, ...s, grey: t.muted, blocked: s.red, working: s.yellow, done: s.blue };
}
