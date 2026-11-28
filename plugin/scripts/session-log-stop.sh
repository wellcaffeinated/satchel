#!/bin/sh
# Stop hook: after each turn, starts the session-log job with a delay (SATCHEL_SESSION_LOG_IDLE,
# 10 minutes by default). A job quits when the transcript changed while it waited, so only the
# job after the last turn before a quiet spell summarises. Returns at once; no network.

# shellcheck source-path=SCRIPTDIR

dir_of_this_script=$(dirname "$0")
# shellcheck source=lib.sh
. "$dir_of_this_script/lib.sh" || exit 0
# shellcheck source=session-log-lib.sh
. "$dir_of_this_script/session-log-lib.sh" || exit 0

satchel_session_log_enabled || exit 0
input=$(cat 2>/dev/null) || exit 0
transcript=$(printf '%s' "$input" | jq -r '.transcript_path // empty' 2>/dev/null)
[ -n "$transcript" ] && [ -f "$transcript" ] || exit 0
satchel_is_subagent_transcript "$transcript" && exit 0
satchel_session_log_launch "$transcript" "$(satchel_session_log_idle)"
exit 0
