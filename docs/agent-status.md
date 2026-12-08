# Agent model in the status bar

`status-copy` shows the focused agent's model, effort and context fill ([MOD.md](../mods/status-copy/MOD.md)).
Install `jq` and let each agent call `mods/status-copy/helpers/agent-info.sh`. It writes
`data/status-copy/agents/<terminal>.json` and does nothing outside Herdr.

## Claude Code

The status line command gets the JSON. With no status line yet, make `~/.claude/statusline.sh`:

```sh
#!/bin/sh
in=$(cat)
printf '%s' "$in" | sh "${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/status-copy/helpers/agent-info.sh" claude 2>/dev/null
# Inside Herdr the status bar shows model, effort and context: print the rest of your status line after this.
[ -n "$HC_TERMINAL_ID" ] && exit 0
printf '%s' "$in" | jq -r '.model.display_name + "  " + (.effort.level // "")'
```

and add to `~/.claude/settings.json`:

```json
"statusLine": { "type": "command", "command": "~/.claude/statusline.sh", "refreshInterval": 60 }
```

With a status line of your own, add the `in=$(cat)` and `printf … agent-info.sh claude` lines at its start and read
`$in` instead of stdin after them. Restart the Claude Code sessions.

## Codex

Hooks get the session's transcript. Put this in `~/.codex/hooks.json` (merge it into an existing one):

```json
{
  "hooks": {
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "sh \"${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/status-copy/helpers/agent-info.sh\" codex", "timeout": 5 }] }
    ],
    "Stop": [
      { "hooks": [{ "type": "command", "command": "sh \"${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/status-copy/helpers/agent-info.sh\" codex", "timeout": 5 }] }
    ]
  }
}
```

Start Codex, run `/hooks` and trust both hooks; the block shows after its next reply. Optional: drop
`model-with-reasoning` and `used-tokens` from `status_line` in `~/.codex/config.toml` (that hides them outside
Herdr too).
