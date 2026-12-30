---
name: tabs-copy
summary: Top tab bar with space tabs, hidden-tab counts, side-panel toggle buttons and window controls.
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/tabs-copy
install: copy the folder mods/tabs-copy into ~/.config/herdr-app/mods/tabs-copy
place: none
needs: []
shared_keys: []
reads_keys: []
commands: [tab.rename, tab.move, tab.select, tab.close, tab.new, layout.select, layout.show, layout.hide, window.minimize, window.maximize, window.close, overlay mod menu (tab context menu), overlay mod new-menu (+ popup), overlay mod tabs-copy (hidden-tabs popup), palette: Add machine (mod.open machine-add)]
---

## What it does
Draws the tab bar of the active space: program icon (a diff tab, `wb-diff`, has the Changes icon and a file tab, `files-copy`, the Files icon), agent topic as name, status dot (working, blocked or done, in the status colour; no animation, which repaints the whole window every frame), close button on the active tab. Click selects, double click renames, drag-drop reorders, a middle click (wheel press) closes any tab, right click opens the tab menu; the wheel scrolls the tab strip and does not switch tabs. The strip has no scrollbar: when tabs overflow, a pill on each side counts the tabs scrolled out of view (`‹ N` / `N ›`) and the edge fades (not on a side the active tab reaches, so its close button stays visible); a click opens a popup (this mod with `props.hidden`) listing those tabs (arrows, Enter, Esc, click), and picking one selects it. Compact mode (from `sheet-tabs`): a narrow row keeps room for the active tab first; all panel buttons hide (their key commands still work); the active tab never grows past the visible strip, and below about 145 px it drops its status and close button and shows its name in a tooltip; window buttons shrink. Buttons have tooltips and accessibility labels; a tab with a long name shows it whole in a tooltip. At the right it shows one button per child of the layout stack `panel-body` (Files, Changes, Jira, PR, History...) that toggles the side panel (icon only, the name is in the tooltip; a panel without an icon shows its name), then window buttons. It remembers the open side panel per space. Cloned from the stock `tabs` mod 0.1.14; later stock fixes are ported (a leading bracket stays in the agent's title, a folder path never replaces the tab name, the strip scrolls to the active tab, 0.1.21 hidden-tab counts from `sheet-tabs` replace the scrollbar).

The command palette gets "Add machine" (opens `machine-add`), since `my-layout` has no sidebar footer.

## Files
- main.js: the whole view (tabs, hidden-tab counts and their popup, panel buttons, per-space panel memory, key command listener via nextCommand).
- status.js: the status colours of the tab dots (working yellow, needs you red, done blue; rules in `mods/AGENTS.md`; copy of `lib/status.js`; edit it there and run `scripts/sync-lib`).
- mod.json: title "Tabs", cloned_from tabs 0.1.14.
- close.svg, panel-*.svg, win-*.svg: icons (close, panel button icons, Windows window buttons).
- gpui-kit.d.ts, jsconfig.json: editor typings.

## Settings and data
localStorage key `panels`: map of space id to the panel shown last. Key commands: bind `tabs-copy.<panel id>` (e.g. `tabs-copy.jira`) in keys.json to toggle a panel; `tabs-copy.new` opens the `new-menu` popup (bound to cmd-shift-t).

## Notes
No polling. The hidden counts are measured once by a 30 ms one-shot timer after the tabs, their sizes or the scroll change (one in flight, one rerun if asked during it); the bar redraws only when the hidden sets change. Relies on the layout having nodes `sidebar`, `panel`, `panel-body`; without them the panel buttons are simply absent. Opens the `menu` and `new-menu` overlays (app mods); those buttons do nothing useful if the mods are removed.
