# Mods

Our mods for Herdr. Each folder has a `MOD.md` (frontmatter: source, install, needs, shared keys; then what
it does). Read it before using or changing a mod. Rules for writing mods: `AGENTS.md`.

## Install

```bash
git clone https://github.com/gandriyko/herdr-app-config.git
cp -r herdr-app-config/mods/<name> ~/.config/herdr-app/mods/
```

Mods are standalone. Some open other mods, for example the app's own popups (`menu`, `new-menu`, `picker`) or
our `wb-diff` and `wb-ai`; see `needs` and `commands` in each `MOD.md`. The mod is expected to keep working
when one of them is absent.

## Index

| Mod | What it does |
| --- | --- |
| [agents-board](agents-board/MOD.md) | Kanban of agents (Needs you, Working, Done) opened with ⌘⇧A, with PR and checks pills, space/PR filters, search, sub-agent trees under their parent, a click goes to the agent, a reply button shows its last question or reply. |
| [agents-copy](agents-copy/MOD.md) | Sidebar agent list (clone of agents) with PR and checks chips, a space/PR filter and repeat reminders for agents still waiting. |
| [auto-title](auto-title/MOD.md) | Names tabs from what they are doing (agent topic, editor file, git branch, folder) via a Rust launchd service, switched in Settings > Look (off by default). |
| [branch-picker](branch-picker/MOD.md) | Overlay that lists local git branches in a tree and checks one out |
| [changes-copy](changes-copy/MOD.md) | Changes panel (clone of changes) with list/tree views, Go to File in the Files panel, a side-by-side diff tab and AI commit messages |
| [effort-picker](effort-picker/MOD.md) | Choose a model or reasoning effort for the active Codex or Claude Code session with ⌘⇧E |
| [files-copy](files-copy/MOD.md) | File tree (clone of files, dot files and Exclude masks behind a filter options button, git-ignored entries dimmed, a filter input that keeps the tree, ↑ in the filter or the search brings back earlier queries, a search-in-files mode in the panel with rg: case, word, regex, Include/Exclude globs, git-ignored files too) that opens a file in its own tab or a pane beside the terminal (the last choice is remembered) to view or edit (⌘S saves; typing in the read-only view offers to edit), shows pictures (image files, SVG, images in rendered Markdown, which appears only once complete), ⌘F finds in the file (also in rendered Markdown); in Python files ⌘-hover underlines a name, ⌘-click jumps to its definition (centred) via jedi, ⌘[ / ⌘] go back and forward; a double click on a file opens it in its default app, right-click opens it there, shows its diff or reveals it in Finder, sends its path to the agent, makes a new file or folder, duplicates, renames, moves to the Trash, or copies its name, relative or full path (a Copy submenu). Go to File from Changes highlights the file in the tree. A ⌘-double-click on a path in a terminal reveals it in Finder. |
| [git-graph](git-graph/MOD.md) | Git panel with the commit log, all branches or the current one, with search (a copy of rabeeh-ta/herdr-git-graph without the graph): commit details, Git Graph's menus, a clicked file opens in the wb-diff tab; reads nothing while hidden |
| [history](history/MOD.md) | Search and read past agent sessions (Claude, Codex, ...) via the human-history tool, with resume and an AI mode that asks Claude or Codex about them |
| [jira](jira/MOD.md) | Panel with my open Jira issues (grouped by sprint or status, sorted in board order or by date) and optional project backlogs, each issue with its open PRs (CI, Copilot, approval) and the current worktree's issue highlighted |
| [pane-copy](pane-copy/MOD.md) | Pane header (clone of pane) with program icon, name, folder, Needs you / done marks and split, zoom, close buttons on hover. |
| [prs](prs/MOD.md) | Panel listing my (or all) open GitHub PRs for the focused repo, with detail, approve, create-PR and AI review/description. |
| [session-start](session-start/MOD.md) | Start session dialog (opened by jira and prs): an agent on a task in a new worktree or here, as a new session or a past one resumed. |
| [spaces-copy](spaces-copy/MOD.md) | Sidebar list of spaces by machine (clone of spaces) with a button that disconnects another machine for a while and connects it again. |
| [status-copy](status-copy/MOD.md) | Status bar piece showing the active space's git branch, Claude Code and Codex subscription limits, a keep-awake button and a command-palette hint. |
| [tabs-copy](tabs-copy/MOD.md) | Top tab bar with space tabs, hidden-tab counts, side-panel toggle buttons and window controls. |
| [toast-copy](toast-copy/MOD.md) | Notifications (clone of toast) where Herdr's "agent finished" note and its sound are switches in Settings > Look, on by default. |
| [wb-ai](wb-ai/MOD.md) | AI model registry and per-project settings window used to generate commit messages, reviews and MR descriptions. |
| [wb-diff](wb-diff/MOD.md) | Diff viewer (side by side or unified) with syntax highlighting that scrolls through all changed files in one tab, with ⌘F find. |

## Skills

Agent skills live in [`skills/`](../skills) at the repo root, not here. They are not mods: an agent running
in Herdr reads them through links in `~/.claude/skills` and `~/.agents/skills` (see [docs/skills.md](../docs/skills.md)).

| Skill | What it does |
| --- | --- |
| [agent-hc](../skills/agent-hc/SKILL.md) | How an agent drives Herdr: starts agents and programs with `hc` (a user's sub-agent is an `hc` child), sends tasks, waits, reads answers, stops them; spaces, tabs and panes with `herdr-app`. |
| [task-start](../skills/task-start/SKILL.md) | Starts a separate agent on a ticket from the chat, always in a new worktree, unless the ticket already has an agent or a worktree. |
| [task-split](../skills/task-split/SKILL.md) | Splits a task or PR into parts for parallel agents and agrees the split with the user. |
| [worktree-setup](../skills/worktree-setup/SKILL.md) | Creates a git worktree per agreed part and starts a child agent in each. |
| [agent-orchestration](../skills/agent-orchestration/SKILL.md) | Leads the running child agents: routes their questions, waits for reports, verifies results. |

## Shared keys (contracts)

Keys are not prefixed with a mod name on purpose and must not be renamed. Each is optional where read.

| Key | Written by | Read by | When missing |
| --- | --- | --- | --- |
| `branch.switched` | branch-picker, changes-copy | status-copy | treated as 0, no forced refresh |
| `agents.waiting` | agents-copy, agents-board (waiting.js) | agents-copy, agents-board | no agent is waiting |
| `wb.ai.models`, `wb.ai.use`, `wb.ai.project` | wb-ai, prs, changes-copy (own copies of ai.js) | wb-ai, prs, changes-copy | defaults created (Claude model, empty projects) |
| `wb.diff.request` | changes-copy, files-copy (Show Diff) | wb-diff | `null`, nothing shown |
| `changes-copy.reveal` | changes-copy (Go to File) | files-copy (tree, clears it on acceptance) | no file to reveal |
| `changes-copy.nav` | changes-copy | wb-diff | no back / forward from the panel |
| `jira.description` | jira (as it opens the Start session dialog) | session-start (via `descriptionKey`) | the agent starts without a description after 15 s |
| `jira.statuses` | jira (after each load, from its cache at start, and for the agents' keys) | agents-copy, agents-board (card.js `jiraStatus`, `jiraSummary`) | the Jira pill shows the key alone; a card named only by the key keeps it |
| `agents-copy.jiraKeys`, `agents-board.jiraKeys` | agents-copy, agents-board (card.js `shareJiraKeys`) | jira (bulk fetch of their statuses) | only the issues jira loads get a status |
| `files-copy.open` | files-copy (panel), wb-diff (Open in Files) | files-copy (file tab) | the tab keeps the file it was opened with |
