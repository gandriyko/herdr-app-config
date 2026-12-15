// Copy of lib/waiting.js (agents-copy, agents-board): edit lib/waiting.js, then run scripts/sync-lib.
// Agents marked as waiting on another person (a colleague's answer, a review, a decision) or on QA: not the user's
// action, so they leave "Needs you" and Done for their own "Waiting" place. Both mods read and write one
// shared key, so a mark set in one shows in the other.
// contract: `agents.waiting` = { [address]: { at, turn, reason } } (at: when marked, ms; turn: the terminal's turn
// then; reason: "person" or "qa", missing = "person").
// A mark ends by hand, or by itself when the agent works or starts a new turn (someone answered it), or is gone.
import { shared, setShared } from "herdr";

const KEY = "agents.waiting";
const MAX = 200; // ponytail: marks are per live agent; a cap only guards a key nobody cleans

// What the agent waits on: its icon (the mod's own <icon>.svg) and its words. Both go to the same Waiting place.
export const WAIT = {
  person: { icon: "hourglass", label: "Waiting on someone else", off: "Not waiting anymore" },
  qa: { icon: "flask", label: "Waiting for QA", off: "QA is done" },
};
export const waitOf = (a) => WAIT[a?.waitingFor] ?? WAIT.person;

const marks = () => {
  const w = shared(KEY);
  return w && typeof w === "object" ? w : {};
};

// Marks or unmarks an agent. `turn`: its terminal's turn now, so the next turn ends the mark. The same reason
// again unmarks; another reason switches the mark to it.
export function toggleWaiting(address, turn, reason = "person") {
  const w = { ...marks() };
  if (w[address] && (w[address].reason ?? "person") === reason) delete w[address];
  else {
    w[address] = { at: w[address]?.at ?? Date.now(), turn: turn ?? 0, reason };
    const keys = Object.keys(w);
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX))) delete w[k];
  }
  setShared(KEY, w);
}

// The marks still in force, address -> mark. Marks of agents that are gone, working or on a newer turn
// are dropped from the shared key (written only when one is dropped). terms: terminals().
export function liveWaiting(terms) {
  const w = marks();
  const by = new Map(terms.map((t) => [t.address, t]));
  const out = new Map();
  let dropped = false;
  for (const [ad, m] of Object.entries(w)) {
    const t = by.get(ad);
    if (!t || t.state !== "live" || t.status === "working" || (t.turn ?? 0) > (m?.turn ?? 0)) dropped = true;
    else out.set(ad, m);
  }
  if (dropped) setShared(KEY, Object.fromEntries([...out].map(([ad]) => [ad, w[ad]])));
  return out;
}

// The agents with a mark get the status "waiting", `waitingSince` and `waitingFor` (the reason); a working one
// never has a mark.
export const markWaiting = (list, live) =>
  live.size ? list.map((a) => {
    const m = live.get(a.address);
    return m && a.status !== "working" ? { ...a, status: "waiting", waitingSince: m.at ?? 0, waitingFor: m.reason ?? "person" } : a;
  }) : list;
