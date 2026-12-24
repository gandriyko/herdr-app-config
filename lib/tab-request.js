// Copy of lib/tab-request.js (files-copy, wb-diff): edit lib/tab-request.js, then run scripts/sync-lib.
// The request ({ space, root, on, path, ts, … }) a file or diff tab starts with. Tabs live in their machine's shared
// layout, with props as the screen that made the tab saw them: made on gmac itself they say space "sp1", on null, while
// this screen knows that space as "gmac/sp1" on "gmac". Read as they are, git and the files are looked for here.
//   p: the tab's props; last: the shared request; spaces: spaces().

// The machine part of a space id ("gmac/sp1" -> "gmac"), null for the screen's own computer.
const machineOf = (id) => (id.includes("/") ? id.slice(0, id.lastIndexOf("/")) : null);
const bare = (id) => id.slice(id.lastIndexOf("/") + 1);

/** The props' space and machine under this screen's names. Unchanged when they already are, or the space isn't known. */
export function localRequest(p, spaces) {
  if (!p?.space || spaces.some((s) => s.id === p.space)) return p;
  const s = spaces.find((s) => bare(s.id) === bare(p.space));
  if (!s) return p;
  // Files on the space's own machine follow it. ponytail: a third machine's name is kept, it may differ between screens.
  return { ...p, space: s.id, on: (p.on ?? null) === machineOf(p.space) ? s.machine ?? null : p.on };
}

/** The request to start with: the tab's own, or a newer one for its space (a click that reached a tab not shown yet). */
export function firstRequest(p, last, spaces) {
  const own = localRequest(p, spaces);
  return last?.path && last.space && last.space === own?.space && last.ts > (own.ts ?? 0) ? last : own;
}
