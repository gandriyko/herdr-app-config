#!/bin/sh
# Saves the model, effort and context fill of the agent in this Herdr terminal for status-copy:
# data/status-copy/agents/$HC_TERMINAL_ID.json = { app, model, effort, ctx (percent), used, size }.
#   claude: stdin is Claude Code's status line JSON (call it from the statusLine command).
#   codex:  stdin is a Codex hook payload (SessionStart, UserPromptSubmit, Stop); reads its transcript_path.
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
    t=$(printf '%s' "$in" | jq -r '.transcript_path // empty' 2>/dev/null)
    [ -f "$t" ] || exit 0
    out=$(tail -n 600 "$t" | grep -E '"type":"(api-request|assistant)"' | jq -cs '
      (map(select(.type == "api-request" and (.querySource // "repl_main_thread") == "repl_main_thread")) | last | .params) as $p
      | (map(select(.type == "assistant" and .isSidechain != true and .message.usage != null)) | last | .message) as $m
      | ($p.model // $m.model // null) as $id
      | ($m.usage | if . then (.input_tokens // 0) + (.cache_creation_input_tokens // 0) + (.cache_read_input_tokens // 0) else null end) as $u
      # The window is not in the transcript: 1M when asked for ([1m], a context-1m beta) or a Claude 5 model
      # (Claude Code reported 1000000 for Opus 5.5), else 200k.
      | (if ($id // "" | test("\\[1m\\]")) or (($p.betas // []) | any(test("context-1m"))) or ($id // "" | test("-5(-|$)")) then 1000000 else 200000 end) as $s
      | ($id // "" | sub("\\[.*\\]$"; "") | sub("^claude-"; "") | sub("-[0-9]{8}$"; "") | split("-")) as $w
      | {app: "claude",
         model: (if $id == null then null else
           ([$w[] | select(test("^[0-9]+$") | not) | (.[:1] | ascii_upcase) + .[1:]] | join(" "))
           + " " + ([$w[] | select(test("^[0-9]+$"))] | join(".")) end),
         effort: ($p.output_config.effort // null),
         ctx: (if $u then ($u * 100 / $s | floor) else null end), used: $u, size: $s}' 2>/dev/null) ;;
  codex)
    t=$(printf '%s' "$in" | jq -r '.transcript_path // empty' 2>/dev/null)
    [ -f "$t" ] || exit 0
    # The newest turn_context has model and effort; the newest token_count has the fill and the window.
    out=$(tail -n 400 "$t" | grep -E '"type":"(turn_context|token_count)"' | jq -cs '
      (map(select(.type == "turn_context")) | last | .payload) as $c
      | (map(select(.payload.type? == "token_count" and .payload.info != null)) | last | .payload.info) as $i
      | ($i.last_token_usage.input_tokens // null) as $u | ($i.model_context_window // null) as $s
      | {app: "codex", model: ($c.model // null), effort: ($c.effort // null),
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
