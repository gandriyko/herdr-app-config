---
name: files-copy
summary: File tree (clone of files) that opens a file in its own tab to view or edit (⌘S saves); in Python files ⌘-hover underlines a name and ⌘-click jumps to its definition via jedi.
source: https://github.com/gandriyko/herdr-app-config/tree/main/mods/files-copy
install: copy the folder mods/files-copy into ~/.config/herdr-app/mods/files-copy
place: none
needs: [sh, git, find (filter outside git), rg (content search; grep without it), uv (uvx fetches jedi on first use; Python go-to-definition only), curl (web images in Markdown), xdg-open (the menu's Open, Linux only), trash or gio (the menu's Move to Trash)]
shared_keys: [files-copy.open, files-copy.exclude, files-copy.place, files-copy.nav, files-copy.changed, wb.diff.request]
reads_keys: [wb.diff.request (root of the focused diff tab; optional), changes-copy.reveal (Go to File; optional)]
commands: [pane.focus and terminal.paste (Send to Agent), tab.new (files-copy with props), tab.select, tab.rename, tab.close, pane.split, pane.close, overlay mod files-copy (right-click menu, new / rename / trash dialog, save dialog), mod wb-diff (tab)]
---

## What it does
In a side panel: a lazy file tree for the focused pane's folder (500 entries per folder, 5,000 total) with
git marks. Files and folders whose names start with a dot are hidden (except `.gitignore`); the options (sliders) button right of the filter
field opens a section under the field with the Exclude masks (below) and "Show hidden files". Git-ignored files and folders
(and everything inside an ignored folder) are drawn dimmed, from `git ls-files -oi --exclude-standard --directory`
asked with each refresh. Cloned from the shipped `files` mod.

The input above the tree filters it: every word typed must be in a file's path (case-insensitive), and the
tree then shows only the matching files with their folders, all open (first 500 matches). A click on a folder
closes or opens it; all open again when the filter text changes. With dot files
hidden, a dot file or folder still matches when a typed word is in its name (`env` finds `.env.local`). The list comes
from `git ls-files -co --exclude-standard` (tracked and untracked) plus ignored files
(`git ls-files -oi --exclude-standard --directory`, so `.env.local`) and the files inside ignored folders (`find`, so
`tmp/x.py`), except inside `venv*`, `.venv*`, `node_modules`, `.git` and `__pycache__`; or `find` outside git
(skips node_modules), at most 20,000 files; it is asked again on each refresh while a filter is typed.
↓ in the input moves a highlight over the matching files (wrapping at the end, the list scrolls to it), ↑ moves it back, and from
the first file to the input; Enter opens the highlighted file, or the first match when none is.
With no file highlighted, ↑ brings back earlier filters, one per press, and ↓ goes to newer ones, then to the text typed before
them, then into the files. After Enter on an earlier filter ↓ goes straight into its files. The search's query field works the
same way with its own history. A query is remembered when a file is opened from it, when typing pauses for 1.5 s, or on the
first ↑ (the last 50 of each). The history belongs to
the repository: all its worktrees share it, another repository has its own; outside git it belongs to the folder.
Esc or the × in the input clears the filter and brings back the normal tree.

**Go to File** in Changes returns to the tree, clears the filter, expands the file's parent folders and scrolls the highlighted row into view. Hidden or excluded entries along the selected path are temporarily visible. If the file is outside the current folder, the tree uses the repository root until focus moves to a different folder.

Search in files: the `Files | Search` switch in the panel's header (in place of its title) shows the tree or the search
(search.js) (Esc in a search field goes back to the tree). Each place (space and folder) keeps its own mode, query,
Include / Exclude, last answer and picked hit while the panel lives (a new place starts on the tree with an empty
search); switching back shows its last answer at once and searches again. It has the query, `Aa` match case, `W` whole
word, `.*` regular expression (shared by all places, remembered), and Include / Exclude fields under it
(comma-separated globs: `*.py, src/**`; `tests, *.min.js`). It runs `rg` (else `grep -r`, where Include matches file names only)
300 ms after the last change, one search at a time, in every file under the folder: git-ignored files and dot files
included (`.env`, `tmp/`), except inside `node_modules`, `.git`, `__pycache__`, `venv*`, `.venv*`, `.mypy_cache`,
`.pytest_cache`, `.ruff_cache`, `.tox`, `.next`, the Exclude field and the panel's Exclude masks; binary files and files
over 1 MB (rg) are skipped. Results: a row per file (name, folder, count) with its hits under it (line number, the line
with the hit tinted), at most 50 per file and 1,000 in all (said under the list), in a virtual list. ↑/↓ in Include / Exclude move
over the hits, in the query also through earlier queries (as in the filter above); Enter in the query (it waits for a running search) or a click opens the file in the space's one file viewer (tab or pane, replacing the file
shown there, so tabs don't pile up), centred on the hit's line, with
its find row set to the same query and options and that hit current. The last answer stays on screen while a new search
runs ("Searching…" under it); while shown, it searches again when files change under the folder (watch, local only;
changes only in the skipped folders are ignored), not on a timer (10 s timeout, the error shows under the list). Each place (space and
folder) keeps its own filter text, open folders and last file while the panel lives; switching spaces
swaps them.

The panel follows the focused terminal's folder; while a file tab (or a `wb-diff` tab, via `wb.diff.request`) is focused it stays on that tab's root folder, and while another mod's tab is focused it keeps the folder it had.

A click on a file opens it in a tab, always first in the mod's own read-only view (syntax-coloured, full height; the mode group in the header — `View | Edit`, and `Preview | View | Edit` for Markdown and SVG — switches between the read-only text, the built-in editor and the rendered result; View is off while edits are unsaved). One tab per space is reused, as Changes does with its diff tab; the tab is named after the file.

Editing: local files under 400,000 chars are editable (a remote space's or a truncated file is read-only).
Unsaved edits put ● after the path and a Save button in the header; ⌘S or Save writes the file with
`writeTextFile`, only if the file on disk is still what was opened (else the footer says it changed and the
edits stay). Opening another file in the tab or going back/forward saves first; a failed save keeps the
file open. Closing the tab with unsaved edits opens a "Save changes?" dialog (this mod, kind dialog, the edits
in its props): Save writes them with the same guard, Don't save or Esc drops them. On app quit there is no
dialog and unsaved edits are lost. A Markdown file (`.md`, `.markdown`) opens rendered (read-only, text
selectable and copied on release unless `copy_on_select` is false, unsaved edits included), except from a hit of the panel's search or a `path:line` link, which open
its text with the line marked and the words tinted (SVG too); the group's View shows its text, Preview goes back.
A header button wraps long lines in the view and the editor. The layout option `wrap_lines` (optional; shared with
wb-diff) sets it for new and open tabs, and the button then changes its own tab only; without the option the button's
choice is remembered in localStorage `files-copy.wrap` (off by default; in the view ↑/↓ then go by screen rows); without it long lines scroll sideways (the editor shows its own
scrollbar while scrolling). The × at the end of the header closes the tab or pane (unsaved edits ask first). "As pane" (before it) saves, then moves the viewer
beside a terminal (`pane.split` right of the tab it was opened from, the request's `from`, else the space's first terminal tab) and
closes its tab; in a pane the button reads "As tab" and does the reverse. The last move is remembered (shared
`files-copy.place`): after "As pane", a file opened from the panel when the space has no viewer opens as a pane right of
the shown tab's focused terminal (a tab when that tab has no terminal). Either way it stays the space's one viewer: the panel's
clicks select its tab, and a tab with terminals keeps its name. A click on the path in the header puts the file's full path on the clipboard ("Copied" shows for 1.5 s). A double click on a file row in the tree or the filtered tree also opens the file in the default app (as the menu's Open below). A right click on that path, on a file or folder row (tree, filtered tree) or on a search result opens a popup: Open (in the system's default app: `open` on macOS, `xdg-open` on Linux; a folder opens in the file manager; absent for another machine's files and on Windows), Show Diff (tree and filtered tree, a file with a git mark: against HEAD in the space's `wb-diff` tab, a warning toast without that mod), Reveal in Finder (`open -R`; on Linux Show in File Manager opens the containing folder; absent as Open), Send to Agent (puts `@<full path> ` into the input of the space's most recently active agent that isn't blocked, and focuses it, without Enter; it goes through the clipboard; without such an agent the text stays on the clipboard and a notification says so), Duplicate (`name copy.ext`, then `copy 2`, …, beside the original, a folder with its contents; the copy of a file opens; absent as Rename), New File… and New Folder… (inside a folder, beside a file; a right click on the folder name in the panel's header makes them at the top level; the dialog takes a name, never overwrites; the parents open and a new file opens in the viewer; absent outside the folder and for local files on Windows), Rename…, Move to Trash…, and Copy, whose sub-menu with Name, Relative path (to the panel's folder) and Full path shows beside it on hover (to the left when it fits there, else to the right; near the panel's bottom the menu opens upwards from the pointer; ↑/↓, Enter, the arrow towards the sub-menu enters it and the other leaves it, Esc; a failed Open posts a notification). Rename and Move to Trash are absent for a file outside the folder; Rename also for local files on Windows, Move to Trash also for another machine's files and on Windows. Each asks in a dialog (an error stays in it). Rename takes a name, not a path (the name without extension is preselected), and never overwrites. Move to Trash uses `trash` (macOS 15+) or `gio trash`, never `rm`. After either, open folders and the marked file follow, and a viewer showing the file (or one under the folder) takes the new path with its unsaved edits, or says the file was moved to the Trash. Edit from the rendered view opens the editor.

Header buttons are icons with tooltips: search, revert, auto-save (only without the `auto_save` option), line wrap, save, the mode group
(eye = Preview, page = View, pen = Edit), pane/tab move, close. Find in file: the search icon (or ⌘F) shows a find row
under the header (field, options, counter and ↑/↓) for a searchable file (case-insensitive, Enter next, ⇧Enter
previous, Esc or the × inside the field hides the row and its hits, keeping the query; counter `3/12`, first 1,000 hits, then `+`). It searches whatever the tab shows:
the line view (Python, `.env`, Markdown source) tints every hit and centres the current one; the editor
selects the current hit; rendered Markdown matches the visible words only (link targets, image sources and
markup excluded) and marks the block that holds the hit with an accent edge and scrolls to it, because the text
view can't highlight words. For this, Markdown is cut into blocks at blank lines before a paragraph or heading
(never inside a fence or HTML block other than a centring wrapper). Before that, reference links are turned
into inline ones and `<kbd>` into inline code. Front matter shows as a table, as on GitHub. Rules are drawn by
the mod. Alerts (`> [!NOTE]`, TIP,
IMPORTANT, WARNING, CAUTION) show as coloured blocks with an icon; `<details>` is collapsed (unless `open`) and
toggles on a click on its summary; a current find hit inside opens it. Links follow a click: web and mail ones open in the system, `#anchor` scrolls to the
heading, a relative path opens in the same tab (back returns). Linked pictures are clickable; `<picture>` shows
the source for the app theme's lightness. Footnotes show as superscript numbers (not links) with the notes
listed at the end under a rule. A picture inside a sentence stays in its place (the runs of text around it are
separate boxes). `<h1><img> Title</h1>` shows as a heading with its icon. Tables are drawn by the mod: as wide as their content (column widths estimated from the longest
cell), bordered, with a bold header and shaded rows, pictures in cells included; a table wider than the view scrolls sideways; over 1000 cells it stays one
TextView. A picture inside a list item with words shows as a link with its alt text.

Pictures on adjacent lines (badges) share one row, as on GitHub; a blank line starts a new row. Content of
`<div align="center">`, `<p align="center">` or `<center>` is centred.

While a file is edited in the editor, the ⇄ button after the find field shows a replace row (collapsed by default; Esc in its field hides it) under the header with a Replace field and Replace (current hit; Enter in the field does the same) and All buttons; Replace all is one edit (not several undo steps).

While a search has hits in the editor, a thin strip beside it shows a tick for each hit at its line position (the current one stronger and wider); a click on the strip goes to the nearest hit, and the current hit is selected in the editor.

Search hits in the view (every hit tinted yellow, the current one solid yellow with dark text; the line numbers of lines with hits yellow and bold) are the normal case, since the view is the default. Press Edit and the editor takes over (it can't mark text); the find field keeps working there, with the strip beside the editor and the replace row.

Find options (remembered): `Aa` match case, `W` whole word, `.*` regular expression (an invalid one says so; Replace may use `$1`, `$&`). Ctrl-F (⌘F is the app's terminal search) focuses the field, also in the editor, where the binding is made in the editor's context so other mods' editors lose their own Ctrl-F and takes a one-line selection as the query. ⌘G / F3 step to the next hit, with Shift the previous. Replace all is one edit.

Editing helpers: ⌘L or Ctrl+G opens a go-to-line field under the header (Enter jumps). Revert (shown with unsaved edits; click twice within 3 s) drops the edits and loads the file from disk. Auto-save saves 1.5 s after the last edit: the layout option `auto_save` (Settings > Look, optional) turns it on for every tab; without the option it is a header toggle, remembered in localStorage `files-copy.autosave`. The open local file is read again every 3 s while its tab is on screen: if it changed on disk it reloads when untouched, otherwise the footer says so and Revert loads it. F12 in the editor on a Python name jumps to its definition (jedi reads the saved file; the caret moves there).

Rendered Markdown opens behind a "Loading…" cover until its pictures are fetched and the text has settled
(150 ms after the last picture, at most 3 s), then shows in one redraw instead of popping in piece by piece.
Pictures are fetched when the file's text arrives or changes (open, reload from disk, save, Preview), not
from `render()`.


Images: the app draws pictures only from its own folder, so each one is copied into `data/files-copy/images`
(a local file named by path hash and mtime; a web image downloaded with `curl`, 20 s / 20 MB limits, kept by
URL) and drawn from there; the folder keeps the newest 300 files. In rendered Markdown a line holding images
(`![alt](src)`, linked ones, `<img src=… width=…>`) becomes its own row of pictures, with the rest of the line
(e.g. a heading's text) beside them; relative sources resolve against the file's folder. TextView itself draws
no images, so the text around them is rendered in separate blocks (a paragraph with an image inside is split
there; fenced code is left alone). A picture that can't be had (missing, `data:`, a remote space's file, more
than 200 in one document) shows as `[alt]`. Picture files (png, jpg, gif, webp, bmp, ico, tiff) open as the
picture, scaled down to the width (local only); an `.svg` opens as the picture too, with Preview/View as for
Markdown (Preview shows it as saved).

Preview draws Markdown with sizes from github-markdown-css: body text 15 px (`MD_FONT`), headings drawn by the mod
(2 / 1.5 / 1.25 / 1 / 0.875 / 0.85 em, semibold, 24 px above and 16 below, h1 and h2 underlined), and fenced code
blocks drawn by the mod (a shaded box, the theme's syntax colours as in View, a copy button). The rest goes to Herdr's
`TextView`, which has no style settings. A fence inside a list item cuts the list there; the next item keeps its number.
Files with reference links (`[id]: url`) stay one `TextView` block, without these headings and code boxes.

Markdown (`.md`, `.markdown`) is drawn by the mod's own view too (the editor leaves it uncoloured), with
highlight.js's line-by-line Markdown colours (headings, `code`, **bold**, links, fences).
With a theme that names `md_*` colours, headings are also bold and YAML keys take `md_tag`, as on GitHub.
`.env*` files (any name starting with `.env`: `.env.local`, `.env-local`, `.envrc`; also `*.env`) are drawn by the
mod's own view too (below), coloured line by line by highlight.js's dotenv rules (key, `=`, value, number or
boolean, `$VAR`, `export`, comments), so one unbalanced quote in a value (`PASS=it's`) colours only its own line, not the rest of the file
as a multi-line grammar would. Their Edit opens the editor with the bash grammar (`KEY=value` is its assignment);
a file with an unbalanced quote on any non-comment line (also a multi-line quoted value) opens as plain text for the same reason.

A Python triple-quoted string (docstring) may span lines: the view works out once per file which lines start inside
one, so its text is drawn as a comment with plain quotes on every line, and a backtick is no quote in Python.

Colours come from the current theme (`ansi1`–`ansi6`, `dim`, `foreground`), in the own view and in the editor. A theme
may name GitHub's own colours for rendered Markdown and for code in both views (`md_code`, `md_note`…`md_caution`, `md_comment`, `md_keyword`,
`md_string`, `md_constant`, `md_function`, `md_tag`, `md_variable` in its `colors`, as `themes/github-*.json` do). The editor
gets every syntax key (operators, booleans, escapes, variables, punctuation, and the Markdown keys heading, code, strong,
emphasis, link, quote and list in the own view's Markdown colours), since a key left out falls back to its
built-in dark palette. After a theme change the own view redraws in the new colours; an open editor keeps its colours
until the file is opened again.

Every text file is drawn by the mod itself (languages the highlighter lacks in plain colours). In the view of a `.py` file (fixed row height and
character width, own scrolling), so it knows which name is under the pointer: with ⌘ held that name is
underlined and the pointer is a hand. ⌘-click opens its definition: in the same file, or the tab switches
to another file, including files outside the folder (stdlib, site-packages). The clicked name stays tinted
and a spinner turns in the header while jedi looks; the definition's line is scrolled to the vertical
middle of the view and its name tinted. ← / → in the tab header, ⌘[ / ⌘] or Ctrl+- / Ctrl+Shift+- go
back and forward through jumps (file and scroll position); a new jump drops the forward history. Mouse
side buttons work only when mapped to ⌘[ / ⌘] (Logi Options+, SteerMouse, BetterTouchTool): the mod API
reports only the left, right and middle buttons. The view is read-only with a caret: a click places it, drag or Shift+click selects,
double-click selects a word, triple-click a line; arrows (Shift extends), Home/End, PageUp/PageDown,
⌘←/⌘→ (line indent/end), ⌘↑/⌘↓ (file start/end) move it; ⌘A selects all and ⌘C copies. Typing changes nothing there: a typed character (any keyboard layout, not a shortcut) shows a yellow row under the header that offers to switch to editing (Enter or its Edit button switches, Esc or Not now hides it; also in rendered Markdown and an SVG's picture); the typed character is not inserted. For a file that can't be edited (another machine's, truncated) the footer says why. The Edit button switches to the built-in editor with the same caret or selection (⌘-click definitions are off until View). The wheel scrolls. While the pointer is over the view (or a thumb is dragged), a vertical scrollbar shows at the right when the text is taller than the view, and a horizontal one at the bottom when a line is wider (either: drag the thumb, or press beside it to jump); they look like the built-in editor's (square 6 px thumb, 4 px from the edge, the text colour at 35 % opacity, see-through so the text under it stays readable, no track). Other languages have no go-to-definition.

In a terminal on another machine the path is looked for on that machine: a text file opens read-only, anything else isn't opened. ⌘-click (Ctrl-click) on a file path in a terminal opens it in this tab, centred on the line of a `path:line` or `path:line:col` suffix. It gets every local path and asks `file --mime`, so a file without an extension is sorted by its content too: text (SVG included) opens here, binary content (or a PDF, picture, media, font or archive type whose bytes happen to be ASCII) with an extension (pictures, PDF, Office files, archives, media) opens in its macOS app (`open`). A binary file without an extension (an executable, a PDF named `invoice`) is left to Herdr's usual opener. Folders, missing files and other machines' files go to Herdr's usual opener. The project root for go-to-definition is the space's folder when the file is in it, else the terminal's folder. A ⌘-double-click (the same link twice within 400 ms) reveals a local file or folder in Finder (`open -R`, macOS): Herdr gives the handler no modifiers and drops the link under ⌘⇧ and ⌘⌥. A text file's tab opens on the first click; a binary file waits 400 ms before `open`, so its app doesn't start on a double.

## Files
- main.js: the panel (tree) and the "Save changes?" dialog; opened with props it delegates to the classes below
  (`FileTab`, `CopyMenu`, `FileDialog`).
- tab.js: the file tab (`FileTab`: view, edit, find and replace, Markdown, pictures) and go-to-definition (the jedi
  script is the `GOTO` string, so it also runs on remote machines).
- open.js: `openFile(req)`, the one-tab-per-space opening shared by the panel, its search and link.js.
- copy.js: the right-click menu (`copyMenu` opens it, `CopyMenu` draws it).
- send.svg, duplicate.svg, columns.svg (Show Diff): menu icons.
- fileops.js: Duplicate, the New, Rename and Move to Trash dialog (`FileDialog`) and the record of those changes. trash.svg: its menu icon.
- search.js: the panel's search in files (`SearchView`: show/hide/render called by main.js) and its rg/grep output parser.
- history.js: earlier queries of the filter and the search (`QueryHistory`: save, step older / newer).
- link.js: the terminal link handler (`handleLink`); mod.json's `link_handlers` rule picks the paths it gets.
- wraprows.js: the view's screen rows, with and without line wrap.
- highlight.js: per-line syntax highlighter for the Python view (copy of `lib/highlight.js`; edit it there and run `scripts/sync-lib`).
- scrollbar.js: the view's scrollbar, styled like the built-in editor's (square see-through thumb, shown while the pointer is over the view; drag it, or press beside it to jump; the drag follows the pointer anywhere in the window). Copy of `lib/scrollbar.js`; edit it there and run `scripts/sync-lib`.
- find.js: the find box's query as a RegExp and its hits (case, word, regex; capped at 1000). Copy of `lib/find.js`; edit it there and run `scripts/sync-lib`.
- tab-request.js: the request a file tab starts with: its props under this screen's space and machine names (a tab made on another machine's own Herdr names them its way), or a newer `files-copy.open` for its space. Copy of `lib/tab-request.js`; edit it there and run `scripts/sync-lib`.
- chevron-down.svg, chevron-right.svg, file.svg, folder.svg: tree icons; chevron-left.svg: a sub-menu opening left; spinner.svg: while finding; close.svg: clears the filter; options.svg: the filter options button.
- Header icons: search.svg, undo.svg (revert), clock.svg (auto-save), wrap.svg (line wrap), save.svg, eye.svg / file-text.svg /
  square-pen.svg (Preview / View / Edit), panel-right.svg / expand.svg (to pane / to tab).
- markdown.js, md-*.svg: GitHub-like rendered Markdown and its icons (copies of `lib/`; edit them there and run `scripts/sync-lib`).
- gpui-kit.d.ts, jsconfig.json: editor typings only.

## Settings and data
- Shared state `files-copy.open` ({ space, root, on, path, line?, col?, end?, find?, ts }; line, col and end 1-based, end = last line of a selected range; find: { q, case, word, regex } the find row opens with): written by the panel on a click, by link.js (and by
  wb-diff's Open in Files button: a documented contract, keep the shape), read by that space's file tab.
- Shared state `files-copy.changed` ([{ on, from, to, ts } or { on, made, dir, ts }], full paths, `to` null for the Trash;
  the last 20): written by the new / rename / trash dialog, read by the panel and the file tab.
- Shared state `wb.diff.request`: written by Show Diff (the Changes panel's contract with wb-diff, one file).
- `localStorage` `files-copy.hidden`: "1" when dot files are shown.
- `localStorage` `files-copy.search`: the search's { case, word, regex }.
- `localStorage` `files-copy.filter-history`, `files-copy.search-history`: earlier queries ({ repo: [text] }, newest first, at most 50 for each of the last 50 repos;
  repo = `machine:` + the common git dir, or the folder outside git).
- Exclude masks: globs on a file or folder name (`*`, `?`), e.g. `__pycache__, *.pyc`; matching files and folders
  (with everything inside) are hidden in the tree and the filter. Typed in the filter options' Exclude field:
  comma- or space-separated masks, applied as typed; Esc closes the section. Kept in shared state
  `files-copy.exclude` ([glob]); until that is set, the layout block's `props.exclude` is used.
- `data/files-copy/images/`: copies of the pictures shown (newest 300 kept); safe to delete.
- The jedi run uses the project's `.venv` or `venv` (in the pane's folder) when present, otherwise the
  Python uvx picks. Imports resolve from the folder above the file's top package (the first parent
  without `__init__.py`, e.g. a service folder inside a monorepo), with the pane's folder on `sys.path`.

## Notes
Each jump runs one `uvx --with jedi python -c …` (20 s timeout, one at a time) that exits when done, about
0.3–2 s; the status line under the code says why a jump failed. The pointer-to-name mapping assumes a
monospace font at 0.6 em (JetBrains Mono, Menlo, SF Mono); a tab character is drawn as 4 spaces.
- The tree refreshes by itself (watch, every 10 s) only while the window is focused, and waits 5× the length of a load slower than 0.5 s (at most 60 s); the search's re-run on file changes waits for focus too, and the open file's disk check pauses while the window is not visible.
- The mouse's back and forward buttons in the file tab work as ⌘[ / ⌘]. A ⌘-clicked terminal link may end in `:12`, `:12:5`, `:12-20` or `#L12-L20`; a range opens with its lines selected. A relative path missing under the terminal's cwd opens the repo's file whose path ends with it (`git ls-files`, first match), since agents write paths from a sub-project's root.
- Back / forward (mouse buttons, ⌘[ / ⌘], the header arrows) steps through every place the viewer showed: files opened from the tree, search or a terminal link, and go-to-definition jumps (the last 50). The mouse buttons over the side panel do the same for the space's viewer (`files-copy.nav`). Mouse back with no earlier place closes the viewer (not the space's only tab); ⌘[ and the arrow do not.
