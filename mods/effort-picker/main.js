import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, exec, focused, notify, openOverlay, props, terminals, theme } from "herdr";

const levels = [
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "XHigh"],
  ["max", "Max"],
];

const clients = {
  codex: { name: "Codex", command: level => `/model --reasoning=${level}` },
  claude: { name: "Claude Code", command: level => `/effort ${level}` },
};

const unavailable = "Try again when the agent is ready for input.";

function ready(terminal) {
  return terminal?.status === "idle" || terminal?.status === "done";
}

export default class EffortPicker extends View {
  init(_props, cx) {
    const { overlay, send } = props() ?? {};
    this.overlay = overlay;
    this.background = send;
    if (send) {
      cx.spawn(async () => {
        try {
          await this.send(send);
        } finally {
          closeOverlay(overlay);
        }
      });
      return;
    }
    const focus = focused();
    const address = focus?.shown ?? focus?.terminal;
    this.target = address ? terminals().find(terminal => terminal.address === address) : null;
    this.client = Object.hasOwn(clients, this.target?.program?.key)
      ? clients[this.target.program.key]
      : null;
    this.picked = false;
    this.selected = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  pick(level) {
    if (!this.client || this.picked) return;
    this.picked = true;
    // The picker is removed immediately. A separate frameless view owns the pending request.
    const send = { address: this.target.address, program: this.target.program.key, level };
    openOverlay({
      layout: { id: "send-effort", type: "block", content: { mod: "effort-picker", props: { send } } },
      kind: "window",
      frame: "none",
      width: 1,
      height: 1,
      at: { x: 0, y: 0 },
    });
    closeOverlay(this.overlay);
  }

  async send({ address, program, level }) {
    const warn = body => notify({ title: "Effort", body, level: "warning" });
    const current = terminals().find(terminal => terminal.address === address);
    if (current?.program?.key !== program) {
      warn("The original agent is no longer in this terminal.");
      return;
    }
    if (!ready(current)) {
      warn(unavailable);
      return;
    }

    try {
      const args = [address, clients[program].command(level)];
      // Herdr Core reports done as a distinct ready state and --if accepts only idle or working.
      const options = { timeout: 8000 };
      let result = await exec("hc", current.status === "done"
        ? ["send", ...args]
        : ["send", "--if", "idle", ...args], options);
      if (result.code === 10 && result.stderr.includes("is done, not idle")) {
        const latest = terminals().find(terminal => terminal.address === address);
        if (latest?.program?.key === program && ready(latest)) {
          result = await exec("hc", ["send", ...args], options);
        }
      }
      if (result.code !== 0) {
        warn([9, 10].includes(result.code) ? unavailable : "Couldn't send the effort command.");
      }
    } catch {
      warn("Couldn't confirm delivery. Check the agent's terminal.");
    }
  }

  keyDown(event, cx) {
    const key = event.keystroke;
    if (key === "escape") {
      closeOverlay(this.overlay);
    } else if (!this.client) {
      return;
    } else if (key === "up" || key === "down") {
      const step = key === "up" ? -1 : 1;
      this.selected = (this.selected + step + levels.length) % levels.length;
      cx.notify();
    } else if (key === "enter" || /^[1-5]$/.test(key)) {
      const index = key === "enter" ? this.selected : Number(key) - 1;
      this.pick(levels[index][0]);
    } else {
      return;
    }
    cx.stop_propagation();
  }

  render() {
    if (this.background) return div();
    const t = theme();
    const menu = v_flex().id("effort-picker").size_full().p(14).gap(6)
      .bg(t.popover).text_color(t.foreground).text_size(13).track_focus(this.handle)
      .on_key_down((event, cx) => this.keyDown(event, cx));
    menu.child(h_flex().justify_between().items_center()
      .child(div().text_size(15).font_semibold().child(
        this.client ? `${this.client.name} effort` : "Effort"))
      .child(div().id("effort-close").px(5).rounded(4).cursor_pointer().text_color(t.dim)
        .hover(style => style.bg(t.hover)).on_click(() => closeOverlay(this.overlay)).child("Esc")));

    if (!this.client) {
      return menu.child(div().text_color(t.muted).child("Focus a Codex or Claude Code terminal to set its effort."));
    }
    const rows = v_flex().gap(2);
    levels.forEach(([value, label], index) => {
      rows.child(h_flex().id(`effort-${value}`).h(31).px(8).gap(9).items_center().rounded(5)
        .when(index === this.selected, row => row.bg(t.selected).font_semibold())
        .cursor_pointer()
        .on_hover((h, cx) => { if (h && this.selected !== index) { this.selected = index; cx.notify(); } }) // the mouse moves the same cursor as ↑↓
        .on_click(() => this.pick(value))
        .child(div().w(18).text_color(t.dim).child(String(index + 1)))
        .child(div().child(label)));
    });
    return menu.child(rows).child(div().text_size(12).text_color(t.dim)
      .child("Available levels depend on the model."));
  }
}
