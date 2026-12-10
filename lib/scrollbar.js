// Copy of lib/scrollbar.js (files-copy, wb-diff): edit lib/scrollbar.js, then run scripts/sync-lib.
// A scrollbar for a view that scrolls itself (it draws only the rows on screen and keeps its own offset), so it can't
// use Herdr's Scrollbar, which needs a real scroll area. It looks like the built-in editor's (measured): a square 6 px
// thumb, 4 px from the edge, the text colour at 35 % opacity (50 % under the pointer), see-through so the text under it
// stays readable, no track. Drag the thumb, or press beside it to jump there. The mod keeps the drag state.
import { div } from "gpui-kit";

// The thumb colour: the text colour with alpha; a theme colour that isn't #rrggbb falls back to the border colour.
export function thumbColor(t, hot = false) {
  const rgb = /^#[0-9a-f]{6}/i.exec(t.foreground ?? "")?.[0];
  return rgb ? rgb + (hot ? "80" : "59") : t.border;
}

// The bar: a 12 px strip `track` long along `axis` ("y" vertical, "x" horizontal), or null when nothing overflows.
// view: the visible length, total: the content length, offset: how far it is scrolled (all in logical px).
// start(drag, cx): a press on it; drag = { axis, from (window px), offset, per, max }, already at the pressed place
// when the press was beside the thumb. start must redraw (cx.notify()) even when the offset is unchanged: follow()
// attaches the drag handlers in the next render. The caller positions the strip (absolute) and passes the drag to follow().
export function scrollbar({ id, axis, t, track, view, total, offset, z = 1, start }) {
  const max = total - view;
  if (max <= 0 || track <= 40) return null;
  const y = axis === "y", thumb = Math.max(24, track * view / total), per = max / Math.max(1, track - thumb); // content px per thumb px
  const at = Math.max(0, Math.min(max, offset)) / per;
  const strip = div().id(id).cursor_default();
  return (y ? strip.w(12).h(track) : strip.w(track).h(12))
    .on_mouse_down("left", (e, cx) => {
      const p = e.local_position ? (y ? e.local_position.y : e.local_position.x) / z : null;
      const to = p !== null && (p < at || p > at + thumb) ? Math.max(0, Math.min(max, (p - thumb / 2) * per)) : offset;
      start({ axis, from: y ? e.position.y : e.position.x, offset: to, per, max }, cx);
      cx.stop_propagation();
    })
    .child((y ? div().absolute().right(4).top(at).w(6).h(thumb) : div().absolute().bottom(4).left(at).w(thumb).h(6))
      .bg(thumbColor(t)).hover(s => s.bg(thumbColor(t, true))));
}

// Follows a drag anywhere in the window until the button is released (on_mouse_move stops when the pointer leaves
// the element under it). Handlers only while dragging, so nothing runs on every window move otherwise.
// set(offset, cx): the new offset; end(cx): the button was released. A move without the left button held also ends
// it (a release that came before these handlers were attached would otherwise leave the view following the pointer).
export function follow(el, drag, z, set, end) {
  if (!drag) return el;
  return el
    .on_window_mouse_move((e, cx) => {
      if (e.pressed_button !== "left") return end(cx);
      const p = drag.axis === "y" ? e.position.y : e.position.x;
      set(Math.max(0, Math.min(drag.max, drag.offset + (p - drag.from) / z * drag.per)), cx);
    })
    .on_window_mouse_up("left", (_e, cx) => end(cx));
}
