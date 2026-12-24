// Copy of lib/prs.js (agents-copy, agents-board): edit lib/prs.js, then run scripts/sync-lib.
// Open PRs per repo through gh, and the Jira keys that pick an agent's PR. Pure helpers: the instance
// keeps the state from newPrState().
// The PR list is openPrs (./pr-badges.js, copy of lib/pr-badges.js): the same cached gh GraphQL request the prs and
// jira mods send, so gh's disk cache answers whichever mod asks second within 60 s.
import { approval, copilotBadge, isCopilot, mergedPrs, openPrs, reviewState } from "./pr-badges.js";

// The people side of the review (reviewState) as a small icon after the PR number, `<name>.svg` in the mod's own
// folder; changes requested and open threads have none (the chip is red), nor has "commented" or a draft's "none".
export const REVIEW_ICON = { approved: "circle-check", me: "clock", wait: "clock", none: "circle-dashed" };
const REVIEW_WORD = { changes: "changes requested", threads: "open review threads", approved: "approved", me: "your review is requested",
  wait: "waiting for review", none: "no reviewer asked", commented: "commented, not approved" };

// A PR pill's state, one colour each (prStateColor): "fail" red: checks fail, changes requested, a person's review
// thread is unresolved, Copilot left open
// High/Medium threads, a conflict or a "not for merge" label (a draft too); "pending" yellow: checks run or Copilot hasn't reviewed yet; "review" blue: all
// good, only a human approval is missing; "ready" green: approved too; "merged" green; "none" grey: no checks, or a draft.
// The status colours (status.js): `t` is withStatus(theme()).
export const prStateColor = (t, s) => ({ fail: t.red, pending: t.yellow, review: t.blue, ready: t.green, merged: t.green }[s] ?? t.grey);

// A PR pill's text: the number, and "merged" or the "not for merge" label.
export const prText = (pr) => [`#${pr.n}`, pr.s === "merged" ? "merged" : pr.nm].filter(Boolean).join(" · ");

// A PR pill's tooltip: the state and what makes it so.
export const prTip = (pr) => `PR #${pr.n}${REVIEW_WORD[pr.rv] ? ` · ${pr.ra && pr.rv === "wait" ? "waiting for re-review" : REVIEW_WORD[pr.rv]}` : ""} · ${{
  fail: ["checks failing", pr.ch && "changes requested or open review threads", pr.cp && "Copilot: open High/Medium threads", pr.cf && "conflicts with the base branch", pr.nm && `label "${pr.nm}"`]
    .filter((x, i) => i > 0 ? x : pr.c === "fail").join(" · "),
  pending: pr.c === "pending" ? "checks running" : "checks passed · waiting for Copilot's review",
  review: "checks passed, Copilot clean · waiting for a human approval",
  ready: `ready to merge: checks passed, Copilot clean, approved by ${pr.rd}`,
  merged: "merged",
}[pr.s] ?? (pr.dr ? "draft" : "no checks")}`;

export const CHECKS_WORD = { fail: "failing", pass: "passing", pending: "pending", none: "none" };
const MAX_COMMON = 200;
const MAX_REPOS = 30;
const PR_EVERY = 60000;
const NO_PR_EVERY = 5 * 60000;
export const RECHECK = 65000; // after an agent stops: past gh's 60 s cache (openPrs)
const DEFAULT_EVERY = 30 * 60000;
const GH_DOWN = 10 * 60000;
const FAIL_RETRY = 5 * 60000;
const LONG_LIVED = /^(dev|develop|staging|(production|release).*)$/; // their merged PRs are releases, not an agent's work

// "owner/name" from a git remote URL (https or ssh), or null.
const repoName = (url) => /[:/]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(url)?.[1] ?? null;
// GitHub's StatusState of the rollup as "fail" | "pending" | "pass"; no rollup is "none".
const CHECKS = { FAILURE: "fail", ERROR: "fail", PENDING: "pending", EXPECTED: "pending", SUCCESS: "pass" };

// Jira keys: DA-20457, also in an upper-cased branch name (da-20457-fix -> DA-20457).
const JIRA_KEY = /[A-Z][A-Z0-9]+-\d+/;
// The key a branch names, or null.
export const branchKey = (branch) => branch?.toUpperCase().match(JIRA_KEY)?.[0] ?? null;
// Every key in a text (upper-case it first).
export const keysIn = (text) => text.match(new RegExp(JIRA_KEY.source, "g")) ?? [];
// The projects from the jira mod's settings ({ project: "DA, OPS" }) as ["DA", "OPS"]; [] means any.
export const jiraProjects = (settings) => String(settings?.project ?? "").toUpperCase().split(/[\s,]+/).filter(Boolean);
// The first key in a text that belongs to one of the projects (so UTF-8 or GPT-4 is not a key), or null.
export const projectKey = (text, projects) =>
  keysIn(text).find((k) => !projects.length || projects.includes(k.split("-")[0])) ?? null;
// The key an agent names: its branch's key when any of its texts mentions it (a stale title may name an
// older task first), else the first project key.
export const namedKey = (text, projects, branch) => {
  const b = branchKey(branch);
  return b && keysIn(text).includes(b) ? b : projectKey(text, projects);
};
// Whether a branch names the Jira key as a whole (DA-2049 is not in da-20493-fix).
const keyIn = (branch, key) => {
  const up = branch.toUpperCase(), i = up.indexOf(key);
  return i >= 0 && !/[A-Z0-9]/.test(up[i - 1] ?? "") && !/\d/.test(up[i + key.length] ?? "");
};

export function newPrState() {
  return {
    common: new Map(), // cwd -> git common dir ("" when not a repo)
    repos: new Map(), // common dir -> { cwd, at, next, recheckAt, asked: Set, def, defAt, prs: { branch: { n, c } } }
    ghDownUntil: 0,
    busy: false, // a kickPrs pass is running
    again: false, // a kickPrs call came meanwhile: one more pass after it
    json: "{}", // prMap at the last redraw
  };
}

// Asks for the open PRs of repos that are due, one pass at a time; a call while one runs makes one more
// pass after it. Redraws only when the PR map changed. places() gives the current [{ cwd, branch, key }].
export function kickPrs(st, places, exec, alive, cx) {
  if (!alive()) return;
  if (st.busy) {
    st.again = true;
    return;
  }
  if (!places().length) return;
  st.busy = true;
  cx.spawn(async (cx) => {
    try {
      do {
        st.again = false;
        await refreshPrs(st, places().slice(), exec, alive);
        if (!alive()) return;
        const json = JSON.stringify(prMap(st));
        if (json !== st.json) {
          st.json = json;
          cx.notify();
        }
      } while (st.again && alive());
    } finally {
      st.busy = false;
    }
  });
}

// { common dir: { branch: { n, c } } } of what is known, to compare and to lookup.
export function prMap(st) {
  const out = {};
  for (const [k, r] of st.repos) if (Object.keys(r.prs).length) out[k] = r.prs;
  return out;
}

// A place with a Jira key (the agent names it) takes the PR whose branch has that key (an open one first: refreshPrs
// puts merged ones last); without one, the folder's branch PR, unless that branch names another key.
export function prOf(st, place) {
  if (!place) return null;
  const c = st.common.get(place.cwd);
  const prs = c && st.repos.get(c)?.prs;
  if (!prs) return null;
  if (place.key) {
    const b = Object.keys(prs).find((b) => keyIn(b, place.key));
    if (b) return prs[b];
    if (branchKey(place.branch)) return null;
  }
  return (place.branch && prs[place.branch]) || null;
}

// An agent with no PR that stopped working may have just opened one: its repo is asked on the next
// refresh, and once more RECHECK later (gh's 60 s cache can answer the first ask from before the PR).
// One recheck per repo: agents stopping in the same minute share it. Whether a repo was marked.
// Which PR and Jira key each agent shows, by one rule for agents-copy and agents-board. Build once per render.
// list: the agents; placeOf: address -> { cwd, branch, key } (key: the Jira key the agent names, from namedKey);
// textOf(a): the agent's texts in upper case, for "mentions"; namedOf(a): the key it names when it has no place.
// - Agents sharing a folder and branch share its PR. When the branch names a Jira key (DA-20457) and some of
//   them mention it, only they get it; if none does, all keep it (a stale session title must not hide the PR).
// - An agent that names a key gets the PR of that key's branch; without one it shares the branch's PR.
// - The Jira key: the one the agent names, else its branch's. When the named key has no PR but the agent shows
//   its branch's PR, the key follows that PR (DA-20569 in a stale title on DA-20433-… names DA-20433).
// - A merged PR shows only when no open one fits: the named key's merged PR gives way to the branch's open PR.
// ponytail: an agent on another agent's branch with no PR of its own yet shows the branch's key too.
export function prRules(st, list, placeOf, textOf, namedOf = () => null) {
  const placeKey = (p) => p && `${p.cwd}\n${p.branch}`;
  const byPlace = new Map();
  for (const a of list) {
    const k = placeKey(placeOf.get(a.address));
    if (k) byPlace.set(k, [...(byPlace.get(k) ?? []), a]);
  }
  const mentions = (a, key) => textOf(a).includes(key);
  // The branch's key, when the rule above gives it to this agent (else null).
  const keyFor = (a) => {
    const p = placeOf.get(a.address);
    const key = branchKey(p?.branch);
    const mates = key ? byPlace.get(placeKey(p)) ?? [] : [];
    if (!key || mates.length < 2) return key ?? null;
    return mates.some((m) => mentions(m, key)) && !mentions(a, key) ? null : key;
  };
  const prFor = (a) => {
    const p = placeOf.get(a.address);
    if (!p) return null;
    const own = p.key && prOf(st, p);
    if (own && own.s !== "merged") return own;
    const pr = prOf(st, { ...p, key: null });
    const shared = pr && (!branchKey(p.branch) || keyFor(a)) ? pr : null;
    return shared && shared.s !== "merged" ? shared : own || shared;
  };
  const jiraFor = (a) => {
    const p = placeOf.get(a.address);
    const own = p?.key ?? namedOf(a);
    const bk = branchKey(p?.branch);
    const pr = own && bk && own !== bk ? prFor(a) : null;
    if (pr && pr !== prOf(st, p)) return bk;
    return own ?? keyFor(a);
  };
  return { prFor, jiraFor };
}

export function askAgain(st, place) {
  const r = place && (prOf(st, place)?.s ?? "merged") === "merged" && st.repos.get(st.common.get(place.cwd));
  if (!r) return false;
  r.next = 0;
  r.recheckAt = Date.now() + RECHECK;
  return true;
}

// places: [{ cwd, branch, key }]. `exec` is herdr's; `alive()` says whether to go on.
export async function refreshPrs(st, places, exec, alive) {
  const byRepo = new Map();
  for (const p of places) {
    if (!alive()) return;
    let c = st.common.get(p.cwd);
    if (c === undefined) {
      const r = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: p.cwd, timeout: 5000 }).catch(() => null);
      c = r?.code === 0 ? r.stdout.trim() : "";
      if (st.common.size >= MAX_COMMON) st.common.delete(st.common.keys().next().value);
      st.common.set(p.cwd, c);
    }
    if (!c) continue;
    const e = byRepo.get(c) ?? { cwd: p.cwd, branches: new Set(), keys: new Set() };
    if (p.branch) e.branches.add(p.branch);
    if (p.key) e.keys.add(p.key);
    byRepo.set(c, e);
  }
  const now = Date.now();
  for (const [key, e] of byRepo) {
    if (!alive() || now < st.ghDownUntil) return;
    const keys = [...e.keys];
    let r = st.repos.get(key);
    if (!r) {
      if (st.repos.size >= MAX_REPOS) st.repos.delete(st.repos.keys().next().value);
      r = { cwd: e.cwd, at: 0, next: 0, recheckAt: 0, asked: new Set(), prs: {}, def: null, defAt: 0, slug: null };
      st.repos.set(key, r);
    }
    r.cwd = e.cwd;
    // The repo's default branch (git's origin/HEAD) and owner/name (origin's URL, for openPrs), re-read every
    // 30 min; a failure means main/master only, and no origin means no gh call.
    if (!r.defAt || now - r.defAt > DEFAULT_EVERY) {
      const [d, u] = await Promise.all([
        exec("git", ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { cwd: r.cwd, timeout: 5000 }).catch(() => null),
        exec("git", ["remote", "get-url", "origin"], { cwd: r.cwd, timeout: 5000 }).catch(() => null),
      ]);
      if (!alive()) return;
      r.def = d?.code === 0 ? d.stdout.trim().replace(/^origin\//, "") || null : null;
      r.slug = u?.code === 0 ? repoName(u.stdout.trim()) : null;
      r.defAt = Date.now();
    }
    // Only a feature branch, or a Jira key an agent names (its PR may be on another branch), can have a PR; none, no gh call.
    const cands = [...e.branches].filter((b) => b && b !== "HEAD" && b !== "main" && b !== "master" && b !== r.def);
    if (!r.slug || (!cands.length && !keys.length)) {
      r.prs = {};
      r.asked = new Set();
      r.next = 0;
      continue;
    }
    const novel = [...cands, ...keys].some((b) => !r.asked.has(b));
    if (!novel && now < r.next) continue;
    const start = Date.now();
    const stopped = r.recheckAt > 0; // askAgain: an agent stopped, it may have opened and merged a PR since the last pass
    if (r.recheckAt && start >= r.recheckAt) r.recheckAt = 0; // this ask is the recheck
    let list = null, error = null;
    try { list = (await openPrs(r.slug, r.cwd, null)).prs; } catch (e) { error = e; }
    if (!alive()) return;
    const at = Date.now();
    r.at = at;
    r.asked = new Set([...cands, ...keys]);
    if (error?.setup) {
      // gh isn't installed or not logged in: no chips, ask again in 10 minutes.
      st.ghDownUntil = at + GH_DOWN;
      for (const x of st.repos.values()) x.prs = {};
      return;
    }
    if (error) {
      // Not a GitHub repo, offline: keep the last good answer, try again later.
      r.next = at + FAIL_RETRY;
      continue;
    }
    try {
      const prs = {};
      // b: the head branch (stage.js); s: the pill's state (prStateColor). ch: changes requested or a person's review thread still open; cp: Copilot's open High/Medium threads; cl: copilotBadge's level (stage.js); cf: a conflict;
      // nm: the "not for merge" label's name, else ""; dr: a draft; rd: the approvers' logins; rv: reviewState's state (REVIEW_ICON), ra: its again.
      for (const pr of list) {
        const c = CHECKS[pr.statusCheckRollup[0]?.state] ?? "none", cpLevel = copilotBadge(pr, pr.cpUrls).level, ap = approval(pr);
        const ch = ap === "changes" || pr.humanOpen > 0, cp = cpLevel === "high", cf = pr.mergeable === "CONFLICTING", dr = Boolean(pr.isDraft), rs = reviewState(pr);
        const by = (pr.reviews ?? []).filter((v) => v.state === "APPROVED" && !isCopilot(v.author)).map((v) => v.author?.login).filter(Boolean);
        const nm = pr.labels.find((l) => /not[ -]for[ -]merge/i.test(l.name))?.name ?? "";
        const s = c === "fail" || ch || cp || cf || nm ? "fail" : dr || c === "none" ? "none" : c === "pending" || !(cpLevel === "ok" || cpLevel === "low") ? "pending"
          : ap === "approved" ? "ready" : "review";
        prs[pr.headRefName] = { n: pr.number, b: pr.headRefName, c, s, ch, cp, cl: cpLevel, cf, nm, dr, rd: s === "ready" ? [...new Set(by)].join(", ") || "a reviewer" : "", rv: dr && rs.state === "none" ? "" : rs.state, ra: rs.again };
      }
      // From when gh started, with slack so the 30 s tick lands on the mark; an open PR on a candidate branch is checked every 60 s, none every 5 min.
      const hasKey = (k) => Object.keys(prs).some((b) => keyIn(b, k));
      const found = cands.some((b) => prs[b]) || keys.some(hasKey);
      // A branch or key without an open PR takes its newest merged one, after the open ones. Asked only when one of them
      // has no known merged PR, a PR left the open list (merged or closed) or an agent stopped; else the known ones stay.
      const noPr = cands.filter((b) => !prs[b] && !LONG_LIVED.test(b)), noKey = keys.filter((k) => !hasKey(k));
      if (noPr.length || noKey.length) {
        const known = Object.entries(r.prs).filter(([, p]) => p.s === "merged").map(([headRefName, p]) => ({ number: p.n, headRefName }));
        const left = Object.entries(r.prs).some(([b, p]) => p.s !== "merged" && prs[b]?.n !== p.n);
        const ask = stopped || left || noPr.some((b) => !known.some((m) => m.headRefName === b)) || noKey.some((k) => !known.some((m) => keyIn(m.headRefName, k)));
        const merged = ask ? await mergedPrs(r.slug, r.cwd, null).catch(() => []) : [];
        if (!alive()) return;
        for (const { number: n, headRefName: b } of [...merged, ...known])
          if (!prs[b] && (noPr.includes(b) || noKey.some((k) => keyIn(b, k)))) prs[b] = { n, b, c: "none", s: "merged", nm: "", rv: "" };
      }
      r.prs = prs;
      r.next = start + (found ? PR_EVERY : NO_PR_EVERY) - 2000;
      if (r.recheckAt) r.next = Math.min(r.next, r.recheckAt);
    } catch {
      r.next = at + FAIL_RETRY;
    }
  }
}
