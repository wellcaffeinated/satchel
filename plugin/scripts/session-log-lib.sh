#!/bin/sh
# Shared by the session-log hooks, job and sweep. Sourced after lib.sh, never run.
# See docs/design.md "Session log" and plugin/README.md for the settings.
# The defaults below are read by the scripts that source this file.
# shellcheck disable=SC2034

SATCHEL_SESSION_LOG_DEFAULT_IDLE=$((60 * 10))
SATCHEL_SESSION_LOG_DEFAULT_GRACE=30
SATCHEL_SESSION_LOG_DEFAULT_MODEL=claude-haiku-5-5
SATCHEL_SESSION_LOG_DEFAULT_MIN_BYTES=1500
SATCHEL_SESSION_LOG_DEFAULT_MAX_BYTES=60000
SATCHEL_SESSION_LOG_DEFAULT_TIMEOUT=$((60 * 5))
SATCHEL_SESSION_LOG_DEFAULT_LOCK_WAIT=$((60 * 10))
SATCHEL_SESSION_LOG_LOCK_POLL_SECONDS=1
# A lock directory without a pid file is being taken right now; only after this long is it
# treated as left behind by a job that died between mkdir and writing its pid.
SATCHEL_SESSION_LOG_LOCK_UNCLAIMED_SECONDS=4

# A whole number from the environment, else the default.
satchel_number() { # value default
  case "$1" in
    '' | *[!0-9]*) printf '%s\n' "$2" ;;
    *) printf '%s\n' "$1" ;;
  esac
}

satchel_session_log_idle() {
  satchel_number "${SATCHEL_SESSION_LOG_IDLE:-}" "$SATCHEL_SESSION_LOG_DEFAULT_IDLE"
}

# Claude Code writes a few more lines right after the Stop hooks run; the debounce starts
# watching the transcript only after this many seconds.
satchel_session_log_grace() {
  satchel_number "${SATCHEL_SESSION_LOG_GRACE:-}" "$SATCHEL_SESSION_LOG_DEFAULT_GRACE"
}

# How long the `claude -p` run may take before it is stopped.
satchel_session_log_timeout() {
  satchel_number "${SATCHEL_SESSION_LOG_TIMEOUT:-}" "$SATCHEL_SESSION_LOG_DEFAULT_TIMEOUT"
}

# How long a job waits for another run of the same session to finish.
satchel_session_log_lock_wait() {
  satchel_number "${SATCHEL_SESSION_LOG_LOCK_WAIT:-}" "$SATCHEL_SESSION_LOG_DEFAULT_LOCK_WAIT"
}

satchel_session_log_claude() {
  printf '%s\n' "${SATCHEL_SESSION_LOG_CLAUDE:-claude}"
}

# On unless SATCHEL_SESSION_LOG is off, and only with the plugin configured, jq and claude.
satchel_session_log_enabled() {
  satchel_enabled || return 1
  case "${SATCHEL_SESSION_LOG:-on}" in
    off | 0 | false | no) return 1 ;;
  esac
  command -v jq >/dev/null 2>&1 || return 1
  command -v "$(satchel_session_log_claude)" >/dev/null 2>&1
}

# Where the job keeps, per session, how far it has summarised. Not CLAUDE_PLUGIN_DATA: the
# sweep runs from cron, outside Claude Code, and must find the same files; and not the
# temp directory, which a reboot clears (the whole transcript would be summarised again).
satchel_session_log_root() {
  printf '%s\n' "${SATCHEL_SESSION_LOG_STATE:-${XDG_STATE_HOME:-$HOME/.local/state}/satchel-plugin/session-log}"
}

satchel_session_log_dir() { # session_id
  session=$(printf '%s' "$1" | tr -c 'A-Za-z0-9_.-' '_')
  [ -n "$session" ] || return 1
  dir="$(satchel_session_log_root)/$session"
  mkdir -p "$dir" 2>/dev/null || return 1
  printf '%s\n' "$dir"
}

# The session id of a transcript: its file name without .jsonl.
satchel_session_of_transcript() { # path
  basename "$1" .jsonl
}

# Subagents write their own transcripts under <session>/subagents/; those are not sessions.
satchel_is_subagent_transcript() { # path
  case "$1" in
    */subagents/*) return 0 ;;
  esac
  return 1
}

satchel_log_line() { # message
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$1" >>"$(satchel_session_log_root)/job.log" 2>/dev/null
}

# Starts the job fully detached and returns at once: SessionEnd hooks get about 1.5 seconds,
# and a Stop hook must not hold up the next turn.
satchel_session_log_launch() { # transcript delay_seconds
  job="$(dirname "$0")/session-log-job.sh"
  mkdir -p "$(satchel_session_log_root)" 2>/dev/null || return 0
  log="$(satchel_session_log_root)/job.log"
  if command -v setsid >/dev/null 2>&1; then
    setsid nohup sh "$job" "$1" "$2" </dev/null >>"$log" 2>&1 &
  else
    nohup sh "$job" "$1" "$2" </dev/null >>"$log" 2>&1 &
  fi
}
