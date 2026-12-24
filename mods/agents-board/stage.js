// Copy of lib/stage.js (agents-copy, agents-board): edit lib/stage.js, then run scripts/sync-lib.
// The step of its task an agent is on, for the stage pill ("5/7 QA"). Two sources:
// - contract: hc terminal labels set by the hook scripts/herdr-stage (or by any agent with
//   `hc label $HC_TERMINAL_ID stage=qa`), all optional; no label and no open PR = no pill.
//   `stage` = plan | code | review | qa; a trailing "+" (code+) means that work is pushed.
//   `stage.branch` = the branch the agent works on, which may not be its folder's;
// - the agent's pull request (prs.js), for steps 6 and 7. It shows what was pushed, so a label without the "+" (newer
//   work, such as a fix after Copilot's review) wins over it, and so does a label for another branch's work.
export const STAGES = 7;
const LABELS = {
  plan: { n: 1, name: "Plan", tip: "writing the plan" },
  code: { n: 3, name: "Code", tip: "writing code and running tests" },
  review: { n: 4, name: "Review", tip: "reviewing its own diff" },
  qa: { n: 5, name: "QA", tip: "checking the task end to end" },
};

// { n, name, tip, color } or null. labels: the terminal's labels; status: the card's status (asking and waiting
// included); pr: the agent's PR (prs.js) or null. color: a status colour's name (status.js), t[color].
export function stageOf(labels, status, pr) {
  const s = step(labels?.stage ?? "", labels?.["stage.branch"], status, pr);
  // An agent that waits for an answer is red as its card is; the name still says where it stopped.
  return s && status === "blocked" ? { ...s, color: "red", tip: `${s.tip} · waits for your answer` } : s;
}

function step(raw, branch, status, pr) {
  const label = raw.replace(/\+$/, "");
  const l = Object.hasOwn(LABELS, label) ? LABELS[label] : null;
  // ponytail: compared by branch name only; two repos with one branch name count as the same work.
  const other = Boolean(l && branch && pr && pr.b !== branch);
  if (pr && !other && (!l || raw !== label)) {
    if (pr.s === "merged") return null; // the PR pill says it
    if (pr.ch) return { n: 7, name: "Human", color: "red", tip: "a reviewer left changes to make" };
    if (pr.cp) return { n: 6, name: "Copilot", color: "red", tip: "Copilot left High/Medium threads" };
    if (pr.rv === "approved") return { n: 7, name: "Human", color: "green", tip: "approved" };
    // A PR that is ready without Copilot (a repo that doesn't use it) waits for a person, not for Copilot.
    if (pr.cl === "asked" || (pr.dr && !pr.cl)) return { n: 6, name: "Copilot", color: "yellow", tip: "waiting for Copilot's review" };
    if (!pr.dr) return { n: 7, name: "Human", color: "blue", tip: "waiting for a person's review" };
    // "Mark ready" asks the user to act, so not while the agent may still change something.
    return status === "working" ? { n: 6, name: "Copilot", color: "yellow", tip: "Copilot is clean, the agent still works" }
      : { n: 7, name: "Mark ready", color: "blue", tip: "Copilot is clean, the PR is still a draft" };
  }
  if (!l) return null;
  // A plan whose agent stopped is ready to be approved.
  if (label === "plan" && (status === "done" || status === "idle")) return { n: 2, name: "Approve", color: "blue", tip: "the plan waits for your approval" };
  return { ...l, color: "yellow", tip: other ? `${l.tip} on ${branch}` : l.tip };
}
