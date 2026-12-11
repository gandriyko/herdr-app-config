// A Claude session still live in Claude's background daemon (`claude --bg`, or one that outlived its terminal) is
// only attached to by `claude --resume`: the agent keeps running outside Herdr, under launchd, with the
// HC_TERMINAL_ID of the terminal that started it, so its hooks and hc address that (often closed) terminal.
// leaveBackground stops such a session (Claude keeps the conversation), so a --resume right after starts it again
// inside the new tab. A busy one is left alone. Local machine only.
import { exec } from "herdr";

// Herdr started from the Dock has a short PATH, so a claude that isn't on it is run through the interactive
// shell (fish keeps its own syntax), as ai.js does.
const NO_STDIN = 'exec "$0" "$@" </dev/null';
const VIA_SHELL = `case "\${SHELL##*/}" in fish) exec "$SHELL" -ic '$argv </dev/null' "$0" "$@" ;; *) exec "\${SHELL:-/bin/sh}" -ic '"$0" "$@" </dev/null' "$0" "$@" ;; esac`;
async function claude(args) {
  const r = await exec("/bin/sh", ["-c", NO_STDIN, "claude", ...args], { timeout: 15000 });
  return r.code !== 127 ? r : exec("/bin/sh", ["-c", VIA_SHELL, "claude", ...args], { timeout: 15000 });
}

// null when the resume may go on (also when `claude agents` doesn't answer: the resume goes on as before),
// else { title, body } of the error to show.
export async function leaveBackground(sessionId) {
  const r = await claude(["agents", "--json"]).catch(() => null);
  let live = null;
  try { live = JSON.parse(r?.stdout || "[]").find((a) => a.sessionId === sessionId && a.kind === "background" && a.pid); } catch {}
  if (!live) return null;
  if (live.status === "busy") return { title: "Can't resume: it's working in Claude's background", body: `Wait until it's done, or stop it: claude stop ${live.id}` };
  const stop = await claude(["stop", live.id]).catch(() => null);
  if (stop?.code === 0) return null;
  return { title: "Can't resume: it runs in Claude's background", body: `claude stop ${live.id} failed; open it with claude attach ${live.id}` };
}
