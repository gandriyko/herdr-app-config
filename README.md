# Herdr app config

My [Herdr](https://herdr.dev/app) layout (`my-layout`), mods, themes and agent skills.

## Install

1. Run Herdr once (it creates `~/.config/herdr-app` and its shipped mods).
2. Put this repo there:

   ```sh
   cd ~/.config/herdr-app
   git init -b main
   git remote add origin https://github.com/gandriyko/herdr-app-config.git
   git fetch origin && git checkout -f main
   ```

3. Enable the layout (it loads `changes-copy`): `ctrl-shift-l`, or

   ```sh
   herdr-app do layout.switch --name my-layout
   ```

4. Connect the agent skills ([Skills](docs/skills.md)):

   ```sh
   for dir in ~/.claude/skills ~/.agents/skills ~/.hermes/skills; do
     case $dir in */.hermes/*) [ -d ~/.hermes ] || continue;; esac
     mkdir -p "$dir"
     for d in ~/.config/herdr-app/skills/*/; do ln -sfn "${d%/}" "$dir/"; done
   done
   ```

5. Tell Claude Code to start sub-agents through `hc`. Its built-in `Agent` tool runs them in-process,
   and the Herdr panel cannot show them. Add this section to `~/.claude/CLAUDE.md`:

   ```markdown
   ## Herdr child agents must show under my tab

   Inside Herdr (`$HC_TERMINAL_ID` set), when I ask for an agent or sub-agent («запусти агента»,
   «субагента», «в окремому агенті», "subagent"), start it with `hc run` (the `agent-hc` skill), never
   the built-in `Agent` tool. Its in-process sub-agents are invisible to Herdr: no card in the panel,
   no screen to read (2026-12-21: «запусти субагента» in dokka-backend ran `general-purpose` in the
   background, and the panel showed nothing). The `Agent` tool stays only for searches and reviews I
   didn't ask to see as an agent.

   Every child started with `hc run` must appear nested under my tab in the Herdr agents panel.
   `$HC_TERMINAL_ID` goes stale after a context compaction or resume (2026-12-17: it held a dead
   `t1g1`, the child got `parent: null`, ran hidden, and reported to nowhere). `hc` can't reparent
   a running terminal.

   1. Before `hc run`, check `hc get "$HC_TERMINAL_ID"`. On `not_found`, take my live address from
      `hc ls`: the `claude-code` terminal with my `cwd` and status `working`.
   2. Always pass `--parent <my address>`, and use the same address in the task's `hc send` report line.
   3. Right after launch, check `hc get <child> --json | jq .parent`. If it's not my address, kill the
      child and restart it before it changes files.
   4. A finished child that changed a repo (code, specs, commits, pushes, PR threads) stays open: no
      `hc kill` / `hc rm` after its report, so I can read its work in the panel; close it only when I
      ask. A throwaway child or terminal (video encoding, recording, parsing, a one-off script, a
      screenshot) I close myself once I have its result. This overrides the `agent-hc` clean-up step.
   ```

6. Tell agents they run in Herdr: add `scripts/herdr-context` as a `SessionStart` hook
   ([Skills, Herdr hint](docs/skills.md#herdr-hint)).

7. Optional:

Nothing is needed in `settings.json`: mods are connected by the layout, not by settings.

## Docs

| Page | What it covers |
| --- | --- |
| [mods/README.md](mods/README.md) | Index of our mods and the shared keys between them |
| [mods/AGENTS.md](mods/AGENTS.md) | Rules for writing and changing a mod |
| [docs/skills.md](docs/skills.md) | Agent skills: which folder each agent reads, the skill list |
| [docs/themes.md](docs/themes.md) | Our themes and how to check a new one |
| [docs/shared-helpers.md](docs/shared-helpers.md) | `lib/` helpers and the mods that copy them |
| [docs/claude-teams.md](docs/claude-teams.md) | Claude Code agent teams as Herdr panes |
