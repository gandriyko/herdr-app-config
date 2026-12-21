---
name: pane-copy
summary: Pane header (clone of pane) with program icon, name, folder, agent status and split, zoom, close buttons on hover.
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/pane-copy
install: copy the folder mods/pane-copy into ~/.config/herdr-app/mods/pane-copy
place: none
needs: []
shared_keys: []
reads_keys: []
commands: [pane.focus, pane.split, pane.zoom, pane.close]
---

## What it does
The header of each pane in a layout that frames its panes (`"pane": { "header": { "content": { "mod": "pane-copy" } } }`). Shows the program icon, the agent's name or the terminal's title, the folder, and the agent status: "Needs you" when blocked, a dot when done. On hover it shows split right, split down, zoom and close buttons. A click focuses the pane. Cloned from the stock `pane` mod (Herdr 0.1.21).

The change from the stock mod: no working mark (the stock one is a spinning ring). Any animation (`.spin()`, `.loop()`) makes Herdr repaint the whole window every frame while it is shown, which cost about 20% CPU with one agent working; the tab and agent card already show that an agent works.

## Files
- main.js: the whole view.
- status.js: the status colours of the Needs you and done marks (rules in `mods/AGENTS.md`; copy of `lib/status.js`; edit it there and run `scripts/sync-lib`).
- mod.json: title "Pane header", cloned_from pane 0.1.21.
- close.svg, split-*.svg, zoom.svg, unzoom.svg: icons.
- gpui-kit.d.ts, jsconfig.json: editor typings.

## Settings and data
None. Props from the app: `{ pane, terminal }`.

## Notes
No timers: it redraws only when the app's pane data changes.
