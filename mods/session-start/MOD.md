---
name: session-start
summary: Start session dialog that starts an agent on a task (Jira issue, PR) in a new worktree or here, new or resumed
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/session-start
install: copy the folder mods/session-start into ~/.config/herdr-app/mods/session-start
place: none
needs: [git, an agent from knownAgents() (default claude), human-history on PATH or in ~/.cargo/bin (optional, resuming past sessions), test (OpenSpec check)]
shared_keys: []
reads_keys: [the key named by props().start.descriptionKey (optional, e.g. jira.description)]
commands: [space.new (an agent in a new worktree), space.select and tab.new (an agent in the space that already shows the folder, or here)]
---

## What it does
A dialog other mods open to start an agent on a task: `openOverlay({ mod: "session-start", kind: "dialog", width: 620, height: 760, props: { start } })`. The jira mod opens it for an issue, the prs mod for a PR. It has no panel and no palette entry of its own.

`start` (the contract):
- `key` (task key such as `DA-123`, or `#<number>` for a PR without one), `summary` (title).
- `folder`, `on` (machine; null = local): where the dialog starts; its repo is the current one.
- `pr` (optional): `{ number, url, headRefName, fork }`. The branch field starts with the PR's branch; a fork PR's is `pr-<n>-<head>`, fetched from `pull/<n>/head`.
- `description` (optional): the task text, put into the agent's first message (one line, at most 3000 characters, HTML comments dropped).
- `descriptionKey` (optional): a shared key the opener writes as `{ key, text }` while the dialog is open (jira fetches the issue description so). At Start the dialog waits up to 15 s for a value with its `key`, then goes on without one.
- `agent`, `agentName` (optional): the knownAgents() key and name to start; default Claude Code if installed, else the first installed agent.

The dialog:
- Repository (a dropdown, shown when the spaces have more than one): one row per repo of every space's terminal folders and the dialog's own folder (by `origin` remote, worktrees count once). Picking another repo reads branches, worktrees and past sessions again; the branch field goes back to the default name (a PR's branch stays).
- Branch (editable): the PR's branch, else an existing branch naming the key (local first, then origin's), else `<key>-<first words of the title>` (`pr-<n>-…` for a `#<n>` key). Its kind is shown (PR branch, existing, on origin, or new from `origin/<base>`, with the base field only then).
- Where: "New worktree" next to the main checkout (`<parent>/<repo>-<branch>`), or "Its worktree" when the branch has one (`git worktree list --porcelain`); or "Here" (picked when the folder is already on the branch): the folder switches to it, refused while it has uncommitted changes to tracked files or another worktree has the branch.
- Session: "New <agent> session" first, picked, then up to 5 past sessions on the key, to resume, from human-history (`human-history search <key> --json -f repository` in the repo, all worktrees; newest day first, then within a day: the key in both title and branch, title only, branch only, then my own prompt; then more messages naming the key, then the latest activity). Each card shows title, agent, age, branch and folder.
- Notes (optional): one line for the agent, appended to a new session's task as `— My notes (they come first): …`, or sent as the first message of a resumed one.
- Start: git puts the branch in place: a local branch as is; origin's fetched and tracked (`worktree add --track -b` / `checkout --track -b`); a fork PR's branch from `pull/<n>/head`; else a new branch from `origin/<base>` (fetched). The agent opens in a new tab of the space that already shows that folder, else a new space (worktree) or the active one (here); the tab (and a new space) is named `<key> <first words of the title>`. Resume: `claude --resume <id>`, `codex resume --no-daemon <id>` (as Herdr starts codex), … (a local Claude session still live in Claude's background daemon is stopped first with `claude stop <id>`, else `--resume` would only attach to it outside Herdr; a busy one is an error in the dialog) (human-history's table), with a "Resumed <key>" toast; a Claude session from another folder has its conversation file copied into that folder's `~/.claude/projects/<path>` first. New: a one-line task `<key>: <title> — Task description: … — …`: in a new worktree prepare it (copy the gitignored files it needs from the main checkout as the repo's docs say, install dependencies), then work on a new branch, or on an existing branch (a PR's) read, summarize and wait; an existing worktree or branch here: read and wait (no tests, builds or code changes until asked); a new branch here: work on it. A fork PR's task adds "don't push unless I ask". In a repo with an `openspec/` folder, work on a new branch becomes "propose an OpenSpec change first, then wait for my review", and the message asking for that review starts with a short summary of the task, then shows the proposed solution.

Outside a git repo the dialog only starts the agent there (or resumes) with `<key>: <title>` and the description. No human-history or a remote space: no past session, only New. Errors (git, resume) show in the dialog.

## Files
- main.js: the dialog, git, human-history and the agent start.
- task.js: branch, worktree and tab names and the agent's first message. Plain JavaScript, no Herdr imports: `scripts/task-start` (the task-start skill, no dialog) imports it in Node.
- claude-bg.js: copy of lib/claude-bg.js (stops a Claude session live in Claude's background before resume); edit lib/claude-bg.js, then scripts/sync-lib.
- chevron-down.svg: the repo dropdown's icon.
- mod.json: `place: none`, the overlay size.
- gpui-kit.d.ts, jsconfig.json: editor typings only.

## Settings and data
None: everything comes from `props().start`, git and human-history.

## Notes
- With the layout option `auto_title` on (mod auto-title, optional), the agent tab starts unnamed (a worktree space keeps its name), so the auto-title service names it.
- The worktree is not removed by this mod; Herdr's worktree mod can remove it.
- Standalone: the openers check that `mods/session-start/main.js` exists and show an error toast when it doesn't.
