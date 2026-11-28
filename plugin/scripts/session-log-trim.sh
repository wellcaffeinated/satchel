#!/bin/sh
# Prints the part of a Claude Code transcript a session-log summary needs: lines skip+1 to
# skip+take (all after skip when take is empty) through session-log-trim.jq, with each run
# of tool calls merged into one line and the whole cut to SATCHEL_SESSION_LOG_MAX_CHARS
# (the start and the end are kept). Needs jq.
#   session-log-trim.sh <transcript> [skip] [take]

dir_of_this_script=$(dirname "$0")
# shellcheck source=session-log-lib.sh
. "$dir_of_this_script/session-log-lib.sh" || exit 1

transcript=$1
skip=$(satchel_number "${2:-}" 0)
take=${3:-}
TOOLS_PER_LINE_MAX=12
# Of the characters kept when cutting, the share taken from the start (the session's purpose).
HEAD_SHARE_PERCENT=25

selected_lines() {
  if [ -n "$take" ]; then
    tail -n "+$((skip + 1))" "$transcript" | head -n "$take"
  else
    tail -n "+$((skip + 1))" "$transcript"
  fi
}

# TOOL lines in a row become one "TOOLS: a; b; c" line, at most TOOLS_PER_LINE_MAX named.
merge_tool_runs() {
  awk -v max="$TOOLS_PER_LINE_MAX" '
    function flush() {
      if (count == 0) return
      line = "TOOLS: " names
      if (count > max) line = line "; and " (count - max) " more"
      print line
      count = 0; names = ""
    }
    /^TOOL / {
      count++
      if (count <= max) names = names (count > 1 ? "; " : "") substr($0, 6)
      next
    }
    { flush(); print }
    END { flush() }
  '
}

# Keeps the first and last parts of a long text, with a marker saying how much was dropped.
cut_to_size() {
  max=$(satchel_number "${SATCHEL_SESSION_LOG_MAX_CHARS:-}" "$SATCHEL_SESSION_LOG_DEFAULT_MAX_CHARS")
  text=$(cat)
  size=$(printf '%s' "$text" | wc -c | tr -d ' ')
  if [ "$size" -le "$max" ]; then
    printf '%s\n' "$text"
    return
  fi
  head_chars=$((max * HEAD_SHARE_PERCENT / 100))
  tail_chars=$((max - head_chars))
  printf '%s' "$text" | head -c "$head_chars"
  printf '\n[... %s characters left out ...]\n' "$((size - max))"
  printf '%s\n' "$text" | tail -c "$tail_chars"
}

[ -f "$transcript" ] || exit 1
selected_lines | jq -R -r -f "$dir_of_this_script/session-log-trim.jq" 2>/dev/null |
  merge_tool_runs | cut_to_size
