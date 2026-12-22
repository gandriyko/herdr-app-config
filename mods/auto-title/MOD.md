---
name: auto-title
summary: Names tabs from what they are doing (agent topic, editor file, git branch, folder) through a small Rust service, turned on and off with the Auto Title switch in Settings > Look (off by default).
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/auto-title
install: copy the folder mods/auto-title into ~/.config/herdr-app/mods/auto-title, add an "auto_title" switch option and an auto-title block (0 px) to your layout (see Notes)
place: none
needs: [macOS, cargo (Rust) to build the service, launchctl]
shared_keys: []
reads_keys: []
commands: [tab.rename (by the service over herdr-app.sock)]
---

## What it does
The mod is an empty 0-px block that only has to be in the layout. Every 2 s it reads the layout option `auto_title`. When it turns on (also at every start while on), it builds `service/` with `cargo build --release` (a no-op when nothing changed; first build needs crates.io) into `~/Library/Caches/herdr-app-auto-title/target`, then runs the built binary's `install`: the binary copies itself to `~/Library/Application Support/herdr-app-auto-title/herdr-auto-title` and loads the launchd agent `local.herdr-app.auto-title` (runs at login, restarted if it crashes). `install` does nothing when the same binary already runs, so a changed source is picked up at the next start. When the option turns off, the installed copy runs `uninstall`, which unloads the agent and removes the binary, its state, the plist and the log. A layout without the option leaves the service as it is. Errors and on/off changes show as notifications; a failure is not retried until the switch is toggled again.

The service (`herdr-auto-title run`) reads the window every 10 s: `{"ls":true}` and `{"status":true}` on `herdr-app.sock`, `terminal.list` on the herdr-core socket. While the app is closed it tries every 30 s. Each local tab (spaces on other machines are skipped) gets `branch › activity` (max 50 characters), or `folder › branch` when there is no activity, from one pane: the one focused in the tab, else an agent that is working or blocked, else the first.
- Activity of an agent pane: its terminal title without spinners and status glyphs (Codex: the first ` | `-separated item that says something, in any order), unless it is only the agent's name, a version, a path, a host or the folder. Then, for Claude Code, its session: `~/.claude/sessions/<pid>.json` gives the session id, the transcript in `~/.claude/projects/` gives the `/rename` title, else the generated `ai-title`, else what the session opened with: the first prompt line or slash command (`/worklog`; not `/clear`, `/compact` and other plumbing), whichever came first. Skill bodies and other `isMeta` lines are not prompts. The transcript is read incrementally (new bytes only).
- After `/clear` Claude Code keeps the old session name as the terminal title and the new transcript's `custom-title`. A name older than the clear (`nameSince` < `sessionSince` in the session file) is skipped in both, so the tab follows the new work.
- Activity of another pane: the foreground program unless it is a shell: `nvim › file`, `ssh › host`, `cargo › build`.
- Branch: read from `.git/HEAD` (worktrees too), left out when it is the default branch (`origin/HEAD`, else main/master), cut to its ticket key (`MC-13675`) or 20 characters. Left out too when the activity starts with a ticket key (`DA-20743 Fix links`): the activity names the task. Before an agent's activity only a ticket key stays (`MC-13675 › Fix links`); any other branch is left out, so the topic is readable.
- A home-folder shell is `Shell`.

A tab renamed by hand is left alone until its name is cleared (it gets its number back). The service tells its own names from the user's by what it last set; a tab first seen with a name it did not set is the user's, so installing it renames no tab you named. Launcher names from the `+` menu and start tab (`Claude Code`, `Codex`, …) count as unnamed. `history` (Resume) and `jira` (agent for an issue) read the same option and start their agent tabs unnamed while it is on. One rename per tab per poll at most, and only when the name differs.

`herdr-auto-title once` prints the name each tab would get without renaming anything.

## Files
- main.js: the controller (option → build/install or uninstall).
- mod.json: `place: none`.
- service/Cargo.toml, Cargo.lock: the Rust crate (only dependency serde_json).
- service/src/main.rs: commands and the poll loop; rpc.rs: the two sockets; model.rs: snapshot; resolve.rs: the name; claude.rs: Claude Code transcripts; git.rs: branch; labels.rs: manual-rename protection; service.rs: launchd install/uninstall/status.
- gpui-kit.d.ts, jsconfig.json: editor typings only.

## Settings and data
- Layout option `auto_title` (switch, default false), stored by Herdr in settings.json `layouts.<layout>.auto_title`.
- `~/Library/Application Support/herdr-app-auto-title/labels.json`: names the service set and tabs the user named, pruned to existing tabs, written only on change. `run.lock` keeps one instance.
- `~/Library/Logs/herdr-app-auto-title.log`: renames, locks, failures (failures logged when their count doubles); emptied past 1 MiB.
- `~/Library/Caches/herdr-app-auto-title/target`: cargo build output (outside the mod folder, so builds do not reload mods).

## Notes
- Layout: the option goes in the layout's `options` (`{"kind": "switch", "label": "Auto Title", "default": false}`); the block (`{"id": "auto-title", "type": "block", "content": {"mod": "auto-title"}, "size": {"px": 0}}`) sits in a row beside the status bar in `my-layout`.
- macOS only; desktop app only (no pane labels or workspace topics, which the app has not). Codex sessions are named from the terminal title only: on macOS nothing ties a Codex terminal to its rollout. So `[tui] terminal_title` in `~/.codex/config.toml` must include `thread-title`; with only `project` and `app-name` the tab gets no topic. Until the first prompt names the thread, Codex shows its UUID there; the service skips it.
- Claude Code writes `ai-title` once, from the first real prompt, and keeps it; so does its terminal title. A tab follows a later change of topic only after `/rename`.
- Idea and the measured socket facts come from kryptamine/herdr-auto-title (MIT); this is a smaller rewrite in Rust, not a copy.
