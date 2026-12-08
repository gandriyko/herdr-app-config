---
name: status-copy
summary: Status bar piece showing the active space's git branch, the focused agent's model, effort and context fill, Claude Code and Codex subscription limits, dictation, a keep-awake button and a command-palette hint.
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/status-copy
install: copy the folder mods/status-copy into ~/.config/herdr-app/mods/status-copy
place: none
needs: [git, jq (agent model block), claude and codex CLIs (both optional; a missing one hides its limits), caffeinate (macOS) or systemd-inhibit (Linux) for keep-awake, ps, kill, ffmpeg and whisper-cpp with a transcription model and vad/ggml-silero-v6.2.0.bin in ~/.local/share/whisper-cpp (dictation on macOS)]
shared_keys: [status-copy.awake, status-copy.inputFocus, status-copy.dictationTarget, status-copy.voiceReady, status-copy.limits]
reads_keys: [branch.switched]
commands: [status-copy.dictate, app.palette, mod.open branch-picker (popup), mod.open status-copy (its own keep-awake popup)]
---

## What it does
Shows the active space's branch with ahead/behind counts, a machine or server icon, and the key bound to the command palette (or 'commands'). Clicking the branch opens the branch picker above the bar; clicking the hint runs app.palette. Cloned from workspace-status 0.1.14; 0.1.19's shortcut label is ported (`lib/shortcut.js`).

A coffee button keeps the computer awake: its popup offers "Allow sleep", "While an agent is working" and 1, 2, 3 or 5 hours. The bar runs `caffeinate -ims -t <secs>` on macOS or `systemd-inhibit --what=idle:sleep sleep <secs>` on Linux, whichever is on PATH (neither: no button); the display may sleep. It runs it in agent mode while any agent's status is `working` (10-minute runs, renewed), in timed mode until the chosen time, with the time left next to the icon. The icon turns the "working" color while it runs.

The focused agent's model block sits after the agents count: the Claude or Codex icon, the model, the effort and the context fill in percent (75 or more yellow, 90 or more blocked); its tooltip gives the token counts. It shows only for a terminal whose agent wrote `data/status-copy/agents/<terminal>.json` through `helpers/agent-info.sh` (`HC_TERMINAL_ID` names the terminal): Claude Code from `SessionStart`, `UserPromptSubmit` and `Stop` hooks in `~/.claude/settings.json` (`agent-info.sh claude-hook` reads the newest main-thread `api-request` (model, effort) and reply (`usage`) of the hook's `transcript_path`; the window is 1M for Claude 5 or `[1m]` models, else 200k) or from a status line command (`agent-info.sh claude` reads its JSON), Codex from `UserPromptSubmit` and `Stop` hooks in `~/.codex/hooks.json` (`agent-info.sh codex` reads the newest `turn_context` and `token_count` of the hook's `transcript_path`; Codex asks to trust new hooks in `/hooks`). The helper writes only when the answer changed and deletes files older than 7 days. The bar watches only that folder (`watchFolder`), no timer; it reads the files of live agents and drops the rest. Without the hooks (or the status line) the block stays hidden. Values update after each reply, so an effort change shows after the next one.

Subscription limits sit on the right before the mic: for each installed CLI its Claude or Codex icon and two rows of five segments (one per 20 %, lit by use): the 5-hour window on top, the weekly one below. Segment colour: 90 or more blocked, 75 or more yellow, else accent. A reading older than 15 minutes, or taken from the Codex session log, is dimmed. On error the last segments stay dimmed with a red `!` (only `!` without a reading). Resting the pointer on the block opens a hover card (`HoverCard`): per CLI its icon, name, plan and a Refresh button (at most every 30 s), then a row per window (including per-model weekly limits) with its name, a long bar, the percent and when it resets; a window whose reset time passed shows `—`; an error message last. Every 5 minutes (60 minutes while a CLI is missing) one window runs `helpers/claude-usage.sh` (`claude -p --safe-mode` with one `get_usage` control request) and `helpers/codex-limits.sh` (`codex app-server`, `account/rateLimits/read`, falling back to the newest rate_limits line of `~/.codex/sessions`). The answer goes to `status-copy.limits`, so all windows share one fetch (the first copy writes a lease, `askedAt`, before it runs). No prompt is sent and no model runs, so no usage is spent. `get_usage` is an internal Claude Code interface and may break on an update; the bar then shows `!`. A hidden window does not fetch.

Dictation is off by default: the mic is crossed out and does nothing on a left click. Right-click the mic to turn dictation on or off; the choice is kept in `localStorage` (`dictationOn`). While it is off, the mod runs no install check and no recording. When on, click the mic to record, then click it again to stop and transcribe. The `status-copy.dictate` command uses the same toggle (no default key: F5 belongs to BarKit's system-wide dictation). The status bar shows startup, a blinking red recording dot and audio level, recognition, or errors and no speech. Click the active status to cancel. ffmpeg emits a peak for each 125 ms of captured PCM; the mod samples it four times per second only while recording. The bar confirms recording after the first audio samples arrive. The result goes through the clipboard to the focused terminal or a focused input registered by the shared dictation helper, without submitting it. If the window lost focus, the pane changed or the agent is blocked, the result stays on the clipboard. Text inserts at the selection of the field where dictation started. Masked Jira credentials are excluded.

Whisper uses local Silero voice activity detection before transcription. Recordings without speech leave the input and clipboard untouched. Put the [Whisper transcription model](https://huggingface.co/ggerganov/whisper.cpp/blob/main/ggml-large-v3-turbo.bin) in `~/.local/share/whisper-cpp`. Download the VAD model from https://huggingface.co/ggml-org/whisper-vad to the path above.

## Files
- voice.js: copy of the shared voice helper, using Whisper without Claude cleanup.
- shortcut.js: copy of `lib/shortcut.js`, the palette binding as a label.
- limits.js: parsing of both helpers' output, per-provider state and the text of the limits block.
- helpers/: claude-usage.sh, codex-limits.sh (adapted from nozikov/herdr-usage-limits), agent-info.sh (writes the model block's file from a Claude Code hook payload or status line JSON, or a Codex hook payload).
- main.js: the status view, git status reads, keep-awake button, popup and caffeinate control.
- icons/: mic.svg, mic-off.svg (dictation off), claude.svg, codex.svg (full colour, copied from Herdr's icons/), refresh.svg (from nozikov/herdr-usage-limits), branch.svg, monitor.svg, server.svg, coffee.svg, check.svg.
- gpui-kit.d.ts, jsconfig.json: editor typings only.

## Settings and data
- When a program or model is missing, the bar shows "Dictation needs setup". Clicking it opens a popup (another copy of this mod) with a numbered step, file path and copyable command for each missing part, and "Check again". When that check finds everything, the popup writes `status-copy.voiceReady` (ms) and the bar checks again on its 2 s tick.
- Shared state `status-copy.limits` ({ claude, codex: { report, lastGood, installed }, askedAt: { claude, codex } }), written by whichever bar copy fetches; only the parsed windows are kept.
- Shared state `status-copy.awake` ({ mode: "off" | "agents" | "timed", until }), written by the popup, acted on by the bar.
- `data/status-copy/agents/<terminal>.json` ({ app, model, effort, ctx, used, size }), one per agent terminal, written by `helpers/agent-info.sh`.
- `localStorage` `dictationOn`: "1" while dictation is turned on (right click on the mic); missing means off.
- `localStorage` `caffPid`: the running caffeinate / systemd-inhibit pid, ended on the next start after a reload or crash.

## Notes
`branch.switched` (timestamp written by branch-picker and changes-copy) is a documented contract; optional where read, works without it. It refreshes after a checkout. On this computer it also watches the repo's git common dir (`watchFolder`) and asks again when a HEAD or a ref under refs/heads, refs/remotes moves, so a pull, commit or checkout from a terminal, or a pull whose popup was closed early, shows within 2 s. Checks every 2 s by cheap compare, runs git status -uno at most every 30 s per place, one at a time. Needs the `branch-picker` mod for the click action.

Keep-awake: the same 2 s tick compares the choice with what runs; the program is started or killed only on a change. Each run has its own time limit, so one left by a crash ends by itself; `close()` and the next start kill it (only if the pid is still caffeinate or systemd-inhibit). macOS: lid-close sleep on battery is not blocked (`caffeinate -s` only works on power). Linux: a lid switch handled by logind may still suspend (`handle-lid-switch` is not inhibited); systems without systemd get no button.
- While the window is not visible, git is not asked; keep-awake still follows its choice.
- Limits: the helper scripts and the parsing are adapted from [nozikov/herdr-usage-limits](https://github.com/nozikov/herdr-usage-limits), MIT, Copyright (c) 2026 Anton Nozikov.
