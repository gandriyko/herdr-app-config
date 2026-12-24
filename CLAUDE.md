# Project rules

The rules for writing mods live in `mods/AGENTS.md`, shared with other agents (the root AGENTS.md is
Herdr's and rewritten on every start). Read them before writing or changing a mod:

@mods/AGENTS.md

# Commit and push

**Never commit or push here without asking first.** This overrides "Commit, push and Copilot without
asking" in the user's global `~/.claude/CLAUDE.md`. When a change is finished and `herdr-app check`
passes for every changed mod, leave it uncommitted, name the changed files and the proposed commit
message, and ask. Commit and push only after a yes; a yes covers that change only, not later ones.

Work here goes straight to `main`, no branch or PR. Commit only your own changes: other sessions often
leave uncommitted files in the same tree. After the yes, the report names the commit and the push.

# Skills

`skills/<name>/SKILL.md` are agent skills (Agent Skills format) for agents running in Herdr, tracked
here and linked into `~/.claude/skills/`, `~/.agents/skills/` and `~/.hermes/skills/` (README, Install
step 4, and `docs/skills.md`). Keep them agent-neutral: no Claude-only commands without the others. A new or changed skill updates the skill table in `docs/skills.md` and its row in the Skills section of `mods/README.md` in the same commit.

**Mandatory: without these links the skills don't work.** A machine may not have them yet, so at the
start of a session check that every folder in `skills/` is linked into `~/.claude/skills/` (Claude Code)
and `~/.agents/skills/` (Codex; not `~/.codex/skills`), and into `~/.hermes/skills/` if `~/.hermes`
exists. If any link is missing (new machine, or a pull that added a skill), run the link loop from
README, Install step 4, and tell the user to start a new agent session.

**Mandatory: the Herdr hint hook.** Also check that `~/.claude/hooks/herdr-context` links to
`scripts/herdr-context` and that `~/.claude/settings.json` has its `SessionStart` entry. If either is
missing, set it up as README, Install step 5 says: keep the other hooks in `settings.json`, and tell
the user to start a new agent session.

**Mandatory: the task stage hook.** Also check that `~/.claude/settings.json` runs
`scripts/herdr-stage` on all five events: `SessionStart`, `UserPromptExpansion`, `PreToolUse`,
`PostToolUse` and `Stop`. Without it the agents' stage chip shows only the pull request steps. If any is
missing, add it as README, Install step 6 says, keep the other hooks, and tell the user.
