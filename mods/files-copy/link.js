// Cmd-click (Ctrl-click) on a file path in a terminal: a text file opens in the space's file tab, at `path:line:col`
// when given (a `:12-20` range is selected); a binary one with an extension (pictures, PDF, Office, archives, media)
// in its macOS app. A ⌘-double-click reveals the file or folder in Finder. In a terminal on another machine the path is
// that machine's: its text files open read-only, the rest isn't opened here.
import { spaces, exec, window } from "herdr";
import { openFile } from "./open.js";

// `:12`, `:12:5`, `:12-20`, `#L12`, `#L12C5-L20` at the end of a path or of the clicked text.
const SUFFIX = /(?::(\d+)(?::(\d+))?(?:-(\d+))?|#L(\d+)(?:C(\d+))?(?:-L?(\d+)(?:C\d+)?)?)/.source;
const IN_PATH = new RegExp(`${SUFFIX}$`), IN_RAW = new RegExp(`${SUFFIX}\\D*$`);

// "<type>; charset=<enc>": charset=binary for non-text content; an empty file (inode/x-empty) stays text; a missing one has no charset.
const mimeOf = async (path, on) => (await exec("file", ["-b", "--mime", path], { on, timeout: 10000 }).catch(() => null))?.stdout?.trim() ?? "";

// A PDF with only ASCII bytes (uncompressed streams) is "application/pdf; charset=us-ascii": its type, not its
// charset, says that no text view fits it. The same for pictures (not SVG), media, fonts and archives.
const BINARY_TYPE = /^(?:application\/(?:pdf|zip|gzip|x-(?:7z-compressed|rar|tar|bzip2|xz))|image\/(?!svg)|audio\/|video\/|font\/)/;
const isBinary = mime => (mime.endsWith("charset=binary") && !mime.startsWith("inode/x-empty")) || BINARY_TYPE.test(mime);

// ⌘-double-click reveals the file in Finder. Herdr gives the handler no modifiers and drops the link under Shift or
// Option, but it calls the handler for each click: a second click on the same link within DOUBLE ms is the double.
const DOUBLE = 400, LAST = "files-copy.linkClick"; // localStorage: { ts, raw } of the last click
const lastClick = () => { try { return JSON.parse(localStorage.getItem(LAST) ?? "{}"); } catch { return {}; } };

export async function handleLink({ link, source }) {
  if (link.kind !== "file") return "pass";
  const ts = Date.now(), prev = lastClick();
  const double = prev.raw === link.raw && ts - prev.ts < DOUBLE;
  localStorage.setItem(LAST, JSON.stringify(double ? {} : { ts, raw: link.raw }));
  // link.path is null for a path Herdr can't find (or another machine's file): read it from the text then.
  let path = link.path?.replace(IN_PATH, "") ?? link.raw.replace(new RegExp(`(?:${SUFFIX})?[^\\w/]*$`), "");
  if (!path) return "pass";
  // Never this computer's file for another machine's path: the same path may exist on both.
  const on = source.machine ?? null;
  if (on && path.startsWith("~/")) {
    const home = (await exec("sh", ["-c", 'printf %s "$HOME"'], { on, timeout: 10000 }).catch(() => null))?.stdout;
    if (!home) return "pass";
    path = home + path.slice(1);
  }
  const relative = !path.startsWith("/");
  if (relative && !source.cwd) return "pass";
  if (relative) path = `${source.cwd}/${path}`;
  let mime = await mimeOf(path, on);
  // Agents write paths from a sub-project's root (`erp/x.py` for `dokkaServerBusiness/erp/x.py`): the repo's file
  // whose path ends with it. ponytail: the first of several matches wins.
  if (!mime.includes("charset=") && relative) {
    const tail = path.slice(source.cwd.length + 1);
    const r = await exec("git", ["ls-files", "--", `:(glob)**/${tail}`], { cwd: source.cwd, on, timeout: 5000 }).catch(() => null);
    const hit = r?.stdout?.split("\n")[0]?.trim();
    if (hit) { path = `${source.cwd}/${hit}`; mime = await mimeOf(path, on); }
  }
  // The double's second click: the first one already opened a text file's tab, a binary one waits below.
  if (double && mime.includes("charset=") && !on && window()?.platform === "macos") {
    await exec("open", ["-R", path]);
    return "handled";
  }
  // Folders and missing files go to Herdr's usual opener.
  if (!mime.includes("charset=") || mime.startsWith("inode/directory")) return "pass";
  if (isBinary(mime)) {
    if (on) return "pass"; // the apps here can't open another machine's file
    // macOS picks the app by the extension; a binary without one (an executable, a PDF named "invoice") is left to Herdr.
    if (!/\/[^/]*\.[A-Za-z0-9]+$/.test(path)) return "pass";
    // Wait out a second click, so a video doesn't start playing when Finder is wanted. ponytail: +DOUBLE ms per ⌘-click on a binary.
    const left = DOUBLE - (Date.now() - ts);
    if (left > 0) await exec("sleep", [String(left / 1000)]);
    if (lastClick().ts !== ts) return "handled";
    await exec("open", [path]);
    return "handled";
  }
  // Herdr parses a plain suffix itself (link.line, link.column); ranges and #L anchors are read from the text.
  const pos = IN_RAW.exec(link.raw);
  const line = link.line ?? Number(pos?.[1] ?? pos?.[4] ?? 0), col = link.column ?? Number(pos?.[2] ?? pos?.[5] ?? 0);
  const end = Number(pos?.[3] ?? pos?.[6] ?? 0);
  // Root: the space's folder when the file is inside it (go-to-definition searches the project), else the terminal's cwd.
  const folder = spaces().find(s => s.id === source.space)?.folder;
  const root = [folder, source.cwd].find(r => r && path.startsWith(r + "/")) ?? path.replace(/\/[^/]*$/, "");
  openFile({
    space: source.space, root, on, path: path.slice(root.length + 1),
    line: line || null, col: col || null, end: end > line ? end : null, ts: Date.now(), from: source.tab,
  });
  return "handled";
}
