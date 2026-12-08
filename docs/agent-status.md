# Agent model in the status bar

`status-copy` shows the focused agent's model, effort and context fill ([MOD.md](../mods/status-copy/MOD.md)).
Install `jq` and let each agent call `mods/status-copy/helpers/agent-info.sh`. It writes
`data/status-copy/agents/<terminal>.json` and does nothing outside Herdr.

## Claude Code

Hooks get the session's transcript: its newest request has the model and effort, its newest reply the tokens in
context. The window size is not in it: 1M for a Claude 5 model or a `[1m]` model, else 200k. Add to
`~/.claude/settings.json` (merge into existing `hooks`):

```json
"hooks": {
  "SessionStart": [
    { "hooks": [{ "type": "command", "command": "sh \"${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/status-copy/helpers/agent-info.sh\" claude-hook", "timeout": 5 }] }
  ],
  "UserPromptSubmit": [
    { "hooks": [{ "type": "command", "command": "sh \"${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/status-copy/helpers/agent-info.sh\" claude-hook", "timeout": 5 }] }
  ],
  "Stop": [
    { "hooks": [{ "type": "command", "command": "sh \"${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/status-copy/helpers/agent-info.sh\" claude-hook", "timeout": 5 }] }
  ]
}
```

Restart the Claude Code sessions. No `statusLine` is needed: Claude Code keeps an empty line under the prompt for
one even when it prints nothing. A status line of your own can feed the helper instead (`agent-info.sh claude`
reads its JSON, which has the exact window size).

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

Start Codex, run `/hooks` and trust both hooks. Codex runs hooks only from the first prompt, so before it
status-copy shows `model` and `model_reasoning_effort` of `~/.codex/config.toml`; the context fill shows after the first reply. Optional: drop
`model-with-reasoning` and `used-tokens` from `status_line` in `~/.codex/config.toml` (that hides them outside
Herdr too).
