// Cmd-click (Ctrl-click) on a file path in a terminal: a text file opens in the space's file tab, at `path:line:col`
// when given (a `:12-20` range is selected); a binary one with an extension (pictures, PDF, Office, archives, media)
// in its macOS app.
import { spaces, exec } from "herdr";
import { openFile } from "./open.js";

// `:12`, `:12:5`, `:12-20`, `#L12`, `#L12C5-L20` at the end of a path or of the clicked text.
const SUFFIX = /(?::(\d+)(?::(\d+))?(?:-(\d+))?|#L(\d+)(?:C(\d+))?(?:-L?(\d+)(?:C\d+)?)?)/.source;
const IN_PATH = new RegExp(`${SUFFIX}$`), IN_RAW = new RegExp(`${SUFFIX}\\D*$`);

// "<type>; charset=<enc>": charset=binary for non-text content; an empty file (inode/x-empty) stays text; a missing one has no charset.
const mimeOf = async path => (await exec("file", ["-b", "--mime", path]).catch(() => null))?.stdout?.trim() ?? "";

export async function handleLink({ link, source }) {
  if (link.kind !== "file") return "pass";
  // link.path is null for a path Herdr can't find (or another machine's file): read it from the text then.
  let path = link.path?.replace(IN_PATH, "") ?? link.raw.replace(new RegExp(`(?:${SUFFIX})?[^\\w/]*$`), "");
  if (!path) return "pass";
  const relative = !path.startsWith("/");
  if (relative) path = `${source.cwd}/${path}`;
  let mime = await mimeOf(path);
  // Agents write paths from a sub-project's root (`erp/x.py` for `dokkaServerBusiness/erp/x.py`): the repo's file
  // whose path ends with it. ponytail: the first of several matches wins.
  if (!mime.includes("charset=") && relative) {
    const tail = path.slice(source.cwd.length + 1);
    const r = await exec("git", ["ls-files", "--", `:(glob)**/${tail}`], { cwd: source.cwd, timeout: 5000 }).catch(() => null);
    const hit = r?.stdout?.split("\n")[0]?.trim();
    if (hit) { path = `${source.cwd}/${hit}`; mime = await mimeOf(path); }
  }
  // Folders and missing files go to Herdr's usual opener.
  if (!mime.includes("charset=") || mime.startsWith("inode/directory")) return "pass";
  if (mime.endsWith("charset=binary") && !mime.startsWith("inode/x-empty")) {
    // macOS picks the app by the extension; a binary without one (an executable, a PDF named "invoice") is left to Herdr.
    if (!/\/[^/]*\.[A-Za-z0-9]+$/.test(path)) return "pass";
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
    space: source.space, root, on: null, path: path.slice(root.length + 1),
    line: line || null, col: col || null, end: end > line ? end : null, ts: Date.now(), from: source.tab,
  });
  return "handled";
}
