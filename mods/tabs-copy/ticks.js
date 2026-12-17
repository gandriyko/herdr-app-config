// The "working" mark: a clock face of 12 ticks, one lit per 5 minutes of work (full after an hour),
// drawn from the static icons ticks-1.svg … ticks-12.svg in the mod's own folder.
// Static on purpose: any animation (.spin(), .loop()) makes Herdr repaint the whole window every
// frame while it is shown (measured ~20% CPU with one agent working). Time moves it, not frames.

const STEP = 5 * 60 * 1000;

// How many ticks are lit for work since `since` (epoch ms; null: just started).
export const ticksOf = (since) => (since ? Math.min(12, Math.floor(Math.max(0, Date.now() - since) / STEP) + 1) : 1);

// The icon path for it. dir: the mod's own folder ("mods/<name>/").
export const ticksIcon = (dir, since) => `${dir}ticks-${ticksOf(since)}.svg`;

// Keeps the ticks current in a mod that has no timer of its own: once a minute it redraws, only when
// a shown count moved. sinces(): the `since` of each working mark the mod shows now.
export function everyTick(cx, sinces) {
  let last = sinces().map(ticksOf).join();
  cx.timer.every(60000, (cx) => {
    const now = sinces().map(ticksOf).join();
    if (now !== last) { last = now; cx.notify(); }
  });
}
