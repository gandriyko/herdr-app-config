// An agent card's two texts, by one rule for the agents and agents-board mods.
// head: the tab's name when it was given one (not the program's name or key), else the agent's
// report or title. report: that report or title only when it says more than head. When one starts
// with the other (a tab name cut with "…") they become one: the longer text, as head. A Jira key
// that head starts with is dropped from report; the key the Jira chip shows is dropped from both.
// A head that is only that key (Claude Code titles a session opened with "Start DA-1" so) becomes the
// issue's summary, else stays the key.
// Inputs: tab (named tab's name or ""), text (report or title, cleaned), prog/progKey (program name
// and key), jiraKey (the chip's key or null), summary (that issue's summary or ""). Both outputs may be "".
const KEY = /^[A-Z][A-Z0-9]+-\d+\b/;
const norm = (s) => s.toLowerCase().replace(/(…|\.\.\.)$/, "").trim();
// The text without a leading Jira key (and the separator after it); for any other text the chip repeats.
export const dropKey = (s, key) => (key && s.startsWith(key) ? s.slice(key.length).replace(/^[\s:\u203a\u2014-]+/, "") : s);
// An agent's report or title as plain text: some programs report an object with the text in it. Leading
// status glyphs, emoji and punctuation go; a path keeps its leading ~ or /.
export const reportText = (s) =>
  String(typeof s === "string" ? s : (s && (s.text ?? s.summary ?? s.message ?? s.title ?? s.status)) || "")
    .replace(/^[^\p{L}\p{N}~/]+/u, "")
    .trim();

export function headline({ tab = "", text = "", prog = "", progKey = "", jiraKey = null, summary = "" }) {
  const isProg = (s) => [prog, progKey].some((p) => p && norm(s) === norm(p));
  tab = isProg(tab) ? "" : tab.trim();
  let report = isProg(text) ? "" : text.trim();
  let head = tab || report;
  if (head === report) report = "";
  else if (report) {
    const h = norm(head), r = norm(report);
    if (r.startsWith(h) || h.startsWith(r)) { head = r.length > h.length ? report : head; report = ""; }
    else report = dropKey(report, KEY.exec(head)?.[0]);
  }
  return { head: dropKey(head, jiraKey) || (head && summary) || head, report: dropKey(report, jiraKey) };
}
