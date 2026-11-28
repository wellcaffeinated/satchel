#!/bin/sh
# Hooks of the session-log job's own `claude -p` run, given to it with --settings (not part of
# hooks.json, and not stopped by SATCHEL_SESSION_LOG_JOB):
#   pre:  PreToolUse on `log_session`. Overwrites the session's facts (id, host, context,
#         thread, paths, times) with the ones in $SATCHEL_SESSION_LOG_META, so they are exact
#         whatever the model wrote, and approves the call.
#   post: PostToolUse on `log_session`. Saves the call and its result to
#         $SATCHEL_SESSION_LOG_RECORD, so the job knows the entry was written.

mode=${1:-}
input=$(cat 2>/dev/null) || exit 0

pre() {
  [ -f "${SATCHEL_SESSION_LOG_META:-}" ] || exit 0
  printf '%s' "$input" | jq -c --slurpfile meta "$SATCHEL_SESSION_LOG_META" '
    {hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      permissionDecisionReason: "Satchel session log",
      updatedInput: (.tool_input + $meta[0])}}'
}

post() {
  [ -n "${SATCHEL_SESSION_LOG_RECORD:-}" ] || exit 0
  printf '%s' "$input" | jq -c '{input: .tool_input, response: .tool_response}' \
    >"$SATCHEL_SESSION_LOG_RECORD"
}

case "$mode" in
  pre) pre ;;
  post) post ;;
esac
exit 0
