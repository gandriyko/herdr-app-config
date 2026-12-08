import { View, div, svg, image, PathBuilder, Background } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, closeOverlay, props, theme, window, layout, settings, nextCommand, readTextFile, appHome } from "herdr";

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

const TAB_GAP = 3; // gap between tabs in #tab-scroll
const FADE = 36; // width of the edge fade over the strip

// Display name of a tab: the agent's topic for a tab Herdr named, else the tab's name or its program.
function tabName(c, allPanes) {
  const agent = allPanes.find(p => p.tab === c.id && p.program?.agent);
  const program = agent?.program ?? allPanes.find(p => p.tab === c.id)?.program;
  const topic = topicOf(agent);
  const auto = /^tb\d+$/.test(c.name) || !c.named || c.name === program?.name;
  return { program, name: auto && topic ? topic : /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name };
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
    // Opened as the popup listing the tabs scrolled out of view (‹ N / N › in the bar).
    if (props()?.hidden) {
      this.menu = { ids: props().hidden, at: 0, focus: cx.focus_handle(), scroll: ScrollHandle.new() };
      this.menu.focus.focus();
      return;
    }
    this.pressed = null;
    this.scroll = ScrollHandle.new(); // keeps the active tab in view
    this.shown = [];
    this.widths = new Map(); // tab id -> width in script px, for the hidden counts
    this.edges = { left: [], right: [] };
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

  // The scroll position only settles after layout: look once things have moved. One check in flight;
  // a request during it (a new tab's size arriving) runs one more check after it. Redraws only when
  // the hidden sets change.
  measure(cx) {
    if (!this.shown.length) return;
    if (this.measuring) { this.measureAgain = true; return; }
    this.measuring = cx.timer.after(30, cx => {
      this.measuring = null;
      const next = this.hidden(), key = e => `${e.left}|${e.right}|${e.clearLeft}|${e.clearRight}|${e.view}`;
      if (key(next) !== key(this.edges)) { this.edges = next; cx.notify(); }
      if (this.measureAgain) { this.measureAgain = false; this.measure(cx); }
    });
  }

  // Tabs at least partly scrolled out of view on each side, nearest first. clearLeft/clearRight:
  // the active tab reaches into that side's fade, so the fade is left out there (its close X stays
  // visible and clickable; the count still shows the tabs beyond it). view: the strip's visible width,
  // the most the active tab may take.
  hidden() {
    const off = this.scroll.offset().x, view = Math.floor(this.scroll.viewport_size().width);
    const left = [], right = [];
    let clearLeft = false, clearRight = false;
    if (view <= 0) return { left, right, clearLeft, clearRight, view: this.edges.view };
    let x = 0;
    for (const { id, active } of this.shown) {
      const w = this.widths.get(id);
      if (w === undefined) return this.edges;
      if (x < off - 1) left.unshift(id);
      else if (x + w > off + view + 1) right.push(id);
      if (active) { clearLeft = x < off + FADE; clearRight = x + w > off + view - FADE; }
      x += w + TAB_GAP;
    }
    return { left, right, clearLeft, clearRight, view };
  }

  renderMenu(t) {
    const close = () => closeOverlay(props().overlay);
    const allPanes = panes();
    const tabs = (spaces().find(s => s.active)?.tabs ?? []).filter(tab => this.menu.ids.includes(tab.id));
    const pick = tab => { run("tab.select", { id: tab.id }); close(); };
    return v_flex().id("hidden-tabs").track_focus(this.menu.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(tabs.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.menu.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menu.at = (this.menu.at + (e.key === "down" ? 1 : tabs.length - 1)) % tabs.length;
          if (tabs.length > 9) this.menu.scroll.scroll_to_item(this.menu.at);
        }
        else if (e.key === "enter") { if (tabs[this.menu.at]) pick(tabs[this.menu.at]); }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(tabs.map((tab, i) => {
        const { program, name } = tabName(tab, allPanes);
        return h_flex().id(`hidden-tab-${tab.id}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
          .text_color(t.foreground).when(i === this.menu.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click(() => pick(tab))
          .child(div().size(14).flex_none().when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))))
          .child(div().flex_1().min_w(0).truncate().child(name))
          .when(tab.status === "working", el => el.child(svg("mods/tabs-copy/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
          .when(tab.status === "blocked" || tab.status === "done", el => el.child(div().size(6).rounded(3).flex_none().bg(t[tab.status])));
      }));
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
    if (this.menu) return this.renderMenu(t);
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
    const button = (id, label, tip, action, size = 26) => div().id(id).size(size).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(tip).tooltip(tip).on_mouse_down("left", stop).on_click(action).child(label);
    const allPanes = panes();
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    const panels = panelsOf(root), enabled = panels.map(([id]) => id);
    this.syncPanel(space, panel, body, enabled);
    // Compact mode (as in sheet-tabs): a narrow row keeps room for the active tab first. Panel buttons
    // lose their labels, then hide (their key commands still work); a still narrower row squeezes the
    // active tab (no status, no close button; the name is in its tooltip) and shrinks the paddings.
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const compact = rowWidth - lightsPadding - 10 - (w?.buttons ? 3 * 26 + 9 : 0) - 26 < 90;
    const captionSize = compact ? 20 : 26, right = compact ? 4 : 10;
    const captions = w?.buttons ? 3 * captionSize + 9 : 0;
    const tabRoom = rowWidth - lightsPadding - right - captions - 26 - 6;
    // Estimates: 12 px label ~7 px a character; an icon-only button is 30 px; a gap is 3 px.
    const labelWidths = panels.reduce((sum, [id, label]) => sum + (ICONS.has(id) ? 35 : 16) + 7 * label.length + 3, 0);
    const iconWidths = panels.reduce((sum, [id, label]) => sum + (ICONS.has(id) ? 30 : 16 + 7 * label.length) + 3, 0);
    const panelLabels = tabRoom >= 110 + labelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? labelWidths : panelIcons ? iconWidths : 0);
    const strip = this.edges.view ?? Infinity; // measured after layout, beside the hidden counts
    const narrowTab = Math.min(tabWidth, strip) < 145;
    const item = (c, i) => {
      const { program, name } = tabName(c, allPanes);
      const squeeze = c.active && narrowTab;
      return h_flex().id(`tab-${c.id}`).h(29).px(squeeze ? 4 : 10).gap(squeeze ? 4 : 7).rounded(7).items_center().flex_none().text_size(12.8)
        // The active tab never outgrows the strip, so its close button stays on screen.
        .when(c.active && Number.isFinite(Math.min(tabWidth, strip)), el => el.max_w(Math.max(40, Math.min(tabWidth, strip))))
        // The name truncates at 170 px: a long one (or a squeezed tab) shows it whole on hover.
        .when(squeeze || name.length > 24, el => el.tooltip(name))
        .on_size_change((size, cx) => {
          this.widths.set(c.id, size.width / settings().zoom);
          // A rename or status dot on this or an earlier tab can push the active one out.
          if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
          this.measure(cx);
        })
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(div().flex_none().child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))))
        .child(div().min_w(0).max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(!squeeze && c.status === "working", el => el.child(svg("mods/tabs-copy/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active && !squeeze, el => el.child(div().id(`close-${c.id}`).flex_none().text_color(t.dim)
          .accessibility_label("Close tab").tooltip("Close tab").on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); closeTab(c.id, this.hasStart); }).child(svg("mods/tabs-copy/close.svg").size(12))));
    };
    const panelButton = (id, label) => {
      const on = panel && !panel.hidden && body?.active === id;
      const showLabel = panelLabels || !ICONS.has(id); // a button without an icon keeps its label
      return h_flex().id(`panel-${id}`).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
        .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
        .accessibility_label(label).when(!showLabel, el => el.tooltip(label))
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click(() => togglePanel(id)).when(ICONS.has(id), el => el.child(svg(`mods/tabs-copy/panel-${id}.svg`).size(14))).when(showLabel, el => el.child(label));
    };
    this.shown = shown;
    const ids = new Set(shown.map(tab => tab.id));
    for (const id of this.widths.keys()) if (!ids.has(id)) this.widths.delete(id);
    if (!shown.length) {
      this.measuring?.cancel();
      this.measuring = null;
      this.measureAgain = false;
      this.edges = { left: [], right: [] };
    }
    const shape = `${[...ids]}|${selected}`;
    if (shape !== this.shape) { this.shape = shape; this.measure(cx); }
    const hiddenLeft = this.edges.left.filter(id => ids.has(id)), hiddenRight = this.edges.right.filter(id => ids.has(id));
    // How many tabs are off that side; a click lists them in a popup (this mod with props.hidden).
    const more = (side, hidden) => h_flex().id(`more-${side}`).h(22).px(7).flex_none().items_center().rounded(11).text_size(11.5).font_medium()
      .bg(t.raised).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(`${hidden.length} more tabs`).tooltip(`${hidden.length} more`)
      .on_mouse_down("left", stop).on_click(() => openOverlay({ mod: "tabs-copy", kind: "popup", width: 220,
        height: Math.min(310, hidden.length * 31 + 10), props: { hidden } }))
      .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`);
    const rect = PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
    const fade = side => div().absolute().top(0).h_full().w(FADE).when(side === "left", el => el.left(0)).when(side === "right", el => el.right(0))
      .child(globalThis.window.paint_path(rect, Background.linear_gradient(side === "left" ? 270 : 90, `${t.chrome}00`, t.chrome)).absolute().top(0).left(0).size_full());
    return h_flex().size_full().min_w(0).pl(lightsPadding).pr(right).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_size_change(({ width }, cx) => { if (width !== this.rowWidth) { this.rowWidth = width; cx.notify(); } })
      .on_mouse_up("left", () => { this.pressed = null; })
      // The strip scrolls natively under the wheel; check the counts after it moved.
      .on_scroll_wheel((_e, cx) => this.measure(cx))
      .when(hiddenLeft.length > 0, el => el.child(more("left", hiddenLeft)))
      .child(div().relative().flex_1().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").size_full().items_center().gap(TAB_GAP).overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } this.measure(cx); })
          .children(shown.map(item)))
        .when(hiddenLeft.length > 0 && !this.edges.clearLeft, el => el.child(fade("left")))
        .when(hiddenRight.length > 0 && !this.edges.clearRight, el => el.child(fade("right"))))
      .when(hiddenRight.length > 0, el => el.child(more("right", hiddenRight)))
      .child(button("tab-new", "+", "New tab", openNewMenu))
      .when(panelIcons, el => el.children(panels.map(([id, label]) => panelButton(id, label))))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs-copy/win-min.svg").size(16) : "−", "Minimize", () => run("window.minimize"), captionSize))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs-copy/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), captionSize))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs-copy/win-close.svg").size(16) : svg("mods/tabs-copy/close.svg").size(13), "Close window", () => run("window.close"), captionSize)));
  }
}
