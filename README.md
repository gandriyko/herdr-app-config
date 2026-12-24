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

5. Tell agents they run in Herdr: add `scripts/herdr-context` as a `SessionStart` hook
   ([Skills, Herdr hint](docs/skills.md#herdr-hint)). Claude Code: link the script, then add the
   entry to `hooks` in `~/.claude/settings.json`, beside the hooks already there:

   ```sh
   mkdir -p ~/.claude/hooks && ln -sfn ~/.config/herdr-app/scripts/herdr-context ~/.claude/hooks/herdr-context
   ```

   ```json
   "SessionStart": [
     { "hooks": [{ "type": "command", "command": "sh ~/.claude/hooks/herdr-context", "timeout": 5 }] }
   ]
   ```

   Codex: the same entry in `~/.codex/hooks.json`, with the command
   `sh ~/.config/herdr-app/scripts/herdr-context`.

6. Show each agent's task stage ([Skills, Task stage](docs/skills.md#task-stage)): in
   `~/.claude/settings.json` add this hook to `SessionStart`, `UserPromptExpansion`, `Stop`,
   `PreToolUse` (with `"matcher": "Skill|Edit|Write|NotebookEdit"`) and `PostToolUse` (with
   `"matcher": "Bash"`):

   ```json
   { "type": "command", "command": "sh ~/.config/herdr-app/scripts/herdr-stage || true", "timeout": 5 }
   ```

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
