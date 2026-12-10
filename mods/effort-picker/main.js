import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, exec, focused, notify, openOverlay, props, terminalRows, terminals, theme } from "herdr";

const efforts = [
  ["low", "Low"],
  ["medium", "Medium"],
  ["high", "High"],
  ["xhigh", "XHigh"],
  ["max", "Max"],
];

const clients = {
  codex: {
    name: "Codex",
    effortCommand: level => `/model --reasoning=${level}`,
    models: [
      ["gpt-6.2-sol", "GPT-6.2 Sol"],
      ["gpt-6.2-astra", "GPT-6.2 Astra"],
      ["gpt-6.1-terra", "GPT-6.1 Terra"],
      ["gpt-6-luna", "GPT-6 Luna"],
    ],
  },
  claude: {
    name: "Claude Code",
    effortCommand: level => `/effort ${level}`,
    models: [
      ["opus", "Opus"],
      ["sonnet", "Sonnet"],
      ["haiku", "Haiku"],
      ["fable", "Fable"],
    ],
  },
};

const sections = { model: "Model", effort: "Effort" };
const unavailable = "Try again when the agent is ready for input.";

function ready(terminal) {
  return terminal?.status === "idle" || terminal?.status === "done";
}

function currentSettings(target) {
  const snapshot = terminalRows(target.address, 0, 0);
  if (!snapshot) return {};
  const screen = terminalRows(target.address, Math.max(0, snapshot.total - 8), 8);
  if (!screen) return {};
  for (const row of screen.rows) {
    const text = row.cells.map(cell => cell.text).join("").trim();
    const match = target.program.key === "codex"
      ? text.match(/(?:^| · )(GPT-[^·]+) · (low|medium|high|xhigh|max)\s*$/i)
      : text.match(/󰚩\s+(?:[^()]+?\s+\(?)?(Opus|Sonnet|Haiku|Fable)(?:\s+[\d.]+)?(?:\s+\([^)]*\))?\)?\s+󰧑\s+(low|medium|high|xhigh|max)\s*$/i);
    if (match) {
      return {
        model: match[1].trim().toLowerCase().replace(/\s+/g, "-"),
        effort: match[2].toLowerCase(),
      };
    }
  }
  return {};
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
    this.current = this.client ? currentSettings(this.target) : {};
    this.section = "model";
    this.picked = false;
    this.selected = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  choices() {
    return this.section === "effort" ? efforts : [...this.client.models, ["", "More models…"]];
  }

  selectSection(section, cx) {
    if (section === this.section) return;
    this.section = section;
    this.selected = 0;
    cx.notify();
  }

  pick(value) {
    if (!this.client || this.picked) return;
    this.picked = true;
    // The picker is removed immediately. A separate frameless view owns the pending request.
    const send = {
      address: this.target.address,
      program: this.target.program.key,
      section: this.section,
      value,
    };
    openOverlay({
      layout: { id: "send-agent-command", type: "block", content: { mod: "effort-picker", props: { send } } },
      kind: "window",
      frame: "none",
      width: 1,
      height: 1,
      at: { x: 0, y: 0 },
    });
    closeOverlay(this.overlay);
  }

  async send({ address, program, section, value }) {
    const warn = body => notify({ title: sections[section], body, level: "warning" });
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
      const command = section === "effort"
        ? clients[program].effortCommand(value)
        : `/model ${value}`.trimEnd();
      const args = [address, command];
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
        warn([9, 10].includes(result.code) ? unavailable : "Couldn't send the command.");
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
    } else if (key === "left" || key === "right" || key === "tab" || key === "shift-tab") {
      this.selectSection(this.section === "effort" ? "model" : "effort", cx);
    } else if (key === "up" || key === "down") {
      const count = this.choices().length;
      const step = key === "up" ? -1 : 1;
      this.selected = (this.selected + step + count) % count;
      cx.notify();
    } else if (key === "enter" || /^[1-5]$/.test(key)) {
      const index = key === "enter" ? this.selected : Number(key) - 1;
      const choice = this.choices()[index];
      if (choice) this.pick(choice[0]);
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
        this.client?.name ?? "Agent settings"))
      .child(div().id("effort-close").px(5).rounded(4).cursor_pointer().text_color(t.dim)
        .hover(style => style.bg(t.hover)).on_click(() => closeOverlay(this.overlay)).child("Esc")));

    if (!this.client) {
      return menu.child(div().text_color(t.muted)
        .child("Focus a Codex or Claude Code terminal to choose its model or effort."));
    }
    const tabs = h_flex().border_b(1).border_color(t.border);
    for (const [section, label] of Object.entries(sections)) {
      const active = section === this.section;
      tabs.child(v_flex().id(`agent-section-${section}`).flex_1()
        .cursor_pointer()
        .when(active, tab => tab.font_semibold())
        .when(!active, tab => tab.text_color(t.muted).hover(style => style.bg(t.hover)))
        .on_click((_event, cx) => this.selectSection(section, cx))
        .child(h_flex().h(28).items_center().justify_center().child(label))
        .child(div().h(2).mx(8).when(active, line => line.bg(t.foreground))));
    }
    const rows = v_flex().p(4).gap(2);
    this.choices().forEach(([value, label], index) => {
      rows.child(h_flex().id(`${this.section}-choice-${index}`).h(31).px(8).gap(9).items_center().rounded(5)
        .when(index === this.selected, row => row.bg(t.selected).font_semibold())
        .cursor_pointer()
        .on_hover((h, cx) => { if (h && this.selected !== index) { this.selected = index; cx.notify(); } }) // the mouse moves the same cursor as ↑↓
        .on_click(() => this.pick(value))
        .child(div().w(18).text_color(t.dim).child(String(index + 1)))
        .child(div().flex_1().child(label))
        .when(value && value === this.current[this.section],
          row => row.child(div().text_size(11).text_color(t.muted).child("Current"))));
    });
    const panel = v_flex().rounded(7).border(1).border_color(t.border).overflow_hidden()
      .child(tabs).child(rows);
    return menu.child(panel).child(div().text_size(12).text_color(t.dim)
      .child(this.section === "effort"
        ? this.current.effort ? "Available levels depend on the model." : "Current effort unavailable."
        : this.current.model ? "Availability depends on your account." : "Current model unavailable."));
  }
}
