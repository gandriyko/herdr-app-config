// The last message on an agent's screen (plain text of `hc read`): the person's prompt (a `❯ ` line at
// column 0) or the agent's reply (a `⏺`/`●` block, tool calls skipped: screen.js isTool), whichever is
// lower above the input box. Pure; used by the card hover preview.

import { isSpinner, isTool } from "./screen.js";

const BORDER = /^\s*[─━]{10,}\s*$/;
const MARK = /^[⏺●] ?/;
const PROMPT = /^[❯>] (?=\S)/;
const MAX_LINES = 12;
const DRAWN = /[\u2500-\u259f]+/g; // box drawing and block characters: rules, table frames, tree branches, quote bars
const ROW = /^\s*[│┃║].*[│┃║]\s*$/;

// The lines without drawn decoration, trimmed: rules and frames go, a table row becomes one "a · b · c" line (a cell
// wrapped over several screen lines is joined again), other lines only lose the drawn characters.
function undecorate(lines) {
  const out = [];
  let row = null; // the cells of the table row being read, by column
  const flush = () => {
    const s = row?.filter(Boolean).join(" · ");
    if (s) out.push(s);
    row = null;
  };
  for (const l of lines) {
    if (ROW.test(l)) {
      const cells = l.trim().slice(1, -1).split(/[│┃║]/).map((c) => c.trim());
      row = row ? cells.map((c, i) => [row[i], c].filter(Boolean).join(" ")) : cells;
      continue;
    }
    flush();
    const s = l.replace(DRAWN, " ").trim();
    if (s || !l.trim()) out.push(s); // a line of drawing only leaves no blank line behind
  }
  flush();
  return out;
}

// { who: "you" | "agent", text } or null.
export function lastMessage(text) {
  if (!text) return null;
  const lines = text.split("\n");
  // The input box is the last two borders; the transcript ends above the upper one.
  const borders = [];
  for (let i = lines.length - 1; i >= 0 && borders.length < 2; i--) if (BORDER.test(lines[i])) borders.push(i);
  const end = borders.length === 2 ? borders[1] : lines.length;
  let start = -1;
  let who = null;
  for (let i = end - 1; i >= 0; i--) {
    if (PROMPT.test(lines[i])) { start = i; who = "you"; break; }
    if (MARK.test(lines[i]) && !isTool(lines, i)) { start = i; who = "agent"; break; }
  }
  if (start < 0) return null;
  let out = [lines[start].replace(who === "you" ? PROMPT : MARK, "")];
  for (let i = start + 1; i < end; i++) {
    const l = lines[i];
    if (MARK.test(l) || PROMPT.test(l) || isSpinner(l) || (BORDER.test(l) && /^\S/.test(l))) break; // an indented rule is the reply's own
    if (who === "you" && !l.trim()) break; // a prompt ends at its first blank line
    out.push(l);
  }
  // Blank runs collapse before the cut, so the 12 lines are text.
  out = undecorate(out).filter((l, i, all) => l || all[i - 1]);
  while (out.length && !out[out.length - 1]) out.pop();
  const cut = out.length > MAX_LINES;
  out = out.slice(0, MAX_LINES);
  if (cut) out.push("…");
  const s = out.join("\n");
  return s ? { who, text: s } : null;
}
