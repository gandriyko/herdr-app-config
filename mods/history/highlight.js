// Simple per-line syntax highlighter for diff and file rows. The only state carried between lines is an open
// triple-quoted string (Python docstrings): nextOpen() gives it, highlight() takes it.
// Copy of lib/highlight.js (wb-diff, files-copy, prs, history): edit lib/highlight.js, then run scripts/sync-lib.
// Three modes: "code" (C-like, PHP, Python, shell, HCL, SQL...), "markup" (HTML,
// XML, Twig, Vue/PHP templates) and "css" (CSS, SCSS, Less, Stylus).
// Mixed files (vue, php, html) pick per line: a line starting with a tag is markup.
const kw = (s) => new Set(s.split(/\s+/).filter(Boolean));
const CAPS = /^[A-Z][A-Za-z0-9_]*$/;
const NONE = /^$/;

const JS_KW = "if else for while do switch case break continue return function class extends implements interface enum import export from as let var const static public private protected readonly abstract declare namespace module type keyof typeof instanceof in of new delete void yield async await try catch finally throw this super null undefined true false default get set satisfies";
const C_KW = "if else for while do switch case break continue return func function fn def class struct enum protocol extension interface impl trait import export from as let var const static final public private protected internal fileprivate open override init deinit guard defer try catch throw throws async await in is nil null true false self this super new typealias where some any mut pub use mod match loop type package";
const PHP_KW = "abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return static switch throw trait try unset use var while xor yield from true false null self parent mixed void never int float bool string iterable object TRUE FALSE NULL";
const PY_KW = "if elif else for while def class return import from as with try except finally raise pass break continue lambda None True False and or not in is yield async await global nonlocal assert del self";
const SH_KW = "if then else elif fi for while until do done case esac function in echo exit export local return set unset source alias readonly shift trap cd";
const HCL_KW = "resource data variable output module provider locals terraform backend required_providers for_each count depends_on lifecycle dynamic content for in if true false null each var local";
const SQL_KW = "select from where and or not insert into values update set delete create table alter drop index primary key foreign references join left right inner outer on as group by order having limit offset distinct union all null is in like between case when then else end exists default unique constraint begin commit rollback";
const TWIG_KW = "if elseif else endif for endfor in block endblock extends include embed endembed set endset macro endmacro import from with only and or not is defined is_granted true false null apply endapply verbatim endverbatim trans endtrans";

const code = (o) => ({ mode: "code", line: ["//"], block: true, keywords: kw(C_KW), types: CAPS, ...o });
const JS = code({ keywords: kw(JS_KW) });
const PHP = code({ line: ["//", "#"], keywords: kw(PHP_KW), vars: true, ci: true });
// triple: """…""" / '''…''' may span lines and are drawn as docstrings; tick: false, a backtick is no quote.
const PY = code({ line: ["#"], block: false, keywords: kw(PY_KW), triple: true, tick: false });
const SH = code({ line: ["#"], block: false, keywords: kw(SH_KW), types: NONE, vars: true });
const HCL = code({ line: ["#", "//"], keywords: kw(HCL_KW), types: NONE });
const SQL = code({ line: ["--", "#"], keywords: kw(SQL_KW), types: NONE, ci: true });
const DATA = (line) => code({ line, block: false, keywords: kw("true false null yes no on off"), types: NONE });
const YAML = { ...DATA(["#"]), yaml: true };
const ENV = { mode: "env", line: ["#"] };
const MARKUP = { mode: "markup", twig: false };
const TWIG = { mode: "markup", twig: true };
const CSS = { mode: "css", line: [] };
const SCSS = { mode: "css", line: ["//"] };

const LANGS = {
  js: JS, jsx: JS, ts: JS, tsx: JS, mjs: JS, cjs: JS, mts: JS, cts: JS,
  swift: code({}), rs: code({}), go: code({}), java: code({}), kt: code({}), kts: code({}), scala: code({}), dart: code({}),
  c: code({}), h: code({}), cc: code({}), cpp: code({}), hpp: code({}), m: code({}), cs: code({}),
  php: { ...PHP, mixed: true }, phtml: { ...PHP, mixed: true },
  py: PY, rb: code({ line: ["#"], block: false, keywords: kw("def end class module if elsif else unless while until for in do return yield begin rescue ensure raise nil true false self require include extend attr_accessor") }),
  sh: SH, bash: SH, zsh: SH, fish: SH, env: ENV,
  tf: HCL, tfvars: HCL, hcl: HCL,
  sql: SQL,
  json: DATA([]), json5: DATA(["//"]), jsonc: DATA(["//"]), yml: YAML, yaml: YAML, toml: DATA(["#"]), ini: DATA([";", "#"]), neon: DATA(["#"]),
  html: { ...MARKUP, mixed: true, inner: JS }, htm: { ...MARKUP, mixed: true, inner: JS },
  xml: MARKUP, svg: MARKUP, xsd: MARKUP, xlf: MARKUP, plist: MARKUP,
  vue: { ...MARKUP, mixed: true, inner: JS }, svelte: { ...MARKUP, mixed: true, inner: JS },
  twig: TWIG, blade: { ...TWIG, twig: true },
  css: CSS, scss: SCSS, sass: SCSS, less: SCSS, styl: { ...SCSS, mode: "css", stylus: true },
  md: { mode: "md" }, markdown: { mode: "md" },
};
const NAMES = { Dockerfile: code({ line: ["#"], block: false, keywords: kw("FROM RUN CMD COPY ADD ENV ARG WORKDIR EXPOSE ENTRYPOINT USER VOLUME LABEL AS HEALTHCHECK"), types: NONE }), Makefile: SH };

export function languageFor(path) {
  const name = (path || "").split("/").pop() || "";
  if (NAMES[name]) return NAMES[name];
  if (name.startsWith(".env")) return ENV; // .env, .env.local, .env-local, .envrc
  if (name.endsWith(".blade.php")) return { ...TWIG, mixed: true, inner: PHP };
  if (name.endsWith(".html.twig")) return TWIG;
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
  return LANGS[ext] ?? null;
}

// Pieces [{text, color, doc?}] merged when neighbours share a color (and both are, or aren't, a docstring).
function push(out, text, color, doc = false) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.color === color && Boolean(last.doc) === doc) last.text += text;
  else out.push(doc ? { text, color, doc } : { text, color });
}

// Index just past the closing quote `q` at or after i, or -1 when the line ends first.
function closeAt(text, i, q) {
  for (; i < text.length; i++) { if (text[i] === "\\") i++; else if (text.startsWith(q, i)) return i + q.length; }
  return -1;
}

/** The triple quote still open at the end of `text` (null when none), given the one open at its start. */
export function nextOpen(text, lang, open = null) {
  if (!lang?.triple) return null;
  // Most lines hold no triple quote. Walking them all by character took 250 ms on a 4500-line file, over Herdr's render limit.
  if (!text.includes('"""') && !text.includes("'''")) return open;
  let i = 0;
  if (open) { i = closeAt(text, 0, open); if (i < 0) return open; }
  while (i < text.length) {
    const c = text[i];
    if (lang.line.some((m) => text.startsWith(m, i))) return null;
    if (c !== '"' && c !== "'") { i++; continue; }
    const q = c.repeat(3), tri = text.startsWith(q, i), e = closeAt(text, i + (tri ? 3 : 1), tri ? q : c);
    if (e < 0) return tri ? q : null;
    i = e;
  }
  return null;
}

// Splits a line into code and comment segments, skipping markers inside quotes.
function segments(text, lang) {
  const segs = [];
  const trimmed = text.trimStart();
  if (lang.block && (trimmed.startsWith("* ") || trimmed === "*" || trimmed.startsWith("*/") || trimmed.startsWith("/**"))) {
    const end = text.indexOf("*/");
    if (end < 0) return [{ comment: true, text }];
    segs.push({ comment: true, text: text.slice(0, end + 2) });
    text = text.slice(end + 2);
  }
  let quote = null, start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === "\\") i++; else if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'" || (c === "`" && lang.tick !== false)) { quote = c; continue; }
    if (lang.line.some((m) => text.startsWith(m, i))) {
      // "#" as a comment only where it can't be a PHP attribute (#[...]) or a CSS color.
      if (text[i] === "#" && text[i + 1] === "[") continue;
      segs.push({ text: text.slice(start, i) }, { comment: true, text: text.slice(i) });
      return segs;
    }
    if (lang.block && text.startsWith("/*", i)) {
      const end = text.indexOf("*/", i + 2);
      segs.push({ text: text.slice(start, i) });
      const stop = end < 0 ? text.length : end + 2;
      segs.push({ comment: true, text: text.slice(i, stop) });
      start = stop; i = stop - 1;
    }
  }
  segs.push({ text: text.slice(start) });
  return segs;
}

const CODE_TOKEN = /(\s+)|("""(?:[^\\]|\\.)*?(?:"""|$)|'''(?:[^\\]|\\.)*?(?:'''|$)|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`(?:[^`\\]|\\.)*`?)|(\b0x[0-9a-fA-F]+\b|\b\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?\b)|(\$[A-Za-z_][A-Za-z0-9_]*|\$\{[^}]*\}?)|(@[A-Za-z_][\w.]*)|(<\?php|<\?=|\?>)|([A-Za-z_][A-Za-z0-9_]*)|(.)/g;

// A YAML key (after any "- "), up to its colon. A plain key has no spaces or quotes, so a sentence or a command is no key.
// ponytail: lines are read one by one, so a "word: ..." line inside a block scalar (|, >) is coloured as a key too.
const YAML_KEY = /^(\s*(?:-\s+)*)("[^"]*"|'[^']*'|[^\s#"'{}[\],&*!|>%@`][^\s"'{}]*?)(?=\s*:(?:\s|$))/;

function codeLine(text, lang, t, out, open) {
  const key = lang.yaml && t.md_tag && YAML_KEY.exec(text); // coloured only where the theme names the colour, as on GitHub
  if (key) { push(out, key[1], null); out.push({ text: key[2], color: t.md_tag, keep: true }); text = text.slice(key[0].length); }
  if (open && lang.triple) { // the line starts inside a triple-quoted string: up to its close (or all of it) is that string
    const e = closeAt(text, 0, open);
    push(out, e < 0 ? text : text.slice(0, e), t.ansi2, true);
    if (e < 0) return;
    text = text.slice(e);
  }
  for (const seg of segments(text, lang)) {
    if (seg.comment) { push(out, seg.text, t.dim); continue; }
    const s = seg.text;
    CODE_TOKEN.lastIndex = 0;
    let m;
    while ((m = CODE_TOKEN.exec(s))) {
      const [all, ws, str, num, variable, deco, tag, word] = m;
      if (str?.[0] === "`" && lang.tick === false) { push(out, "`", null); CODE_TOKEN.lastIndex = m.index + 1; continue; }
      if (lang.triple && /^("""|''')/.test(str ?? "")) { push(out, all, t.ansi2, true); continue; }
      let color = null;
      if (ws) color = null;
      else if (str) color = t.ansi2;
      else if (num) color = t.ansi3;
      else if (variable) color = lang.vars ? t.ansi1 : null;
      else if (deco) color = t.ansi3;
      else if (tag) color = t.ansi5;
      else if (word) {
        const prev = s[m.index - 1], next = s.slice(CODE_TOKEN.lastIndex).match(/^\s*(\(|:(?!:))/);
        if (lang.keywords.has(word) || (lang.ci && lang.keywords.has(word.toLowerCase()))) color = t.ansi5;
        else if (lang.types.test(word)) color = t.ansi6;
        else if (next?.[1] === "(") color = t.ansi4;
        else if (prev === "." || (prev === ">" && s[m.index - 2] === "-")) color = t.ansi6;
      }
      push(out, all, color);
    }
  }
}

const MARKUP_TOKEN = /(\s+)|(<!--.*?(?:-->|$)|\{#.*?(?:#\}|$))|(<\/?[A-Za-z][\w:.-]*|<!DOCTYPE|<!doctype)|(\/?>)|(\{\{-?|-?\}\}|\{%-?|-?%\})|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|([:@#]?[A-Za-z_][\w:.\-]*(?=\s*=))|(\b\d+(?:\.\d+)?\b)|([A-Za-z_][\w-]*)|(&[a-z#0-9]+;)|(.)/g;

function markupLine(text, lang, t, out) {
  MARKUP_TOKEN.lastIndex = 0;
  let m, twig = false;
  while ((m = MARKUP_TOKEN.exec(text))) {
    const [all, ws, comment, tag, close, delim, str, attr, num, word, entity] = m;
    let color = null;
    if (ws) color = null;
    else if (comment) color = t.dim;
    else if (tag) color = t.ansi4;
    else if (close) color = t.ansi4;
    else if (delim) { color = t.ansi5; twig = delim.includes("{"); }
    else if (str) color = t.ansi2;
    else if (attr) color = t.ansi6;
    else if (num) color = twig ? t.ansi3 : null;
    else if (entity) color = t.ansi3;
    else if (word && twig && lang.twig && TWIG_KW_SET.has(word)) color = t.ansi5;
    else if (word && twig) color = text[MARKUP_TOKEN.lastIndex] === "(" ? t.ansi4 : t.ansi1;
    push(out, all, color);
  }
}
const TWIG_KW_SET = kw(TWIG_KW);

const CSS_TOKEN = /(\s+)|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?)|(#[0-9a-fA-F]{3,8}\b)|(-?\b\d*\.?\d+(?:px|em|rem|%|vh|vw|vmin|vmax|s|ms|deg|fr|ch|ex|pt)?\b)|([$@][\w-]+)|(--[\w-]+)|(!important)|([.#&][\w-]*|::?[\w-]+)|([\w-]+(?=\s*:(?!:)))|([\w-]+(?=\())|([\w-]+)|(.)/g;

function cssLine(text, lang, t, out) {
  const decl = !/[{,]\s*$/.test(text) && /:/.test(text);
  for (const seg of segments(text, { line: lang.line, block: true })) {
    if (seg.comment) { push(out, seg.text, t.dim); continue; }
    const s = seg.text;
    CSS_TOKEN.lastIndex = 0;
    let m;
    while ((m = CSS_TOKEN.exec(s))) {
      const [all, ws, str, hex, num, at, custom, imp, sel, prop, fn] = m;
      let color = null;
      if (ws) color = null;
      else if (str) color = t.ansi2;
      else if (hex || num) color = t.ansi3;
      else if (at) color = t.ansi5;
      else if (custom) color = t.ansi6;
      else if (imp) color = t.ansi1;
      else if (sel) color = decl && sel.startsWith(":") ? null : t.ansi4;
      else if (prop) color = t.ansi6;
      else if (fn) color = t.ansi4;
      else if (lang.stylus && !decl && /^\s*[\w-]+\s+\S/.test(s) && m.index === s.search(/\S/)) color = t.ansi6;
      push(out, all, color);
    }
  }
}

function mdLine(text, t, out) {
  // Bold too where the theme names GitHub's syntax colours.
  if (/^\s*#{1,6}\s/.test(text)) return out.push({ text, color: t.ansi4, keep: true, bold: Boolean(t.md_keyword) });
  if (/^\s*```/.test(text)) return push(out, text, t.dim);
  const item = t.md_variable && /^(\s*)([-*+]|\d+[.)])(?=\s)/.exec(text); // a list marker, where the theme names its colour
  if (item) { push(out, item[1], null); push(out, item[2], t.md_variable); text = text.slice(item[0].length); }
  const re = /(`[^`]*`?)|(\*\*[^*]+\*\*)|(\[[^\]]*\]\([^)]*\))|([^`*[]+|.)/g;
  let m;
  while ((m = re.exec(text))) push(out, m[0], m[1] ? t.ansi2 : m[2] ? t.ansi5 : m[3] ? t.ansi4 : null);
}

// A dotenv line: [export] KEY=value [# comment], coloured by itself, so a stray quote stops at the line's end.
const ENV_LINE = /^(\s*)(export\s+)?([A-Za-z_][\w.-]*)(\s*=)(\s*)(.*)$/;
const ENV_VALUE = /^("(?:[^"\\]|\\.)*"?|'[^']*'?|(?:[^\s]|\s+(?!#|\s))*)(.*)$/;
function envLine(text, t, out) {
  if (/^\s*#/.test(text)) return push(out, text, t.dim);
  const m = ENV_LINE.exec(text);
  if (!m) return push(out, text, null);
  const [, indent, exported, key, eq, gap, rest] = m, [, value, tail] = ENV_VALUE.exec(rest);
  push(out, indent, null); push(out, exported, t.ansi5); push(out, key, t.ansi4); push(out, eq, t.ansi6); push(out, gap, null);
  if (value.startsWith("#") && gap) push(out, value, t.dim);
  else if (/^(-?\d+(\.\d+)?|true|false|null)$/i.test(value)) push(out, value, t.ansi3);
  // $VAR and ${VAR} stand out, except inside single quotes, where they are plain text.
  else for (const part of value.split(value.startsWith("'") ? /(?!)/ : /(\$\{[^}]*\}?|\$[A-Za-z_]\w*)/)) push(out, part, part.startsWith("$") && !value.startsWith("'") ? t.ansi1 : t.ansi2);
  push(out, tail, /^\s*#/.test(tail) ? t.dim : null);
}

/** Returns [{text, color, doc?, bold?, keep?}] for one line; colors are theme-derived. `open`: nextOpen() of the line before. */
export function highlight(text, lang, t, open = null) {
  if (!lang) return [{ text, color: null }];
  const out = [];
  if (lang.mode === "md") mdLine(text, t, out);
  else if (lang.mode === "env") envLine(text, t, out);
  else if (lang.mode === "css") cssLine(text, lang, t, out);
  else if (lang.mode === "markup" && lang.mixed) {
    if (/^\s*<[\/!A-Za-z]/.test(text) || /\{\{|\{%/.test(text)) markupLine(text, lang, t, out);
    else codeLine(text, lang.inner ?? JS, t, out);
  } else if (lang.mode === "markup") markupLine(text, lang, t, out);
  else if (lang.mixed && /^\s*<(?!\?)[\/!A-Za-z]/.test(text)) markupLine(text, { twig: false }, t, out);
  else codeLine(text, lang, t, out, open);
  return out.length ? out : [{ text: text || " ", color: null }];
}

// A theme may name GitHub's own syntax colours (md_comment, md_keyword, md_string, md_constant, md_function, md_tag,
// md_variable: themes/github-*.json): the theme with its ansi colours set to them, for code in `lang` (languageFor()).
// Without them the theme as it is. Markdown: headings, `code` and links in the constant colour, bold as plain text.
export function codePalette(t, lang) {
  if (!t.md_keyword) return t;
  const p = { ...t, ansi1: t.md_constant, ansi2: t.md_string, ansi3: t.md_constant, ansi4: t.md_function, ansi5: t.md_keyword, ansi6: t.md_constant, dim: t.md_comment };
  if (lang?.mode === "md") return { ...p, ansi2: t.md_constant, ansi4: t.md_constant, ansi5: t.foreground };
  return lang?.mode === "markup" ? { ...p, ansi4: t.md_tag } : p;
}

// The editor's colours, all from the theme. Keys it isn't given fall back to its built-in dark palette, whatever the theme,
// so every key is set.
export const editorSyntax = (t) => ({ keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1,
  constant: t.ansi6, operator: t.md_keyword ?? t.ansi6, boolean: t.ansi3, "string.escape": t.ansi6, variable: t.foreground, punctuation: t.foreground,
  // Markdown keys, in the own view's colours (mdLine above)
  heading: t.ansi4, code: t.ansi2, strong: t.ansi5, emphasis: t.ansi5, link: t.ansi4, quote: t.dim, list: t.ansi6 });
// The own view matches the editor (read off screenshots of both views): operators and the words and/or/not/new in its
// operator colour, true/false in its boolean colour, null/None in ansi6, this/self plain, a Capitalised name or a member after "." plain
// unless it is a built-in type or follows `class`. highlight() can't tell those apart, so its pieces are adjusted here.
const BUILTIN_TYPES = new Set(["int", "str", "float", "bool", "list", "dict", "set", "tuple", "bytes", "object", "string", "number", "boolean", "void", "any"]);
const CODE_EXT = /\.(js|jsx|mjs|cjs|ts|tsx|py|go|rs|java|c|h|cpp|hpp|cs|php|rb|kt|swift|sh|zsh|bash)$/i;
export function editorColors(pieces, t, path) {
  const code = CODE_EXT.test(path), typed = /\.(py|ts|tsx)$/i.test(path), out = [];
  const { operator: OP_COLOR, boolean: BOOL_COLOR } = editorSyntax(t);
  let before = "";
  const add = (text, color) => { if (text) out.push({ text, color }); };
  for (const sp of pieces) {
    const w = sp.text.trim();
    if (sp.keep) out.push(sp); // a YAML key or a heading: as highlight() coloured it
    else if (sp.doc) { // a docstring (or its part on this line): quotes plain, text as a comment
      const q = /^("""|''')/.exec(sp.text)?.[0] ?? "", rest = sp.text.slice(q.length), end = /("""|''')$/.exec(rest)?.[0] ?? "";
      add(q, undefined); add(rest.slice(0, rest.length - end.length), t.dim); add(end, undefined);
    }
    else if (/^(true|false|True|False)$/.test(w)) add(sp.text, BOOL_COLOR);
    else if (/^(null|undefined|None|nil)$/.test(w)) add(sp.text, t.ansi6);
    else if (/^(this|self|cls)$/.test(w)) add(sp.text, undefined);
    else if (code && /^(and|or|not|new)$/.test(w)) add(sp.text, OP_COLOR);
    // highlight()'s "type or member" colour, here remapped to ansi3. Names only: numbers share the colour in codePalette().
    else if (sp.color && sp.color === t.ansi3 && /^[A-Za-z_]/.test(w)) {
      add(sp.text, BUILTIN_TYPES.has(w) || (/\bclass\s*$/.test(before) && !before.endsWith(".")) ? t.ansi3 : undefined);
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

/** One line in the editor's colours (Files' view, wb-diff, Markdown code blocks); `open` as for highlight(). */
export const editorHighlight = (text, lang, t, path, open = null) =>
  lang?.mode === "env" ? highlight(text, lang, t) : editorColors(highlight(text, lang, { ...t, ansi3: t.ansi1, ansi6: t.ansi3 }, open), t, path);
