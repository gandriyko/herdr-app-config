# Herdr app config

My [Herdr](https://herdr.dev/app) layout (`my-layout`), the `changes-copy` mod and themes.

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

4. Connect the agent skills (see [Skills](#skills)):

   ```sh
   for dir in ~/.claude/skills ~/.agents/skills ~/.hermes/skills; do
     case $dir in */.hermes/*) [ -d ~/.hermes ] || continue;; esac
     mkdir -p "$dir"
     for d in ~/.config/herdr-app/skills/*/; do ln -sfn "${d%/}" "$dir/"; done
   done
   ```

5. For local dictation on macOS, install ffmpeg, whisper-cpp and the Whisper and Silero models listed in [status-copy](mods/status-copy/MOD.md).

Nothing is needed in `settings.json`: mods are connected by the layout, not by settings.

## Themes

`themes/*.json`, picked in Herdr's theme menu (or `herdr-app do app.theme --name <name>`). Text colours keep at least
4.5:1 contrast with the theme's backgrounds (WCAG AA), so some differ from the palette they are named after; the
terminal colours too. `github-light` and `github-dark` use GitHub's own values (not adjusted), and add `md_*` colours
so that rendered Markdown (`lib/markdown.js`) matches GitHub's.

- `amber-paper` pairs a warm paper background with amber accents.
- `deep-lagoon` uses deep teal surfaces and bright turquoise accents.
- `plum-dusk` uses dark plum surfaces and pink accents.

These three themes set `md_*` colours for code blocks, striped table rows, syntax highlighting, and Markdown alerts.

### Checking a new or changed theme

1. Confirm the theme loads and takes effect in Herdr. Measure text contrast against the backgrounds
   it actually uses. Require at least 4.5:1 for terminal text and all 16 ANSI colours on the normal and
   selection backgrounds, and for UI text, muted text, links, and status labels on the surfaces where
   they appear, including hover and selection.
2. Check Markdown text colours against the regular preview background and the code and table stripe
   background (`md_code` when set). Include links, muted text, alert titles and syntax tokens. If the
   theme omits `md_*` colours, check the fallback colours used by [the renderer](lib/markdown.js).
3. Open a sample Markdown document in Herdr with headings, links, inline code, a striped table, all
   five alert types (Note, Tip, Important, Warning, Caution), and a fenced code block with syntax
   highlighting. Check both `.md` and `.markdown` in `files-copy` Preview.
4. Verify the same rendering where the shared Markdown helper is used in other mods. Check a PR
   description or comment in `prs` and an agent message in `history`. Inspect text, links, icons,
   code and table backgrounds on each mod's own surfaces. Use the list in [Shared helpers](#shared-helpers)
   to identify any additional consumers. If a view is unavailable, record which check is pending.
5. If a mod needs a fix, follow [the mod rules](mods/AGENTS.md). For a shared renderer fix, edit
   `lib/markdown.js` and run `scripts/sync-lib`. Run `herdr-app check` for each changed mod and verify its
   affected view in the running app.

Restore the previous theme and appearance after the visual checks.

## Shared helpers

Herdr loads a mod's modules only from its own folder, so a helper used by several mods is kept once
in `lib/` and copied into each mod that has a file of the same name. Edit `lib/<file>`, then run
`scripts/sync-lib`, and commit `lib/` with the synced copies.

| Helper | Copied into |
| --- | --- |
| `ai.js` | `wb-ai`, `changes-copy`, `prs` |
| `highlight.js` | `wb-diff`, `files-copy`, `prs`, `history` |
| `markdown.js`, `md-*.svg` | `files-copy`, `prs`, `history` |
| `asking.js` | `agents-copy`, `agents-board` |
| `prs.js` | `agents-copy`, `agents-board` |
| `pr-badges.js` | `prs`, `jira` |
| `find.js` | `files-copy`, `wb-diff` |
| `card.js` | `agents-copy`, `agents-board` |

## Skills

`skills/` holds agent skills for agents running in Herdr. Each one is a folder with a `SKILL.md`
in the shared [Agent Skills](https://agentskills.io) format, so one copy serves every agent. Each
agent reads skills from its own folder, so the folders are linked there (step 4 of Install). A
symlink, not a copy, so `git pull` here updates the skill too.

| Agent | Folder it reads | Linked by step 4 |
| --- | --- | --- |
| Claude Code | `~/.claude/skills` | yes |
| Codex | `~/.agents/skills` (not `~/.codex/skills`) | yes |
| Copilot CLI | `~/.copilot/skills`, `~/.agents/skills`, `~/.claude/skills` | yes, via the other two |
| Pi | `~/.pi/agent/skills`, `~/.agents/skills` | yes, via `~/.agents/skills` |
| Hermes | `~/.hermes/skills` | yes, when `~/.hermes` exists |

- Re-run the step 4 loop after a pull that adds a skill, or after installing Hermes. `ln -sfn` replaces an old link, so running it again is safe.
- Start a new agent session after linking (Copilot: `/skills reload`; Hermes picks it up without a restart).
- Check: `ls -l ~/.claude/skills ~/.agents/skills` shows the links; in Claude, `/worktree-setup` autocompletes.
- Use: ask in words ("split this task into backend and frontend parts") or call the skill by name.
- Remove: `rm ~/.claude/skills/<name> ~/.agents/skills/<name>` (deletes the links only).
- Only for one project: link it into `<project>/.claude/skills/` or `<project>/.agents/skills/` instead.

| Skill | What it does |
| --- | --- |
| `agent-hc` | How an agent drives Herdr from inside it: start agents and programs with `hc` (per-agent launch commands), send tasks and messages (report address, bare slash commands), wait without polling, read answers, stop them; open, split, focus and close spaces, tabs and panes with `herdr-app`. The base for `worktree-setup` and `agent-orchestration`. Needs `hc`, `herdr-app`. |
| `task-split` | Splits a task or PR into parts for parallel agents (name, repo, branch, scope, done, the contract between parts) and agrees the split, and the children's permissions, with the user. Plans only. |
| `worktree-setup` | For the agreed parts, creates git worktrees (next to the repo as `<repo>-<branch>`, branches prefixed with the ticket key) and starts a child agent in each with `hc run`, passing its task and parameters plus the message rules (no progress updates, no question dialogs, a `BLOCKED:` question format, a final report that starts with `DONE`/`FAILED`/`BLOCKED`) and the permissions the user agreed (the user's own by default; permission prompts go to the user), with Claude Code, Codex, Copilot CLI, Pi or Hermes as parent or child. The children show nested under their parent in `agents-board`. Needs `hc`, `git`. |
| `agent-orchestration` | Leads the running children: they agree with each other directly (the contract owner sends the parent one summary) and escalate through the parent (a conflict between the task and a repo rule always goes to the user; the parent batches questions, up to 4 in one dialog, and merges duplicates across children and tasks), the user talks only to the parent and gets plain status updates; waits for reports and acts on their first word (verifies `DONE`, fixes `FAILED`, answers or escalates `BLOCKED`), at most two fix rounds per problem, chains follow-ups (review after implement), sends slash commands bare (no `<hc from>` wrapper), opens PRs and stops the agents. Needs `hc`, `gh` (for PRs). |

## Claude Code agent teams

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
