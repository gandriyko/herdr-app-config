# Themes

`themes/*.json`, picked in Herdr's theme menu (or `herdr-app do app.theme --name <name>`). Text colours keep at least
4.5:1 contrast with the theme's backgrounds (WCAG AA), so some differ from the palette they are named after; the
terminal colours too. `github-light` and `github-dark` use GitHub's own values (not adjusted), and add `md_*` colours
so that rendered Markdown (`lib/markdown.js`) and code (`codePalette` in `lib/highlight.js`) match GitHub's.
With `md_*` colours, code views also draw Markdown headings bold and YAML keys in `md_tag`.

Optional `diff_*` colours set `wb-diff`'s own: `diff_add` / `diff_del` (rows; both are needed for any to apply),
`diff_add_word` / `diff_del_word` (changed words), `diff_add_num` / `diff_del_num` (behind the line numbers) and
`diff_hunk` (separators). Without them `wb-diff` mixes them from the theme's red and green. The values come from Primer
(`diffBlob-*` in `@primer/primitives`); the dark ones are its see-through colours flattened onto the background.

- `amber-paper` pairs a warm paper background with amber accents.
- `deep-lagoon` uses deep teal surfaces and bright turquoise accents.
- `plum-dusk` uses dark plum surfaces and pink accents.

These three themes set `md_*` colours for code blocks, striped table rows, syntax highlighting, and Markdown alerts.

## Checking a new or changed theme

1. Confirm the theme loads and takes effect in Herdr. Measure text contrast against the backgrounds
   it actually uses. Require at least 4.5:1 for terminal text and all 16 ANSI colours on the normal and
   selection backgrounds, and for UI text, muted text, links, and status labels on the surfaces where
   they appear, including hover and selection.
2. Check Markdown text colours against the regular preview background and the code and table stripe
   background (`md_code` when set). Include links, muted text, alert titles and syntax tokens. If the
   theme omits `md_*` colours, check the fallback colours used by [the renderer](../lib/markdown.js).
3. Open a sample Markdown document in Herdr with headings, links, inline code, a striped table, all
   five alert types (Note, Tip, Important, Warning, Caution), and a fenced code block with syntax
   highlighting. Check both `.md` and `.markdown` in `files-copy` Preview.
4. Verify the same rendering where the shared Markdown helper is used in other mods. Check a PR
   description or comment in `prs` and an agent message in `history`. Inspect text, links, icons,
   code and table backgrounds on each mod's own surfaces. Use the list in [Shared helpers](shared-helpers.md)
   to identify any additional consumers. If a view is unavailable, record which check is pending.
5. If a mod needs a fix, follow [the mod rules](../mods/AGENTS.md). For a shared renderer fix, edit
   `lib/markdown.js` and run `scripts/sync-lib`. Run `herdr-app check` for each changed mod and verify its
   affected view in the running app.

Restore the previous theme and appearance after the visual checks.
