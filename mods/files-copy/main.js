// A lazy file tree for the focused pane's folder. A click opens the file in a tab (this same mod, opened
// with props), one tab per space reused through shared("files-copy.open"), like changes-copy and wb-diff.
// In the tab, Python files: ⌘-click (or F12) a name to jump to its definition (jedi via uvx).
import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView, ScrollHandle, Editor, EditorState, Input, InputState } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, writeTextFile, watchFolder, theme, settings, window, run, shared, setShared, props, openOverlay, closeOverlay, appHome } from "herdr";
import { highlight, languageFor } from "./highlight.js";
import { FIND_CAP, findAll, findRegex } from "./find.js";
import { REQUEST, PLACE, openFile } from "./open.js";
import { SearchView } from "./search.js";

const PY = languageFor("x.py");
// ponytail: CHAR_W assumes a monospace font at 0.6 em (JetBrains Mono, Menlo, SF Mono); another font puts the underline off.
// The view is drawn to match the built-in editor (measured from screenshots): row 21 at 13 px, gutter numbers at the code's
// size, code 49 px from the left for a 2-digit gutter, faint indent guides every 2 columns, the editor's syntax colours.
// The code's size is the terminal font size (settings().font_size, as Herdr's Files uses); render() refreshes it.
let FONT = 14, ROW = 23, CHAR_W = FONT * 0.6;
const setFont = () => { FONT = settings().font_size ?? 14; ROW = Math.round(FONT * 21 / 13); CHAR_W = FONT * 0.6; };

// argv: project root, file, line (1-based), column. Prints [{path, line, col}]; uses the project's .venv/venv when present.
const GOTO = `import sys, os, json, jedi
root, path, line, col = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
env = None
for d in (".venv", "venv"):
    if os.path.isdir(os.path.join(root, d)):
        try: env = jedi.create_environment(os.path.join(root, d), safe=False); break
        except Exception: pass
# Imports resolve from the folder above the file's top package (the first parent without __init__.py),
# e.g. src/ or a service folder inside the repo; the repo root stays on sys.path.
top = os.path.dirname(path)
while os.path.isfile(os.path.join(top, "__init__.py")) and os.path.dirname(top) != top: top = os.path.dirname(top)
project = jedi.Project(top, added_sys_path=[root] if top != root else [])
s = jedi.Script(path=path, project=project, environment=env)
names = s.goto(line, col, follow_imports=True, follow_builtin_imports=True) or s.infer(line, col)
print(json.dumps([{"path": str(n.module_path), "line": n.line, "col": n.column} for n in names if n.module_path and n.line]))`;
// The identifier around offset, as a range to select (empty at a non-name).
const wordAt = (text, offset) => {
  let start = offset, end = offset;
  while (start > 0 && /\w/.test(text[start - 1])) start--;
  while (end < text.length && /\w/.test(text[end])) end++;
  return { start, end };
};
// A request's 1-based line:col (from a terminal link) as open()'s 0-based position, or null.
const lineAt = req => (req?.line ? { line: req.line - 1, col: Math.max(0, (req.col ?? 1) - 1) } : null);
const EXCLUDE = "files-copy.exclude"; // [glob]: names hidden in the tree and the filter
// Dot names hidden unless "Show hidden files" is on; .gitignore is always shown.
const dotHidden = name => name.startsWith(".") && name !== ".gitignore";

// Images. The app draws pictures only from its own folder, so each one is copied (a local file, named by
// path and mtime) or downloaded (a web URL, kept by URL) into IMG_DIR and drawn from there; the newest 300 stay.
const RASTER = /\.(png|jpe?g|gif|webp|bmp|ico|tiff?)$/i;
const IMG_DIR = "data/files-copy/images";
// argv: source (path or http(s) URL), cache folder, base name, extension. Prints the cached file's name.
const IMG_SCRIPT = `src=$1; dir=$2; base=$3; ext=$4
mkdir -p "$dir" || exit 1
case $src in
http://*|https://*)
  for f in "$dir/$base".*; do case $f in *.part) continue;; esac; [ -s "$f" ] && { touch "$f"; echo "\${f##*/}"; exit 0; }; done
  tmp="$dir/$base.part"
  ct=$(curl -fsSL -m 20 --max-filesize 20000000 -o "$tmp" -w '%{content_type}' "$src") || { rm -f "$tmp"; exit 1; }
  case $ct in *svg*) ext=svg;; *png*) ext=png;; *jpeg*) ext=jpg;; *gif*) ext=gif;; *webp*) ext=webp;; esac
  name="$base.$ext"; mv "$tmp" "$dir/$name" || exit 1;;
*)
  [ -f "$src" ] || exit 1
  m=$(stat -f %m "$src" 2>/dev/null || stat -c %Y "$src") || exit 1
  name="$base-$m.$ext"
  if [ -s "$dir/$name" ]; then touch "$dir/$name"; else cp "$src" "$dir/$name.part" && mv "$dir/$name.part" "$dir/$name" || exit 1; fi;;
esac
ls -t "$dir" | tail -n +301 | while IFS= read -r f; do rm -f "$dir/$f"; done
echo "$name"`;
const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193); return (h >>> 0).toString(16) + s.length.toString(16); };
const extOf = (src) => (src.split(/[?#]/)[0].match(/\.([a-z0-9]{2,5})$/i)?.[1] ?? "img").toLowerCase();
const MD_IMG = /\[?!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)(?:\]\(\s*<?([^)\s>]*)[^)]*\))?/g; // ![alt](src "title"), maybe inside [..](href)
// GitHub shows front matter as a table: keys across, values below.
function frontMatter(yaml) {
  const rows = [];
  for (const line of yaml.split("\n")) {
    const kv = line.match(/^([\w.-]+):\s*(.*)$/);
    if (kv) rows.push([kv[1], kv[2]]);
    else if (rows.length && line.trim()) rows[rows.length - 1][1] += ` ${line.trim()}`;
  }
  const row = (cells) => `| ${cells.map(c => c.replace(/\|/g, "\\|") || " ").join(" | ")} |`;
  return rows.length ? [row(rows.map(r => r[0])), row(rows.map(() => "---")), row(rows.map(r => r[1]))].join("\n") : "";
}
const TABLE_CELLS = 1000; // ponytail: a cell is a TextView; bigger tables stay one TextView (full width, no stripes)
// Takes the pictures out of a piece of Markdown: { imgs, rest }.
function pictures(md) {
  const imgs = [];
  const rest = md.replace(MD_IMG, (m, alt, src, href) => { imgs.push({ src, alt, href: m.startsWith("[") ? href : undefined }); return ""; })
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const src = tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
      const attr = (name) => tag.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i"))?.[1];
      if (src) imgs.push({ src, alt: attr("alt") ?? "", width: Number(tag.match(/\bwidth\s*=\s*["']?(\d+)/i)?.[1]) || null, href: attr("data-href"), dark: attr("data-dark") });
      return "";
    });
  return { imgs, rest };
}
// Multi-line HTML around a picture, folded into one <img> outside code fences: <picture> keeps both themes'
// sources (data-dark), <a href><img></a> keeps its target (data-href).
function htmlPictures(text) {
  const attr = (tag, name) => tag?.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i"))?.[1];
  return text.split(/(^ *(?:```|~~~)[\s\S]*?^ *(?:```|~~~)[ \t]*$)/m).map((part, i) => i % 2 ? part : part
    .replace(/<picture\b[^>]*>([\s\S]*?)<\/picture>/gi, (all, inner) => {
      const img = inner.match(/<img\b[^>]*>/i)?.[0], sources = inner.match(/<source\b[^>]*>/gi) ?? [];
      const of = (theme) => attr(sources.find(s => new RegExp(`prefers-color-scheme:\\s*${theme}`, "i").test(s)), "srcset")?.trim().split(/[\s,]+/)[0];
      const src = of("light") ?? attr(img, "src"), dark = of("dark"), width = attr(img, "width");
      return src ? `<img src="${src}" alt="${attr(img, "alt") ?? ""}"${width ? ` width="${width}"` : ""}${dark ? ` data-dark="${dark}"` : ""}>` : all;
    })
    .replace(/<a\b[^>]*\shref\s*=\s*["']([^"']+)["'][^>]*>\s*<img\b([^>]*?)\/?>\s*<\/a>/gi, (_m, href, rest) => `<img${rest} data-href="${href}">`)).join("");
}
// GitHub's anchor for a heading.
const slug = (words) => words.trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M} _-]/gu, "").replace(/ /g, "-");
const isDark = (hex) => { const n = parseInt(String(hex).slice(1, 7), 16); return (n >> 16) * 0.3 + ((n >> 8) & 255) * 0.59 + (n & 255) * 0.11 < 128; };
const tableCells = (row) => row.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, "|"));
const TABLE_RULE = /^ {0,3}\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
// A GFM table (header, rule, rows) as { table: { align, rows, widths }, md }. TextView can't size a table to its
// content, so we draw it; a column's width is estimated from its longest cell (there is no text measuring).
function tableBlock(lines) {
  const md = lines.join("\n");
  if ((lines.length - 1) * tableCells(lines[0]).length > TABLE_CELLS) return { md };
  const align = tableCells(lines[1]).map(c => c.endsWith(":") ? (c.startsWith(":") ? "center" : "right") : c.startsWith(":") ? "left" : null);
  const rows = [lines[0], ...lines.slice(2)].map(line => { const cells = tableCells(line); return align.map((_a, i) => pictures(cells[i] ?? "")); });
  const widths = align.map((_a, i) => Math.min(600, Math.max(...rows.map(r => {
    const { imgs, rest } = r[i], words = mdVisible(rest).trim().length * 8.4 + (rest.split("`").length >> 1) * 8;
    return Math.ceil(words + imgs.reduce((w, im) => w + (im.width ?? 100) + 8, 0)) + 28;
  }))));
  return { table: { align, rows, widths }, md };
}
// What TextView handles badly, rewritten outside code fences: reference links become inline ones (so the text can
// be cut into blocks), <kbd>x</kbd> becomes inline code.
function mdPrepare(text) {
  const defs = new Map(), notes = new Map(), used = [], lines = [];
  let fence = null, note = null; // note: the footnote whose indented lines follow
  for (const line of text.split("\n")) {
    const f = line.match(/^\s*(`{3,}|~{3,})/), code = Boolean(fence || f);
    if (f) { if (!fence) fence = f[1]; else if (f[1][0] === fence[0] && f[1].length >= fence.length) fence = null; }
    if (note && !code && /^( {2,}|\t)\S/.test(line)) { notes.set(note, `${notes.get(note)} ${line.trim()}`); continue; }
    const n = !code && line.match(/^\[\^([^\]]+)\]:\s*(.*)$/);
    note = n ? n[1] : null;
    if (n) { notes.set(n[1], n[2]); continue; }
    const d = !code && line.match(/^ {0,3}\[([^\]^][^\]]*)\]:\s*<?([^\s>]+)>?(?:\s+["'(].*["')])?\s*$/);
    if (d) defs.set(d[1].toLowerCase(), d[2]); else lines.push({ line, code });
  }
  const link = (m, bang, label, id) => { const url = defs.get((id || label).toLowerCase()); return url ? `${bang}[${label}](${url})` : m; };
  // A reference becomes a superscript number, in the order of first use; unused notes are dropped, as on GitHub.
  const ref = (m, id) => {
    if (!notes.has(id)) return m;
    if (!used.includes(id)) used.push(id);
    return String(used.indexOf(id) + 1).replace(/\d/g, d => "⁰¹²³⁴⁵⁶⁷⁸⁹"[d]);
  };
  const body = lines.map(({ line, code }) => {
    if (code) return line;
    // Odd parts are inline code spans: left as written.
    return line.split(/(`[^`]*`)/).map((part, i) => {
      if (i % 2) return part;
      part = part.replace(/\[\^([^\]]+)\]/g, ref);
      if (defs.size) part = part.replace(/(!)\[([^\[\]]*)\](?:\[([^\[\]]*)\])?(?!\()/g, link)
        .replace(/()(?<!!)\[((?:!\[[^\]]*\]\([^)]*\)|[^\[\]])+)\](?:\[([^\[\]]*)\])?(?![([])/g, link);
      return /^\s*</.test(line) ? part : part.replace(/<kbd>([^<`]+)<\/kbd>/gi, "`$1`");
    }).join("");
  }).join("\n");
  // The notes go to the end under a rule, as a numbered list.
  return used.length ? `${body}\n\n---\n\n${used.map((id, i) => `${i + 1}. ${notes.get(id)}`).join("\n")}` : body;
}
// MD_IMG or an <img> tag as one capture group, so split() keeps each picture between the runs of text.
const PICTURE = /(\[?!\[[^\]]*\]\(\s*<?[^)\s>]+>?(?:\s+["'][^"']*["'])?\s*\)(?:\]\([^)]*\))?|<img\b[^>]*>)/i;
// Markdown cut into blocks for TextView (which draws no images): runs of plain lines, and each line holding images
// (![alt](src), linked ones, <img src=… width=…>) as { imgs, md: the rest of the line when it has words }. Adjacent
// picture-only lines share one block (one paragraph, as on GitHub); blocks inside <div|p align="center"> or <center> get
// center: true. Fenced code stays text.
function mdBlocks(text) {
  const out = []; let buf = [], fence = null, blank = false, html = 0;
  let center = null; // the open centred element: { tag, depth }
  const push = (b) => out.push(center ? { ...b, center: true } : b);
  const flush = () => { if (buf.some(l => l.trim())) push({ md: buf.join("\n") }); buf = []; };
  // Plain runs are cut at a blank line followed by a paragraph or heading, so a search hit has a block to scroll to.
  // Not inside a fence or an open HTML block, and not before a list item/indent/quote/table row (it would restart
  // numbering or end the list).
  text = text.replace(/\r\n/g, "\n");
  const fm = text.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/), table = fm && frontMatter(fm[1]);
  if (table) { out.push(tableBlock(table.split("\n"))); text = text.slice(fm[0].length); }
  text = mdPrepare(htmlPictures(text));
  let apart = false; // a centred element just opened or closed: its pictures don't join the row before
  let code = null; // a fenced code block being collected: { mark, indent, lang, lines, raw }
  const endCode = () => { push({ code: code.lines.join("\n"), lang: code.lang, indent: code.indent, md: code.raw.join("\n") }); code = null; };
  let alert = null, det = null; // a GitHub alert (> [!NOTE]) or a <details> being collected
  const endAlert = () => { const body = alert.lines.join("\n"); push({ alert: alert.type, md: body, blocks: mdBlocks(body) }); alert = null; };
  const endDetails = () => {
    let body = det.lines.join("\n").replace(/^ {0,3}<details\b[^>]*>/i, "");
    if (det.depth <= 0) body = body.replace(/<\/details>(?![\s\S]*<\/details>)/i, "");
    let summary = "Details";
    body = body.replace(/<summary\b[^>]*>([\s\S]*?)<\/summary>/i, (_m, s) => { summary = s.replace(/<[^>]+>/g, "").trim() || summary; return ""; });
    push({ details: summary, open: det.open, md: `${summary}\n${body}`, blocks: mdBlocks(body.trim()) });
    det = null;
  };
  let rows = null; // the lines of a table being collected
  const endTable = () => { push(tableBlock(rows)); rows = null; };
  const collect = (line) => {
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (f) { if (!det.fence) det.fence = f[1][0]; else if (f[1][0] === det.fence) det.fence = null; }
    det.lines.push(line);
    if (det.fence || f) return;
    const bare = line.replace(/`[^`]*`/g, "");
    det.depth += (bare.match(/<details\b/gi)?.length ?? 0) - (bare.match(/<\/details>/gi)?.length ?? 0);
    if (det.depth <= 0) endDetails();
  };
  const add = (line) => {
    if (det) return collect(line);
    if (rows) {
      if (line.includes("|") && !/^ {0,3}(>|#{1,6}\s|`{3}|~{3})/.test(line)) { rows.push(line); blank = false; return; }
      endTable();
    }
    if (alert) {
      if (/^ {0,3}>/.test(line)) { alert.lines.push(line.replace(/^ {0,3}> ?/, "")); return; }
      endAlert();
    }
    if (!code && !fence && html === 0) {
      const a = line.match(/^ {0,3}>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/i);
      if (a && !/^ {0,3}>/.test(buf[buf.length - 1] ?? "")) { flush(); alert = { type: a[1].toLowerCase(), lines: [] }; blank = false; return; }
      const d = line.match(/^ {0,3}<details\b([^>]*)>/i);
      if (d) { flush(); det = { lines: [], depth: 0, open: /\bopen\b/i.test(d[1]), fence: null }; blank = false; return collect(line); }
    }
    // When the text may be cut, headings and fenced code become blocks of their own, drawn like GitHub (see mdView).
    // ponytail: a fence inside a list item cuts the list there; the item after it keeps its number (CommonMark start).
    if (code) {
      code.raw.push(line);
      const c = line.match(/^ *(`{3,}|~{3,})\s*$/);
      if (c && c[1][0] === code.mark[0] && c[1].length >= code.mark.length) endCode();
      else code.lines.push(line.replace(new RegExp(`^ {0,${code.indent}}`), ""));
      return;
    }
    if (html === 0) {
      const head = buf[buf.length - 1];
      if (!fence && line.includes("|") && TABLE_RULE.test(line) && head?.includes("|") && !/^ {4}|^\s*([-*+>]|\d+[.)])\s/.test(head)
        && tableCells(head).length === tableCells(line).length) { buf.pop(); flush(); rows = [head, line]; blank = false; return; }
      // A one-line setext heading is drawn like an ATX one.
      const u = line.match(/^ {0,3}(=+|-+)[ \t]*$/), top = buf[buf.length - 1];
      if (u && top?.trim() && !/^\s*([-*+>|<]|\d+[.)]|#)|^ {4}/.test(top) && !buf[buf.length - 2]?.trim()) {
        buf.pop(); flush(); const h = u[1][0] === "=" ? 1 : 2; push({ h, md: `${"#".repeat(h)} ${top.trim()}` }); blank = false; return;
      }
      // A rule is drawn by us: TextView shows nothing for a block that is only "---".
      if (/^ {0,3}([-*_])(\s*\1){2,}\s*$/.test(line) && (!buf.length || blank || !line.includes("-"))) { flush(); push({ hr: true, md: "" }); blank = false; return; }
      const f = line.match(/^( *)(`{3,}|~{3,})\s*([\w+#.-]*)/);
      if (f && !(f[2][0] === "`" && line.slice(f[0].length).includes("`"))) {
        flush(); blank = false;
        code = { mark: f[2], indent: f[1].length, lang: f[3].toLowerCase(), lines: [], raw: [line] };
        return;
      }
      const h = line.match(/^(#{1,6})\s/);
      if (h) { flush(); push({ h: h[1].length, md: line }); blank = false; return; }
    }
    const was = fence, gap = blank; // gap: a blank line above
    if (!was && html === 0) {
      if (blank && line.trim() && !/^\s|^([-*+]|\d+[.)])\s|^>|^\|/.test(line)) flush();
      else if (/^#{1,6}\s/.test(line)) flush();
    }
    blank = !line.trim();
    // A centring wrapper doesn't count: headings and code inside it stay blocks of their own.
    if (!was) html = Math.max(0, html + (line.replace(/<(div|p)\b[^>]*\balign\s*=\s*["']?center\b[^>]*>/gi, "").match(/<(details|div|p|table|center|blockquote|ul|ol)\b(?:[^>]*[^/>])?>/gi)?.length ?? 0) - (line.match(/<\/(details|div|p|table|center|blockquote|ul|ol)>/gi)?.length ?? 0));
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = null; }
    if (f || fence || !/!\[[^\]]*\]\(|<img\b/i.test(line.replace(/`[^`]*`/g, ""))) { buf.push(line); return; }
    const found = pictures(line), imgs = found.imgs, rest = found.rest.replace(/<[^>]+>/g, "");
    if (!imgs.length) { buf.push(line); return; }
    // Taking pictures out would tear a table row or a list item apart: there they become links with the alt text.
    if (/^\s*\|/.test(line) || rest.includes("|") || (/^\s*([-*+]|\d+[.)])\s/.test(line) && /[\p{L}\p{N}]/u.test(rest.replace(/^\s*\d+[.)]/, "")))) {
      buf.push(line.replace(/!\[([^\]]*)\]\(/g, (_m, alt) => `[${alt || "image"}](`).replace(/\[(\[[^\]]*\]\([^)]*\))\]\([^)]*\)/g, "$1")
        .replace(/<img\b[^>]*>/gi, (tag) => `[${tag.match(/\balt\s*=\s*["']([^"']*)["']/i)?.[1] || "image"}](${tag.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1] ?? ""})`));
      return;
    }
    const words = /[\p{L}\p{N}]/u.test(rest) ? rest : "", last = out[out.length - 1];
    // buf is empty only when the line above held pictures too (a blank line would be in it).
    if (!words && !buf.length && !gap && !apart && last?.imgs && !last.md && Boolean(last.center) === Boolean(center)) { last.imgs.push(...imgs); return; }
    flush();
    const h = words && line.match(/^\s*<h([1-6])\b/i); // <h1><img> Title</h1>: a heading with its icon
    // Words before the first picture: the line is a row of text and pictures in source order.
    const parts = words && !h && line.split(PICTURE).map(s => { const p = pictures(s); return p.imgs.length ? { img: p.imgs[0] } : { md: p.rest.replace(/<[^>]+>/g, "").trim() }; })
      .filter(p => p.img || p.md);
    push(h ? { imgs, md: words, h: Number(h[1]) } : parts && !parts[0].img ? { imgs, parts, md: words } : { imgs, md: words });
    apart = false;
  };
  for (const line of text.split("\n")) {
    if (!code && !fence) {
      const open = !center && line.match(/<(div|p|h[1-6])\b[^>]*\balign\s*=\s*["']?center\b|<(center)\b/i);
      if (open) { flush(); center = { tag: (open[1] ?? open[2]).toLowerCase(), depth: 0 }; apart = true; }
    }
    const tag = !code && !fence && center?.tag;
    // Lines that are only the wrapper's tags (or a link around a picture inside it) draw nothing: leave them out.
    const bare = tag && new RegExp(`^\\s*(<${tag}\\b[^>]*\\balign[^>]*>|</${tag}>|</?a\\b[^>]*>|<center>)\\s*$`, "i").test(line);
    if (!bare) add(line);
    if (!tag) continue;
    center.depth += (line.match(new RegExp(`<${tag}\\b`, "gi"))?.length ?? 0) - (line.match(new RegExp(`</${tag}>`, "gi"))?.length ?? 0);
    if (center.depth <= 0) { flush(); center = null; apart = true; }
  }
  if (code) endCode(); // an unclosed fence runs to the end, as in CommonMark
  if (rows) endTable();
  if (alert) endAlert();
  if (det) endDetails();
  flush();
  return out;
}

// ---- find in the tab (FIND_CAP, findRegex, findAll: ./find.js) ----
// What a Markdown block shows as words: link targets, image sources, tags and markers left out, so a hit is something readable.
const MD_FONT = 15; // body text size of rendered Markdown, the em for headings and code (GitHub: 16)
const mdVisible = (md) => md.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>]+>/g, "")
  .replace(/^\s{0,3}(?:#{1,6}|>+|[-*+]|\d+[.)])\s+/gm, "").replace(/[`*~]/g, "").replace(/(^|\W)_+|_+(?=\W|$)/g, "$1");

// The editor's colours, all from the theme. Keys it isn't given fall back to its built-in dark palette, whatever the theme,
// so every key is set.
const editorSyntax = (t) => ({ keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1,
  constant: t.ansi6, operator: t.ansi6, boolean: t.ansi3, "string.escape": t.ansi6, variable: t.foreground, punctuation: t.foreground,
  // Markdown keys, in the own view's colours (mdLine in lib/highlight.js)
  heading: t.ansi4, code: t.ansi2, strong: t.ansi5, emphasis: t.ansi5, link: t.ansi4, quote: t.dim, list: t.ansi6 });
// The own view matches the editor (read off screenshots of both views): operators and the words and/or/not/new in its
// operator colour, true/false in its boolean colour, null/None in ansi6, this/self plain, a Capitalised name or a member after "." plain
// unless it is a built-in type or follows `class`. highlight.js can't tell those apart, so its pieces are adjusted here.
const BUILTIN_TYPES = new Set(["int", "str", "float", "bool", "list", "dict", "set", "tuple", "bytes", "object", "string", "number", "boolean", "void", "any"]);
const CODE_EXT = /\.(js|jsx|mjs|cjs|ts|tsx|py|go|rs|java|c|h|cpp|hpp|cs|php|rb|kt|swift|sh|zsh|bash)$/i;
function editorColors(pieces, t, path) {
  const code = CODE_EXT.test(path), py = /\.py$/i.test(path), typed = /\.(py|ts|tsx)$/i.test(path), out = [];
  const { operator: OP_COLOR, boolean: BOOL_COLOR } = editorSyntax(t);
  let before = "";
  const add = (text, color) => { if (text) out.push({ text, color }); };
  for (const sp of pieces) {
    const w = sp.text.trim();
    if (/^(true|false|True|False)$/.test(w)) add(sp.text, BOOL_COLOR);
    else if (/^(null|undefined|None|nil)$/.test(w)) add(sp.text, t.ansi6);
    else if (/^(this|self|cls)$/.test(w)) add(sp.text, undefined);
    else if (code && /^(and|or|not|new)$/.test(w)) add(sp.text, OP_COLOR);
    else if (sp.color && sp.color === t.ansi3) { // highlight.js's "type or member" colour, here remapped to ansi3
      add(sp.text, BUILTIN_TYPES.has(w) || (/\bclass\s*$/.test(before) && !before.endsWith(".")) ? t.ansi3 : undefined);
    }
    else if (py && sp.color === t.ansi2 && /^("""|''').*\1?$/.test(w)) { // a one-line docstring: quotes plain, text as a comment
      const q = w.slice(0, 3), end = w.length > 5 && w.endsWith(q) ? q : "";
      add(q, undefined); add(w.slice(3, w.length - end.length), t.dim); add(end, undefined);
    }
    else if (!sp.color && code) {
      // types in annotations (Python, TypeScript) as the editor colours them
      const parts = sp.text.split(typed ? /([+\-*/%=<>!&|^~?]+|\b(?:int|str|float|bool|list|dict|set|tuple|bytes|object|string|number|boolean|void|any)\b)/ : /([+\-*/%=<>!&|^~?]+)/);
      for (const part of parts) add(part, /^[+\-*/%=<>!&|^~?]+$/.test(part) && part !== "->" ? OP_COLOR : typed && BUILTIN_TYPES.has(part) ? t.ansi3 : undefined);
    }
    else add(sp.text, sp.color);
    before += sp.text;
  }
  return out;
}

// a toward b by w (0..1), both "#rrggbb"; a when either isn't.
function mixHex(a, b, w) {
  const p = (c) => /^#[0-9a-f]{6}/i.test(c) ? [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)) : null, x = p(a), y = p(b);
  return x && y ? "#" + x.map((v, i) => Math.round(v * w + y[i] * (1 - w)).toString(16).padStart(2, "0")).join("") : a;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  // A mod tab (the file tab, a diff tab) has no folder of its own (its cwd is null): the panel stays on the folder of the file
  // it shows, taken from that tab's request; any other mod tab leaves the panel where it is (null).
  if (pane?.mod) {
    // contract: wb.diff.request is written by changes-copy; optional, then the panel just stays put
    const r = pane.mod === "files-copy" ? shared(REQUEST) : pane.mod === "wb-diff" ? shared("wb.diff.request") : null;
    return r?.root ? { cwd: r.root, on: r.on ?? null, space: space?.id } : null;
  }
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => { const l = location(); return l ? JSON.stringify(l) : null; }; // null: keep the current folder
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000, ALL = 20000, MATCHES = 500;
// Ignored folders the filter doesn't search inside (same names as the find -prune in loadAll).
const SKIP_DIR = /^(\.?venv.*|node_modules|\.git|__pycache__)$/;
// The panel's props.exclude: globs on a file or folder name ("__pycache__", "*.pyc"); matches are hidden in the tree and the filter.
const globs = list => (Array.isArray(list) ? list : []).map(g => new RegExp("^" + String(g).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$"));

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows") return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    const p = props();
    if (p?.unsaved) { this.saving = false; this.saveError = null; return; } // the "Save changes?" dialog
    if (p?.path) { // the file tab
      this.tab = true; this.back = []; this.fwd = []; this.space = p.space ?? null;
      this.handle = cx.focus_handle(); this.viewH = 400; this.viewW = 800;
      this.imgs = new Map(); this.imgQueue = []; this.imgBusy = false; // source → cached file (false: failed, null: loading)
      // Find row under the header (shown by the search button or ⌘F, hidden by Esc or ×; the query is kept): list = hits in the shown view (lines, editor offsets, or Markdown blocks), cur = the current one.
      this.find = { open: false, q: "", list: [], cur: 0, mode: null, capped: false, case: false, word: false, regex: false, bad: false };
      try { Object.assign(this.find, JSON.parse(localStorage.getItem("files-copy.find") ?? "{}")); } catch {}
      this.fmap = null; this.mdHits = new Set(); this.mdOpen = new Set(); this.mdScroll = ScrollHandle.new();
      this.hold = false; this.holdCap = false; this.holdTimer = false; this.pending = false;
      this.findInput = InputState.new({ placeholder: "Find in file" });
      this.findInput.on("change", (_e, cx) => { this.find.q = this.findInput.value(); this.find.cur = 0; this.runFind(cx, true); });
      this.findInput.on("submit", (e, cx) => this.stepFind(e?.shift ? -1 : 1, cx));
      this.rulerH = 300; this.gotoOpen = false; this.gotoInput = InputState.new({ placeholder: "Line number" });
      this.gotoInput.on("submit", (_e, cx) => this.goLine(cx));
      this.confirmRevert = false; this.split = false; this.autoGen = 0; this.splitGen = 0; this.checking = false;
      try { this.autosave = localStorage.getItem("files-copy.autosave") === "1"; } catch { this.autosave = false; }
      // Ctrl-F in the editor (⌘F stays the app's terminal search): the editor's own binding for it (and its automatic
      // marking of the selection's hits) would otherwise take the key, so it is bound here in the editor's context, deeper
      // than this tab; the action reaches this tab's root, and elsewhere nothing handles it.
      cx.bind_keys([{ keystroke: "ctrl-f", action: "files-copy.find", context: "Editor" }, { keystroke: "ctrl-f", action: "files-copy.find", context: "Editor && FilesCopyTab" }]);
      this.replaceOpen = false; this.replaceInput = InputState.new({ placeholder: "Replace with" }); // shown while editing; Enter replaces the current hit
      this.replaceInput.on("submit", (_e, cx) => this.replaceOne(cx));
      this.applied = Math.max(p.ts ?? 0, shared(REQUEST)?.ts ?? 0);
      this.open(p, cx, lineAt(p));
      // Another program (or a git checkout) changing the open file: noticed every 3 s while this tab is on screen.
      cx.timer.every(3000, acx => this.checkDisk(acx));
      return;
    }
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.hidden = false; try { this.hidden = localStorage.getItem("files-copy.hidden") === "1"; } catch {}
    // Masks: shared(EXCLUDE) once edited with the header's Hide button, else the layout's props.exclude.
    this.masksOpen = false; this.globs = { key: null, list: [] };
    this.masksInput = InputState.new({ placeholder: "__pycache__, *.pyc" });
    this.masksInput.on("change", () => setShared(EXCLUDE, this.masksInput.value().split(/[,\s]+/).filter(Boolean)));
    // Filter: every word must be in the file's path; the tree then shows only matches and their folders.
    this.query = ""; this.all = null; this.filtered = null;
    // Search in files (search.js): the panel shows it instead of the tree while `searching` (per place, see refresh).
    // ponytail: each place's last answer (≤ 1,000 hits) stays in `saved` while the panel lives; cap it if places pile up.
    this.finder = new SearchView(cx);
    this.searching = false; this.finderPlace = null;
    this.search = InputState.new({ placeholder: "Filter files" });
    // ↑/↓ in the filter move `cursor` over the matching files (in the order shown), Enter opens it.
    this.cursor = null; this.order = []; this.filterScroll = ScrollHandle.new();
    // Enter (the input's submit): the file under the cursor, else the first match.
    this.search.on("submit", (_e, cx) => {
      const hit = this.query && (this.order.find(o => o.path === this.cursor) ?? this.order[0]);
      if (hit) this.pick(hit.path, cx);
    });
    this.search.on("change", (_e, cx) => {
      this.query = this.search.value().trim().toLowerCase(); this.cursor = null;
      if (this.query && !this.all && !this.listing) this.loadAll(this.context, cx);
      cx.notify();
    });
    this.refresh(cx);
    cx.timer.every(10000, cx => this.refresh(cx));
  }

  // ---- panel: the tree ----

  watch(root, cx) {
    if (this.on || this.watched === root) return;
    this.watched = root;
    const context = this.context;
    cx.spawn(async cx => {
      try { while (this.context === context) { await watchFolder(root); if (this.current(context)) this.refresh(cx); } }
      catch { if (this.context === context) this.watched = null; }
    });
  }

  current(context) {
    const k = key();
    return this.context === context && (k === null || k === context.key);
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? `${root}/${path}` : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const loc = location();
    if (!loc) return; // focus is on a tab with no folder of its own: stay
    const { cwd, on } = loc, next = key();
    if (next !== this.context?.key) {
      // Each place (space + folder) keeps its own open folders, file and filter text.
      // The search's state is the place's only once restored there (a quick switch may come before the timer below).
      if (this.context) this.saved.set(this.context.key, { folders: this.folders, file: this.file, query: this.search.value(), searching: this.searching,
        search: this.finderPlace === this.context.key ? this.finder.state() : this.saved.get(this.context.key)?.search });
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.ignored = null; this.file = saved?.file ?? null; this.watched = null; this.error = null; this.limited = false;
      this.loading = false; this.all = null; this.filtered = null;
      const query = saved?.query ?? "";
      this.query = query.trim().toLowerCase();
      // The input is set outside render (refresh also runs from render).
      if (this.search.value() !== query) cx.timer.after(0, () => { if (this.context?.key === next) this.search.set_value(query); });
      // Each place has its own search (query, globs, answer) and its own Files | Search mode; a new place starts on the tree.
      this.searching = saved?.searching ?? false;
      cx.timer.after(0, acx => {
        if (this.context?.key !== next) return;
        this.finder.restore(saved?.search); this.finderPlace = next;
        if (this.searching && cwd) this.finder.show(cwd, on, acx, false); // without taking the keyboard from the terminal
        acx.notify();
      });
    }
    // A filter in use follows the folder: its file list is asked again with every refresh (watch, 10 s timer).
    if (cwd && this.query && !this.listing) this.loadAll(this.context, cx);
    if (!cwd || this.loading) return;
    const context = this.context;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        const marks = {}, ignored = new Set();
        if (top?.code === 0) {
          // Writes nothing under .git (index lock, fsmonitor cookie): the folder watch would refresh again.
          // Ignored paths, relative to cwd: an ignored folder comes as one "dir/" entry, its insides not listed.
          const [status, ig] = await Promise.all([
            exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd, on }).catch(() => null),
            exec("git", ["ls-files", "-z", "-o", "-i", "--exclude-standard", "--directory"], { cwd, on }).catch(() => null),
          ]);
          if (ig?.code === 0) for (const p of ig.stdout.split("\0")) if (p) ignored.add(p);
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[`${top.stdout.trim()}/${entry.slice(3)}`] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        }
        if (!this.current(context)) return;
        this.marks = marks; this.ignored = ignored; this.error = null; this.watch(cwd, cx);
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally { if (this.context === context) this.loading = false; cx.notify(); }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // Every file under the folder (git's tracked and untracked-not-ignored, else find), capped at ALL.
  loadAll(context, cx) {
    if (!context?.cwd) return;
    const { cwd, on } = context;
    this.listing = true;
    cx.spawn(async cx => {
      try {
        let r = await exec("git", ["ls-files", "-z", "-co", "--exclude-standard"], { cwd, on, timeout: 10000 }).catch(() => null);
        let paths = r?.code === 0 ? r.stdout.split("\0") : null;
        // Ignored files too (.env.local) and the inside of ignored folders (tmp/, build/): with --directory such a
        // folder comes as one "dir/" entry, listed with find. Virtualenvs and node_modules are skipped (SKIP_DIR).
        if (paths) {
          const ig = await exec("git", ["ls-files", "-z", "-o", "-i", "--exclude-standard", "--directory"], { cwd, on, timeout: 10000 }).catch(() => null);
          const entries = ig?.code === 0 ? ig.stdout.split("\0").filter(Boolean) : [];
          paths.push(...entries.filter(p => !p.endsWith("/")));
          // git lists nested ignored folders too (a/ and a/b/): keep only the outermost, or find lists a/b twice.
          const dirs = entries.filter(p => p.endsWith("/") && !p.slice(0, -1).split("/").some(n => SKIP_DIR.test(n)))
            .filter((d, _, all) => !all.some(o => o !== d && d.startsWith(o)));
          if (dirs.length) {
            const f = await exec("find", [...dirs, "-type", "d", "(", "-name", "venv*", "-o", "-name", ".venv*", "-o", "-name", "node_modules", "-o", "-name", ".git", "-o", "-name", "__pycache__", ")", "-prune", "-o", "-type", "f", "-print0"], { cwd, on, timeout: 10000 }).catch(() => null);
            if (f) paths.push(...f.stdout.split("\0").filter(Boolean).slice(0, ALL).map(p => p.replace(/\/\/+/g, "/")));
          }
        }
        if (!paths) {
          r = await exec("sh", ["-c", `find . -type f -not -path '*/.git/*' -not -path '*/node_modules/*' | head -n ${ALL}`], { cwd, on, timeout: 10000 });
          paths = r.stdout.split("\n").map(p => p.replace(/^\.\//, ""));
        }
        paths = paths.filter(Boolean);
        if (!this.current(context)) return;
        const all = { paths: paths.slice(0, ALL), capped: paths.length > ALL };
        if (JSON.stringify(all) !== JSON.stringify(this.all)) { this.all = all; this.filtered = null; cx.notify(); }
      } catch (e) { if (this.current(context)) { this.error = String(e); cx.notify(); } }
      finally { this.listing = false; }
    });
  }

  // The filtered tree: { dirs: Map(name → node), files: [name] } of the matching paths. Cached by its inputs.
  filterTree() {
    const f = this.filtered;
    const masks = this.masks().join("\n");
    if (f && f.query === this.query && f.hidden === this.hidden && f.all === this.all && f.masks === masks) return f;
    const words = this.query.split(/\s+/), root = { dirs: new Map(), files: [] };
    let count = 0, limited = false;
    for (const path of this.all?.paths ?? []) {
      const low = path.toLowerCase();
      if (!words.every(w => low.includes(w))) continue;
      const parts = path.split("/");
      // Hidden files off: a dot part still shows when the query names it (".env" or "env" finds .env.local; "build" doesn't open .github/).
      if (!this.hidden && parts.some(p => dotHidden(p) && !words.some(w => p.toLowerCase().includes(w)))) continue;
      if (parts.some(p => this.excluded(p))) continue;
      if (++count > MATCHES) { limited = true; break; }
      let node = root;
      for (const dir of parts.slice(0, -1)) node = node.dirs.get(dir) ?? node.dirs.set(dir, { dirs: new Map(), files: [] }).get(dir);
      node.files.push(parts.at(-1));
    }
    return this.filtered = { query: this.query, hidden: this.hidden, all: this.all, masks, root, count: Math.min(count, MATCHES), limited };
  }

  filteredRows(node, prefix, depth, out, t) {
    for (const name of [...node.dirs.keys()].sort((a, b) => a.localeCompare(b))) {
      const path = prefix ? `${prefix}/${name}` : name;
      out.push(this.row(path, name, true, true, depth, t));
      this.filteredRows(node.dirs.get(name), path, depth + 1, out, t);
    }
    for (const name of [...node.files].sort((a, b) => a.localeCompare(b))) {
      const path = prefix ? `${prefix}/${name}` : name;
      this.order.push({ path, index: out.length });
      out.push(this.row(path, name, false, false, depth, t, path === this.cursor));
    }
    return out;
  }

  // One file or folder row; in the filtered tree folders are always open and a click on one does nothing.
  // `cur`: the filter's keyboard cursor is on it.
  // Git-ignored: the path itself (folders listed as "dir/") or a folder above it.
  isIgnored(path, dir) {
    const s = this.ignored;
    if (!s?.size) return false;
    if (s.has(dir ? `${path}/` : path)) return true;
    for (let i = path.indexOf("/"); i > 0; i = path.indexOf("/", i + 1)) if (s.has(path.slice(0, i + 1))) return true;
    return false;
  }

  row(path, name, dir, open, depth, t, cur = false) {
    const mark = this.marks[`${this.root}/${path}`], dim = this.isIgnored(path, dir);
    return h_flex().id(`file-${path}`).when(dim, el => el.text_color(t.dim)).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
      .when(!dir && path === this.file && !cur, el => el.bg(t.hover))
      .when(cur, el => el.bg(t.selected))
      .on_click((_e, cx) => dir ? (!this.query && this.toggle(path, cx)) : this.pick(path, cx))
      .child(dir ? svg(`mods/files-copy/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
      .child(svg(`mods/files-copy/${dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(dim ? t.dim : t.muted))
      .child(div().flex_1().min_w(0).truncate().child(name))
      .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark)));
  }

  // One file tab per space: a click on another file sends it a new request through shared state.
  pick(path, cx) {
    this.file = path;
    const space = spaces().find(s => s.active);
    // from: the tab shown at the click, where "As pane" puts the viewer beside its terminal.
    openFile({ space: space?.id ?? null, root: this.root, on: this.on ?? null, path, ts: Date.now(), from: space?.tabs.find(t => t.active)?.id ?? null });
    cx.notify();
  }

  masks() { const s = shared(EXCLUDE); return Array.isArray(s) ? s : Array.isArray(props()?.exclude) ? props().exclude : []; }
  excluded(name) {
    const list = this.masks(), k = list.join("\n");
    if (this.globs.key !== k) this.globs = { key: k, list: globs(list) };
    return this.globs.list.some(r => r.test(name));
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      if (!this.hidden && dotHidden(entry.name)) continue;
      if (this.excluded(entry.name)) continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path);
      out.push(this.row(path, entry.name, entry.dir, open, depth, t));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  // ---- tab: one file, full height ----

  // A newer request (another file clicked in the panel): render() reruns when shared state changes, so no
  // poll. The load runs from a timer callback, because a task spawned with render's cx never runs.
  pickRequest(cx) {
    const req = shared(REQUEST);
    if (!req?.path || req.ts <= this.applied || (req.space && req.space !== this.space)) return;
    this.applied = req.ts; this.back = []; this.fwd = [];
    cx.timer.after(0, acx => this.open(req, acx, lineAt(req)));
  }

  // req: { root, on, path } (path relative to root, or absolute: a definition outside the folder).
  // at: { line, col } (0-based) to centre and mark, or { top, mark } when going back.
  open(req, cx, at = null) {
    // Unsaved edits are saved before another file replaces them (as IDEs do); a failed save keeps the file open.
    if (this.dirty) { this.save(cx, (ok, acx) => { if (ok) this.open(req, acx, at); }); return; }
    this.code?.release(); this.code = null; this.req = req; this.fileError = null; this.status = null; this.dirty = false; this.editable = false; this.lang = null;
    this.preview = /\.(md|markdown|svg)$/i.test(req.path); // Markdown and SVG open rendered; Source shows the text
    this.text = null; this.lines = null; this.spans = []; this.hover = null; this.mark = null; this.scrollY = 0; this.scrollX = 0; this.centre = null; this.longest = undefined;
    this.caret = this.anchor = { line: 0, col: 0 }; this.dragging = false; // the selection runs from anchor to caret
    this.imgs = new Map(); this.mdCache = null; // pictures are copied again per opened file: an edited one shows anew
    // Markdown stays covered until its pictures are in and the text has settled, so nothing pops in (see mdPane).
    this.hold = this.preview && /\.(md|markdown)$/i.test(req.path); this.holdCap = false; this.holdTimer = false; this.pending = false;
    this.find.list = []; this.fmap = null; this.mdHits = new Set(); this.mdOpen = new Set(); this.mdGoto = req.anchor ?? null; this.find.cur = 0; this.confirmRevert = false; this.split = false; this.diskChanged = null;
    // A hit from the panel's search in files: the find row opens with its query and options (not remembered).
    if (req.find?.q) { Object.assign(this.find, { q: req.find.q, open: true, case: Boolean(req.find.case), word: Boolean(req.find.word), regex: Boolean(req.find.regex) }); this.findInput.set_value(req.find.q); }
    // A picture is shown, not read as text (local files only: the app draws from its own folder).
    this.raster = RASTER.test(req.path);
    if (this.raster) { if (req.on) this.fileError = "Images on another machine can't be shown"; cx.notify(); return; }
    cx.spawn(async cx => {
      try {
        let text = await readTextFile(this.full(req.path), { on: req.on });
        if (this.req !== req) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        // Editable when whole and on this machine (writeTextFile writes local files only).
        this.editable = text.length <= 400000 && !req.on;
        this.text = text = text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text;
        // ponytail: a tab drawn as 4 spaces; jedi's column on such a line is off by 3 per tab (Python code rarely has them).
        this.lines = text.split("\n").map(l => l.replace(/\r$/, "").replace(/\t/g, "    "));
        // History entries carry `top` (their mark may be null: a file opened from the panel has none).
        if (at && "top" in at) { this.mark = at.mark; this.scrollY = at.top || 0; }
        else if (at) { this.mark = { line: at.line, ...wordAt(this.lines[at.line] ?? "", at.col) }; this.centre = at.line; }
        this.caretToMark();
        this.handle.focus();
        if (req.edit && this.editable) this.editFile(cx); // props.edit: open straight in the editor
      } catch { if (this.req === req) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally {
        if (this.req === req && this.find.open) {
          this.runFind(cx, false);
          // The clicked hit is the current one (its line is already centred).
          if (req.find && at && "line" in at) { const k = this.find.list.findIndex(m => m.line === at.line); if (k >= 0) this.find.cur = k; }
        }
        cx.notify();
      }
    });
  }

  // Every text file opens in the mod's own view (read-only; it can tint search hits, and ⌘-click jumps in Python). The Edit button
  // switches to the editor (View comes back); nothing is typed into this view.

  caretToMark() { if (this.mark && this.lines?.[this.mark.line] !== undefined) this.caret = this.anchor = { line: this.mark.line, col: this.mark.start }; }

  // The pointer as a caret position: the nearest gap between characters.
  posAt() {
    const m = this.mouse, n = this.lines.length;
    const line = Math.max(0, Math.min(n - 1, Math.floor((m.y + this.scrollY) / ROW)));
    return { line, col: Math.max(0, Math.min(this.lines[line].length, Math.round((m.x - this.gutter + this.scrollX) / CHAR_W))) };
  }

  // { s, e } in reading order, or null when nothing is selected.
  selection() {
    const a = this.anchor, c = this.caret;
    if (a.line === c.line && a.col === c.col) return null;
    return a.line < c.line || (a.line === c.line && a.col < c.col) ? { s: a, e: c } : { s: c, e: a };
  }

  selectedText() {
    const sel = this.selection();
    if (!sel) return "";
    const { s, e } = sel, L = this.lines;
    if (s.line === e.line) return L[s.line].slice(s.col, e.col);
    return [L[s.line].slice(s.col), ...L.slice(s.line + 1, e.line), L[e.line].slice(0, e.col)].join("\n");
  }

  // Scrolls just enough to show the caret.
  reveal() {
    const { line, col } = this.caret, H = this.viewH, W = this.viewW - this.gutter - 12, x = col * CHAR_W;
    if (line * ROW < this.scrollY) this.scrollY = line * ROW;
    else if ((line + 1) * ROW > this.scrollY + H) this.scrollY = (line + 1) * ROW - H;
    if (x < this.scrollX) this.scrollX = Math.max(0, x - 4 * CHAR_W);
    else if (x > this.scrollX + W - CHAR_W) this.scrollX = x - W + 4 * CHAR_W;
  }

  // Read-only keys: caret moves (Shift extends the selection), ⌘A, ⌘C, Ctrl+- back. Nothing edits.
  key(e, cx) {
    const m = e.modifiers, k = e.key.toLowerCase(), L = this.lines, n = L.length, { line, col } = this.caret;
    const at = (l, c) => { l = Math.max(0, Math.min(n - 1, l)); return { line: l, col: Math.max(0, Math.min(L[l].length, c)) }; };
    const page = Math.max(1, Math.floor(this.viewH / ROW) - 2);
    const moves = m.platform
      ? { left: () => at(line, L[line].length - L[line].trimStart().length), right: () => at(line, L[line].length), up: () => at(0, 0), down: () => at(n - 1, L[n - 1].length) }
      : { left: () => col > 0 ? at(line, col - 1) : at(line - 1, line > 0 ? L[line - 1].length : 0),
          right: () => col < L[line].length ? at(line, col + 1) : line < n - 1 ? at(line + 1, 0) : at(line, col),
          up: () => at(line - 1, col), down: () => at(line + 1, col), pageup: () => at(line - page, col), pagedown: () => at(line + page, col),
          home: () => at(line, 0), end: () => at(line, L[line].length) };
    if (m.platform && k === "c") { const s = this.selectedText(); if (s) cx.write_to_clipboard(s); }
    else if (m.platform && k === "a") { this.anchor = { line: 0, col: 0 }; this.caret = at(n - 1, L[n - 1].length); cx.notify(); }
    // Back: ⌘[ or Ctrl+-; forward: ⌘] or Ctrl+Shift+-. Mouse side buttons reach a mod only when mapped to these
    // (the mod API reports left, right and middle buttons only).
    else if ((m.platform && k === "[") || (m.control && !m.shift && k === "-")) this.goBack(cx);
    else if ((m.platform && k === "]") || (m.control && m.shift && (k === "-" || k === "_"))) this.goForward(cx);
    else if (moves[k]) {
      const sel = this.selection();
      // ←/→ without Shift on a selection lands on its start/end, as editors do.
      this.caret = sel && !m.shift && !m.platform && (k === "left" || k === "right") ? (k === "left" ? sel.s : sel.e) : moves[k]();
      if (!m.shift) this.anchor = this.caret;
      this.reveal(); cx.notify();
    }
    else return;
    cx.stop_propagation();
  }

  press(e, cx) {
    this.handle.focus();
    const z = settings().zoom || 1;
    if (e.local_position) this.mouse = { x: e.local_position.x / z, y: e.local_position.y / z };
    const w = e.modifiers.platform && this.wordUnder();
    if (w) return this.definition(w, cx);
    if (!this.mouse) return;
    const p = this.posAt(), text = this.lines[p.line];
    if (e.click_count === 2) { const r = wordAt(text, p.col); this.anchor = { line: p.line, col: r.start }; this.caret = { line: p.line, col: r.end }; }
    else if (e.click_count >= 3) { this.anchor = { line: p.line, col: 0 }; this.caret = p.line + 1 < this.lines.length ? { line: p.line + 1, col: 0 } : { line: p.line, col: text.length }; }
    else { this.caret = p; if (!e.modifiers.shift) this.anchor = p; this.dragging = true; }
    cx.notify();
  }

  // The file in the built-in editor: editable when `editable`, ⌘S (or the Save button) writes it.
  makeEditor(focus = true) {
    const t = theme(), path = this.req.path, name = path.split("/").pop(), ext = name.includes(".") ? name.split(".").pop() : "txt";
    // .env while editing: plain text (a grammar spanning lines breaks on one bad quote).
    const language = name.startsWith(".env") ? "text" : LANG[ext] ?? ext;
    this.code = EditorState.new({ language, readonly: !this.editable, value: this.text,
      font_family: settings().font_family, font_size: FONT,
      syntax: editorSyntax(t) });
    this.code.on("change", (_e, cx) => {
      const dirty = this.code.value() !== this.text;
      if (dirty !== this.dirty) { this.dirty = dirty; if (dirty) this.status = null; cx.notify(); }
      if (this.find.open && this.find.q && this.findMode() === "editor") this.runFind(cx, false);
      // Auto-save: 1.5 s after the last edit. Split: the rendered side follows the typing (250 ms after it).
      if (this.autosave && dirty) { const g = ++this.autoGen; cx.timer.after(1500, acx => { if (g === this.autoGen && this.dirty && this.code) this.save(acx); }); }
      if (this.split) { const g = ++this.splitGen; cx.timer.after(250, acx => { if (g === this.splitGen) acx.notify(); }); }
    });
    if (focus) this.code.focus();
  }

  // The own view's (line, col) as an offset in the file's text: its lines dropped \r and drew a tab as 4 columns.
  offsetOf({ line, col }) {
    const orig = this.text.split("\n");
    let at = 0;
    for (let i = 0; i < line; i++) at += (orig[i] ?? "").length + 1;
    const s = orig[line] ?? "";
    for (let i = 0, w = 0; i < s.length && w < col; i++, at++) w += s[i] === "\t" ? 4 : 1;
    return at;
  }
  // Edit: the editor takes over with the same selection (or caret).
  editFile(cx) {
    const sel = this.selection() ?? { s: this.caret, e: this.caret }, start = this.offsetOf(sel.s), end = this.offsetOf(sel.e);
    this.lines = null; this.spans = []; this.preview = false; this.makeEditor();
    this.code.set_selected_range({ start, end });
    if (this.find.open) this.runFind(cx, false);
    cx.notify();
  }
  // View: back to the own view (only with nothing unsaved), at the editor's caret.
  showView(cx) {
    if (!this.code || this.dirty) return;
    const text = this.code.value(), before = text.slice(0, this.code.selected_range().start).split("\n");
    this.lines = text.split("\n").map(l => l.replace(/\r$/, "").replace(/\t/g, "    "));
    this.code.release(); this.code = null; this.spans = []; this.longest = undefined; this.lang = null; this.mark = null; this.split = false;
    this.caret = this.anchor = { line: before.length - 1, col: before.at(-1).length }; this.centre = this.caret.line; this.scrollX = 0;
    if (this.find.open) this.runFind(cx, false);
    cx.notify();
  }

  // Writes the editor's text, only if the file on disk is still what was read (else says so and keeps the edits).
  // then(ok, cx) runs after.
  save(cx, then) {
    if (!this.code || !this.dirty || this.saving) { then?.(!this.dirty, cx); return; }
    const req = this.req, value = this.code.value();
    this.saving = true; cx.notify();
    cx.spawn(async cx => {
      let ok = false;
      try { await writeTextFile(this.full(req.path), value, this.text); ok = true; }
      catch (e) { this.status = `Not saved: ${String(e).includes("stale") ? "the file changed on disk since it was opened" : e}`; }
      this.saving = false;
      if (ok && this.req === req) { this.text = value; this.dirty = this.code?.value() !== value; this.status = "Saved"; this.imgs.delete(this.full(req.path)); }
      cx.notify();
      then?.(ok, cx);
    });
  }

  // A tab closed with unsaved edits: the app can't be stopped from closing it, so a dialog (this mod) gets the
  // edits in its props and asks whether to write them. Switching files in the tab still saves without asking.
  // ponytail: on app quit the dialog can't show and the edits are lost; save on quit if that matters.
  close() {
    this.finder?.hide();
    if (!this.tab || !this.dirty || !this.code) return;
    openOverlay({ mod: "files-copy", kind: "dialog", width: 440, height: 150,
      props: { unsaved: { path: this.full(this.req.path), text: this.code.value(), expected: this.text } } });
  }

  // The dialog: Save writes the edits (only if the file is still what the tab read), Don't save / Esc drops them.
  saveDialog(t) {
    const p = props(), u = p.unsaved;
    const save = (cx) => {
      if (this.saving) return;
      this.saving = true; this.saveError = null; cx.notify();
      cx.spawn(async cx => {
        try { await writeTextFile(u.path, u.text, u.expected); closeOverlay(p.overlay); }
        catch (e) { this.saveError = `Not saved: ${e}`; }
        this.saving = false; cx.notify();
      });
    };
    const btn = (id, label, primary, act) => h_flex().id(id).h(30).px(14).items_center().rounded(7).border_1().cursor_pointer()
      .border_color(primary ? t.accent : t.border).when(primary, el => el.bg(t.accent).text_color(t.background))
      .hover(s => s.opacity(0.88)).on_click((_e, cx) => act(cx)).child(label);
    return v_flex().id("files-unsaved").size_full().p(16).gap(10).bg(t.background).text_color(t.foreground).text_size(13)
      .child(div().font_semibold().text_size(14).child(`Save changes to ${u.path.split("/").pop()}?`))
      .child(div().text_size(12).text_color(t.dim).truncate().child(u.path))
      .when(Boolean(this.saveError), el => el.child(div().text_size(12).text_color(t.ansi1).child(this.saveError)))
      .child(h_flex().flex_1().items_end().justify_end().gap(8)
        .child(btn("files-unsaved-drop", "Don't save", false, () => closeOverlay(p.overlay)))
        .child(btn("files-unsaved-save", this.saving ? "Saving…" : "Save", true, save)));
  }

  full(path) { return path.startsWith("/") ? path : `${this.req.root}/${path}`; }

  // Opens another file in this tab and names the tab after it (no id: the tab in front, which is this one).
  jump(path, cx, at, anchor = null) {
    this.open({ ...this.req, path, anchor }, cx, at);
    run("tab.rename", { name: path.split("/").pop() });
  }

  // The name under the pointer, from fixed row height and character width (monospace).
  wordUnder() {
    const m = this.mouse;
    if (!m || !this.lines || !this.req.path.endsWith(".py")) return null; // definitions: Python only
    const line = Math.floor((m.y + this.scrollY) / ROW), x = m.x - this.gutter + this.scrollX, col = Math.floor(x / CHAR_W);
    const text = this.lines[line];
    if (text === undefined || x < 0 || !/\w/.test(text[col] ?? "")) return null;
    const w = wordAt(text, col);
    return /^\d/.test(text.slice(w.start, w.end)) ? null : { line, ...w };
  }

  // With ⌘ held the name under the pointer is underlined; redraws only when that name changes.
  track(cmd, cx) {
    const hover = cmd ? this.wordUnder() : null;
    if (JSON.stringify(hover) !== JSON.stringify(this.hover) || cmd !== Boolean(this.cmd)) { this.hover = hover; this.cmd = cmd; cx.notify(); }
  }

  definition(word, cx) {
    if (this.finding) return;
    const req = this.req, { root, on, path } = req;
    this.back.push({ path, top: this.scrollY, mark: this.mark });
    this.mark = word; this.hover = null; // the clicked name stays marked while jedi looks
    this.finding = true; this.status = null; cx.notify();
    cx.spawn(async cx => {
      try {
        // ponytail: one jedi process per jump (~0.3–2 s); a long-lived language server if that gets slow.
        const r = await exec("uvx", ["--with", "jedi", "python", "-c", GOTO, root, this.full(path), String(word.line + 1), String(word.start)], { cwd: root, on, timeout: 20000 });
        if (this.req !== req) return;
        const hit = r.code === 0 ? JSON.parse(r.stdout || "[]")[0] : null;
        if (!hit) { this.back.pop(); this.status = r.code === 0 ? "No definition found" : (r.stderr.trim().split("\n").pop() || "jedi failed"); return; }
        this.fwd = []; // a new jump ends the forward history, as in browsers
        const target = hit.path.startsWith(root + "/") ? hit.path.slice(root.length + 1) : hit.path, at = { line: hit.line - 1, col: hit.col };
        if (target === path && !this.lines && this.code) { // editor: the caret goes to the definition
          const all = this.code.value().split("\n"); let off = 0;
          for (let i = 0; i < at.line; i++) off += all[i].length + 1;
          this.code.set_selected_range({ start: off + at.col, end: off + at.col }); this.code.focus();
        }
        else if (target === path) { this.mark = { line: at.line, ...wordAt(this.lines[at.line] ?? "", at.col) }; this.centre = at.line; this.caretToMark(); }
        else this.jump(target, cx, at);
      } catch (e) { if (this.req === req) { this.back.pop(); this.status = String(e); } }
      finally { this.finding = false; cx.notify(); }
    });
  }

  // Back/forward through jumps: each step saves where it leaves onto the other stack.
  goBack(cx) { this.step(this.back, this.fwd, cx); }
  goForward(cx) { this.step(this.fwd, this.back, cx); }
  step(from, to, cx) {
    const prev = from.pop();
    if (!prev) return;
    to.push({ path: this.req.path, top: this.scrollY, mark: this.mark });
    if (prev.path === this.req.path && this.lines) { this.scrollY = prev.top; this.mark = prev.mark; this.caretToMark(); cx.notify(); }
    else this.jump(prev.path, cx, { top: prev.top, mark: prev.mark });
  }

  scroll(dy, dx, cx) {
    const n = this.lines.length, maxY = Math.max(0, (n + 2) * ROW - this.viewH);
    const maxX = Math.max(0, this.longest * CHAR_W + this.gutter + 40 - this.viewW);
    this.scrollY = Math.max(0, Math.min(maxY, this.scrollY + dy));
    this.scrollX = Math.max(0, Math.min(maxX, this.scrollX + dx));
    this.track(Boolean(this.cmd), cx); cx.notify();
  }

  // One line's colored pieces: the hovered name underlined, the marked one tinted, the selection shaded.
  lineSpans(i, t, sel) {
    const spans = this.spans[i] ??= this.lines[i].length > 1000 ? [{ text: this.lines[i] }] : (this.lang ??= languageFor(this.req.path) ?? (/\.(py|md|markdown)$/i.test(this.req.path) || this.req.path.split("/").pop().startsWith(".env") ? PY : null)) ? editorColors(highlight(this.lines[i], this.lang, { ...t, ansi3: t.ansi1, ansi6: t.ansi3 }), t, this.req.path) : [{ text: this.lines[i] }];
    const sr = sel && i >= sel.s.line && i <= sel.e.line ? { line: i, start: i === sel.s.line ? sel.s.col : 0, end: i === sel.e.line ? sel.e.col : Infinity } : null;
    const ms = this.fmap?.get(i) ?? [], cuts = [this.hover, this.mark, sr].filter(w => w?.line === i).concat(ms);
    const inside = (w, a, b) => w?.line === i && a >= w.start && b <= w.end;
    const out = [];
    let pos = 0;
    for (const s of spans) {
      const end = pos + s.text.length;
      // Split the piece at every word edge inside it.
      const edges = [pos, ...cuts.flatMap(w => [w.start, w.end]).filter(e => e > pos && e < end).sort((a, b) => a - b), end];
      for (let k = 0; k + 1 < edges.length; k++) {
        const a = edges[k], b = edges[k + 1], hov = inside(this.hover, a, b);
        out.push(div().flex_none().text_color(hov ? t.accent : s.color ?? t.foreground)
          .when(hov, el => el.underline()).when(inside(this.mark, a, b), el => el.bg(t.accent + "44").rounded(2))
          // The current hit: solid yellow with the background colour as text (syntax colours, often yellow strings, vanish on it).
          .when(Boolean(ms.length) && ms.some(m => a >= m.start && b <= m.end), el => ms.find(m => a >= m.start && b <= m.end).k === this.find.cur
            ? el.bg(t.ansi3).text_color(t.background).rounded(2) : el.bg(t.ansi3 + "55").rounded(2))
          .when(inside(sr, a, b), el => el.bg(t.selection))
          .child(s.text.slice(a - pos, b - pos)));
      }
      pos = end;
    }
    // A selection that runs past the line end shades the newline too.
    if (sr?.end === Infinity) out.push(div().flex_none().w(CHAR_W / 2).h(ROW - 4).bg(t.selection));
    return out;
  }

  // Faint vertical lines at every 2nd column inside a line's indent (from column 0), as the editor draws them.
  guides(i, t) {
    const l = this.lines[i], ind = l.length - l.trimStart().length, out = [];
    for (let k = 0; k * 2 < ind && k < 40; k++) out.push(div().absolute().left(k * 2 * CHAR_W - 2.5).top(0).w(1).h(ROW).bg(t.border));
    return out;
  }

  codeView(t) {
    const n = this.lines.length, H = this.viewH;
    this.gutter = Math.max(2, String(n).length) * CHAR_W + 33.5;
    this.longest ??= this.lines.reduce((m, l) => Math.max(m, l.length), 0);
    if (Number.isInteger(this.centre) && this.sized) { // the found line in the middle of the view
      this.scrollY = Math.max(0, Math.min((n + 2) * ROW - H, this.centre * ROW - (H - ROW) / 2)); this.centre = null;
    }
    const first = Math.floor(this.scrollY / ROW), last = Math.min(n, first + Math.ceil(H / ROW) + 1);
    const total = (n + 2) * ROW, thumb = total > H ? Math.max(24, H * H / total) : 0;
    const rows = [], sel = this.selection();
    for (let i = first; i < last; i++) rows.push(h_flex().h(ROW).flex_none().items_center().whitespace_nowrap()
      .when(this.mark?.line === i, el => el.bg(t.hover))
      .child(div().w(this.gutter - 25.6).mr(25.6).flex_none().text_right().text_size(FONT).text_color(this.fmap?.has(i) ? t.ansi3 : this.caret.line === i ? t.foreground : mixHex(t.foreground, t.background, 0.6)).when(Boolean(this.fmap?.has(i)), e => e.font_semibold()).child(String(i + 1)))
      .child(div().flex_1().min_w(0).overflow_hidden().child(h_flex().relative().left(-this.scrollX).children([...this.guides(i, t), ...this.lineSpans(i, t, sel)]))));
    const z = () => settings().zoom || 1, caretX = this.gutter + this.caret.col * CHAR_W - this.scrollX;
    return div().id("files-py").flex_1().min_h(0).relative().overflow_hidden().track_focus(this.handle)
      .font_family(settings().font_family ?? "JetBrains Mono").text_size(FONT)
      .when(Boolean(this.hover), el => el.cursor_pointer()).when(!this.hover, el => el.cursor_text())
      .on_size_change((s, cx) => { const h = s.height / z(), w = s.width / z(); if (h !== this.viewH || w !== this.viewW || !this.sized) { this.viewH = h; this.viewW = w; this.sized = true; cx.notify(); } })
      .on_mouse_move((e, cx) => {
        this.mouse = { x: e.local_position.x / z(), y: e.local_position.y / z() };
        if (this.dragging) { const p = this.posAt(); if (p.line !== this.caret.line || p.col !== this.caret.col) { this.caret = p; cx.notify(); } }
        this.track(e.modifiers.platform, cx);
      })
      .on_modifiers_changed((e, cx) => this.track(e.modifiers.platform, cx))
      .on_hover((hovered, cx) => { if (!hovered) { this.mouse = null; this.dragging = false; this.track(false, cx); } })
      .on_mouse_down("left", (e, cx) => this.press(e, cx))
      .on_mouse_up("left", () => { this.dragging = false; })
      .on_scroll_wheel((e, cx) => { this.scroll(-e.delta.y / z(), -e.delta.x / z(), cx); cx.stop_propagation(); })
      .on_key_down((e, cx) => this.key(e, cx))
      .child(v_flex().absolute().left(0).right(0).top(first * ROW - this.scrollY).children(rows))
      .when(caretX >= this.gutter, el => el.child(div().absolute().left(caretX).top(this.caret.line * ROW - this.scrollY + 1.5).w(1.5).h(ROW - 3).bg(t.foreground)))
      .when(thumb > 0, el => el.child(div().absolute().right(2).top(this.scrollY / Math.max(1, total - H) * (H - thumb)).w(6).h(thumb).rounded(3).bg(t.border)));
  }

  // ---- tab: images ----

  // The cached file for a picture (a path under the app folder), false when it can't be had, null while it's
  // fetched; asks for it the first time. Fetches run one at a time, from a timer (render's cx can't spawn).
  want(src, cx) {
    if (!this.imgs.has(src)) {
      if (this.imgs.size >= 200) return false; // ponytail: a document with more pictures shows the rest as text
      this.imgs.set(src, null); this.imgQueue.push(src);
      if (!this.imgBusy) { this.imgBusy = true; cx.timer.after(0, acx => this.fetchImages(acx)); }
    }
    return this.imgs.get(src);
  }
  fetchImages(cx) {
    cx.spawn(async cx => {
      while (this.imgQueue.length) {
        const src = this.imgQueue.shift();
        let file = false;
        try {
          const r = await exec("sh", ["-c", IMG_SCRIPT, "files-img", src, `${appHome()}/${IMG_DIR}`, fnv(src), extOf(src)], { timeout: 30000 });
          if (r.code === 0 && r.stdout.trim()) file = `${IMG_DIR}/${r.stdout.trim()}`;
        } catch {}
        if (this.imgs.get(src) === null) { this.imgs.set(src, file); cx.notify(); }
      }
      this.imgBusy = false;
    });
  }
  // A picture's source as a fetchable path or URL; null when it can't be shown (data: URIs, a file on another machine).
  imgSource(src) {
    if (/^https?:\/\//i.test(src)) return src;
    if (/^[a-z][a-z0-9+.-]*:/i.test(src) || this.req.on) return null;
    let p = src.split(/[?#]/)[0];
    try { p = decodeURIComponent(p); } catch {}
    return p.startsWith("/") ? p : `${this.full(this.req.path).replace(/\/[^/]*$/, "")}/${p}`;
  }
  // A picture of a rendered document: its theme's source; with a link, a click follows it.
  mdPicture(im, t, cx) {
    const el = this.picture(this.imgSource(im.dark && isDark(t.background) ? im.dark : im.src), im.alt, im.width, t, cx);
    if (!im.href) return el;
    return div().id(`files-md-link-${this.linkSeq++}`).max_w_full().cursor_pointer().tooltip(im.href)
      .on_click((_e, cx) => this.openLink(im.href, cx)).child(el);
  }
  // Web and mail links go to the system; #anchors scroll; other paths open in this tab (⌘[ goes back).
  openLink(url, cx) {
    url = url.replace(/^file:\/\/(localhost)?/i, "");
    if (/^https?:\/\//i.test(url)) return cx.open_url(url);
    if (/^mailto:/i.test(url)) return void exec("open", [url]).catch(() => {});
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) { this.status = `Link not opened: ${url}`; return void cx.notify(); } // no other scheme goes to the system
    let [path, anchor] = url.split("#");
    try { path = decodeURIComponent(path.split("?")[0]); anchor = anchor && decodeURIComponent(anchor); } catch {}
    if (!path) return this.scrollToAnchor(anchor, cx);
    const parts = [];
    for (const p of (path.startsWith("/") ? `${this.req.root}${path}` : this.full(this.req.path).replace(/[^/]*$/, "") + path).split("/")) {
      if (p === "..") parts.pop(); else if (p && p !== ".") parts.push(p);
    }
    const full = `/${parts.join("/")}`, root = this.req.root;
    const target = full.startsWith(`${root}/`) ? full.slice(root.length + 1) : full;
    this.back.push({ path: this.req.path, top: this.scrollY, mark: this.mark }); this.fwd = [];
    this.jump(target, cx, null, anchor || null); // scrolled to once the file is shown (mdPane)
  }
  scrollToAnchor(anchor, cx) {
    if (!anchor) return;
    const seen = new Map();
    const i = (this.mdCache?.blocks ?? []).findIndex(b => {
      if (!b.h) return false;
      const base = slug(mdVisible(b.md.replace(/\s+#+\s*$/, ""))), n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      return (n ? `${base}-${n}` : base) === anchor.toLowerCase();
    });
    if (i >= 0) { this.mdScroll.scroll_to_item(i); cx.notify(); }
  }
  mdText(id, md) {
    return TextView.markdown(id, md).selectable(true).on_link_click((url, cx) => this.openLink(url, cx));
  }
  picture(src, alt, width, t, cx) {
    const file = src ? this.want(src, cx) : false;
    if (file === null) this.pending = true;
    if (file) return image(file).max_w_full().when(Boolean(width), e => e.w(width));
    return div().text_size(12).text_color(t.dim).child(`[${alt || "image"}${file === null ? " …" : ""}]`);
  }
  // Rendered Markdown with its pictures (blocks cached by the text).
  mdBlocksOf(text) {
    if (this.mdCache?.text !== text) this.mdCache = { text, blocks: mdBlocks(text) };
    return this.mdCache.blocks;
  }
  mdView(text, t, cx) {
    const blocks = this.mdBlocksOf(text), id = `files-md-${this.req.path}`;
    this.pending = false; // set by picture() while a picture is still being fetched
    this.linkSeq = 0;
    const marks = Boolean(this.find.q) && this.find.mode === "md", cur = this.find.list[this.find.cur]?.block;
    return blocks.map((b, i) => {
      const el = this.mdBlock(b, i, `${i}`, id, t, cx, i === cur);
      // The block holding the current hit is shaded, blocks holding others get a thin accent edge (TextView can't mark words).
      return marks ? div().pl(10).border_l(2).border_color(i === cur ? t.accent : this.mdHits.has(i) ? t.accent + "55" : t.background)
        .when(i === cur, e => e.bg(t.accent + "18")).child(el) : el;
    });
  }
  // One block; `key` is unique through nesting (alerts and <details> hold blocks), `hit`: the current find hit is inside.
  mdBlock(b, i, key, id, t, cx, hit) {
    const children = () => b.blocks.map((c, j) => this.mdBlock(c, j, `${key}.${j}`, id, t, cx, hit));
    let el = b.hr ? div().h(3).my(24).bg(t.border)
      : b.table ? this.mdTable(b, key, id, t, cx)
      : b.alert ? this.mdAlert(b, t, children())
      : b.details !== undefined ? this.mdDetails(b, key, t, cx, hit, children)
      : b.h ? this.mdHeading(b, i, t, cx)
      : b.code !== undefined ? this.mdCode(b, key, t, cx)
      : b.parts
      // ponytail: each run of text is its own box, so a long one wraps under the picture rather than around it.
      ? h_flex().flex_wrap().items_center().gap(4).mb(12).when(Boolean(b.center), el => el.justify_center())
        .children(b.parts.map((p, j) => p.img
          ? this.mdPicture(p.img, t, cx)
          : div().max_w_full().child(this.mdText(`${id}-${key}-${j}`, p.md))))
      : b.imgs
      ? h_flex().flex_wrap().items_center().gap(8).py(4).mb(12).when(Boolean(b.center), el => el.justify_center())
        .children(b.imgs.map(im => this.mdPicture(im, t, cx)))
        .when(Boolean(b.md), el => el.child(div().flex_1().min_w(0).child(this.mdText(`${id}-${key}`, b.md))))
      : div().mb(12).child(this.mdText(`${id}-${key}`, b.md)); // TextView adds no space after its last element
    // TextView ignores text_center in a paragraph with inline code: such a block shrinks to its text and flex centres it.
    if (b.center) el = !b.h && !b.imgs && !b.blocks && !b.table && b.md?.includes("`")
      ? div().w_full().flex().justify_center().child(div().max_w_full().child(el))
      : div().w_full().text_center().child(el);
    return el;
  }
  // A table as GitHub draws it: as wide as its content, bordered, header bold and centred, every second row shaded.
  // Every row gets the same column widths and shrink rule, so the columns stay aligned; narrow ones don't shrink.
  mdTable(b, key, id, t, cx) {
    const { align, rows, widths } = b.table, stripe = mixHex(t.foreground, t.background, 0.05);
    const cell = (c, r, i) => {
      const side = align[i] ?? (r ? "left" : "center"), words = c.rest.trim();
      return div().w(widths[i]).min_w_0().px(13).py(6).border_r(1).border_b(1).border_color(t.border)
        .when(widths[i] <= 160, e => e.flex_shrink_0())
        .when(!r, e => e.font_semibold())
        .flex().flex_wrap().items_center().gap(8)
        .when(side === "center", e => e.justify_center()).when(side === "right", e => e.justify_end())
        .children(c.imgs.map(im => this.mdPicture(im, t, cx)))
        .when(Boolean(words), e => e.child(div().max_w_full().child(this.mdText(`${id}-${key}-${r}-${i}`, words))));
    };
    // Wider than the view (many narrow columns): it scrolls sideways, as on GitHub.
    return div().mb(16).child(div().id(`files-md-table-${key}`).overflow_x_scrollbar().child(div().flex().when(Boolean(b.center), e => e.justify_center())
      .child(v_flex().max_w_full().border_t(1).border_l(1).border_color(t.border)
        .children(rows.map((row, r) => div().flex().when(r > 0 && r % 2 === 0, e => e.bg(stripe))
          .children(row.map((c, i) => cell(c, r, i))))))));
  }
  // A GitHub alert: a coloured bar and title with an icon over the quoted text.
  mdAlert(b, t, children) {
    const color = { note: t.ansi4, tip: t.ansi2, important: t.ansi5, warning: t.ansi3, caution: t.ansi1 }[b.alert];
    return div().mb(16).pl(16).pt(8).border_l(4).border_color(color)
      .child(h_flex().items_center().gap(8).mb(8).text_color(color).font_semibold()
        .child(svg(`mods/files-copy/alert-${b.alert}.svg`).size(16))
        .child(b.alert[0].toUpperCase() + b.alert.slice(1)))
      .children(children);
  }
  // <details>: collapsed unless `open`, a click on the summary toggles it; a current find hit inside opens it.
  mdDetails(b, key, t, cx, hit, children) {
    const open = hit || this.mdOpen.has(key) !== b.open;
    return div().mb(16)
      .child(h_flex().id(`files-md-details-${key}`).items_center().gap(6).mb(open ? 8 : 0).cursor_pointer()
        .on_click((_e, cx) => { if (!this.mdOpen.delete(key)) this.mdOpen.add(key); cx.notify(); })
        .child(svg(`mods/files-copy/chevron-${open ? "down" : "right"}.svg`).size(14).text_color(t.muted))
        .child(b.details))
      .when(open, e => e.child(div().pl(20).children(children())));
  }
  // A heading as github-markdown-css draws it: 2 / 1.5 / 1.25 / 1 / 0.875 / 0.85 em of the body text, semibold,
  // 24 px above and 16 below, h1 and h2 underlined, h6 dimmed. Inline markup shows as plain words.
  mdHeading(b, i, t, cx) {
    const size = MD_FONT * [2, 1.5, 1.25, 1, 0.875, 0.85][b.h - 1];
    return div().text_size(size).font_semibold().line_height(1.25).mt(i ? 24 : 0).mb(16)
      .text_color(b.h === 6 ? t.dim : t.foreground)
      .when(b.h <= 2, e => e.pb(size * 0.3).border_b(1).border_color(t.border))
      .child(h_flex().flex_wrap().items_center().gap(8).when(Boolean(b.center), e => e.justify_center())
        .children((b.imgs ?? []).map(im => this.mdPicture(im, t, cx)))
        .child(mdVisible(b.md.replace(/\s+#+\s*$/, "")).trim()));
  }
  // A fenced code block like GitHub's: a shaded box, the theme's syntax colours (as in View), a copy button.
  mdCode(b, key, t, cx) {
    const lang = b.lang && languageFor(`x.${b.lang}`), path = `x.${b.lang}`;
    const rows = b.code.split("\n").map(line => h_flex().whitespace_nowrap().min_h(MD_FONT * 0.85 * 1.45)
      .children((lang ? editorColors(highlight(line, lang, { ...t, ansi3: t.ansi1, ansi6: t.ansi3 }), t, path) : [{ text: line }])
        .map(sp => div().when(Boolean(sp.color), e => e.text_color(sp.color)).child(sp.text || " "))));
    const copied = this.mdCopied === key;
    return div().relative().mb(16).ml(b.indent ? 24 : 0).rounded(6).bg(mixHex(t.foreground, t.background, 0.05))
      .child(div().id(`files-md-code-${key}`).overflow_x_scrollbar().p(16)
        .font_family(settings().font_family ?? "JetBrains Mono").text_size(MD_FONT * 0.85).children(rows))
      .child(div().id(`files-md-copy-${key}`).absolute().top(8).right(8).size(26).flex().items_center().justify_center().rounded(6)
        .cursor_pointer().text_color(copied ? t.ansi2 : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip(copied ? "Copied" : "Copy").on_click((_e, cx) => { cx.write_to_clipboard(b.code); this.mdCopied = key; cx.notify(); })
        .child(svg("mods/files-copy/copy.svg").size(14)));
  }
  // The rendered view with a cover over it until it is complete: the first frame lays everything out under the
  // cover, so the text and pictures are already in place when it lifts (one redraw, not one per picture).
  mdPane(t, cx) {
    const blocks = this.mdView(this.code ? this.code.value() : this.text, t, cx), req = this.req;
    const hold = this.hold;
    if (this.mdGoto && !hold && !this.pending && blocks.length) {
      const anchor = this.mdGoto; this.mdGoto = null;
      cx.timer.after(50, acx => { if (this.req === req) this.scrollToAnchor(anchor, acx); });
    }
    if (hold) {
      if (!this.holdCap) { this.holdCap = true; cx.timer.after(3000, acx => { if (this.req === req && this.hold) { this.hold = false; acx.notify(); } }); } // a slow picture can't keep it hidden
      if (!this.pending && !this.holdTimer) { this.holdTimer = true; cx.timer.after(150, acx => { this.holdTimer = false; if (this.req === req && this.hold && !this.pending) { this.hold = false; acx.notify(); } }); }
    }
    return v_flex().flex_1().min_w(0).min_h(0).relative()
      .child(div().id("files-md").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.mdScroll).px(24).py(16).text_size(MD_FONT).children(blocks))
      .when(hold, el => el.child(div().absolute().inset_0().flex().items_center().justify_center().bg(t.background).text_color(t.dim).child("Loading…")));
  }
  // A picture file, scaled down to the view's width (the view scrolls when it's taller).
  imageView(t, cx) {
    const file = this.fileError ? false : this.want(this.full(this.req.path), cx);
    return div().id("files-img").flex_1().min_h(0).overflow_y_scrollbar().p(16)
      .child(file ? image(file).max_w_full() : div().text_color(t.dim).child(this.fileError || (file === null ? "Loading image…" : "Cannot show this image")));
  }

  // ---- tab: editing helpers ----

  // Reads the file again every few seconds: untouched in the tab, it reloads; with unsaved edits it only says so.
  // ponytail: a read per 3 s of the one open local file (≤ 400,000 chars) while its tab is on screen.
  checkDisk(cx) {
    const req = this.req;
    if (!req || req.on || this.raster || this.saving || this.checking || this.text === null || this.fileError || !this.shownTab()) return;
    this.checking = true;
    cx.spawn(async cx => {
      try {
        let t = await readTextFile(this.full(req.path), { on: req.on });
        if (this.req !== req || t === null || this.saving || t.includes("\0")) return;
        if (t.length > 400000) t = t.slice(0, 400000) + "\n… (file truncated)";
        if (t === this.text) return;
        if (!this.dirty) this.open(req, cx, { top: this.scrollY, mark: this.mark });
        else if (this.diskChanged !== t) { this.diskChanged = t; this.status = "The file changed on disk · Revert loads that version"; cx.notify(); }
      } catch {}
      finally { this.checking = false; }
    });
  }

  // Revert: asks twice (the second click within 3 s), then loads the file from disk and drops the edits.
  revert(cx) {
    if (!this.confirmRevert) {
      this.confirmRevert = true; cx.notify();
      const req = this.req;
      cx.timer.after(3000, acx => { if (this.req === req && this.confirmRevert) { this.confirmRevert = false; acx.notify(); } });
      return;
    }
    this.confirmRevert = false; this.dirty = false; this.autoGen++;
    this.open(this.req, cx);
  }

  // Go to line (⌘L or Ctrl+G): the line in the middle of the view, the caret at its start.
  openGoto(cx) { if (!(this.code || this.lines) || this.preview) return; this.gotoOpen = true; this.gotoInput.focus(); cx.notify(); }
  goLine(cx) {
    const text = this.code ? this.code.value() : this.text ?? "", all = text.split("\n");
    const n = Math.max(1, Math.min(all.length, parseInt(this.gotoInput.value(), 10) || 1)) - 1;
    if (this.code) { let at = 0; for (let i = 0; i < n; i++) at += all[i].length + 1; this.code.set_selected_range({ start: at, end: at }); this.code.focus(); }
    else if (this.lines) { this.centre = n; this.caret = this.anchor = { line: n, col: 0 }; this.handle.focus(); }
    this.gotoOpen = false; cx.notify();
  }
  gotoRow(t) {
    return h_flex().h(34).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().id("files-goto").h(24).w(160).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_key_down((e, cx) => { if (e.keystroke === "escape") { this.gotoOpen = false; (this.code ?? this.lines) && (this.code ? this.code.focus() : this.handle.focus()); cx.notify(); cx.stop_propagation(); } })
        .child(Input.new(this.gotoInput).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .child(div().text_size(11).text_color(t.dim).child("Enter: go to line"));
  }

  // F12 in the editor on a Python name: its definition (jedi reads the saved file: auto-save keeps it current).
  editorDefinition(cx) {
    const text = this.code.value(), at = this.code.selected_range().start, before = text.slice(0, at).split("\n");
    const line = before.length - 1, lineText = text.split("\n")[line] ?? "", w = wordAt(lineText, before[line].length);
    if (w.start === w.end || /^\d/.test(lineText.slice(w.start, w.end))) { this.status = "No name under the caret"; cx.notify(); return; }
    this.definition({ line, ...w }, cx);
  }

  // ---- tab: find ----

  // Which view a search runs over: the mod's line view, the editor, or the rendered Markdown (null: nothing to search).
  findMode() {
    if (this.raster) return null;
    if (this.preview) return /\.svg$/i.test(this.req.path) || !(this.code || this.lines) ? null : "md";
    return this.code ? "editor" : this.lines ? "lines" : null;
  }
  openFind(cx) {
    if (!this.findMode()) return;
    // A selection (one line) becomes the query; the field shows it.
    const sel = this.code ? this.code.value().slice(this.code.selected_range().start, this.code.selected_range().end) : this.selectedText();
    if (sel && !sel.includes("\n") && sel.length < 200 && sel !== this.find.q) { this.findInput.set_value(sel); this.find.q = sel; this.find.cur = 0; }
    this.find.open = true; this.findInput.focus(); this.runFind(cx, Boolean(this.find.q));
  }
  // Esc or ×: the row hides (its hits go, the query stays for next time) and the keyboard goes back to the view.
  closeFind(cx) {
    this.find.open = false; this.replaceOpen = false; this.find.cur = 0; this.runFind(cx, false);
    if (this.lines && !this.preview) this.handle.focus(); else if (this.code) this.code.focus();
  }
  // Recomputes the hits for the shown view (not from render); jump moves the view to the current one.
  runFind(cx, jump) {
    const f = this.find, mode = this.findMode(), re = findRegex(f.q, f), q = re;
    f.bad = Boolean(f.q) && !re;
    f.mode = mode; f.list = []; f.capped = false; this.fmap = null; this.mdHits = new Set();
    if (f.open && q && mode) {
      let raw = [];
      if (mode === "editor") {
        const text = this.code.value(), starts = [0];
        for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
        f.nLines = starts.length;
        raw = findAll(text, q).map(([s, e]) => { // its line, for the ruler (binary search over line starts)
          let lo = 0, hi = starts.length - 1;
          while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= s) lo = mid; else hi = mid - 1; }
          return { s, e, line: lo };
        });
      }
      else if (mode === "lines") this.lines.forEach((l, line) => { if (raw.length <= FIND_CAP) for (const [start, end] of findAll(l, q)) raw.push({ line, start, end }); });
      else this.mdBlocksOf(this.code ? this.code.value() : this.text).forEach((b, block) => { if (raw.length <= FIND_CAP) for (const [start] of findAll(mdVisible(b.md ?? ""), q)) raw.push({ block, start }); });
      f.capped = raw.length > FIND_CAP; f.list = raw.slice(0, FIND_CAP);
      if (mode === "lines") { this.fmap = new Map(); f.list.forEach((m, k) => { m.k = k; if (!this.fmap.has(m.line)) this.fmap.set(m.line, []); this.fmap.get(m.line).push(m); }); }
      if (mode === "md") this.mdHits = new Set(f.list.map(m => m.block));
      f.cur = Math.min(f.cur, Math.max(0, f.list.length - 1));
    }
    if (jump) this.goFind(cx); else cx.notify();
  }
  stepFind(dir, cx) {
    const f = this.find, n = f.list.length;
    if (!n) return;
    f.cur = (f.cur + dir + n) % n; this.goFind(cx);
  }
  goFind(cx) {
    const f = this.find, m = f.list[f.cur];
    if (m) {
      if (f.mode === "lines") { this.centre = m.line; this.caret = this.anchor = { line: m.line, col: m.start }; }
      else if (f.mode === "editor") this.code.set_selected_range({ start: m.s, end: m.e });
      else if (f.mode === "md") this.mdScroll.scroll_to_item(m.block);
    }
    cx.notify();
  }
  // Replace (editor mode, editable file): the current hit, or every hit (case-insensitive, one edit through set_value).
  replaceOne(cx) {
    const f = this.find, m = f.list[f.cur];
    if (!m || f.mode !== "editor" || !this.editable) return;
    const rv = this.replaceInput.value();
    const re = findRegex(f.q, f);
    if (!re) return;
    // A regular expression may use $1, $& in the replacement: worked out on the hit's own text.
    const one = f.regex ? this.code.value().slice(m.s, m.e).replace(new RegExp(re.source, re.flags.replace("g", "")), rv) : rv;
    this.code.set_selected_range({ start: m.s, end: m.e });
    this.code.replace(one);
    // A replacement that holds the query again would be found again: step past it.
    if (findRegex(f.q, f)?.test(rv)) f.cur++;
    this.runFind(cx, true);
  }
  replaceAll(cx) {
    const f = this.find;
    if (!f.q || !f.list.length || f.mode !== "editor" || !this.editable) return;
    const rv = this.replaceInput.value(), text = this.code.value();
    const re = findRegex(f.q, f);
    if (!re) return;
    this.code.set_value(text.replace(re, f.regex ? rv : () => rv));
    f.cur = 0; this.runFind(cx, false);
  }
  // The hits as ticks down a strip beside the editor (which has no way to mark text): position = line / lines,
  // the current hit stronger; a click goes to the nearest hit. Ticks share a pixel row, so at most `height` are drawn.
  ruler(t) {
    const f = this.find, H = this.rulerH, n = Math.max(1, f.nLines || 1), z = settings().zoom || 1, ticks = new Map();
    f.list.forEach((m, k) => { const y = Math.round((m.line + 0.5) / n * H); ticks.set(y, ticks.get(y) || k === f.cur); });
    return div().id("files-ruler").w(14).h_full().flex_none().relative().bg(t.background).border_l(1).border_color(t.border).cursor_pointer()
      .on_size_change((sz, cx) => { const h = sz.height / z; if (Math.abs(h - this.rulerH) > 1) { this.rulerH = h; cx.notify(); } })
      .on_mouse_down("left", (e, cx) => {
        if (!e.local_position) return;
        const line = e.local_position.y / z / H * n; let best = 0;
        f.list.forEach((m, k) => { if (Math.abs(m.line - line) < Math.abs(f.list[best].line - line)) best = k; });
        f.cur = best; this.goFind(cx);
      })
      .children([...ticks].map(([y, cur]) => div().absolute().left(2).right(2).top(y - (cur ? 2 : 1)).h(cur ? 4 : 2).rounded(1).bg(cur ? t.accent : t.ansi3 + "bb")));
  }
  // The editor, with the strip of hits beside it while a search has hits.
  editorPane(t) {
    return h_flex().flex_1().min_w(0).min_h(0)
      .child(div().flex_1().min_w(0).h_full().relative().child(Editor.new(this.code).absolute().inset_0()))
      .when(this.find.mode === "editor" && this.find.list.length > 0, el => el.child(this.ruler(t)));
  }
  findBar(t) {
    const f = this.find, n = f.list.length;
    const btn = (id, label, tip, act) => div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click((_e, cx) => act(cx)).child(label);
    // Search options (remembered): one joined, bordered group; each cell toggles a flag (active tinted) and searches again.
    const opt = (id, label, tip, flag, first) => div().id(id).w(26).h(20).flex().items_center().justify_center().text_size(11).tooltip(tip)
      .when(!first, e => e.border_l(1).border_color(t.border))
      .text_color(f[flag] ? t.foreground : t.dim).when(Boolean(f[flag]), e => e.bg(t.selected)).when(!f[flag], e => e.cursor_pointer().hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { f[flag] = !f[flag]; try { localStorage.setItem("files-copy.find", JSON.stringify({ case: f.case, word: f.word, regex: f.regex })); } catch {} f.cur = 0; this.runFind(cx, true); }).child(label);
    const options = h_flex().flex_none().rounded(6).border_1().border_color(t.border).overflow_hidden()
      .child(opt("files-find-case", "Aa", "Match case", "case", true)).child(opt("files-find-word", "W", "Whole word", "word")).child(opt("files-find-re", ".*", "Regular expression", "regex"));
    return h_flex().h(34).flex_none().px(14).gap(6).items_center().border_b(1).border_color(t.border)
      .child(div().id("files-find").h(24).flex_1().min_w(80).max_w(360).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_key_down((e, cx) => { if (e.keystroke === "escape") { this.closeFind(cx); cx.stop_propagation(); } })
        .child(Input.new(this.findInput).flex_1().h_full().text_size(12).text_color(t.foreground))
        // Closes the find row: inside the field (as the panel's filter clear), so it isn't read as a second tab close.
        .child(div().id("files-find-close").size(18).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
          .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Close find (Esc)")
          .on_click((_e, cx) => this.closeFind(cx)).child(svg("mods/files-copy/close.svg").size(10))))
      .child(options)
      .child(div().flex_none().text_size(11).text_color(f.bad ? t.ansi1 : t.dim).child(f.bad ? "Invalid regex" : f.q ? (n ? `${f.cur + 1}/${n}${f.capped ? "+" : ""}` : "No results") : ""))
      .child(btn("files-find-prev", "↑", "Previous (⇧Enter)", cx => this.stepFind(-1, cx)))
      .child(btn("files-find-next", "↓", "Next (Enter)", cx => this.stepFind(1, cx)))
      .when(f.mode === "editor" && this.editable, el => el.child(btn("files-replace-toggle", "⇄", "Replace (shows the replace row)", cx => { this.replaceOpen = !this.replaceOpen; cx.notify(); })
        .when(this.replaceOpen, e => e.bg(t.selected).text_color(t.foreground))));
  }
  // The tab on screen if it is a file tab of this mod (else null), asked at the moment of use.
  shownTab() {
    const tab = spaces().find(s => s.active)?.tabs.find(t => t.active);
    return tab && panes().some(p => p.mod === "files-copy" && p.tab === tab.id) ? tab.id : null;
  }

  // This viewer's pane (one per space, reused by the panel): { pane, tab, split } where split = beside other panes.
  myPane() {
    const space = spaces().find(s => s.id === this.space) ?? spaces().find(s => s.active);
    const ids = new Set((space?.tabs ?? []).map(t => t.id));
    const me = panes().find(p => p.mod === "files-copy" && ids.has(p.tab));
    return me ? { pane: me.pane, tab: me.tab, split: panes().some(p => p.tab === me.tab && p.pane !== me.pane), space } : null;
  }

  // Tab ⇄ pane: saves first, opens the same file the other way, closes this one.
  move(cx) {
    const me = this.myPane();
    if (!me) return;
    this.save(cx, (ok, acx) => {
      if (!ok) return;
      const req = { ...this.req, ts: Date.now() };
      if (me.split) {
        setShared(PLACE, "tab");
        run("tab.new", { name: req.path.split("/").pop(), mod: "files-copy", props: req, space: me.space?.id });
        run("pane.close", { pane: me.pane });
        return;
      }
      // Beside a terminal: of the tab the file was opened from, else of the space's first terminal tab.
      const others = (me.space?.tabs ?? []).map(t => t.id).filter(id => id !== me.tab);
      const order = [req.from, ...others].filter(id => id && others.includes(id));
      const target = order.map(id => panes().find(p => p.tab === id && p.terminal)).find(Boolean);
      if (!target) { this.status = "No terminal tab in this space to open beside"; acx.notify(); return; }
      setShared(PLACE, "pane");
      run("tab.select", { id: target.tab });
      run("pane.split", { pane: target.pane, direction: "right", mod: "files-copy", props: req });
      run("tab.close", { id: me.tab, confirmed: true });
    });
  }
  // The replace row under the header: shown by the ⇄ button, only while editing.
  replaceRow(t) {
    const n = this.find.list.length;
    const act = (id, label, tip, run) => div().id(id).flex_none().px(8).h(22).flex().items_center().rounded(5).border_1().border_color(t.border).text_size(11)
      .text_color(n ? t.foreground : t.border).when(n > 0, e => e.cursor_pointer().hover(s => s.bg(t.hover))).tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { if (n) run(cx); }).child(label);
    return h_flex().h(34).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().id("files-replace").h(24).w(260).px(8).flex().items_center().rounded(6).border_1().border_color(t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_key_down((e, cx) => { if (e.keystroke === "escape") { this.replaceOpen = false; cx.notify(); cx.stop_propagation(); } })
        .child(Input.new(this.replaceInput).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .child(act("files-replace-one", "Replace", "Replace the current hit (Enter in the field)", cx => this.replaceOne(cx)))
      .child(act("files-replace-all", "All", "Replace every hit", cx => this.replaceAll(cx)));
  }

  // The mode group in the header (as the find options): the active mode is tinted, an unavailable one dimmed.
  modeGroup(t, path, isSvg) {
    const hasPreview = /\.(md|markdown|svg)$/i.test(path), editing = Boolean(this.code) && !this.preview;
    const cell = (id, icon, tip, on, enabled, act) => div().id(id).h(22).w(28).flex().items_center().justify_center().tooltip(tip)
      .when(id !== "files-mode-first", e => e.border_l(1).border_color(t.border))
      .text_color(on ? t.foreground : enabled ? t.muted : t.border).when(on, e => e.bg(t.selected))
      .when(!on && enabled, e => e.cursor_pointer().hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { if (enabled && !on) act(cx); }).child(svg(`mods/files-copy/${icon}.svg`).size(13));
    const rerun = (cx) => { if (this.find.open) this.runFind(cx, true); else cx.notify(); };
    const cells = [];
    if (hasPreview) cells.push(["files-mode-first", "eye", isSvg ? "Preview: the picture (as saved)" : "Preview: the rendered Markdown (read-only)", this.preview, true, cx => { this.preview = true; rerun(cx); }]);
    cells.push([hasPreview ? "files-mode-view" : "files-mode-first", "file-text", "View: the read-only text (search hits are tinted here)", !this.preview && !this.code, Boolean(this.lines) || (Boolean(this.code) && !this.dirty),
      cx => { this.preview = false; if (this.code) this.showView(cx); else rerun(cx); }]);
    cells.push(["files-mode-edit", "square-pen", "Edit this file (⌘-click definitions are off while editing)", editing, this.editable,
      cx => { if (this.code) { this.preview = false; rerun(cx); } else this.editFile(cx); }]);
    return h_flex().flex_none().rounded(6).border_1().border_color(t.border).overflow_hidden().children(cells.map(c => cell(...c)));
  }

  renderTab(t, cx) {
    const path = this.req.path, py = path.endsWith(".py"), isSvg = /\.svg$/i.test(path);
    // Header buttons are icons (mods/files-copy/<icon>.svg) with a tooltip; on: toggled on (tinted), color: overrides the icon's.
    const button = (id, icon, tip, act, on = false, color = null) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .cursor_pointer().text_color(color ?? (on ? t.foreground : t.muted)).when(on, e => e.bg(t.selected)).hover(s => s.bg(t.hover).text_color(color ?? t.foreground))
      .tooltip(tip).on_click((_e, cx) => act(cx)).child(svg(`mods/files-copy/${icon}.svg`).size(14));
    const me = this.myPane();
    return v_flex().id("files-tab").key_context("FilesCopyTab").on_action("files-copy.find", (_e, cx) => this.openFind(cx)).size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.modifiers.platform && e.key.toLowerCase() === "s" && this.code) { this.save(cx); cx.stop_propagation(); }
        else if ((e.modifiers.platform || e.modifiers.control) && e.key.toLowerCase() === "f" && this.findMode()) { this.openFind(cx); cx.stop_propagation(); }
        // ⌘G / F3: next hit, with Shift previous. ⌘L or Ctrl+G: go to line. F12: definition of the name at the caret (Python, editor).
        else if (((e.modifiers.platform && e.key.toLowerCase() === "g") || e.key === "f3") && this.find.list.length) { this.stepFind(e.modifiers.shift ? -1 : 1, cx); cx.stop_propagation(); }
        else if (((e.modifiers.platform && e.key.toLowerCase() === "l") || (e.modifiers.control && e.key.toLowerCase() === "g")) && (this.code || this.lines)) { this.openGoto(cx); cx.stop_propagation(); }
        else if (e.key === "f12" && this.code && path.endsWith(".py")) { this.editorDefinition(cx); cx.stop_propagation(); }
      })
      .child(h_flex().h(36).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .when(this.back.length > 0 || this.fwd.length > 0, el => el
          .child(div().id("files-back").w(20).text_color(this.back.length ? t.muted : t.border).when(this.back.length > 0, e => e.cursor_pointer())
            .tooltip("Back (⌘[ or Ctrl+-)").on_click((_e, cx) => this.goBack(cx)).child("←"))
          .child(div().id("files-fwd").w(20).text_color(this.fwd.length ? t.muted : t.border).when(this.fwd.length > 0, e => e.cursor_pointer())
            .tooltip("Forward (⌘] or Ctrl+Shift+-)").on_click((_e, cx) => this.goForward(cx)).child("→")))
        // A click on the path copies the file's full path (green for 1.5 s).
        .child(h_flex().flex_1().min_w(0).child(div().id("files-copy-path").min_w(0).truncate().text_size(12).cursor_pointer()
          .text_color(this.copied ? t.ansi2 : t.dim).hover(s => s.text_color(this.copied ? t.ansi2 : t.foreground))
          .tooltip(this.copied ? "Copied" : "Click to copy the full path")
          .on_click((_e, cx) => {
            cx.write_to_clipboard(this.full(path)); this.copied = true; cx.notify();
            cx.timer.after(1500, acx => { this.copied = false; acx.notify(); });
          })
          .child(this.copied ? "Copied" : path + (this.dirty ? " ●" : ""))))
        .when(Boolean(this.findMode()), el => el.child(button("files-find-toggle", "search", "Find in file (⌘F)", cx => this.find.open ? this.closeFind(cx) : this.openFind(cx), this.find.open)))
        .when(this.dirty, el => el.child(button("files-revert", "undo", this.confirmRevert ? "Click again to discard the edits" : "Revert: drop the edits and load the file from disk (click twice)",
          cx => this.revert(cx), this.confirmRevert, this.confirmRevert ? t.ansi1 : null)))
        .when(Boolean(this.code) && this.editable, el => el.child(button("files-auto", "clock", this.autosave ? "Auto-save on: saves 1.5 s after the last edit" : "Auto-save off (click to save 1.5 s after the last edit)",
          cx => { this.autosave = !this.autosave; try { localStorage.setItem("files-copy.autosave", this.autosave ? "1" : "0"); } catch {} if (this.autosave && this.dirty) this.save(cx); cx.notify(); }, this.autosave)))
        .when(Boolean(this.code) && !this.preview && /\.(md|markdown)$/i.test(path), el => el.child(button("files-split", "columns", this.split ? "Hide the rendered Markdown" : "Show the rendered Markdown beside the editor", cx => { this.split = !this.split; cx.notify(); }, this.split)))
        .when(this.dirty, el => el.child(button("files-save", "save", this.saving ? "Saving…" : "Save (⌘S)", cx => this.save(cx), false, t.accent)))
        // One mode group for every file: View (the read-only text), Edit (the editor), and for Markdown and SVG also Preview
        // (rendered / the picture as saved; with unsaved edits as typed). View is off while edits are unsaved.
        .when(Boolean(this.code || this.lines) && !this.raster, el => el.child(this.modeGroup(t, path, isSvg)))
        .when(this.finding, el => el.child(div().id("files-finding").flex_none().text_color(t.accent).tooltip("Finding definition…")
          .child(svg("mods/files-copy/spinner.svg").size(12).spin(900))))
        // The ⌘-click hint shows only while ⌘ is held over a Python view.
        .when(!this.finding && py && !this.code && Boolean(this.cmd), el => el.child(div().flex_none().text_size(11).text_color(t.accent).child("⌘-click: definition")))
        .child(button("files-move", me?.split ? "expand" : "panel-right",
          me?.split ? "Open in its own tab" : "Open beside the terminal", cx => this.move(cx)))
        // Closes this tab or pane (unsaved edits ask first, see close()), always the last thing in the header.
        .child(div().id("files-close").size(26).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.dim)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Close")
          .on_click(() => { if (me?.split) run("pane.close", { pane: me.pane }); else { const tab = this.shownTab(); if (tab) run("tab.close", { id: tab, confirmed: true }); } }).child(svg("mods/files-copy/close.svg").size(12))))
      .when(this.find.open && Boolean(this.findMode()), el => el.child(this.findBar(t)))
      .when(this.gotoOpen && !this.preview && Boolean(this.code || this.lines), el => el.child(this.gotoRow(t)))
      .when(this.replaceOpen && this.find.mode === "editor" && this.editable && !this.preview, el => el.child(this.replaceRow(t)))
      .child(this.raster || (isSvg && this.preview && (this.code || this.lines)) ? this.imageView(t, cx)
        : this.preview && (this.code || this.lines) ? this.mdPane(t, cx)
        // A fixed box (absolute, inset 0) instead of flex sizing: sized by flex the editor grew with its text,
        // so nothing overflowed and the wheel didn't scroll (as with the Changes list).
        : this.split && this.code && /\.(md|markdown)$/i.test(path) ? h_flex().flex_1().min_h(0)
          .child(this.editorPane(t))
          .child(div().w(1).h_full().flex_none().bg(t.border)).child(this.mdPane(t, cx))
        : this.code ? this.editorPane(t)
        : this.lines ? this.codeView(t)
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…"))
      .when(Boolean(this.status), el => el.child(div().flex_none().px(14).py(6).border_t(1).border_color(t.border).text_size(11).text_color(t.dim).truncate().child(this.status)));
  }

  render(cx) {
    setFont();
    const t = theme();
    // Another theme: the cached coloured lines are redone in its colours. The open editor keeps its colours
    // until the file is opened again (its syntax is fixed when it is made).
    const themeKey = [t.foreground, t.dim, t.ansi1, t.ansi2, t.ansi3, t.ansi4, t.ansi5, t.ansi6].join();
    if (themeKey !== this.themeKey) { this.themeKey = themeKey; this.spans = []; }
    if (props()?.unsaved) return this.saveDialog(t);
    if (this.tab) { this.pickRequest(cx); return this.renderTab(t, cx); }
    const k = key();
    if (k !== null && k !== this.context?.key) this.refresh(cx);
    return v_flex().id("files").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
      .child(h_flex().h(42).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        // Files | Search: a segmented switch between the tree and the search in files (search.js).
        .child(h_flex().flex_none().gap(2).ml(-8)
          .children([["files", "folder", "Files", "The file tree", false], ["search", "search", "Search", "Search in files: text in every file under this folder (match case, whole word, regex, Include / Exclude)", true]]
            .map(([id, icon, label, tip, on]) => h_flex().id(`files-mode-${id}`).h(24).px(8).gap(6).items_center().rounded(6).text_size(12)
              .tooltip(tip).when(this.searching === on, el => el.bg(t.selected).text_color(t.foreground).font_semibold())
              .when(this.searching !== on, el => el.cursor_pointer().text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => this.toggleSearch(on, cx)))
              .child(svg(`mods/files-copy/${icon}.svg`).size(13).flex_none()).child(label))))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(12).text_color(t.dim).child(this.root?.split(/[\\/]/).pop() ?? "")))
      .when(this.searching, el => el.child(this.finder.render(cx, cx => this.toggleSearch(false, cx))))
      .when(!this.searching, el => el.child(h_flex().px(8).pt(8).gap(6).flex_none().items_center().child(div().id("files-search").flex_1().min_w(0).h(28).px(8).flex().items_center().rounded(7).border_1().border_color(t.border).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_key_down((e, cx) => {
          if (e.keystroke === "escape") return this.clearFilter(cx);
          if (!this.query || !this.order.length || (e.key !== "up" && e.key !== "down")) return;
          const at = this.order.findIndex(o => o.path === this.cursor), n = this.order.length;
          const next = this.order[at < 0 ? (e.key === "down" ? 0 : n - 1) : (at + (e.key === "down" ? 1 : -1) + n) % n];
          this.cursor = next.path; this.filterScroll.scroll_to_item(next.index); cx.notify();
          cx.stop_propagation();
        })
        .child(Input.new(this.search).flex_1().h_full().text_size(12).text_color(t.foreground))
        .when(Boolean(this.query), el => el.child(div().id("files-search-clear").size(18).flex_none().flex().items_center().justify_center().rounded(4)
          .cursor_pointer().text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Clear filter (Esc)")
          .on_click((_e, cx) => this.clearFilter(cx)).child(svg("mods/files-copy/close.svg").size(10)))))
        // Filter options: dot files and hide masks, in a section under the field.
        .child(div().id("files-settings").size(28).flex_none().flex().items_center().justify_center().rounded(7).border_1().cursor_pointer()
          .border_color(this.masksOpen ? t.input : t.border).hover(s => s.bg(t.hover).text_color(t.foreground))
          .text_color(this.masksOpen || this.hidden || this.masks().length ? t.foreground : t.dim).when(this.masksOpen, el => el.bg(t.hover))
          .tooltip("Filter options")
          .on_click((_e, cx) => { this.masksOpen = !this.masksOpen; if (this.masksOpen) this.masksInput.set_value(this.masks().join(", ")); cx.notify(); })
          .child(svg("mods/files-copy/options.svg").size(14)))))
      // A raised card, so the options don't read as tree rows.
      .when(this.masksOpen && !this.searching, el => el.child(div().px(8).pt(6).flex_none().child(v_flex().p(6).gap(6).rounded(8).border_1().border_color(t.border).bg(t.raised)
        .child(div().id("files-masks-field").h(28).px(8).flex().items_center().gap(6).rounded(7).border_1().border_color(t.border).bg(t.background).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_key_down((e, cx) => { if (e.keystroke === "escape") { this.masksOpen = false; cx.notify(); cx.stop_propagation(); } })
          .child(div().flex_none().text_size(11).text_color(t.dim).child("Exclude"))
          .child(Input.new(this.masksInput).flex_1().h_full().text_size(12).text_color(t.foreground)))
        .child(h_flex().id("files-hidden").h(24).px(6).gap(8).items_center().rounded(5).cursor_pointer().text_size(12).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => { this.hidden = !this.hidden; try { localStorage.setItem("files-copy.hidden", this.hidden ? "1" : "0"); } catch {} cx.notify(); })
          .child(div().size(14).flex_none().flex().items_center().justify_center().rounded(3).border_1().text_size(10)
            .border_color(this.hidden ? t.accent : t.input).when(this.hidden, d => d.bg(t.accent).text_color(t.accent_foreground)).child(this.hidden ? "✓" : ""))
          .child("Show hidden files")))))
      .when(!this.searching, el => el.child(this.query ? this.filterView(t) : v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))));
  }

  clearFilter(cx) { this.search.set_value(""); this.query = ""; this.cursor = null; cx.notify(); }
  // The panel's body: the tree (and its filter) or the search in files, for the panel's folder.
  toggleSearch(on, cx) {
    this.searching = on;
    if (on && this.root) this.finder.show(this.root, this.on, cx); else this.finder.hide();
    cx.notify();
  }

  filterView(t) {
    const note = (text) => div().p(8).text_size(11).text_color(t.dim).child(text);
    if (!this.all) return v_flex().flex_1().child(note(this.error || "Loading file list…"));
    const f = this.filterTree();
    this.order = []; // refilled by filteredRows, in the order shown
    return v_flex().id("files-filtered").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.filterScroll).p(6).children(this.filteredRows(f.root, "", 0, [], t))
      .when(!f.count, el => el.child(note("No matching files")))
      .when(f.limited, el => el.child(note(`First ${MATCHES} matches shown`)))
      .when(this.all.capped, el => el.child(note(`Searched the first ${ALL.toLocaleString("en")} files`)));
  }
}
