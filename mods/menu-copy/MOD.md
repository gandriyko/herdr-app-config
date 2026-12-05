---
name: menu-copy
summary: Context menu for a space (rename, New/Open/Remove worktree, Remove all worktrees, close) and other targets.
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/menu-copy
install: copy the folder mods/menu-copy into ~/.config/herdr-app/mods/menu-copy
place: none
needs: [git]
shared_keys: []
reads_keys: []
commands: [space.rename, space.close, tab.rename, tab.new, tab.close, pane.rename, pane.split, pane.zoom, pane.close, terminal.right_click, terminal.park, app.help, app.theme, overlay mod worktree, overlay mod menu-copy (Remove all worktrees dialog)]
---

## What it does
The stock `menu` popup. The mouse and ↑↓ move one shared highlight; Enter runs the highlighted entry. For a space in a git repo it adds "Remove all worktrees": a dialog (this mod opened again with props `{ clean: { folder, machine } }`, clean.js) that lists the repo's linked worktrees (looking like the stock Remove worktree dialog: no buttons, Enter removes, Esc cancels) and, on Enter, runs `git worktree prune`. Then for each worktree it checks that git will accept the removal (not locked, no uncommitted or untracked changes, no checked-out submodules, no detached commits on no branch), closes the spaces inside it, waits up to 10 s for their terminals to stop, and runs `git worktree remove` (never `--force`). A skipped worktree is listed with the reason and keeps its spaces (except when its terminals do not stop in time). Branches stay; the main checkout is never touched. Cloned from the stock `menu` mod 0.1.17; 0.1.19's shortcut labels are ported (`⇧⌘P`, not `cmd-shift-p`).

## Files
- main.js: the menu.
- clean.js: the Remove all worktrees dialog.
- *.svg: item icons.
- mod.json: cloned_from menu 0.1.19.
- shortcut.js: copy of `lib/shortcut.js`, keys.json binding as a label.
- gpui-kit.d.ts, jsconfig.json: editor typings.

## Settings and data
None.

## Notes
Opened by `spaces-copy` (space right-click). Ignored files (e.g. copied `.env`) are deleted with their worktree, as `git worktree remove` does.
