# Claude Code agent teams

`scripts/claude-teams/claude-teams` starts Claude Code with
[agent teams](https://code.claude.com/docs/en/agent-teams) whose teammates open as Herdr panes, each a
Claude agent with its own name and status. Claude Code places teammates with tmux; `bin/tmux` is a shim
that turns those tmux commands into `herdr-app do pane.split` / `pane.rename` / `pane.close`. The
community plugins (herdmates, herdr-claude-teams) target the older `herdr` CLI and don't work with
herdr-app.

Run it in a Herdr terminal instead of `claude`; arguments pass through:

```sh
~/.config/herdr-app/scripts/claude-teams/claude-teams
```

- It sets `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1`, `--teammate-mode tmux` and the shim in `PATH` for its
  own process only. Nothing global changes; state and a call log go to `~/.cache/herdr-tmux-shim/`.
- Task tools (`TaskCreate`, `TaskList`, `TaskUpdate`: the shared task list with dependencies and the
  `TaskCompleted` hook) ship only for Opus 4.7, Sonnet 4.6, Haiku 4.5 and older. On newer models set
  `"CLAUDE_CODE_ENABLE_TODO_TOOLS": "1"` in the project's `.claude/settings.json` `env`: the launcher
  exports it for the lead, but teammates start in new panes and read it from settings.
- Checked with herdr-app 0.1.18 and Claude Code 2.1.332 (lead Opus 5.5, three Sonnet teammates). Self-check:
  `scripts/claude-teams/bin/tmux __selftest`.
- Remove: `rm -rf ~/.cache/herdr-tmux-shim`; team records are in `~/.claude/teams/` and `~/.claude/tasks/`.
