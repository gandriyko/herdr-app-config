// The names a task gets (branch, worktree, tab) and the agent's first message. Plain JavaScript without Herdr's
// modules: scripts/task-start imports it in Node too, so a task starts the same from the dialog and from a chat.

// Branch for a task: "DA-123-derive-sap-item-line-account" (key + first words of the title, kebab-case).
export const branchFor = (key, summary) => {
  const words = (summary ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").split("-").filter(Boolean);
  let s = "";
  for (const w of words) { if ((s + "-" + w).length > 40) break; s += "-" + w; }
  return key.replace(/^#/, "pr-") + s;
};
// Tab/space name: "DA-123 First words of the title" (whole words, about 30 chars of title).
export const tabName = (key, summary) => {
  let s = "";
  for (const w of (summary ?? "").trim().split(/\s+/).filter(Boolean)) { if (s && (s + " " + w).length > 30) break; s = s ? s + " " + w : w; }
  return s ? `${key} ${s.slice(0, 40)}` : key;
};
// A worktree sits next to the main checkout: <parent>/<repo>-<branch slug>.
export const worktreeSlug = (branch) => branch.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
export const worktreePath = (main, branch) => `${main.replace(/\/[^/]+$/, "")}/${main.split("/").pop()}-${worktreeSlug(branch)}`;
// Whether an upper-cased text names the key as a whole (DA-2049 is not in DA-20493).
export const mentions = (text, key) => new RegExp(`(^|[^A-Z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\d)`).test(text);

// A description as one line (a newline would send the task early), comments dropped, at most 3000 chars.
export const oneLine = (text) => {
  const t = String(text ?? "").replace(/<!--[\s\S]*?-->/g, " ").replace(/\s+/g, " ").trim();
  return t.length > 3000 ? t.slice(0, 2999).trimEnd() + "…" : t;
};

// The agent's first message. One line: a newline could send it early.
// ponytail: the setup steps are left to the agent and the repo's own docs (which env files, certificates, deps).
export const about = (description) => (description ? ` — Task description: ${description}` : "");
// A new branch's work: in a repo with OpenSpec (an openspec/ folder) a change proposal first, then a stop for review.
export const workOn = (key, openspec) => openspec
  ? `Propose an OpenSpec change for ${key} first (the repo's openspec-propose skill or /opsx:propose), then wait for my review: don't write code until I approve it. ` +
    `Start the message that asks for my review with a short summary of the task itself, in 2-4 plain sentences for someone who hasn't read the ticket ` +
    `(what is wrong or missing, who it affects, what result is expected), and only after it show the solution the change proposes.`
  : `Work on ${key}.`;
// A new session's first message on a branch that already has work (a PR's, or one naming the key): read and wait.
export const readAndWait = ({ key, pr }) =>
  (pr ? `Read the issue and pull request #${pr.number} (${pr.url}): description, diff, open review threads`
    : `Read the issue and what the branch changed so far for ${key} (git log and diff against its base)`) +
  `, give a short summary, then wait for my instructions: don't run tests, builds or change code until I ask.` +
  (pr?.fork ? " This PR comes from a fork: don't push unless I ask." : "");
// A fresh branch: prepare, then work (workOn). An existing branch (a PR's): prepare, then read and wait (readAndWait).
export const worktreeTask = ({ key, summary, description, path, branch, base, main, fresh, pr, openspec }) =>
  `${key}: ${summary}${about(description)} — You are in ${fresh ? "a new" : "an existing"} git worktree ${path} on branch ${branch}${fresh ? `, created from origin/${base}` : ""}; the main checkout is ${main}. ` +
  `First prepare this worktree as the repo's own docs say (CLAUDE.md, AGENTS.md, .claude/, README): copy the gitignored files it needs from the main checkout ` +
  `(env files, certificates, local config) unless they are already there, install dependencies, and list what you copied; don't change the main checkout. ` +
  `Then: ${fresh ? workOn(key, openspec) : readAndWait({ key, pr })}`;
export const existingTask = ({ key, summary, description, branch, pr }) =>
  `${key}: ${summary}${about(description)} — This folder is on branch ${branch}, which already has work. ${readAndWait({ key, pr })}`;
