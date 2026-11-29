// Right-click menu on a file or folder: opens it in its default app, or copies its name, relative or full path.
// A popup of this same mod with props { copy: { full, rel, name, opens } }. ↑/↓ move, Enter runs, Esc closes.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { openOverlay, closeOverlay, theme, window, exec, notify } from "herdr";

const ROW = 31;
// The system's "open with the default app" program. Linux: in the background, as xdg-open may wait for the app to exit.
const OPENERS = {
  macos: 'open "$1"',
  linux: 'command -v xdg-open >/dev/null || { echo "xdg-open is not installed" >&2; exit 127; }; xdg-open "$1" >/dev/null 2>&1 &',
};

// This system's key in OPENERS; null where a file can't be opened (another machine's, Windows).
export function opener(on) {
  const platform = window()?.platform;
  return !on && OPENERS[platform] ? platform : null;
}

// Opens a full local path in its default app; a failure posts a notification. Call from a task (cx.spawn).
export async function openExternal(path) {
  const platform = opener();
  if (!platform) return;
  try {
    const r = await exec("sh", ["-c", OPENERS[platform], "files-open", path], { timeout: 10000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `exit code ${r.code}`);
  } catch (e) { notify({ title: "Cannot open the file", body: String(e), level: "error" }); }
}

// root: the folder `path` is relative to; an absolute `path` outside it has no relative form.
// on: the files' machine; another machine's file can't be opened here, so it gets no Open item.
export function copyMenu(root, path, on) {
  const base = String(root ?? "").replace(/\/+$/, "");
  const full = path.startsWith("/") ? path : `${base}/${path}`;
  const rel = full.startsWith(`${base}/`) ? full.slice(base.length + 1) : null;
  const opens = Boolean(opener(on));
  openOverlay({ mod: "files-copy", kind: "popup", width: 220, height: (2 + (rel === null ? 0 : 1) + (opens ? 1 : 0)) * ROW + 12,
    props: { copy: { full, rel, name: full.split("/").pop(), opens } } });
}

export class CopyMenu {
  constructor(p, cx) {
    this.overlay = p.overlay; this.at = 0;
    const { full, rel, name, opens } = p.copy;
    // [label, text to copy or path to open, icon, opens]
    this.items = [
      ...(opens ? [["Open", full, "expand", true]] : []),
      ["Copy name", name, "md-copy"], ["Copy relative path", rel, "md-copy"], ["Copy full path", full, "md-copy"],
    ].filter(([, v]) => v != null);
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  choose(i, cx) {
    const item = this.items[i];
    if (!item) return;
    const [, value, , opens] = item;
    if (!opens) { cx.write_to_clipboard(value); closeOverlay(this.overlay); return; }
    if (this.busy) return;
    this.busy = true;
    // Closed after the program returns: a closed view's task never finishes.
    cx.spawn(async () => { await openExternal(value); closeOverlay(this.overlay); });
  }

  render() {
    const t = theme(), n = this.items.length;
    return v_flex().id("files-copy-menu").track_focus(this.handle).size_full().p(5).bg(t.popover).text_color(t.foreground).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % n;
        else if (e.key === "up") this.at = (this.at + n - 1) % n;
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(this.overlay);
        else return;
        cx.notify();
      })
      .children(this.items.map(([label, value, icon], i) => h_flex().id(`files-copy-${i}`).h(ROW).flex_none().px(8).gap(9).items_center().rounded(7).cursor_pointer()
        .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).tooltip(value)
        .on_click((_e, cx) => this.choose(i, cx))
        .child(svg(`mods/files-copy/${icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(label))));
  }
}
