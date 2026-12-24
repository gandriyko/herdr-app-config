# Shared helpers

Herdr loads a mod's modules only from its own folder, so a helper used by several mods is kept once
in `lib/` and copied into each mod that has a file of the same name. Edit `lib/<file>`, then run
`scripts/sync-lib`, and commit `lib/` with the synced copies.

| Helper | Copied into |
| --- | --- |
| `ai.js` | `wb-ai`, `changes-copy`, `prs` |
| `highlight.js` | `wb-diff`, `files-copy`, `prs`, `history` |
| `markdown.js`, `md-*.svg` | `files-copy`, `prs`, `history` |
| `pr-badges.js` | `prs`, `jira`, `agents-copy`, `agents-board` |
| `find.js`, `tab-request.js` | `files-copy`, `wb-diff` |
| `asking.js`, `prs.js`, `card.js`, `headline.js`, `screen.js`, `stage.js`, `waiting.js`, `hourglass.svg` | `agents-copy`, `agents-board` |
