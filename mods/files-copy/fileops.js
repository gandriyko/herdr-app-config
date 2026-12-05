// New File / Folder, Rename and Move to Trash from the right-click menu (copy.js): a dialog of this mod with props { fileop }, and the
// shared record of what changed, read by the panel and the file tab.
import { div } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { openOverlay, closeOverlay, theme, exec, shared, setShared, notify } from "herdr";

// [{ on, from, to (null: moved to the Trash), ts } | { on, made, dir, ts }], full paths; the last 20, so a hidden viewer
// misses none.
const CHANGED = "files-copy.changed";
export const changesSince = ts => (shared(CHANGED) ?? []).filter(c => c.ts > ts);
// The path after change c: undefined when c doesn't touch it, null when it went to the Trash.
export function moved(full, c) {
  if (!c.from || full !== c.from && !full.startsWith(`${c.from}/`)) return undefined;
  return c.to === null ? null : c.to + full.slice(c.from.length);
}

// Exit 17: the target exists. $3 = 1: only the letter case differs; on a case-insensitive disk the "existing" target
// is the file itself, and mv needs a step through another name.
const RENAME = `if [ -e "$2" ] || [ -L "$2" ]; then
  [ "$3" = 1 ] && [ "$1" -ef "$2" ] || exit 17
  tmp="$1.renaming-$$"; mv "$1" "$tmp" && { mv "$tmp" "$2" || { mv "$tmp" "$1"; exit 1; }; }
else mv "$1" "$2"; fi`;
// A new empty file ($2 = f) or folder (d); exit 17: the name is taken.
const MAKE = `if [ -e "$1" ] || [ -L "$1" ]; then exit 17; fi
if [ "$2" = d ]; then mkdir "$1"; else set -C; : > "$1"; fi`;
// $1 copied beside itself as "$2 copy$3", else "$2 copy 2$3", …; prints the new path. Links are copied as links.
const DUPLICATE = `n=1; t="$2 copy$3"
while [ -e "$t" ] || [ -L "$t" ]; do n=$((n+1)); t="$2 copy $n$3"; done
cp -R "$1" "$t" && printf %s "$t"`;
// The system's Trash (macOS 15+ has trash, Linux gio or trash-cli); never rm.
const TRASH = `if command -v trash >/dev/null 2>&1; then trash "$1"; elif command -v gio >/dev/null 2>&1; then gio trash "$1"
else echo "No trash program (trash or gio)" >&2; exit 127; fi`;

// op: { kind: "newfile" | "newfolder" | "rename" | "delete", full, name, dir, on }; for a new one, full is its folder.
export function openFileDialog(op) {
  openOverlay({ mod: "files-copy", kind: "dialog", width: 440, height: op.kind === "delete" ? 160 : 200, props: { fileop: op } });
}

// The new records go to the panel and the file tab.
const record = change => setShared(CHANGED, [...(shared(CHANGED) ?? []).slice(-19), { ...change, ts: Date.now() }]);

// Copies a file or folder beside itself, no dialog; a failure posts a notification. Call from a task.
export async function duplicate({ full, name, dir, on }) {
  const dot = dir ? -1 : name.lastIndexOf("."), ext = dot > 0 ? name.slice(dot) : "";
  try {
    const r = await exec("sh", ["-c", DUPLICATE, "files-duplicate", full, full.slice(0, full.length - ext.length), ext], { on, timeout: 60000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `exit code ${r.code}`);
    record({ on, made: r.stdout, dir });
  } catch (e) { notify({ title: "Cannot duplicate", body: String(e), level: "error" }); }
}

export class FileDialog {
  constructor(p, dictation, cx) {
    this.overlay = p.overlay; this.op = p.fileop; this.busy = false; this.error = null;
    this.handle = cx.focus_handle();
    if (this.op.kind === "delete") { this.handle.focus(); return; }
    const { name, dir } = this.op, dot = name.lastIndexOf(".");
    this.input = dictation.input({ value: name });
    this.input.set_selected_range({ start: 0, end: !dir && dot > 0 ? dot : name.length });
    this.input.on("change", (_e, cx) => { this.error = null; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.submit(cx));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
  }

  submit(cx) {
    if (this.busy) return;
    const { kind, full, name, on } = this.op;
    let args = ["-c", TRASH, "files-trash", full], change = { on, from: full, to: null };
    if (kind !== "delete") {
      const next = this.input.value();
      if (kind === "rename" && next === name) return closeOverlay(this.overlay);
      if (!next.trim() || next === "." || next === ".." || next.includes("/")) { this.error = "Not a valid name (no “/”, not empty)"; return cx.notify(); }
      if (kind === "rename") {
        const to = full.slice(0, full.length - name.length) + next;
        args = ["-c", RENAME, "files-rename", full, to, next.toLowerCase() === name.toLowerCase() ? "1" : "0"];
        change = { on, from: full, to };
      } else {
        const made = `${full.replace(/\/+$/, "")}/${next}`, dir = kind === "newfolder";
        args = ["-c", MAKE, "files-new", made, dir ? "d" : "f"];
        change = { on, made, dir };
      }
    }
    this.busy = true; this.error = null; cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await exec("sh", args, { on, timeout: 20000 });
        if (r.code === 17) throw new Error("A file or folder with this name already exists");
        if (r.code !== 0) throw new Error(r.stderr.trim() || `exit code ${r.code}`);
        record(change);
        closeOverlay(this.overlay);
        return;
      } catch (e) { this.error = String(e.message ?? e); }
      this.busy = false; cx.notify();
    });
  }

  render() {
    const t = theme(), { kind, full, name, dir } = this.op, named = kind !== "delete";
    const what = kind === "newfolder" ? "folder" : "file";
    const title = !named ? `Move ${name} to the Trash?` : kind === "rename" ? `Rename ${name}` : `New ${what} in ${full.split("/").pop()}`;
    const ok = !named ? "Move to Trash" : kind === "rename" ? "Rename" : "Create";
    const btn = (id, label, color, act) => h_flex().id(id).h(30).px(14).items_center().rounded(7).border_1().cursor_pointer()
      .border_color(color ?? t.border).when(Boolean(color), el => el.bg(color).text_color(t.background))
      .hover(s => s.opacity(0.88)).on_click((_e, cx) => act(cx)).child(label);
    return v_flex().id("files-fileop").track_focus(this.handle).size_full().p(16).gap(10).bg(t.background).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { closeOverlay(this.overlay); cx.stop_propagation(); }
        else if (e.key === "enter" && !named) { this.submit(cx); cx.stop_propagation(); }
      })
      .child(div().font_semibold().text_size(14).truncate().child(title))
      .child(div().text_size(12).text_color(t.dim).truncate().child(!named && dir ? `${full} and everything inside it` : full))
      .when(named, el => el.child(div().h(32).flex_none().px(8).flex().items_center().rounded(7).border_1().border_color(t.accent)
        .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground))))
      .when(Boolean(this.error), el => el.child(div().text_size(12).text_color(t.ansi1).truncate().tooltip(this.error ?? "").child(this.error ?? "")))
      .child(h_flex().flex_1().items_end().justify_end().gap(8)
        .child(btn("files-fileop-cancel", "Cancel", null, () => closeOverlay(this.overlay)))
        .child(btn("files-fileop-ok", this.busy ? "Working…" : ok, named ? t.accent : t.ansi1, cx => this.submit(cx))));
  }
}
