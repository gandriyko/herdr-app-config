// Copy of lib/stage.js (agents-copy, agents-board): edit lib/stage.js, then run scripts/sync-lib.
// The step of its task an agent is on, for the stage pill ("5/7 QA"). Two sources:
// - contract: the hc terminal label `stage` = plan | code | review | qa, set by the hook scripts/herdr-stage (or by
//   any agent with `hc label $HC_TERMINAL_ID stage=qa`); optional, no label and no open PR = no pill. A trailing "+"
//   (code+) means that work is pushed;
// - the agent's pull request (prs.js), for steps 6 and 7. It shows what was pushed, so a label without the "+" (newer
//   work, such as a fix after Copilot's review) wins over it.
export const STAGES = 7;
const LABELS = {
  plan: { n: 1, name: "Plan", tip: "writing the plan" },
  code: { n: 3, name: "Code", tip: "writing code and running tests" },
  review: { n: 4, name: "Review", tip: "reviewing its own diff" },
  qa: { n: 5, name: "QA", tip: "checking the task end to end" },
};

// { n, name, tip, color } or null. label: the terminal's `stage` label; status: the card's status (asking and
// waiting included); pr: the agent's PR (prs.js) or null. color: a status colour's name (status.js), t[color].
export function stageOf(label, status, pr) {
  const s = step(label, status, pr);
  // An agent that waits for an answer is red as its card is; the name still says where it stopped.
  return s && status === "blocked" ? { ...s, color: "red", tip: `${s.tip} · waits for your answer` } : s;
}

function step(raw, status, pr) {
  const label = String(raw ?? "").replace(/\+$/, "");
  const l = Object.hasOwn(LABELS, label) ? LABELS[label] : null;
  if (pr && (!l || raw !== label)) {
    if (pr.s === "merged") return null; // the PR pill says it
    if (pr.ch) return { n: 7, name: "Human", color: "red", tip: "a reviewer left changes to make" };
    if (pr.cp) return { n: 6, name: "Copilot", color: "red", tip: "Copilot left High/Medium threads" };
    if (pr.rv === "approved") return { n: 7, name: "Human", color: "green", tip: "approved" };
    // A PR that is ready without Copilot (a repo that doesn't use it) waits for a person, not for Copilot.
    if (pr.cl === "asked" || (pr.dr && !pr.cl)) return { n: 6, name: "Copilot", color: "yellow", tip: "waiting for Copilot's review" };
    return pr.dr ? { n: 7, name: "Mark ready", color: "blue", tip: "Copilot is clean, the PR is still a draft" }
      : { n: 7, name: "Human", color: "blue", tip: "waiting for a person's review" };
  }
  if (!l) return null;
  // A plan whose agent stopped is ready to be approved.
  if (label === "plan" && (status === "done" || status === "idle")) return { n: 2, name: "Approve", color: "blue", tip: "the plan waits for your approval" };
  return { ...l, color: "yellow" };
}
