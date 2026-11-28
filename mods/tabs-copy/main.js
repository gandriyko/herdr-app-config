import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, window, layout, settings, nextCommand, readTextFile, appHome } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Contract with the layout: a node "sidebar", and the side panel as "panel" holding a stack "panel-body";
// every child of that stack gets a button. Label: LABELS[id] or the capitalised id. Icon: panel-<id>.svg
// in this folder when it ships (ICONS), else text only. Everything else lives in this folder.
const LABELS = { prs: "PR" };
const ICONS = new Set(["files", "changes", "jira", "prs", "history"]);
const panelsOf = (root) => (find(root, "panel-body")?.children ?? []).map((c) => [c.id, LABELS[c.id] ?? c.id[0].toUpperCase() + c.id.slice(1)]);

function togglePanel(id) {
  const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
  if (panel && !panel.hidden && body?.active === id) run("layout.hide", { id: "panel" });
  else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
}

// The agent's own title (its topic) as the stock tabs read it: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
function topicOf(lead) {
  if (!lead?.program?.agent) return null;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== lead.program.name && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return telling ? live : null;
}

const openNewMenu = () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 });

// Herdr closes a space with its last tab. To keep the space, the last tab is replaced by a start tab
// (mod start-tab: Terminal or an agent) before it closes; closing the start tab itself closes the space.
// Without the start-tab mod, a plain terminal tab takes its place.
// ponytail: a program exiting in the last tab (`exit`) still closes the space; Herdr has no hook for it.
function closeTab(id, hasStart) {
  const space = spaces().find((s) => s.tabs.some((t) => t.id === id));
  const own = panes().filter((p) => p.tab === id);
  if (space?.tabs.length === 1 && !own.every((p) => p.mod === "start-tab")) {
    const folder = own.find((p) => p.cwd)?.cwd ?? space.folder;
    if (hasStart) run("tab.new", { space: space.id, name: "Start", mod: "start-tab", props: { space: space.id, folder } });
    else run("tab.new", { space: space.id, folder: folder || undefined });
  }
  run("tab.close", { id });
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.scroll = ScrollHandle.new(); // keeps the active tab in view
    this.panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    // keys.json: "cmd-shift-j": "tabs-copy.jira" (any panel id works: tabs-copy.files, tabs-copy.changes);
    // "cmd-shift-t": "tabs-copy.new" opens the + popup.
    // "cmd-w": "tabs-copy.close", "cmd-shift-w": "tabs-copy.close-pane" keep the space open (closeTab).
    this.hasStart = false;
    readTextFile(`${appHome()}/mods/start-tab/main.js`).then((s) => { this.hasStart = Boolean(s); }, () => {});
    cx.spawn(async () => {
      for (;;) {
        const id = await nextCommand();
        const tab = spaces().find((s) => s.active)?.tabs.find((t) => t.active);
        if (id === "close") { if (tab) closeTab(tab.id, this.hasStart); }
        else if (id === "close-pane") { if (tab?.panes === 1) closeTab(tab.id, this.hasStart); else run("pane.close"); }
        else if (id === "new") openNewMenu();
        else if (panelsOf(layout()).some(([p]) => p === id)) togglePanel(id);
      }
    });
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }


  render(cx) {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex((tab) => tab.active);
    const selected = shown[active]?.id;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const agent = panes().find(p => p.tab === c.id && p.program?.agent);
      const program = agent?.program ?? panes().find(p => p.tab === c.id)?.program;
      const topic = topicOf(agent);
      const auto = /^tb\d+$/.test(c.name) || !c.named || c.name === program?.name;
      const name = auto && topic ? topic : /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name;
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(active); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/tabs-copy/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); closeTab(c.id, this.hasStart); }).child(svg("mods/tabs-copy/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const panels = panelsOf(root), enabled = panels.map(([id]) => id);
    this.syncPanel(space, panel, body, enabled);
    const panelButton = (id, label) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => togglePanel(id)).when(ICONS.has(id), el => el.child(svg(`mods/tabs-copy/panel-${id}.svg`).size(14))).child(label);
    };
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
        .children(shown.map(item)))
      .child(button("tab-new", "+", openNewMenu))
      .children(panels.map(([id, label]) => panelButton(id, label)))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs-copy/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs-copy/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs-copy/win-close.svg").size(16) : svg("mods/tabs-copy/close.svg").size(13), () => run("window.close"))));
  }
}
