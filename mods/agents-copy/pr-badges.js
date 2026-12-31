// Copy of lib/pr-badges.js (prs, jira, agents-copy, agents-board): edit lib/pr-badges.js, then run scripts/sync-lib.
// A PR's badges, worked out the same way in every mod that shows one: CI state, approval and Copilot's review
// (requested, reviewing, open threads by severity). Pure helpers plus one cached gh GraphQL call (openPrs); the mod keeps the state.
import { exec } from "herdr";

// CI of the PR: "fail" if any check failed, "wait" if any is still running, else "ok" (or "" without checks).
// `rollup`: check runs / status contexts, or (openPrs) one { state } with the rollup's state.
export function ci(rollup) {
  if (!rollup?.length) return "";
  const bad = ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"];
  if (rollup.some((c) => bad.includes(c.conclusion) || c.state === "FAILURE" || c.state === "ERROR")) return "fail";
  if (rollup.some((c) => (c.status && c.status !== "COMPLETED") || c.state === "PENDING" || c.state === "EXPECTED")) return "wait";
  return "ok";
}

// Copilot: "asked" while its request is pending (also a re-request after an earlier review: it is reviewing),
// "clean" if its latest review left no comments, "done" if it left some, else "".
// ponytail: matches the login by /copilot/i (its review login is copilot-pull-request-reviewer, the request's is Copilot).
// ponytail: "no comments" is read from the review text: "No open issues" (ccr-overview-v2), or the older
// "...generated no (new) comments."; gh gives no comment count. A new Copilot wording needs a new pattern here.
export const isCopilot = (x) => /copilot/i.test(x?.login ?? x?.name ?? "");
// The request comes as `pr.cpAsked` (openPrs). `pr.reviews` is each reviewer's latest (enough for the state).
export const copilot = (pr) => {
  if (pr.cpAsked || pr.reviewRequests?.some(isCopilot)) return "asked";
  const last = pr.reviews?.filter((r) => isCopilot(r.author)).pop();
  return !last ? "" : /no open issues|generated no (new )?comments/i.test(last.body ?? "") ? "clean" : "done";
};
export const reviewed = (state) => state === "done" || state === "clean";

// The open PRs of a repo ("owner/name"), the newest-updated 100, with all that the badges and rows of every mod need,
// in one GraphQL call. gh keeps the answer on disk for CACHE keyed by the exact request, so the mods sending this
// query (prs, jira) share one GitHub call: whichever asks first fetches, the other reads it until it expires.
// Each PR comes in `gh pr list --json` shape (reviews = each reviewer's latest, statusCheckRollup = the head commit's
// checks), plus `cpAsked` (Copilot's review is requested: it is reviewing), `needMe` (my review is requested) and
// `opinions` (each person's latest approval or change request; `reviews` leaves out a reviewer asked again) and
// `cpUrls` (unresolved Copilot threads as their first comments' URLs), `humanOpen` (unresolved threads people started). Returns { viewer, prs }; throws on failure,
// with `setup` set when gh is missing.
// gh keeps one entry per request whatever the TTL (the TTL is only the age it accepts), so a mod that has nothing to
// show yet asks with STALE first (any answer from the last day, ~0.2 s, no network when there is one), shows it,
// then asks again with the default CACHE, which fetches when the entry is older and so refreshes it for every mod.
// A Refresh asks with FORCE: an entry is never that young, so GitHub is asked, and the new answer replaces the entry
// for every mod (measured: 2s and 3s rewrite the same cache file, 1h then reads it).
// GraphQL rate limit (5000 points an hour, shared with every gh user of the account): GitHub charges by the
// connections a query may fetch, not by what comes back. Measured: 100 PRs with threads × first comment and
// checks × contexts cost ~106 points a call and ran the limit out within the hour. So the list query asks only
// one-level connections and the rollup's single state (3 points), and the threads come in a second query only for
// the PRs Copilot left comments on or a person reviewed or requested changes on (each ~0.3 point), cached the same way.
// ponytail: 50 PRs, 30 threads each; a request to a team I'm in doesn't count as mine.
const CACHE = "60s";
export const STALE = "24h";
export const FORCE = "1s";
const PRS_QUERY = `query($owner:String!,$name:String!){viewer{login} repository(owner:$owner,name:$name){pullRequests(states:OPEN,first:50,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{
number title url body isDraft mergeable headRefName baseRefName isCrossRepository reviewDecision author{login} labels(first:10){nodes{name color}}
latestReviews(first:20){nodes{author{login} state body}} latestOpinionatedReviews(first:20){nodes{author{login} state}}
reviewRequests(first:10){nodes{requestedReviewer{... on Bot{login} ... on User{login}}}}
commits(last:1){nodes{commit{statusCheckRollup{state}}}}}}}}`;
// Unresolved Copilot threads of the given PRs, by alias p<number>.
const threadsQuery = (numbers) => `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${numbers.map((n) =>
  `p${n}:pullRequest(number:${n}){reviewThreads(first:30){nodes{isResolved comments(first:1){nodes{author{login} url}}}}}`).join(" ")}}}`;

// Runs gh, never without a token: when gh can't read its token from the keychain it stays silent and asks GitHub
// anonymously, which answers "API rate limit exceeded for <IP>". So the token is read first (again after 2 s if there
// is none) and handed to gh in GH_TOKEN, never as an argument; without one nothing is sent. Every gh call goes through here.
// Resolves like exec; code 127: gh is not installed, 4: no token (stderr says what to do).
const GH = `command -v gh >/dev/null || { echo "GitHub CLI (gh) is not installed · install it (brew install gh), then run gh auth login" >&2; exit 127; }
t=$(gh auth token --hostname github.com 2>/dev/null)
[ -n "$t" ] || { sleep 2; t=$(gh auth token --hostname github.com 2>/dev/null); }
[ -n "$t" ] || { echo "gh gave no GitHub token, nothing was sent · press Refresh; if it stays, run gh auth login" >&2; exit 4; }
export GH_TOKEN="$t"
exec gh "$@"`;
export const gh = (args, options) => exec("sh", ["-c", GH, "gh", ...args], options);

async function gql(query, owner, name, cwd, on, ttl) {
  const r = await gh(["api", "graphql", "--cache", ttl, "-F", `owner=${owner}`, "-F", `name=${name}`, "-f", `query=${query}`], { cwd, on, timeout: 60000 });
  if (r.code !== 0) {
    const text = (r.stderr || r.stdout).trim();
    throw Object.assign(new Error(text.split("\n").pop() || "gh failed"), { setup: r.code === 127 }); // no token (4) can pass by itself: panels keep their last answer
  }
  return JSON.parse(r.stdout).data;
}

export async function openPrs(repo, cwd, on, ttl = CACHE) {
  const [owner, name] = repo.split("/");
  const data = await gql(PRS_QUERY, owner, name, cwd, on, ttl), viewer = data.viewer?.login ?? null;
  const prs = (data.repository?.pullRequests.nodes ?? []).map(({ labels, latestReviews, latestOpinionatedReviews, reviewRequests, commits, ...pr }) => {
    const asked = reviewRequests.nodes.map((n) => n.requestedReviewer).filter(Boolean);
    // The rollup's one state stands in for the checks list: ci() reads FAILURE/ERROR, PENDING/EXPECTED, SUCCESS.
    const state = commits.nodes[0]?.commit.statusCheckRollup?.state;
    return { ...pr, labels: labels.nodes, reviews: latestReviews.nodes, opinions: latestOpinionatedReviews.nodes, reviewRequests: asked,
      statusCheckRollup: state ? [{ state }] : [],
      cpAsked: asked.some(isCopilot), needMe: Boolean(viewer) && asked.some((x) => x.login === viewer), cpUrls: [], humanOpen: 0 };
  });
  // Threads only where Copilot's latest review left comments ("done") or a person other than the author reviewed (any
  // state: an approval can leave open comments too); a failed call leaves the counts unknown (undefined).
  // `humanOpen`: unresolved threads a person other than the PR's author started.
  const byPerson = (pr) => pr.reviewDecision === "CHANGES_REQUESTED" || (pr.reviews ?? []).some((r) => !isCopilot(r.author) && r.author?.login && r.author.login !== pr.author?.login);
  const withComments = prs.filter((pr) => copilot(pr) === "done" || byPerson(pr)).map((pr) => pr.number);
  if (withComments.length) {
    try {
      const t = await gql(threadsQuery(withComments), owner, name, cwd, on, ttl);
      for (const pr of prs) {
        const nodes = t.repository?.[`p${pr.number}`]?.reviewThreads.nodes;
        if (!nodes) continue;
        const open = nodes.filter((x) => !x.isResolved && x.comments.nodes[0]);
        pr.cpUrls = open.filter((x) => isCopilot(x.comments.nodes[0].author)).map((x) => x.comments.nodes[0].url);
        pr.humanOpen = open.filter((x) => { const a = x.comments.nodes[0].author; return !isCopilot(a) && a?.login !== pr.author?.login; }).length;
      }
    } catch { for (const pr of prs) if (withComments.includes(pr.number)) { pr.cpUrls = undefined; pr.humanOpen = undefined; } }
  }
  return { viewer, prs };
}

// The 100 newest-updated merged PRs of a repo as [{ number, headRefName }], newest first (1 point). Always past the
// cache: it is asked right after a PR left the open list, and an answer from before the merge would lose it.
// ponytail: a PR merged more than 100 merges ago isn't found; ask by headRefName per branch if that matters.
const MERGED_QUERY = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){pullRequests(states:MERGED,first:100,orderBy:{field:UPDATED_AT,direction:DESC}){nodes{number headRefName}}}}`;
export async function mergedPrs(repo, cwd, on) {
  const [owner, name] = repo.split("/");
  return (await gql(MERGED_QUERY, owner, name, cwd, on, FORCE)).repository?.pullRequests.nodes ?? [];
}

// The list's Copilot badge, worked out once per poll: "high" = an open Copilot thread that is High or Medium (or of
// unknown severity), "low" = only Low ones open, "ok" = reviewed and none open, else copilot()'s "asked" / "".
// Severity comes from Copilot's overview reviews in `pr.reviews`, matched by thread URL (with latestReviews only the
// latest overview, so a thread from an older one counts as High). `urls` is undefined when the count is unknown.
export function copilotBadge(pr, urls) {
  const cp = copilot(pr);
  if (!reviewed(cp)) return { level: cp, open: 0 };
  if (!urls) return { level: cp === "clean" ? "ok" : "high", open: null };
  if (!urls.length) return { level: "ok", open: 0 };
  const sev = new Map((pr.reviews ?? []).filter((r) => isCopilot(r.author)).flatMap((r) => copilotOverview(r.body)?.issues ?? []).map((i) => [i.url, i.severity.toLowerCase()]));
  return { level: urls.every((u) => sev.get(u) === "low") ? "low" : "high", open: urls.length };
}

// The badge's tooltip.
export function copilotTip({ level, open }) {
  const s = open === 1 ? "" : "s";
  return level === "high" ? (open ? `Copilot: ${open} open thread${s}, High or Medium among them` : "Copilot reviewed: left comments")
    : level === "low" ? `Copilot: ${open} open thread${s}, all Low` : level === "ok" ? "Copilot reviewed: no open threads"
    : level === "asked" ? "Copilot is reviewing (requested, no answer yet)" : "Copilot not run yet";
}

// The status pills a PR row shows, always CI, Review, Copilot in that order: { id, key, color, tip }. Colour only, in
// the status colours (status.js): green fine, red a problem, yellow in progress or waiting for me, blue Copilot with
// only Low threads open, grey nothing yet. `ci`: ci()'s state, `approval`: approval()'s, `needMe`: my review is
// requested, `cp`: copilotBadge()'s, `open`: unresolved threads people started (openPrs' humanOpen): Review is red
// while any is open, even when approved. `t`: withStatus(theme()) (red, yellow, blue, green, grey).
export function statusPills(t, { ci: state, approval: ap, needMe, cp, open }) {
  const threads = open ? `${open} open review thread${open === 1 ? "" : "s"} from people` : "";
  const apTip = ap === "approved" ? "Approved by a reviewer" : ap === "changes" ? "Changes requested" : needMe ? "Not approved yet · your review is requested" : "Not approved yet";
  return [
    { id: "ci", key: "CI", color: { ok: t.green, fail: t.red, wait: t.yellow }[state] ?? t.grey,
      tip: { ok: "CI: all checks passed", fail: "CI: a check failed", wait: "CI: checks are running" }[state] ?? "CI: no checks" },
    { id: "ap", key: "Review", color: ap === "changes" || open ? t.red : ap === "approved" ? t.green : needMe ? t.yellow : t.grey,
      tip: [apTip, threads].filter(Boolean).join(" · ") },
    { id: "cp", key: "Copilot", color: { high: t.red, low: t.blue, ok: t.green, asked: t.yellow }[cp?.level] ?? t.grey,
      tip: copilotTip(cp ?? { level: "", open: 0 }) },
  ];
}

// Changes were requested and dealt with: everyone who requested them is asked to review again and no thread people
// started is open (humanOpen known and 0). GitHub itself keeps CHANGES_REQUESTED until that person reviews again.
// `pr`: opinions (else reviews, oldest first), reviewRequests, humanOpen.
export function reReview(pr) {
  const last = new Map();
  for (const r of pr.opinions ?? pr.reviews ?? []) if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)) last.set(r.author?.login, r.state);
  const by = [...last.keys()].filter((login) => last.get(login) === "CHANGES_REQUESTED");
  return by.length > 0 && pr.humanOpen === 0 && by.every((login) => login && pr.reviewRequests?.some((x) => x.login === login));
}

// "approved" if a human's latest review approves, "changes" if it requests changes, else "" (also while the people who
// requested changes are asked again: reReview).
// By reviews, not only reviewDecision: that one stays empty in repos that don't require reviews.
export function approval(pr) {
  if (reReview(pr)) return "";
  const last = new Map();
  for (const r of pr.reviews ?? []) if (["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)) last.set(r.author?.login, r.state);
  const states = [...last.values()];
  return pr.reviewDecision === "CHANGES_REQUESTED" || states.includes("CHANGES_REQUESTED") ? "changes"
    : pr.reviewDecision === "APPROVED" || states.includes("APPROVED") ? "approved" : "";
}

// The people side of a PR's review, as the prs rows and the agents' PR chips show it: { state, names, again }.
// state: "changes" (a person requested changes), "threads" (a thread a person other than the author started is open),
// "approved", "me" / "wait" (a request to me / only to others is pending), "commented" (a person other than the author
// only commented), "none" (nobody asked, nobody but the author reviewed; a draft too, the mod decides how to show it).
// names: the pending requests (not Copilot), a team as "a team". again: they are asked again after requesting changes (reReview).
// `pr`: an openPrs PR (reviews, opinions, reviewRequests, needMe, humanOpen, isDraft, author).
// ponytail: the list query reads only Bot/User logins, so a team request comes as {}.
export function reviewState(pr) {
  const names = (pr.reviewRequests ?? []).filter((x) => !isCopilot(x)).map((x) => x.login ?? "a team");
  const ap = approval(pr), wait = names.length ? (pr.needMe ? "me" : "wait") : "";
  const answered = (pr.reviews ?? []).some((r) => !isCopilot(r.author) && r.author?.login && r.author.login !== pr.author?.login);
  const state = ap === "changes" ? "changes" : pr.humanOpen ? "threads" : ap === "approved" ? "approved"
    : wait || (answered ? "commented" : "none");
  return { state, names, again: reReview(pr) };
}

// Copilot's overview review (<!-- ccr-overview-v2 -->): verdict, summary, issues { severity, title, url, note },
// "What changed" (markdown) and the review effort. Null for any other text (an older overview stays a plain comment).
// ponytail: parsed from Copilot's markdown; a new layout falls back to the plain comment.
export function copilotOverview(body) {
  if (!/ccr-overview/.test(body ?? "")) return null;
  const verdict = /^###\s+(.+)$/m.exec(body)?.[1]?.trim();
  if (!verdict) return null;
  const summary = body.split(/^###.+$/m)[1]?.split("<details")[0].trim() ?? "";
  const issues = [...body.matchAll(/^- .*?alt="(\w+) severity".*?\[([^\]]+)\]\(([^)]+)\)(.*)$/gm)]
    .map(([, severity, title, url, rest]) => ({ severity, title, url, note: rest.replace(/^\s*·\s*/, "").trim() }));
  const what = /<summary><strong>What changed in this PR<\/strong><\/summary>([\s\S]*?)<\/details>/.exec(body)?.[1]?.trim() ?? "";
  const effort = /<sub>([^<]+)<\/sub>/.exec(body)?.[1]?.trim() ?? "";
  return { verdict, summary, issues, what, effort };
}

// The repo name ("dokka-backend") from a PR's URL, or undefined.
export const repoOfUrl = (url) => /github\.com\/[^/]+\/([^/]+)\/pull\//.exec(url ?? "")?.[1];
