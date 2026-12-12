// The models and effort levels an agent's CLI offers, asked of the CLI itself.
// catalog = { models: [{ value, label, efforts: [level], more? }] }; `more` = the CLI's own picker keeps it behind "more".
import { exec } from "herdr";

// Herdr started from the Dock has a short PATH, so a CLI that isn't on it is run through the login interactive shell
// (fish keeps its own syntax). $IN is the CLI's stdin.
const DIRECT = 'printf "%s\\n" "$IN" | "$0" "$@"';
const VIA_SHELL = `case "\${SHELL##*/}" in fish) printf "%s\\n" "$IN" | "$SHELL" -lic '$argv' "$0" "$@" ;; *) printf "%s\\n" "$IN" | "\${SHELL:-/bin/sh}" -lic '"$0" "$@"' "$0" "$@" ;; esac`;

const sources = {
  // The model catalog codex's /model picker uses (~1 MB: it carries every model's instructions).
  codex: {
    argv: ["codex", "debug", "models"],
    input: "",
    parse(out) {
      const { models } = JSON.parse(out.slice(out.indexOf("{")));
      return models.filter(m => m.visibility === "list")
        .sort((a, b) => a.priority - b.priority)
        .map(m => ({
          value: m.slug,
          label: m.display_name || m.slug,
          efforts: (m.supported_reasoning_levels ?? []).map(level => level.effort),
        }));
    },
  },
  // The Agent SDK's handshake: answers with the /model list and ends at EOF, without a prompt or a model call.
  // --safe-mode: no hooks, plugins or MCP servers start for it.
  claude: {
    argv: ["claude", "-p", "--safe-mode", "--no-session-persistence", "--verbose",
      "--input-format", "stream-json", "--output-format", "stream-json"],
    input: JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } }),
    parse(out) {
      const line = out.split("\n").find(text => text.startsWith("{") && text.includes('"control_response"'));
      return JSON.parse(line).response.response.models.map(m => ({
        value: m.value,
        label: m.displayName || m.value,
        efforts: m.supportedEffortLevels ?? [],
        ...(m.overflow ? { more: true } : {}),
      }));
    },
  },
};

// Throws when the CLI is missing, fails or answers in another format.
export async function loadCatalog(program, machine) {
  const { argv, input, parse } = sources[program];
  const ask = script => exec("/bin/sh", ["-c", `IN='${input}'; ${script}`, ...argv], { on: machine, timeout: 20000 });
  let result = await ask(DIRECT);
  if (result.code === 127) result = await ask(VIA_SHELL);
  if (result.code !== 0) throw new Error(result.stderr || `${argv[0]} exited with ${result.code}`);
  const models = parse(result.stdout);
  if (!models.length) throw new Error(`${argv[0]} listed no models`);
  return { models };
}

const norm = text => text.toLowerCase().replace(/[\s-]+/g, "-");

// The catalog's model for a name shown in a status line ("Opus 5.5", "agent (Opus 5.5 (1M context))", "GPT-6.2 Sol").
export function findModel(catalog, shown) {
  if (!catalog || !shown) return null;
  const name = norm(shown);
  const longest = key => catalog.models.filter(m => name.includes(norm(key(m))))
    .sort((a, b) => key(b).length - key(a).length)[0];
  const byLabel = longest(m => m.label);
  if (byLabel) return byLabel;
  // A bare alias ("Opus"); "Opus 4.1" that the CLI doesn't list must not pass for today's "opus".
  return catalog.models.find(m => name.includes(norm(m.value)) && !new RegExp(`${norm(m.value)}-\\d`).test(name)) ?? null;
}

// The levels of that model, or, when it isn't known, every level some model has.
export function effortLevels(catalog, model) {
  if (model) return model.efforts;
  return [...new Set((catalog?.models ?? []).flatMap(m => m.efforts))];
}
