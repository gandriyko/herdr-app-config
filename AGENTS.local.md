# Local notes

## Mods
Before writing or changing a mod, read `mods/AGENTS.md`: the rules for our mods (scope, CPU and memory,
caching, isolation, MOD.md, `lib/` sync). `mods/README.md` lists them. Every other folder in `mods/` is
shipped with Herdr and replaced on start: never edit it.

Verify mod UI changes live in the already-running Herdr window. Use its hot
reload and inspect the result there. Do not launch a separate Herdr instance
for verification.

## Themes
When adding or changing themes, follow [Checking a new or changed theme](docs/themes.md#checking-a-new-or-changed-theme).
Check contrast and verify Markdown in the running app in every mod that renders it.

## Skills
**Mandatory: without these links the skills don't work.** A machine may not have them yet, so at the
start of a session check that every folder in `skills/` is linked into `~/.agents/skills/` (Codex; not
`~/.codex/skills`) and `~/.claude/skills/` (Claude Code), and into `~/.hermes/skills/` if `~/.hermes`
exists. If any link is missing (new machine, or a pull that added a skill), run the link loop from
`README.md`, Install step 4, and tell the user to start a new agent session.

**Mandatory: the Herdr hint hook.** Also check that your agent runs `scripts/herdr-context` as a
`SessionStart` hook: Codex in `~/.codex/hooks.json`, Claude Code through the link
`~/.claude/hooks/herdr-context` in `~/.claude/settings.json`. If it is missing, set it up as
`README.md`, Install step 5 says: keep the other hooks, and tell the user to start a new agent session.

## Git
Work on `main`. Commit and push only when asked.
