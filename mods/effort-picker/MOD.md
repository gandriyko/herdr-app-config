---
name: effort-picker
summary: Set the active Codex or Claude Code session's reasoning effort
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/effort-picker
install: copy the folder mods/effort-picker into ~/.config/herdr-app/mods/effort-picker
place: none
needs: [hc, Codex CLI or Claude Code]
shared_keys: []
reads_keys: []
commands: [mod.open]
---

## What it does

Opens with ⌘⇧E or the command palette entry **Set agent effort**. The highlight starts at Low. Move it with ↑, ↓ or the mouse (one shared highlight) and press Enter to apply the highlighted level. Press 1–5 or click a level to apply it directly. Applying a level closes the picker immediately and sends the command to the agent terminal selected when it opened. Herdr shows a notification if sending fails. Esc dismisses the picker.

## Files

- `main.js` renders the picker and dispatches the agent's slash command.
- `mod.json` registers the overlay and command palette entry.

## Settings and data

The picker stores no data. The global shortcut is `"cmd-shift-e": "mod.open:effort-picker"` in `keys.json`.

## Notes

The picker checks that the target agent is idle or done before sending. It uses `hc send` to submit `/model --reasoning=<level>` in Codex or `/effort <level>` in Claude Code. Each CLI resolves the levels it supports. Claude Code can save the setting as the default for the active model.
