---
name: changes-copy
summary: Changes panel (clone of changes) with list/tree views, side-by-side diff tab and AI commit messages
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/changes-copy
install: copy the folder mods/changes-copy into ~/.config/herdr-app/mods/changes-copy
place: none
needs: [git, claude CLI or codex CLI or local OpenAI-compatible server (http://localhost:11434/v1 default), sh]
shared_keys: [wb.ai.models, wb.ai.use, wb.ai.project, wb.diff.request, branch.switched, changes-copy.nav, changes-copy.changed, changes-copy.reveal]
reads_keys: [wb.ai.models, wb.ai.use, wb.ai.project]
commands: [tab.new/tab.select/tab.rename, layout.select/layout.show, mod wb-diff (tab), mod wb-ai (window/dialog overlays)]
---

## What it does
Extended copy of `changes`. Shows uncommitted or branch-scope changes as list or tree, stages/unstages files, commits/pushes, and opens a clicked file in a diff tab (`wb-diff`), sending the whole listed set (first 300 files, in the list or tree order) so the tab, called Changes, scrolls through all of them. It generates commit messages and reviews through a configurable model (Claude CLI, Codex CLI or a local OpenAI-compatible server) with per-project settings edited in `wb-ai`.

## Files
- main.js: panel UI, git calls, watching, commit/push, diff tab opening.
- ai.js: model registry, per-project settings, prompt running (`runModel`).
- file-tree.js: the tree view's rows and order (`treeRows`, `treeOrder`). Copy of `lib/file-tree.js`; edit it there and run `scripts/sync-lib`.
- changes.svg, icons/*.svg: panel icons.
- gpui-kit.d.ts, jsconfig.json: editor typings only.

## Settings and data
- localStorage: `view` (list/tree), `scope`, `commitH` (commit box height), `bases` (chosen base branch per repo root, last 50).
- Shared state holds the AI model list, chosen models and per-project settings (see keys above).
- `changes-copy.reveal` carries `{ space, root, on, path, ts }` to the Files panel, where `path` is relative to the repository root. Files clears it when accepted.

## Notes
- Timers: refresh every 60 s while the folder watch is live (every 10 s for a remote repo or a dead watch), 2 s context check; the watch ignores caches and build noise (`node_modules`, `.venv`, `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.DS_Store`, `*.pyc`, …); `watchFolder` with a generation flag; git calls time out at 180 s, AI runs at 600 s.
- Branch scope compares against the merge-base with the base branch: by default origin/HEAD, main or master. A click on the active branch button opens a picker of `main`, `master`, `release`, `release-beta`, `production`, `production-beta`, showing only those the repo has (`origin/<name>` preferred over the local branch, one `git for-each-ref` call), plus a field for any other branch (Enter; a missing one shows "no branch X" and the default is used).
- Right-click on a file row of the uncommitted list, or on a folder row in the tree, opens a menu (a popup copy of this mod, `props.rowMenu`). Stage (`git add -- <paths>`) shows for files with worktree changes or untracked; Unstage (`git restore --staged -- <paths>`, `git rm --cached` before the first commit) for files with staged changes, not conflicts. The menu runs git itself and sets `changes-copy.changed` (`{ ts }`), which the panel's 2 s tick reads to refresh (a remote repo has no folder watch). A staged file shows a check (faint when partly staged).
- The buttons under the message box (Generate, Pull, Push, Commit) are icons only, with the name in the tooltip; Pull and Push show the number of commits behind or ahead.
- Commit takes only the staged files when any are staged; with nothing staged it runs `git add -A` first. Generate then describes the staged diff (`git diff --cached`).
- **Go to File** is available on file rows in both scopes, except for deletions. It switches the side panel (`panel` with stack `panel-body`) to `files-copy` and reveals the file in the tree.
- The menu's Discard item always opens a confirmation dialog (a dialog copy of this mod, `props.discard`) listing the files; the folder one covers every listed file under it, subfolders included. Confirmed: `git restore --source=HEAD --staged --worktree -- <tracked paths>` (a staged new file is removed, a conflict takes HEAD's side) and `git clean -f -- <untracked paths>`, with exactly the paths the list showed. In branch scope the item is greyed out with the reason ("Only in Uncommitted changes"), since a row there may hold committed work. Before the first commit it is offered only for an untracked file.
- Generate sends the diff (first 60000 chars), `git status --short --branch` and the repo's own commit rules: the tracked agent docs that mention commit messages most (`CLAUDE.md`, `AGENTS.md`, `.claude/**/*.md`, `.github/**/*.md`, `.cursor/**`), then `CLAUDE.md`; at most 4 files, 8000 chars each. They take precedence over the `wb-ai` template.
- Depends on mods `wb-diff` and `wb-ai` being installed for diff tab and AI settings.
- `wb.diff.request` (read by wb-diff) and `branch.switched` (read by status-copy) are documented contracts; optional where read.
- ai.js is a per-mod copy (isolation rule) of `lib/ai.js`, like wb-ai's (edit it there and run `scripts/sync-lib`); the `wb.ai.*` settings are shared on purpose with wb-ai, prs and changes-copy (documented contract, optional where read, defaults are created).
- Git runs by itself (watch, timers) only while the window is focused; what was held back runs within 2 s of focus. After a load slower than 0.5 s, automatic refreshes wait 5× its length (at most 60 s). The commit box splitter follows the pointer outside the panel.
- The mouse's back and forward buttons over the panel select the space's diff tab and step through the files it showed.
