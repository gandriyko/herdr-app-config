# Skills

`skills/` holds agent skills for agents running in Herdr. Each one is a folder with a `SKILL.md`
in the shared [Agent Skills](https://agentskills.io) format, so one copy serves every agent. Each
agent reads skills from its own folder, so the folders are linked there ([Install, step 4](../README.md#install)). A
symlink, not a copy, so `git pull` here updates the skill too.

| Agent | Folder it reads | Linked by step 4 |
| --- | --- | --- |
| Claude Code | `~/.claude/skills` | yes |
| Codex | `~/.agents/skills` (not `~/.codex/skills`) | yes |
| Copilot CLI | `~/.copilot/skills`, `~/.agents/skills`, `~/.claude/skills` | yes, via the other two |
| Pi | `~/.pi/agent/skills`, `~/.agents/skills` | yes, via `~/.agents/skills` |
| Hermes | `~/.hermes/skills` | yes, when `~/.hermes` exists |

- Re-run the loop from [Install, step 4](../README.md#install) after a pull that adds a skill, or after installing Hermes. `ln -sfn` replaces an old link, so running it again is safe.
- Start a new agent session after linking (Copilot: `/skills reload`; Hermes picks it up without a restart).
- Check: `ls -l ~/.claude/skills ~/.agents/skills` shows the links; in Claude, `/worktree-setup` autocompletes.
- Use: ask in words ("split this task into backend and frontend parts") or call the skill by name.
- Remove: `rm ~/.claude/skills/<name> ~/.agents/skills/<name>` (deletes the links only).
- Only for one project: link it into `<project>/.claude/skills/` or `<project>/.agents/skills/` instead.

## Herdr hint

A new agent does not know it runs in Herdr, so it never loads `agent-hc` and starts its built-in
sub-agent instead of an `hc` child. `scripts/herdr-context` is a `SessionStart` hook that, when
`$HC_TERMINAL_ID` is set, adds one line to the agent's context: it is in Herdr, at that terminal,
and agents, terminals and the window go through `agent-hc`. Outside Herdr it prints nothing. The
rules stay in the skills; the hook only points at them, so there is nothing to keep in step.
`SessionStart` also runs after a compaction or resume, so the hint comes back then too.

Setup for Claude Code and Codex: [README, Install step 5](../README.md#install).

Check: start a new agent in Herdr and ask it where it runs.

## Task stage

`agents-copy` and `agents-board` show the step of its task an agent is on (`5/7 QA`). The steps before
the pull request come from the hc terminal label `stage` (`plan`, `code`, `review`, `qa`); the pull
request gives the rest once that work is pushed (a `+` after the label). A new edit goes back to `code`.

Every chip (the rules are in `lib/stage.js`; change both together):

| Chip | Colour | When |
| --- | --- | --- |
| `1/7 Plan` | yellow | the agent writes the plan |
| `2/7 Approve` | blue | the plan is ready: the agent stopped and waits for your approval |
| `3/7 Code` | yellow | the agent writes code, or some work is not pushed |
| `4/7 Review` | yellow | the agent reviews its own diff |
| `5/7 QA` | yellow | the agent checks the task end to end |
| `6/7 Copilot` | yellow | Copilot has not reviewed yet, or it is clean and the agent still works |
| `6/7 Copilot` | red | Copilot left High or Medium threads |
| `7/7 Mark ready` | blue | Copilot is clean, the PR is still a draft, the agent stopped |
| `7/7 Human` | blue | the PR waits for a person's review |
| `7/7 Human` | red | a person asked for changes or left open threads |
| `7/7 Human` | green | a person approved the PR |

Any step is red while the agent waits for your answer. There is no chip with neither a label nor an open
PR, or once the PR is merged and no newer work started. A sidebar under 320 px shows the number only.

`scripts/herdr-stage` is a Claude Code hook that sets the label:

| Event | Label |
| --- | --- |
| `openspec-propose`, `opsx:propose` | `plan` |
| `openspec-apply-change`, `opsx:apply` | `code` |
| An edit outside `openspec/` and `.claude/`, after `plan`, after a push, or on a feature branch without a label | `code` |
| `code-review` (a task only: a label already, or a feature branch) | `review` |
| `browser-qa`, `ultraqa` (a task only) | `qa` |
| `git push`, or the end of a turn with nothing uncommitted or unpushed (not after `plan`) | the same with `+` |
| The end of a turn with uncommitted or unpushed work on a feature branch, with a `+` or no label | `code` |
| A new session or `/clear` | none |

The hook also sets `stage.dir` (the repo the agent edits, which may not be its session's folder; the push is
checked there) and `stage.branch` (the branch there: a pull request of another branch doesn't give the step).

Setup: [README, Install step 6](../README.md#install). Another agent sets it by hand:
`hc label $HC_TERMINAL_ID stage=qa`. Check the rules: `scripts/herdr-stage --test`. Needs `hc`, `jq`.

## Skill list

| Skill | What it does |
| --- | --- |
| `agent-hc` | How an agent drives Herdr from inside it: start agents and programs with `hc` (a user's "sub-agent" is an `hc` child, not the agent's built-in in-process sub-agent; per-agent launch commands; a live `--parent` address even after compaction, checked after launch), send tasks and messages (report address, bare slash commands), wait without polling, read answers, stop them; open, split, focus and close spaces, tabs and panes with `herdr-app`. The base for `worktree-setup` and `agent-orchestration`. Needs `hc`, `herdr-app`. |
| `task-start` | Starts a separate agent on a ticket from the chat ("Start DA-123"): reads the ticket, finds the repo, then runs `scripts/task-start`, which always makes a new branch, worktree and session and opens the agent in its own space, with the names and first message of the `session-start` mod (its `task.js`) and no dialog; then moves the ticket to In Progress. A ticket that already has an agent or a worktree is not started until the user says so. The agent is not a child and does not report back. Needs `herdr-app`, `hc`, `git`, `node`, access to the ticket tracker, our `session-start` mod. |
| `task-split` | Splits a task or PR into parts for parallel agents (name, repo, branch, scope, done, the contract between parts) and agrees the split, and the children's permissions, with the user. Plans only. |
| `worktree-setup` | For the agreed parts, creates git worktrees (next to the repo as `<repo>-<branch>`, branches prefixed with the ticket key) and starts a child agent in each with `hc run`, passing its task and parameters plus the message rules (no progress updates, no question dialogs, a `BLOCKED:` question format, a final report that starts with `DONE`/`FAILED`/`BLOCKED`) and the permissions the user agreed (the user's own by default; permission prompts go to the user), with Claude Code, Codex, Copilot CLI, Pi or Hermes as parent or child. The children show nested under their parent in `agents-board`. Needs `hc`, `git`. |
| `agent-orchestration` | Leads the running children: they agree with each other directly (the contract owner sends the parent one summary) and escalate through the parent (a conflict between the task and a repo rule always goes to the user; the parent batches questions, up to 4 in one dialog, and merges duplicates across children and tasks), the user talks only to the parent and gets plain status updates; waits for reports and acts on their first word (verifies `DONE`, fixes `FAILED`, answers or escalates `BLOCKED`), at most two fix rounds per problem, chains follow-ups (review after implement), sends slash commands bare (no `<hc from>` wrapper), opens PRs and stops the agents. Needs `hc`, `gh` (for PRs). |
