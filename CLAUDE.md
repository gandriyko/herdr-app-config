# Project rules

The rules for writing mods live in `mods/AGENTS.md`, shared with other agents (the root AGENTS.md is
Herdr's and rewritten on every start). Read them before writing or changing a mod:

@mods/AGENTS.md

# Skills

`skills/<name>/SKILL.md` are agent skills (Agent Skills format) for agents running in Herdr, tracked
here and linked into `~/.claude/skills/`, `~/.agents/skills/` and `~/.hermes/skills/` (README, Install
step 4, and `docs/skills.md`). Keep them agent-neutral: no Claude-only commands without the others. A new or changed skill updates the skill table in `docs/skills.md` in the same commit.

**Mandatory: without these links the skills don't work.** A machine may not have them yet, so at the
start of a session check that every folder in `skills/` is linked into `~/.claude/skills/` (Claude Code)
and `~/.agents/skills/` (Codex; not `~/.codex/skills`), and into `~/.hermes/skills/` if `~/.hermes`
exists. If any link is missing (new machine, or a pull that added a skill), run the link loop from
README, Install step 4, and tell the user to start a new agent session.
