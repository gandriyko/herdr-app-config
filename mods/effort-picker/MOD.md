---
name: effort-picker
summary: Choose a model or reasoning effort for the active Codex or Claude Code session
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/effort-picker
install: copy the folder mods/effort-picker into ~/.config/herdr-app/mods/effort-picker
place: none
needs: [hc, Codex CLI or Claude Code]
shared_keys: []
reads_keys: []
commands: [mod.open]
---

## What it does

Open with ⌘⇧E or **Set agent model or effort** in the command palette. The picker opens on **Model** with the first row highlighted. Click a tab or press ←, → or Tab to switch between **Model** and **Effort**. Move the highlight with ↑, ↓ or the mouse and press Enter to apply it. Press 1–9 or click a row to apply it directly. The models and effort levels come from the agent's CLI, not from a list in the mod; **Effort** shows the levels of the current model (every known level when the current model isn't recognized). **More models…** opens the agent's own model picker, which also has the older models Claude Code keeps out of its main list. Applying a choice closes the Herdr picker and sends the command to the terminal selected when it opened. Herdr shows a notification if sending fails. Esc dismisses the picker.

## Files

- `main.js` renders the picker and dispatches the agent's slash command.
- `catalog.js` asks the CLI for its models and effort levels.
- `mod.json` registers the overlay and command palette entry.

## Settings and data

The last list of each CLI (per machine) is kept in the mod's `localStorage`: the picker shows it at once and asks the CLI again on every open. The first open shows the list when the CLI answers (about a second). The global shortcut is `"cmd-shift-e": "mod.open:effort-picker"` in `keys.json`.

## Notes

Lists come from `codex debug models` (models with `visibility: "list"`) and, for Claude Code, from the `initialize` request of `claude -p --safe-mode --input-format stream-json`, which answers without a prompt or a model call. They run on the agent's machine, through the interactive shell when the CLI isn't on Herdr's PATH. If a CLI fails or is too old for these, the last list stays; without one, only **More models…** is offered. The lists belong to the CLI's default account and the installed version, which may be newer than a running session.

The picker reads the agent's visible status line when opened and marks the current model and effort when its format is recognized. Codex needs a footer with model and reasoning; Claude Code needs the configured status line with its model icon and name (also `agent (model)` and a suffix such as `(1M context)`) followed by its effort icon and level. If the line is unavailable or different, each tab reports that its current value is unavailable. The picker checks that the target agent is idle or done before sending. It uses `hc send` to submit `/model <model>` for a model shortcut or `/model` for the native picker. Model access depends on the account and provider. Effort uses `/model --reasoning=<level>` in Codex or `/effort <level>` in Claude Code. Each CLI resolves the levels it supports. Claude Code can save model and effort choices as defaults.
