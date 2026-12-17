---
name: git-graph
summary: Git panel with the commit log (all branches or the current one, searchable) for the focused repository; a clicked file opens in the wb-diff tab
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/git-graph
install: copy the folder mods/git-graph into ~/.config/herdr-app/mods/git-graph, then add a block { "id": "git", "content": { "mod": "git-graph" } } to the layout's panel-body stack
place: none
needs: [git, find]
shared_keys: [git-graph.changed, git-graph.fetched, git-graph.columns, git-graph.details, git-graph.depth, git-graph.tags, wb.diff.request]
reads_keys: [new-menu.agents (Herdr's + menu agent list; optional, knownAgents() otherwise)]
commands: [tab.new / tab.select / tab.rename (the wb-diff tab, a Manygit row's New tab)]
---

## What it does
A copy of [rabeeh-ta/herdr-git-graph](https://github.com/rabeeh-ta/herdr-git-graph) v0.3.3 (commit 285dc20, MIT), after VS Code's Git Graph. It shows the history of the focused terminal's repository as a plain log, with branch, remote and tag labels. Scope: all branches or the current one, remotes on or off; 300 commits a page, more on scroll. A click on a commit shows its details and files. A click on a file opens it in this space's `wb-diff` tab as that commit's change (`commit` in the request). Double-clicking a branch label checks it out. Right-clicking a label or a commit opens Git Graph's menus (checkout, merge, rebase, cherry-pick, revert, reset, tag, branch, push, delete, commit, stash, copy); each change asks first in a dialog. A folder that isn't a repository lists the repositories under it (Manygit: status, ahead/behind, Fetch all).

## Files
- main.js: picks the role (log, menu, dialog, settings) from props.
- graph.js: the panel: reading, watching, the table, the details strip, opening wb-diff.
- git.js: log parsing, labels, menus, dialogs, the argv of every action (no shell), ref/hash validation.
- execute.js, act.js: run an action after checking HEAD and the branch didn't move; toast the result.
- repos.js: Manygit's search (`find`) and row status.
- file-tree.js: the commit files' tree rows (List / Tree toggle in the details). Copy of `lib/file-tree.js`; edit it there and run `scripts/sync-lib`.
- menu.js, dialog.js, settings.js, copy-message.js: the overlays.
- icons/: lucide glyphs (LICENSE-lucide.txt). LICENSE: upstream's MIT license.

## Settings and data
Shared state: column widths, the details strip height, Manygit depth and tags (`git-graph.*`). localStorage `fileView` ("tree", the default, or "list"): how a commit's files are listed. No files.

## Notes
Changes against upstream:
- A search box in the toolbar: commits whose message or author (name or email) holds the text (case-insensitive, fixed text), or whose hash starts with it (4+ hex), over the whole history in scope; paged like the log. Esc clears it.
- No graph column: the history is a plain log (labels, description, date; author and hash when wide). A label's color follows its branch name; upstream's lane layout (lanes.js) is removed.
- The details strip's header is one line (subject, author, age; full values in tooltips); a click on the hash in its title copies the full hash.
- No reading ahead of other spaces' folders (upstream's `warm`). No update check: update.js and its window are removed (no network).
- Nothing is read while the panel is hidden (another panel, a hidden column or window): watch events and the 15 s timer only mark it stale, and it reads once shown again.
- No "Uncommitted changes" row (the Changes panel shows those): its code, the built-in diff and "Show in Changes panel" are removed. No `git status` for the log, and the watch covers only the git common dir (ref moves), never the working tree. Manygit rows still read `git status` for their counts, and their menu keeps Commit, Stash and Reset uncommitted changes.
- Clicked files open in `wb-diff` instead of the built-in diff; without `mods/wb-diff` a warning toast says so.
- A focused pane without a folder (the wb-diff tab, any mod pane) keeps the panel on the last folder it showed in that space, with its selected commit (as changes-copy), instead of the space's folder.
- Actions' git calls time out after 2 minutes.
Remote spaces aren't watched: the shown panel re-reads every 15 s. git reads use `--no-optional-locks`, so the panel's own reads don't wake its watch.
