// The stock toast, except that Herdr's own "<agent> finished" follows two layout
// options (Settings > Look), both on by default: `finished_toasts` shows it (off:
// it closes itself as it opens), `finished_sound` plays done.mp3. Herdr's own
// finish sound can't be switched per event, so settings.json points `sounds.done`
// at silent.mp3. Every other notification (errors, an agent that needs you,
// notify() from mods) looks and works as in the stock mod.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme, layoutOptions, settings, playSound } from "herdr";

const DOT = { error: "blocked", warning: "working", success: "done", info: "accent" };

// ponytail: the title is all that marks this toast; if Herdr rewords it, the toast shows again.
const isFinished = (p) => / finished$/.test(p?.title ?? "");

export default class Toast extends View {
  init() {
    const p = props();
    if (!isFinished(p)) return;
    const options = layoutOptions() ?? {};
    if (options.finished_sound === true && settings()?.sounds?.enabled !== false) playSound("mods/toast-copy/done.mp3");
    // Decided once: flipping the option doesn't blank a toast already on screen.
    this.hidden = options.finished_toasts === false;
    if (this.hidden) closeOverlay(p.overlay);
  }

  render(cx) {
    const t = theme();
    const p = props() ?? {};
    if (this.hidden) return div();
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;
    const text = (value) => p.fitHeight
      ? div().child(value)
      : div().truncate().child(typeof value === "string" ? value.split("\n", 1)[0] : value);
    return h_flex()
      .id("toast")
      .when(p.fitHeight, (el) => el.w_full().min_h(70).flex_none().py(12))
      .when(!p.fitHeight, (el) => el.size_full())
      .px(18)
      .gap(12)
      .items_center()
      .bg(t.popover)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(p.icon ? image(p.icon).w(18).h(18).flex_none() : div().size(8).rounded(4).flex_none().bg(t[DOT[p.level] ?? "accent"]))
      .child(
        v_flex()
          .flex_1()
          .overflow_hidden()
          .child(text(login ? `${login[1]} needs a login: run` : p.title ?? "").font_semibold().text_size(13).text_color(t.foreground))
          .when(!login && Boolean(p.body), (el) => el.child(text(p.body).text_size(12).text_color(t.muted)))
          .when(Boolean(login), (el) => el.child(h_flex().gap(8).items_center()
            .child(div().flex_1().min_w(0).truncate().tooltip(command).text_size(12).text_color(t.muted).child(command))
            .child(div().id("toast-login-copy").flex_none().px(6).py(3).rounded(4).bg(t.raised)
              .text_size(12).text_color(t.foreground).cursor_pointer().hover(s => s.bg(t.hover))
              .on_click((_e, cx) => { cx.stop_propagation(); cx.write_to_clipboard(command); this.copied = true; cx.notify(); })
              .child(this.copied ? "Copied" : "Copy")))),
      );
  }
}
