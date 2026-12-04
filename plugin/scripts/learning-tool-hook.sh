#!/bin/sh
# Hooks of the vetting run's own `claude -p` (given to it with --settings), on `memorize`:
#   pre:  denies a call that looks like it holds a credential, one that claims the origin
#         `imported`, one that replaces a memory and sets an origin other than `stated` (the
#         write would change the origin of a memory whose origin the hook cannot see, and
#         the vetting script's check for rewritten stated memories reads it from the reply),
#         and any call past the batch's cap. Whatever the model decided, the
#         write is checked here, by code that reads no transcript.
#   post: appends the call and the server's reply to $SATCHEL_LEARNING_RECORD, so the vetting
#         script knows which memories were really written, and under which ids.
# Environment: SATCHEL_LEARNING_RECORD, SATCHEL_LEARNING_CAP, SATCHEL_LEARNING_SECRET.

mode=${1:-}
input=$(cat 2>/dev/null) || exit 0

deny() { # reason
  jq -nc --arg reason "$1" '{hookSpecificOutput: {hookEventName: "PreToolUse",
    permissionDecision: "deny", permissionDecisionReason: $reason}}'
}

written_so_far() {
  wc -l <"${SATCHEL_LEARNING_RECORD:-/dev/null}" 2>/dev/null | tr -d ' '
}

pre() {
  if printf '%s' "$input" | jq -e --arg secret "${SATCHEL_LEARNING_SECRET:-^$}" \
    '.tool_input | tostring | test($secret; "i")' >/dev/null 2>&1; then
    deny "The memory looks like it contains a credential."
    return
  fi
  if [ "$(printf '%s' "$input" | jq -r '.tool_input.origin // ""')" = imported ]; then
    deny "A learned memory is stated or inferred, never imported."
    return
  fi
  if printf '%s' "$input" | jq -e '.tool_input | has("replaces") and (.replaces != null)
    and has("origin") and (.origin != null) and (.origin != "stated")' >/dev/null 2>&1; then
    deny "When replacing a memory, leave origin out so the memory keeps its own."
    return
  fi
  if [ "$(written_so_far)" -ge "${SATCHEL_LEARNING_CAP:-0}" ]; then
    deny "This batch has reached its limit of memories."
  fi
}

post() {
  [ -n "${SATCHEL_LEARNING_RECORD:-}" ] || exit 0
  printf '%s' "$input" | jq -c '{input: .tool_input, response: .tool_response}' \
    >>"$SATCHEL_LEARNING_RECORD"
}

case "$mode" in
  pre) pre ;;
  post) post ;;
esac
exit 0
