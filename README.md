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

5. Optional:
   - local dictation on macOS: ffmpeg, whisper-cpp and the models listed in [status-copy](mods/status-copy/MOD.md);
   - the agent's model, effort and context in the status bar: [Agent model in the status bar](docs/agent-status.md).

Nothing is needed in `settings.json`: mods are connected by the layout, not by settings.

## Docs

| Page | What it covers |
| --- | --- |
| [mods/README.md](mods/README.md) | Index of our mods and the shared keys between them |
| [mods/AGENTS.md](mods/AGENTS.md) | Rules for writing and changing a mod |
| [docs/skills.md](docs/skills.md) | Agent skills: which folder each agent reads, the skill list |
| [docs/agent-status.md](docs/agent-status.md) | Claude Code and Codex setup for the model block in the status bar |
| [docs/themes.md](docs/themes.md) | Our themes and how to check a new one |
| [docs/shared-helpers.md](docs/shared-helpers.md) | `lib/` helpers and the mods that copy them |
| [docs/claude-teams.md](docs/claude-teams.md) | Claude Code agent teams as Herdr panes |
