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
| [effort-picker](effort-picker/MOD.md) | Set the active Codex or Claude Code session's reasoning effort with ⌘⇧E, arrow keys and Enter, or 1–5 |
| [files-copy](files-copy/MOD.md) | File tree (clone of files, dot files and Exclude masks behind a filter options button, git-ignored entries dimmed, a filter input that keeps the tree, a search-in-files mode in the panel with rg: case, word, regex, Include/Exclude globs, git-ignored files too) that opens a file in its own tab or a pane beside the terminal (the last choice is remembered) to view or edit (⌘S saves), shows pictures (image files, SVG, images in rendered Markdown, which appears only once complete), ⌘F finds in the file (also in rendered Markdown); in Python files ⌘-hover underlines a name, ⌘-click jumps to its definition (centred) via jedi, ⌘[ / ⌘] go back and forward; a double click on a file opens it in its default app, right-click opens it there, shows its diff or reveals it in Finder, sends its path to the agent, makes a new file or folder, duplicates, renames, moves to the Trash, or copies its name, relative or full path (a Copy submenu). Go to File from Changes highlights the file in the tree. |
| [history](history/MOD.md) | Search and read past agent sessions (Claude, Codex, ...) via the human-history tool, with resume and an AI mode that asks Claude or Codex about them |
| [jira](jira/MOD.md) | Panel with my open Jira issues (grouped by sprint or status, sorted by date) and optional project backlogs, each issue with its open PRs (CI, Copilot, approval) and the current worktree's issue highlighted |
| [menu-copy](menu-copy/MOD.md) | Context menu (clone of menu) with Remove all worktrees for a space: removes the repo's clean linked worktrees and closes their spaces. |
| [prs](prs/MOD.md) | Panel listing my (or all) open GitHub PRs for the focused repo, with detail, approve, create-PR and AI review/description. |
| [spaces-copy](spaces-copy/MOD.md) | Sidebar spaces list (clone of spaces) whose right-click opens menu-copy. |
| [start-tab](start-tab/MOD.md) | Start tab that keeps a space open after its last tab closes; opens a terminal or an installed agent in its place. |
| [status-copy](status-copy/MOD.md) | Status bar piece showing the active space's git branch, dictation, a keep-awake button and a command-palette hint. |
| [tabs-copy](tabs-copy/MOD.md) | Top tab bar with space tabs, hidden-tab counts, side-panel toggle buttons and window controls. |
| [wb-ai](wb-ai/MOD.md) | AI model registry and per-project settings window used to generate commit messages, reviews and MR descriptions. |
| [wb-diff](wb-diff/MOD.md) | Diff viewer (side by side or unified) with syntax highlighting that scrolls through all changed files in one tab, with ⌘F find. |

## Shared keys (contracts)

Keys are not prefixed with a mod name on purpose and must not be renamed. Each is optional where read.

| Key | Written by | Read by | When missing |
| --- | --- | --- | --- |
| `branch.switched` | branch-picker, changes-copy | status-copy | treated as 0, no forced refresh |
| `wb.ai.models`, `wb.ai.use`, `wb.ai.project`, `wb.ai.localMigrated`, `wb.ai.projectMigrated` | wb-ai, prs, changes-copy (own copies of ai.js) | wb-ai, prs, changes-copy | defaults created (Claude model, empty projects) |
| `wb.commit.gen` and unprefixed `ai.*`, `commit.gen` | old builds only | wb-ai, prs, changes-copy (migration) | `{}`, migration skipped |
| `wb.diff.request` | changes-copy, files-copy (Show Diff) | wb-diff | `null`, nothing shown |
| `changes-copy.reveal` | changes-copy (Go to File) | files-copy (tree, clears it on acceptance) | no file to reveal |
| `changes-copy.nav` | changes-copy | wb-diff | no back / forward from the panel |
| `files-copy.open` | files-copy (panel), wb-diff (Open in Files) | files-copy (file tab) | the tab keeps the file it was opened with |
