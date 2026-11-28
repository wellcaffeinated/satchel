#!/bin/sh
# SessionEnd hook: starts the session-log job for this session at once, fully detached, and
# exits (SessionEnd hooks get about 1.5 seconds). No network: the job summarises the
# transcript with `claude -p`, which calls `log_session` over Claude Code's MCP connection.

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
satchel_session_log_launch "$transcript" 0
exit 0
