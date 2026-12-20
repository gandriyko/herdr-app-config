// GitHub-like rendered Markdown (source: lib/markdown.js, copied into each mod by scripts/sync-lib).
// TextView draws the running text; blocks it can't draw as GitHub does (headings, code, tables, alerts, <details>,
// rules, pictures) are cut out and drawn here. A mod needs this file, highlight.js and the md-*.svg icons, and the
// programs sh and curl (pictures, cached in data/<mod>/images).
//
// In init(): this.md = new Markdown({ mod, source, relative, refused, scroll })
//   mod       the mod's folder name (icons, picture cache, element ids)
//   size      body text size (default 15; GitHub 16)
//   source    (src) => absolute path or http(s) URL of a picture, or null (default: web pictures only)
//   relative  (path, anchor, cx) => follow a link that is a file path (default: nothing)
//   refused   (url, cx) => a link with another scheme than http(s)/mailto was clicked
//   loaded    (cx) => every queued picture has arrived or failed
//   allow     () => false ignores a link click (e.g. links that open only with ⌘ held)
//   decorate  (textView, md) => textView: marks on one run of text; offsets are in that run's own md
//   scroll    ScrollHandle of the one scrolled document, whose children are view()'s elements (for #anchors)
//   selected  (text|null, cx) => the text selected in one run changed (for a "To agent" button, see pasteToAgent)
// In render(): this.md.element(docKey, text, theme(), cx), or view() for the blocks. reset() on a new document.
// Pictures are fetched only by prefetch(texts, cx) / load(srcs, cx), called when a text arrives or changes from
// init, an event or its task: a task started during render() can stay suspended forever. Render only reads.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { exec, appHome, settings, agents, spaces, run, notify } from "herdr";
import { languageFor, nextOpen, editorHighlight } from "./highlight.js";

// A theme may name GitHub's own colours for rendered Markdown (md_code, md_note…md_caution, md_comment, md_keyword,
// md_string, md_constant, md_function, md_tag: themes/github-*.json); without them the theme's palette draws it.
const codePalette = (t, lang) => !t.md_keyword ? t : { ...t, ansi1: t.md_constant, ansi2: t.md_string, ansi3: t.md_constant,
  ansi4: /^(html|xml|svg|vue|svelte|jinja|twig)$/.test(lang) ? t.md_tag : t.md_function, ansi5: t.md_keyword, ansi6: t.md_constant, dim: t.md_comment };

// a toward b by w (0..1), both "#rrggbb"; a when either isn't.
export function mixHex(a, b, w) {
  const p = (c) => /^#[0-9a-f]{6}/i.test(c) ? [1, 3, 5].map(i => parseInt(c.slice(i, i + 2), 16)) : null, x = p(a), y = p(b);
  return x && y ? "#" + x.map((v, i) => Math.round(v * w + y[i] * (1 - w)).toString(16).padStart(2, "0")).join("") : a;
}

// argv: source (path or http(s) URL), cache folder, base name, extension. Prints the cached file's name.
// The app draws pictures only from its own folder, so each is copied or downloaded there; the newest 300 stay.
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
// HTML comments dropped and multi-line HTML around a picture folded into one <img> outside code fences: <picture> keeps both themes'
// sources (data-dark), <a href><img></a> keeps its target (data-href).
function htmlPrepare(text) {
  const attr = (tag, name) => tag?.match(new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i"))?.[1];
  return text.split(/(^ *(?:```|~~~)[\s\S]*?^ *(?:```|~~~)[ \t]*$)/m).map((part, i) => i % 2 ? part : part
    .replace(/(`[^`\n]*`)|<!--[\s\S]*?-->/g, (_m, code) => code ?? "") // comments are never shown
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
// A line without its `inline code`: a tag written there is text, not HTML.
const noSpans = (line) => line.replace(/(`+)[\s\S]*?\1/g, "");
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
  text = mdPrepare(htmlPrepare(text));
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
    if (!was) html = Math.max(0, html + (noSpans(line).replace(/<(div|p)\b[^>]*\balign\s*=\s*["']?center\b[^>]*>/gi, "").match(/<(details|div|p|table|center|blockquote|ul|ol)\b(?:[^>]*[^/>])?>/gi)?.length ?? 0) - (noSpans(line).match(/<\/(details|div|p|table|center|blockquote|ul|ol)>/gi)?.length ?? 0));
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
      const open = !center && noSpans(line).match(/<(div|p|h[1-6])\b[^>]*\balign\s*=\s*["']?center\b|<(center)\b/i);
      if (open) { flush(); center = { tag: (open[1] ?? open[2]).toLowerCase(), depth: 0 }; apart = true; }
    }
    const tag = !code && !fence && center?.tag;
    // Lines that are only the wrapper's tags (or a link around a picture inside it) draw nothing: leave them out.
    const bare = tag && new RegExp(`^\\s*(<${tag}\\b[^>]*\\balign[^>]*>|</${tag}>|</?a\\b[^>]*>|<center>)\\s*$`, "i").test(line);
    if (!bare) add(line);
    if (!tag) continue;
    center.depth += (noSpans(line).match(new RegExp(`<${tag}\\b`, "gi"))?.length ?? 0) - (noSpans(line).match(new RegExp(`</${tag}>`, "gi"))?.length ?? 0);
    if (center.depth <= 0) { flush(); center = null; apart = true; }
  }
  if (code) endCode(); // an unclosed fence runs to the end, as in CommonMark
  if (rows) endTable();
  if (alert) endAlert();
  if (det) endDetails();
  flush();
  return out;
}

// What a block shows as words: link targets, image sources, tags and markers left out (find hits, column widths).
export const mdVisible = (md) => md.replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>]+>/g, "")
  .replace(/^\s{0,3}(?:#{1,6}|>+|[-*+]|\d+[.)])\s+/gm, "").replace(/[`*~]/g, "").replace(/(^|\W)_+|_+(?=\W|$)/g, "$1");

// Puts text into the input of the shown space's most recently active agent, without Enter: it goes through the
// clipboard (hc send would submit it). A blocked agent is skipped: a paste could answer its dialog.
// `before` runs once an agent is found (a dialog closes itself there).
export function pasteToAgent(text, cx, before) {
  if (!text) return;
  const space = spaces().find(s => s.active)?.id;
  const agent = agents().filter(a => a.space === space && a.status !== "blocked").sort((a, b) => b.seq - a.seq)[0];
  cx.write_to_clipboard(text);
  if (!agent) return notify({ title: "No free agent in this space", body: "The selection is on the clipboard.", level: "warning" });
  before?.();
  run("pane.focus", { terminal: agent.address });
  run("terminal.paste");
}

// Plain text as Markdown that shows exactly it: punctuation escaped (so no markup, no autolinks), a hard break per
// line, and the spaces Markdown would drop (at a line's ends, in an empty line) and tabs as entities, so a copy has them.
const literal = (text) => text.split("\n").map(line => line.replace(/[!-\/:-@[-`{-~]/g, "\\$&")
  .replace(/^ +| +$/g, s => "&#32;".repeat(s.length)).replace(/\t/g, "&#9;") || "&#32;").join("\\\n");

// A code line as one whole-line text per colour, the other colours' characters blanked: [[color, text], …], the
// uncoloured one first. A box per span would round each width up to a pixel and drift away from the selection.
function colorLayers(spans) {
  const layers = new Map([[null, ""]]);
  let blank = "";
  for (const { text, color } of spans) {
    const gap = text.replace(/[^\t]/g, " "), own = color ?? null;
    if (!layers.has(own)) layers.set(own, blank);
    for (const [c, had] of layers) layers.set(c, had + (c === own ? text : gap));
    blank += gap;
  }
  return [...layers];
}

export class Markdown {
  constructor(host) {
    this.host = host; this.size = host.size ?? 15; this.dir = `data/${host.mod}/images`;
    this.imgBusy = false; this.imgQueue = []; this.linkSeq = 0; this.doc = "";
    this.reset();
  }
  // Forgets the document: blocks, pictures (an edited one is copied anew) and opened <details>.
  reset() { this.imgs = new Map(); this.imgQueue.length = 0; this.cache = new Map(); this.open = new Set(); this.copied = null; this.selection = null; }
  // A picture's source as a fetchable path or URL; null when it can't be shown.
  source(src) {
    if (this.host.source) return this.host.source(src);
    return /^https?:\/\//i.test(src) ? src : null;
  }

  // The cached file for a picture (a path under the app folder), false when it can't be had (or was never
  // loaded), null while it's fetched.
  want(src) { return this.imgs.has(src) ? this.imgs.get(src) : false; }
  // Fetches these pictures (paths or URLs), one at a time, in the caller's task.
  load(srcs, cx) {
    for (const src of srcs) {
      if (this.imgs.size >= 200) break; // ponytail: a document with more pictures shows the rest as text
      if (!this.imgs.has(src)) { this.imgs.set(src, null); this.imgQueue.push(src); }
    }
    if (!this.imgBusy && this.imgQueue.length) { this.imgBusy = true; this.fetchImages(cx); }
  }
  // load() for every picture of these texts.
  prefetch(texts, cx) {
    const srcs = [];
    const walk = (blocks) => {
      for (const b of blocks) {
        const imgs = [...(b.imgs ?? []), ...(b.parts ?? []).map(p => p.img).filter(Boolean), ...(b.table?.rows.flat().flatMap(c => c.imgs) ?? [])];
        for (const s of imgs.flatMap(im => [im.src, im.dark])) {
          const src = s && this.source(s);
          if (src) srcs.push(src);
        }
        if (b.blocks) walk(b.blocks);
      }
    };
    for (const text of texts) if (text) walk(mdBlocks(text));
    this.load(srcs, cx);
  }
  fetchImages(cx) {
    cx.spawn(async cx => {
      while (this.imgQueue.length) {
        const src = this.imgQueue.shift();
        let file = false;
        try {
          const r = await exec("sh", ["-c", IMG_SCRIPT, "md-img", src, `${appHome()}/${this.dir}`, fnv(src), extOf(src)], { timeout: 30000 });
          if (r.code === 0 && r.stdout.trim()) file = `${this.dir}/${r.stdout.trim()}`;
        } catch {}
        if (this.imgs.get(src) === null) { this.imgs.set(src, file); cx.notify(); }
      }
      this.imgBusy = false;
      this.host.loaded?.(cx);
    });
  }
  // A picture of a rendered document: its theme's source; with a link, a click follows it.
  mdPicture(im, t, cx) {
    const src = this.source(im.dark && isDark(t.background) ? im.dark : im.src), el = this.picture(src, im.alt, im.width, t, cx, im.href);
    if (!im.href || !src || !this.want(src)) return el; // without a file the words carry the link
    return div().id(`${this.id}-link-${this.linkSeq++}`).max_w_full().cursor_pointer().tooltip(im.href)
      .on_click((_e, cx) => this.openLink(im.href, cx)).child(el);
  }
  // Web and mail links go to the system, #anchors scroll (with a scroll handle); other paths are the host's.
  openLink(url, cx) {
    if (this.host.allow && !this.host.allow()) return;
    url = url.replace(/^file:\/\/(localhost)?/i, "");
    if (/^https?:\/\//i.test(url)) return cx.open_url(url);
    if (/^mailto:/i.test(url)) return void exec("open", [url]).catch(() => {});
    if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return this.host.refused?.(url, cx); // no other scheme goes to the system
    let [path, anchor] = url.split("#");
    try { path = decodeURIComponent(path.split("?")[0]); anchor = anchor && decodeURIComponent(anchor); } catch {}
    if (!path) return this.scrollToAnchor(anchor, cx);
    this.host.relative?.(path, anchor || null, cx);
  }
  scrollToAnchor(anchor, cx) {
    if (!anchor || !this.host.scroll) return;
    const seen = new Map();
    const i = (this.cache.get(this.doc)?.blocks ?? []).findIndex(b => {
      if (!b.h) return false;
      const base = slug(mdVisible(b.md.replace(/\s+#+\s*$/, ""))), n = seen.get(base) ?? 0;
      seen.set(base, n + 1);
      return (n ? `${base}-${n}` : base) === anchor.toLowerCase();
    });
    if (i >= 0) { this.host.scroll.scroll_to_item(i); cx.notify(); }
  }
  mdText(id, md) {
    const view = this.selectable(id, md).on_link_click((url, cx) => this.openLink(url, cx));
    return this.host.decorate ? this.host.decorate(view, md) : view;
  }
  // Text as it is (a heading's words, code), selectable like the rest. TextView takes the theme's text colour, not its
  // parent's: set another one on it.
  plainText(id, text) { return this.selectable(id, literal(text)); }
  selectable(id, md) {
    const view = TextView.markdown(id, md).selectable(true);
    // A selection goes to the clipboard when the mouse is released, as in terminals (the same setting turns it off).
    // Each run of text is its own view: only the one that reported the selection may clear it.
    view.on_selection_change((s, cx) => {
      if (s?.text && settings().copy_on_select !== false) cx.write_to_clipboard(s.text);
      if (!this.host.selected) return;
      if (s?.text) this.selection = { id, text: s.text };
      else if (this.selection?.id === id) this.selection = null;
      else return;
      this.host.selected(this.selection?.text ?? null, cx);
    });
    return view;
  }
  // Without a file: its words, selectable; a link is TextView's own, so that selecting them doesn't follow it.
  picture(src, alt, width, t, cx, href) {
    const file = src ? this.want(src) : false;
    if (file) return image(file).max_w_full().when(Boolean(width), e => e.w(width));
    const words = literal(`[${alt || "image"}${file === null ? " …" : ""}]`), id = `${this.id}-alt-${this.linkSeq++}`;
    return div().max_w_full().text_size(12).child(this.selectable(id, href ? `[${words}](<${href.replace(/[<>\s]/g, encodeURIComponent)}>)` : words)
      .text_color(t.dim).on_link_click((url, cx) => this.openLink(url, cx)));
  }
  // The blocks of one document, cached by its key and text.
  blocks(doc, text) {
    let c = this.cache.get(doc);
    if (c?.text !== text) {
      c = { text, blocks: mdBlocks(text) };
      this.cache.delete(doc); this.cache.set(doc, c);
      // ponytail: more than any one view shows (a PR: 100 threads × 30 comments); under a smaller cap every render re-parses all.
      if (this.cache.size > 4000) this.cache.delete(this.cache.keys().next().value);
    }
    return c.blocks;
  }
  // One element per top-level block. `current`: the block with the current find hit (its <details> open).
  view(doc, text, t, cx, current) {
    const blocks = this.blocks(doc, text);
    this.doc = doc; this.id = `${this.host.mod}-md-${doc}`; this.linkSeq = 0;
    return blocks.map((b, i) => this.mdBlock(b, i, `${i}`, this.id, t, cx, i === current));
  }
  // A whole document as one column.
  element(doc, text, t, cx) {
    // The last block's margin is taken back, as GitHub does for a comment's last element.
    return v_flex().w_full().min_w_0().mb(-12).text_size(this.size).children(this.view(doc, text, t, cx));
  }
  // One block; `key` is unique through nesting (alerts and <details> hold blocks), `hit`: the current find hit is inside.
  mdBlock(b, i, key, id, t, cx, hit) {
    const children = () => b.blocks.map((c, j) => this.mdBlock(c, j, `${key}.${j}`, id, t, cx, hit));
    let el = b.hr ? div().h(3).my(24).bg(t.border)
      : b.table ? this.mdTable(b, key, id, t, cx)
      : b.alert ? this.mdAlert(b, `${id}-${key}`, t, children())
      : b.details !== undefined ? this.mdDetails(b, `${this.doc}:${key}`, t, cx, hit, children)
      : b.h ? this.mdHeading(b, i, `${id}-${key}`, t, cx)
      : b.code !== undefined ? this.mdCode(b, `${this.doc}:${key}`, `${id}-${key}`, t, cx)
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
    const { align, rows, widths } = b.table, stripe = t.md_code ?? mixHex(t.foreground, t.background, 0.05);
    const cell = (c, r, i) => {
      const side = align[i] ?? (r ? "left" : "center"), words = c.rest.trim();
      return div().w(Math.round(widths[i] * this.size / 15)).min_w_0().px(13).py(6).border_r(1).border_b(1).border_color(t.border)
        .when(widths[i] <= 160, e => e.flex_shrink_0())
        .when(!r, e => e.font_semibold())
        .flex().flex_wrap().items_center().gap(8)
        .when(side === "center", e => e.justify_center()).when(side === "right", e => e.justify_end())
        .children(c.imgs.map(im => this.mdPicture(im, t, cx)))
        .when(Boolean(words), e => e.child(div().max_w_full().child(this.mdText(`${id}-${key}-${r}-${i}`, words))));
    };
    // Wider than the view (many narrow columns): it scrolls sideways, as on GitHub.
    return div().mb(16).child(div().id(`${id}-table-${key}`).overflow_x_scrollbar().child(div().flex().when(Boolean(b.center), e => e.justify_center())
      .child(v_flex().max_w_full().border_t(1).border_l(1).border_color(t.border)
        .children(rows.map((row, r) => div().flex().when(r > 0 && r % 2 === 0, e => e.bg(stripe))
          .children(row.map((c, i) => cell(c, r, i))))))));
  }
  // A GitHub alert: a coloured bar and title with an icon over the quoted text.
  mdAlert(b, id, t, children) {
    const color = t[`md_${b.alert}`] ?? { note: t.ansi4, tip: t.ansi2, important: t.ansi5, warning: t.ansi3, caution: t.ansi1 }[b.alert];
    return div().mb(16).pl(16).pt(8).border_l(4).border_color(color)
      .child(h_flex().items_center().gap(8).mb(8).text_color(color).font_semibold()
        .child(svg(`mods/${this.host.mod}/md-alert-${b.alert}.svg`).size(16))
        .child(div().child(this.plainText(`${id}-title`, b.alert[0].toUpperCase() + b.alert.slice(1)).text_color(color))))
      .children(children);
  }
  // <details>: collapsed unless `open`, a click on the summary toggles it; a current find hit inside opens it.
  mdDetails(b, key, t, cx, hit, children) {
    const open = hit || this.open.has(key) !== b.open;
    return div().mb(16)
      .child(h_flex().id(`${this.host.mod}-md-details-${key}`).items_center().gap(6).mb(open ? 8 : 0).cursor_pointer()
        .on_click((_e, cx) => { if (!this.open.delete(key)) this.open.add(key); cx.notify(); })
        .child(svg(`mods/${this.host.mod}/md-chevron-${open ? "down" : "right"}.svg`).size(14).text_color(t.muted))
        .child(b.details))
      .when(open, e => e.child(div().pl(20).children(children())));
  }
  // A heading as github-markdown-css draws it: 2 / 1.5 / 1.25 / 1 / 0.875 / 0.85 em of the body text, semibold,
  // 24 px above and 16 below, h1 and h2 underlined, h6 dimmed. Inline markup shows as plain words.
  mdHeading(b, i, id, t, cx) {
    const color = b.h === 6 ? t.dim : t.foreground, size = this.size * [2, 1.5, 1.25, 1, 0.875, 0.85][b.h - 1];
    return div().text_size(size).font_semibold().line_height(1.25).mt(i ? 24 : 0).mb(16)
      .when(b.h <= 2, e => e.pb(size * 0.3).border_b(1).border_color(t.border))
      .child(h_flex().flex_wrap().items_center().gap(8).when(Boolean(b.center), e => e.justify_center())
        .children((b.imgs ?? []).map(im => this.mdPicture(im, t, cx)))
        .child(div().max_w_full().child(this.plainText(id, mdVisible(b.md.replace(/\s+#+\s*$/, "")).trim()).text_color(color))));
  }
  // A fenced code block like GitHub's: a shaded box, the theme's syntax colours (as in View), a copy button.
  // TextView has one colour for all its text, so it lies transparent under the coloured rows: it takes the mouse and
  // paints the selection. Both must keep the same font, size and line height.
  mdCode(b, key, id, t, cx) {
    const lang = b.lang && languageFor(`x.${b.lang}`), path = `x.${b.lang}`, p = codePalette(t, b.lang), row = Math.round(this.size * 0.85 * 1.45);
    let open = null; // a docstring that runs over lines
    const rows = b.code.split("\n").map(line => {
      const at = open;
      open = nextOpen(line, lang, at);
      const spans = lang ? editorHighlight(line, lang, p, path, at) : [{ text: line }];
      // ponytail: a glyph the code font may lack (emoji, CJK) isn't one space wide: such a line is drawn span by span,
      // and its selection is off by a pixel or so per span.
      if (!/^[\t -~\u00a0-\u02ff\u0370-\u0482\u048a-\u052f]*$/.test(line)) return h_flex().whitespace_nowrap().h(row)
        .children(spans.map(sp => div().when(Boolean(sp.color), e => e.text_color(sp.color)).child(sp.text || " ")));
      return div().relative().whitespace_nowrap().h(row).children(colorLayers(spans).map(([color, text], i) =>
        div().when(i > 0, e => e.absolute().top(0).left(0)).when(Boolean(color), e => e.text_color(color)).child(text || " ")));
    });
    const copied = this.copied === key;
    return div().relative().mb(16).ml(b.indent ? 24 : 0).rounded(6).bg(t.md_code ?? mixHex(t.foreground, t.background, 0.05))
      .child(div().id(`${this.host.mod}-md-code-${key}`).overflow_x_scrollbar().p(16)
        .font_family(settings().font_family ?? "JetBrains Mono").text_size(this.size * 0.85).line_height(`${row}px`)
        .child(div().relative()
          .child(div().absolute().inset_0().whitespace_nowrap().child(this.plainText(id, b.code).text_color("#00000000")))
          .children(rows)))
      .child(div().id(`${this.host.mod}-md-copy-${key}`).absolute().top(8).right(8).size(26).flex().items_center().justify_center().rounded(6)
        .cursor_pointer().text_color(copied ? t.ansi2 : t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
        .tooltip(copied ? "Copied" : "Copy").on_click((_e, cx) => { cx.write_to_clipboard(b.code); this.copied = key; cx.notify(); })
        .child(svg(`mods/${this.host.mod}/md-copy.svg`).size(14)));
  }
}
