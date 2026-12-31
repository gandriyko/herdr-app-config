---
name: spaces-copy
summary: Sidebar list of spaces by machine (clone of spaces) with a button that disconnects another machine for a while and connects it again.
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/spaces-copy
install: copy the folder mods/spaces-copy into ~/.config/herdr-app/mods/spaces-copy
place: none
needs: [git, hc]
shared_keys: [space.colors (Herdr's own key, kept as is so avatars match the shipped mods)]
reads_keys: [space.colors]
commands: [space.new, space.select, space.move, app.settings, overlay mod menu (space context menu), overlay mod machine-add, "hc machine ls", "hc machine rm", "hc machine add"]
---

## What it does
The shipped `spaces` sidebar: spaces grouped by machine, stable coloured avatars, worktree spaces nested under their repo's space, branch and ahead/behind when unusual. Cloned from spaces 0.1.21. It adds:

- Disconnect: a plug button on another machine's header. The machine's spaces and agents leave the window; its terminals and agents keep running there. The header stays, reads `disconnected · Connect`, and survives a restart of Herdr.
- Connect: adds the machine back under the same name, with its spaces, tabs and their colours. On a failure the header shows the error and Connect tries again. In the narrow rail a click on the machine's icon connects it.
- No Disconnect button on a machine that needs a login (Connect can't ask for a password) or whose agents stop when the connection ends (the header's ⚠ says so).

## Files
- main.js: the sidebar.
- unplug.svg, plus.svg, branch.svg, server.svg, monitor.svg, chevron-down.svg, chevron-right.svg: icons.
- mod.json: cloned_from.
- gpui-kit.d.ts, jsconfig.json: editor typings only.

## Settings and data
- `localStorage` `machines.reconnecting`: the machines taken out of hc, with the address, name and session needed to add them back. `machines.folded`: folded machine groups.

## Notes
- hc has no pause for a machine, so Disconnect is `hc machine rm` and Connect is `hc machine add`. While disconnected the machine is gone for everything that uses hc: `hc` addresses such as `gmac/t7` don't work and Settings > Machines doesn't list it.
- The address is saved before the `rm`. A machine added back elsewhere (Settings, `hc machine add`) under the same name loses its disconnected mark at the next `hc machine ls` (every 15 s).
- While the window is not visible, the git checks and the machine list wait.
- Used by `layouts/my-layout.json`.
