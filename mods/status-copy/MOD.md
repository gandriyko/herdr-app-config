---
name: status-copy
summary: Status bar piece showing the active space's git branch, Claude Code and Codex subscription limits, a keep-awake button and a command-palette hint.
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/status-copy
install: copy the folder mods/status-copy into ~/.config/herdr-app/mods/status-copy
place: none
needs: [git, claude and codex CLIs (both optional; a missing one hides its limits), caffeinate (macOS) or systemd-inhibit (Linux) for keep-awake, ps, kill]
shared_keys: [status-copy.awake, status-copy.limits]
reads_keys: [branch.switched]
commands: [app.palette, mod.open branch-picker (popup), mod.open status-copy (its own keep-awake popup)]
---

## What it does
Shows the active space's branch with ahead/behind counts, a machine or server icon, and the key bound to the command palette (or 'commands'). Clicking the branch opens the branch picker above the bar; clicking the hint runs app.palette. Cloned from workspace-status 0.1.14; 0.1.19's shortcut label is ported (`lib/shortcut.js`).

A coffee button keeps the computer awake: its popup offers "Allow sleep", "While an agent is working" and 1, 2, 3 or 5 hours. The bar runs `caffeinate -ims -t <secs>` on macOS or `systemd-inhibit --what=idle:sleep sleep <secs>` on Linux, whichever is on PATH (neither: no button); the display may sleep. It runs it in agent mode while any agent's status is `working` (10-minute runs, renewed), in timed mode until the chosen time, with the time left next to the icon. The icon turns the "working" color while it runs.

Subscription limits sit on the right before the keep-awake button: for each installed CLI its Claude or Codex icon and two rows of five segments (one per 20 %, lit by use): the 5-hour window on top, the weekly one below. Segment colour: 90 or more blocked, 75 or more yellow, else accent. A reading older than 15 minutes, or taken from the Codex session log, is dimmed. On error the last segments stay dimmed with a red `!` (only `!` without a reading). Resting the pointer on the block opens a hover card (`HoverCard`): per CLI its icon, name, plan and a Refresh button (at most every 30 s), then a row per window (including per-model weekly limits) with its name, a long bar, the percent and when it resets; a window whose reset time passed shows `—`; an error message last. Every 5 minutes (60 minutes while a CLI is missing) one window runs `helpers/claude-usage.sh` (`claude -p --safe-mode` with one `get_usage` control request) and `helpers/codex-limits.sh` (`codex app-server`, `account/rateLimits/read`, falling back to the newest rate_limits line of `~/.codex/sessions`). The answer goes to `status-copy.limits`, so all windows share one fetch (the first copy writes a lease, `askedAt`, before it runs). No prompt is sent and no model runs, so no usage is spent. `get_usage` is an internal Claude Code interface and may break on an update; the bar then shows `!`. A hidden window does not fetch.

## Files
- shortcut.js: copy of `lib/shortcut.js`, the palette binding as a label.
- status.js: the status colours (rules in `mods/AGENTS.md`): needs you and errors red, limit warnings yellow, keep-awake on yellow (copy of `lib/status.js`; edit it there and run `scripts/sync-lib`).
- limits.js: parsing of both helpers' output, per-provider state and the text of the limits block.
- helpers/: claude-usage.sh, codex-limits.sh (adapted from nozikov/herdr-usage-limits).
- main.js: the status view, git status reads, limits block and card, keep-awake button, popup and caffeinate control.
- icons/: claude.svg, codex.svg (full colour, copied from Herdr's icons/), refresh.svg (from nozikov/herdr-usage-limits), branch.svg, monitor.svg, server.svg, coffee.svg, check.svg.
- gpui-kit.d.ts, jsconfig.json: editor typings only.

## Settings and data
- Shared state `status-copy.limits` ({ claude, codex: { report, lastGood, installed }, askedAt: { claude, codex } }), written by whichever bar copy fetches; only the parsed windows are kept.
- Shared state `status-copy.awake` ({ mode: "off" | "agents" | "timed", until }), written by the popup, acted on by the bar.
- `localStorage` `caffPid`: the running caffeinate / systemd-inhibit pid, ended on the next start after a reload or crash.

## Notes
`branch.switched` (timestamp written by branch-picker and changes-copy) is a documented contract; optional where read, works without it. It refreshes after a checkout. On this computer it also watches the repo's git common dir (`watchFolder`) and asks again when a HEAD or a ref under refs/heads, refs/remotes moves, so a pull, commit or checkout from a terminal, or a pull whose popup was closed early, shows within 2 s. Checks every 2 s by cheap compare, runs git status -uno at most every 30 s per place, one at a time. Needs the `branch-picker` mod for the click action.

Keep-awake: the same 2 s tick compares the choice with what runs; the program is started or killed only on a change. Each run has its own time limit, so one left by a crash ends by itself; `close()` and the next start kill it (only if the pid is still caffeinate or systemd-inhibit). macOS: lid-close sleep on battery is not blocked (`caffeinate -s` only works on power). Linux: a lid switch handled by logind may still suspend (`handle-lid-switch` is not inhibited); systems without systemd get no button.
- While the window is not visible, git is not asked; keep-awake still follows its choice.
- Limits: the helper scripts and the parsing are adapted from [nozikov/herdr-usage-limits](https://github.com/nozikov/herdr-usage-limits), MIT, Copyright (c) 2026 Anton Nozikov.
