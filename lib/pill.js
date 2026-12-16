// Copy of lib/pill.js (prs, jira, agents-copy, agents-board): edit lib/pill.js, then run scripts/sync-lib.
// One look for every small pill in the panels (PR status, labels, conflicts, the agents' PR and Jira chips): the text in
// `color` on a 15% tint of it. `color` must be #rrggbb (the tint appends an alpha). The caller adds id, flex_none (or
// min_w(0) to let it shrink), tooltip, clicks and children.
import { h_flex } from "gpui-base";

export const pill = (color) => h_flex().h(16).px(5).gap(3).rounded(4).items_center()
  .bg(color + "26").text_size(10.5).font_medium().text_color(color);
