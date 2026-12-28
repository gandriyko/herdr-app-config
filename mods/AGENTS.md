# Writing mods here

The root AGENTS.md (rewritten by Herdr on every start, don't edit) explains the app. These are our own
rules for every mod we write or change; `CLAUDE.md` at the root imports this file. Check each one
before calling a mod done, along with `herdr-app check mods/<name>`.

## Scope: change only our mods

Our mods are the ones tracked in git: whitelisted in `.gitignore` and listed in `mods/README.md`.
Every other folder in `mods/` (e.g. `changes`, `tabs`, `pane`) is shipped with Herdr or someone
else's, and is replaced on every start, so never edit it. To change its behaviour, fork it into a
`-copy` mod (like `changes-copy`), whitelist it in `.gitignore` and add it to the index. When a
request names a mod that has an `-copy` of ours, change the copy.

## Performance: CPU and memory

Every mod runs inside the Herdr window process. Each `cx.notify()` redraws the **whole window**, and
every host call (`spaces()`, `panes()`, `focused()`, `agents()`, `shared()`) copies data across the
JS boundary. Small costs repeated many times a second pile up into heap growth and CPU churn over a
day of uptime.

- **Redraw only on change.** Before `cx.notify()` after async work, compare what the mod shows
  (e.g. `JSON.stringify` of the shown state) with what it showed before. Don't notify
  unconditionally in `finally`.
- **Don't poll live data.** `render()` already reruns when spaces, agents, focus, theme or shared
  state change. A timer may only be used for things nothing notifies about (focus moved to another
  folder, a remote state). Then the interval is **≥ 2000 ms** unless there is a measured reason
  for faster. Never 500 ms.
- **Timers are for data, not animation.** Use `.frames()`, `svg().spin()`, `.loop()`,
  `.transition()`; never `cx.timer.every(…, () => cx.notify())`.
- **Coalesce bursts.** A refresh triggered while one is running sets a flag and runs once more
  after it (`cx.timer.after`), never once per event. One refresh in flight at a time.
- **`watchFolder` is recursive** (on macOS it includes `node_modules`, `.git/objects`, build
  output). Drop batches whose paths are all noise, or watch the narrowest folder that answers the
  question (e.g. the git dir for index/HEAD).
- **Ask external programs for only what you use.** `git status -uno` when untracked files aren't
  shown; `--limit` and only the `--json` fields you render (`gh`); `hc read --lines N`. Cap lists
  (e.g. 1000 rows) and say so in the UI.
- **Keep state bounded.** Caches and maps keyed by folder/PR/session need a cap or eviction. Drop
  large payloads (a whole conversation, a diff) when the view closes. No big blobs in
  `setShared` or `localStorage`.
- **Long lists:** a few hundred rows or more → `uniform_list` / `v_virtual_list` with
  `on_item_click` (handlers inside the row renderer throw). Don't rebuild expensive derived data
  (trees, sorts) in `render()` when the input didn't change; cache it by the input.
- **Hidden copies keep running.** A mod in a hidden column or another tab keeps its timers and
  loops, so polling must be cheap even when nobody is looking.
- **Remote and network calls** may hang: pass `timeout` to `exec`, guard against overlapping
  fetches, and keep the last good answer on failure.
- **Measure when in doubt:** `footprint <pid>` / `vmmap --summary <pid>` for the Herdr process
  before and after; note any measured ceiling in a `ponytail:` comment.

## Caching: show cached data first, share one request

Panels are opened, switched and reloaded often. A panel must never show an empty list or "Loading…" when an
earlier answer exists, and two panels that show the same remote data must not each ask for it.

- **Cached first, then fresh (stale-while-revalidate).** On open, show the last answer at once, start the
  fresh request, and replace the data in place when it arrives. Redraw only when it changed (no blink).
- **Share remote data through one cached request.** For `gh`: put the query in a `lib/` helper and send it
  with `gh api graphql --cache <ttl>` from every mod that needs it (see `openPrs` in `lib/pr-badges.js`).
  gh keeps one disk entry per request, whatever the TTL (measured), so:
  `--cache 24h` = show what is cached (~0.2 s), `--cache 60s` = normal load, `--cache 1s` = Refresh.
  Ask for the union of the fields the mods need, so the request stays identical.
  **Mind the GraphQL cost** (5000 points an hour for the whole account): GitHub charges by the connections a query
  may fetch (`first:` × parents), not by what comes back. A nested connection under a list (threads × comments,
  commits × check contexts) multiplies: one such query cost ~106 points and ran the limit out within an hour. Keep
  list queries one level deep (~2 points; add `rateLimit{cost}` to measure), and fetch nested data in a second query
  only for the items that need it. `herdr-app check` runs `init()` for real, so every check spends points too. A new panel on data that a
  `lib/` query already fetches reuses that query instead of writing its own.
- **Other remote data (Jira, ...):** keep the last answer in the mod's own `data/<mod>/` file, only the
  fields the view reads; write only when it changed (see `data/jira/issues.json`).
- **Refresh always skips the cache.** The Refresh button asks the server past every cache (`--cache 1s`),
  which also replaces the cached answer for every mod. Timers and opening use the normal TTL.
- **Tell the other panels after a Refresh.** Set `<mod>.refreshed` (`{ ts }`); a mod showing the same data
  reads it (a documented contract, optional) and reloads with the normal TTL, so it shows the new answer
  from the cache without another server call.

## Status colours: five, the same in every mod

A status (a pill, chip, dot, mark or status text) has one of five colours, with one meaning each in every mod,
whatever the theme. The theme gives only a light or a dark set; it never changes which colour a status gets.

| Colour | Means | Examples |
| --- | --- | --- |
| red | a problem, needs you | CI failed, changes requested, open review threads, conflicts, No reviewer, blocked agent |
| yellow | in progress, or waiting on me | checks running, my review requested, Awaiting review, working agent, Jira in progress |
| blue | done on its side, waiting for a person to look or approve | PR waiting for approval, finished agent |
| green | fine, approved, finished | checks passed, Approved, Jira in QA / review / test or done (handed over: my work on it is finished) |
| grey | nothing yet | no checks, Copilot not run, a draft's No reviewer, Jira to do |

- **Take them from `lib/status.js`.** In `render()`, `const t = withStatus(theme())`, then `t.red`, `t.yellow`, `t.blue`,
  `t.green`, `t.grey`. It also sets `t.blocked`, `t.working`, `t.done` to red, yellow, blue, so code that reads them follows.
- **Never a theme colour for a status:** not `ansi1`/`ansi2`/`ansi4`, `accent`, or the raw `done` (blue in most themes,
  so "green" drawn with it is blue; graphite's `ansi4` equals its accent and looked grey-green).
- Not a status, not these colours: accents, selection, links, labels in their own colour, the draft purple, syntax and
  diff colours, error messages.

## Pill icons: kind before, state after

An icon in a pill (chip, badge) has one of two jobs, and its job sets its side.

- **Kind, before the text:** what the value is. The folder before a repo's name (`agents-copy`'s repo pill).
- **State, after the text:** how the value is doing. The review icon or the x after a PR's `#<n>`, like the
  `· In Progress` after a Jira key.
- A pill has at most one of each. A kind icon stays grey (`t.dim`); a state icon takes the pill's status colour.

## Isolation: every mod stands alone

A mod must work when copied alone into another person's `mods/` folder, and must not break when
another mod is removed, cloned or updated.

- **Own files only.** Import only from its own folder (`./ai.js`), never `../other-mod/`.
  Reference assets by its own path (`mods/<name>/icon.svg`); copy an icon it needs (a spinner, a
  branch icon) into its folder instead of pointing at another mod's (`mods/workspace-chrome/…`,
  `mods/pane/…`): shipped mods are replaced on every start and may drop the file.
- **Shared helpers live in `lib/`, copied into each mod.** Herdr refuses any module outside a mod's
  folder (`../lib/x.js` and symlinks alike), so a helper used by several mods (`ai.js`,
  `highlight.js`, `prs.js`, …) has its source in `lib/<file>` and a real copy in each mod. Edit only
  `lib/<file>`, run `scripts/sync-lib` (it copies over every mod's file of that name), and commit
  `lib/` with the copies; check each mod that uses it with `herdr-app check`. A mod starts using a
  helper by having a file of that name (copy it once, then `sync-lib` keeps it); see Sync below.
  Extract code into `lib/`
  only when two or more mods would otherwise keep the same logic in step; small one-liners stay
  inline. Icons may differ per mod.
- **Namespaced shared state.** Every `setShared` key starts with the mod's name
  (`jira.settings`, `prs.changed`). Reading another mod's key is a documented contract: name it
  in a comment at the read, and the mod must still work when the key is missing.
- **No hidden coupling.** Talk to other mods through app commands, documented shared keys or
  `mod.open`/overlays, never by assuming another mod is in the layout. Opening another mod
  (e.g. `wb-diff` from `changes-copy`) is fine; failing silently when it's absent is not.
- **Own secrets and data.** Keychain service names, `data/<mod>/` files and `localStorage` keys
  belong to one mod; don't read another mod's.
- **No module-level side effects.** Instance state lives in `init()`; module scope holds
  constants and pure helpers only (module code is shared by every copy and survives reloads).
- **Clean up.** Long-lived work (watch loops, spawned processes, terminals) checks a generation or
  "live" flag so an old loop ends, and `close(cx)` stops anything that outlives the view.

## Documentation: every mod has a MOD.md

Anyone (or any AI agent) taking a mod must see where to clone it from and what it does without reading
its code. Every mod folder has `mods/<name>/MOD.md`, and `mods/README.md` indexes them all.

- **Frontmatter** (machine-readable): `name`, `summary`, `source` (GitHub tree URL of the mod),
  `install`, `place`, `needs`, `shared_keys`, `reads_keys`, `commands`. Sections: What it does, Files,
  Settings and data, Notes. Copy the layout of an existing `MOD.md`.
- **Keep it true.** When a mod's behaviour, shared keys, external programs or files change, update its
  `MOD.md` in the same commit. A new mod is not done without one.
- **Update the index.** Add or change the mod's row in `mods/README.md` (name, one-line summary, link).
- Write in English, short and factual: no marketing, no changelog.

## Sync: after changing a `lib/` file

- **Edit the original.** A change to a shared helper (any file in `lib/`) goes
  into `lib/<file>`, never into a mod's copy.
- **Then sync.** Right after editing `lib/<file>`, run `scripts/sync-lib`. It copies the file over
  every mod's file of that name and prints each copy it changed.
- **Check and commit together.** Run `herdr-app check mods/<name>` for each synced mod. Commit
  `lib/<file>` and its copies in one commit.
- **A copy was edited by mistake:** move the change into `lib/<file>` first, then sync. Running
  `scripts/sync-lib` before that overwrites the copy and loses the change.
