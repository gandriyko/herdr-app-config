// Copy of lib/screen.js (agents-copy, agents-board): edit lib/screen.js, then run scripts/sync-lib.
// Pieces of a Claude Code screen, read from the plain text of `hc read`. Pure.

const MARK = /^\s*[⏺●]/;
// A tool call's own line: "⏺ Bash(…)", "⏺ server - tool (MCP)(…)", a folded "⏺ Read 2 files (ctrl+o to expand)".
const TOOL_HEAD = /^\s*[⏺●]\s*(?:[\w.-]+(?: - [\w.-]+ \(MCP\))?\(|.*\(ctrl\+o to expand\)\s*$)/;
const OUTPUT = /^\s*⎿/;

// Whether lines[i] starts a tool call. In focus view (/focus, viewMode "focus") a running call is
// "⏺ <description>" with its "⎿ $ command" right under it (or under one wrapped line); a reply's text
// never has ⎿ there.
export function isTool(lines, i) {
  if (!MARK.test(lines[i] ?? "")) return false;
  return TOOL_HEAD.test(lines[i]) || OUTPUT.test(lines[i + 1] ?? "") || OUTPUT.test(lines[i + 2] ?? "");
}

// The spinner or done line under the transcript ("✻ Crunched for 10s · done", "✢ Nucleating… (7s)"). It
// starts at column 0; a reply's own lines are indented, so a "* item" list in a reply doesn't match.
export const isSpinner = (l) => /^[✻✶✳✢✽·*] \S/.test(l);
