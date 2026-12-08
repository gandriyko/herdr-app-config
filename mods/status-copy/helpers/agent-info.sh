#!/bin/sh
# Saves the model, effort and context fill of the agent in this Herdr terminal for status-copy:
# data/status-copy/agents/$HC_TERMINAL_ID.json = { app, model, effort, ctx (percent), used, size }.
#   claude: stdin is Claude Code's status line JSON (call it from the statusLine command).
#   codex:  stdin is a Codex hook payload (UserPromptSubmit, Stop); reads its transcript_path.
# Outside Herdr (no HC_TERMINAL_ID) it does nothing. It writes only when the answer changed, prints
# nothing and always exits 0, so it never breaks the status line or the hook.
[ -n "$HC_TERMINAL_ID" ] || { cat >/dev/null; exit 0; }
case "$HC_TERMINAL_ID" in *[!A-Za-z0-9_-]*) cat >/dev/null; exit 0;; esac
dir="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/data/status-copy/agents"
in=$(cat)

case "$1" in
  claude)
    out=$(printf '%s' "$in" | jq -c '{app: "claude", model: (.model.display_name // .model.id // null),
      effort: (.effort.level // null), ctx: (.context_window.used_percentage // null),
      used: null, size: (.context_window.context_window_size // null)}' 2>/dev/null) ;;
  claude-hook)
    # A Claude Code hook payload (SessionStart, UserPromptSubmit, Stop): the newest main-thread api-request
    # of its transcript has model and effort, the newest main-thread reply has the tokens in context.
    # A new session has no transcript until its first reply (measured: SessionStart and the first
    # UserPromptSubmit see none) and the payload has no model, so then the model is the one chosen
    # explicitly (claude --model, ANTHROPIC_MODEL, "model" in settings), else the one of the newest
    # other transcript of the same project folder; the context fill stays empty until the first reply.
    t=$(printf '%s' "$in" | jq -r '.transcript_path // empty' 2>/dev/null)
    [ -n "$t" ] || exit 0
    fresh=false; pick=""; eff=""
    if [ ! -f "$t" ]; then
      fresh=true
      pid=$PPID
      for _ in 1 2 3; do
        [ -n "$pid" ] && [ "$pid" -gt 1 ] 2>/dev/null || break
        a=$(ps -o args= -p "$pid" 2>/dev/null)
        case "${a%% *}" in claude|*/claude)
          pick=$(printf '%s' "$a" | sed -n 's/.* --model[ =]\([^ ]*\).*/\1/p'); break;; esac
        pid=$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d ' ')
      done
      cwd=$(printf '%s' "$in" | jq -r '.cwd // empty' 2>/dev/null)
      sets="$cwd/.claude/settings.local.json $cwd/.claude/settings.json $HOME/.claude/settings.json"
      [ -n "$pick" ] || pick=$ANTHROPIC_MODEL
      [ -n "$pick" ] || pick=$(for s in $sets; do [ -f "$s" ] && jq -r '.model // empty' "$s" 2>/dev/null; done | head -n 1)
      eff=${CLAUDE_CODE_EFFORT_LEVEL:-$(for s in $sets; do [ -f "$s" ] && jq -r '.effortLevel // empty' "$s" 2>/dev/null; done | head -n 1)}
      t=$(ls -t "$(dirname "$t")"/*.jsonl 2>/dev/null | head -n 1)
      [ -f "$t" ] || [ -n "$pick" ] || exit 0
    fi
    out=$( { [ -f "$t" ] && tail -n 600 "$t"; } | grep -E '"type":"(api-request|assistant)"' \
      | jq -cs --argjson fresh "$fresh" --arg pick "$pick" --arg eff "$eff" '
      (map(select(.type == "api-request" and (.querySource // "repl_main_thread") == "repl_main_thread")) | last | .params) as $p
      | (map(select(.type == "assistant" and .isSidechain != true and .message.usage != null)) | last | .message) as $m
      | (if $pick != "" then $pick else ($p.model // $m.model // null) end) as $id
      | (if $fresh then null else ($m.usage | if . then (.input_tokens // 0) + (.cache_creation_input_tokens // 0) + (.cache_read_input_tokens // 0) else null end) end) as $u
      # The window is not in the transcript: 1M when asked for ([1m], a context-1m beta) or a Claude 5 model
      # (Claude Code reported 1000000 for Opus 5.5), else 200k.
      | (if ($id // "" | test("\\[1m\\]")) or (($p.betas // []) | any(test("context-1m"))) or ($id // "" | test("-5(-|$)")) then 1000000 else 200000 end) as $s
      | ($id // "" | sub("\\[.*\\]$"; "") | sub("^claude-"; "") | sub("-[0-9]{8}$"; "") | split("-")) as $w
      | {app: "claude",
         model: (if $id == null then null else
           [([$w[] | select(test("^[0-9]+$") | not) | (.[:1] | ascii_upcase) + .[1:]] | join(" ")),
            ([$w[] | select(test("^[0-9]+$"))] | join("."))] | map(select(. != "")) | join(" ") end),
         effort: (if $eff != "" then $eff elif $pick != "" and $fresh then null else ($p.output_config.effort // null) end),
         ctx: (if $u then ($u * 100 / $s | floor) else null end), used: $u, size: $s}' 2>/dev/null) ;;
  codex)
    # The newest turn_context has model and effort; the newest token_count has the fill and the window.
    # Without a turn_context or a transcript (status-copy runs this with "{}" for a Codex terminal that has
    # no file yet: Codex runs even SessionStart only with the first prompt, measured): the payload's model
    # (UserPromptSubmit and Stop carry one), else model and model_reasoning_effort of config.toml.
    t=$(printf '%s' "$in" | jq -r '.transcript_path // empty' 2>/dev/null)
    pm=$(printf '%s' "$in" | jq -r '.model // empty' 2>/dev/null)
    cfg="${CODEX_HOME:-$HOME/.codex}/config.toml"
    cm=$(sed -n 's/^model *= *"\([^"]*\)".*/\1/p' "$cfg" 2>/dev/null | head -n 1)
    ce=$(sed -n 's/^model_reasoning_effort *= *"\([^"]*\)".*/\1/p' "$cfg" 2>/dev/null | head -n 1)
    [ -f "$t" ] || [ -n "$pm$cm" ] || exit 0
    out=$( { [ -f "$t" ] && tail -n 400 "$t"; } | grep -E '"type":"(turn_context|token_count)"' \
      | jq -cs --arg pm "$pm" --arg cm "$cm" --arg ce "$ce" '
      (map(select(.type == "turn_context")) | last | .payload) as $c
      | (map(select(.payload.type? == "token_count" and .payload.info != null)) | last | .payload.info) as $i
      | ($i.last_token_usage.input_tokens // null) as $u | ($i.model_context_window // null) as $s
      | {app: "codex",
         model: ($c.model // (if $pm != "" then $pm elif $cm != "" then $cm else null end)),
         effort: (if $c then $c.effort // null elif $ce != "" then $ce else null end),
         ctx: (if $u and $s and $s > 0 then ($u * 100 / $s | floor) else null end), used: $u, size: $s}' 2>/dev/null) ;;
  *) exit 0 ;;
esac
[ -n "$out" ] || exit 0

mkdir -p "$dir" 2>/dev/null || exit 0
f="$dir/$HC_TERMINAL_ID.json"
[ "$(cat "$f" 2>/dev/null)" = "$out" ] && exit 0
printf '%s\n' "$out" >"$f.tmp" && mv "$f.tmp" "$f"
# Files of terminals gone for a week.
find "$dir" -name '*.json' -mtime +7 -delete 2>/dev/null
exit 0
