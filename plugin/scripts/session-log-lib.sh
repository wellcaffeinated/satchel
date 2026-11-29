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
SATCHEL_SESSION_LOG_DEFAULT_SWEEP=$((60 * 60))
SATCHEL_SESSION_LOG_DEFAULT_MAX_FAILURES=5
# A failed run is retried after this long, doubling with each failure in a row.
SATCHEL_SESSION_LOG_RETRY_BASE_SECONDS=$((60 * 60))
# After a usage limit whose reset time could not be read.
SATCHEL_SESSION_LOG_LIMIT_FALLBACK_SECONDS=$((60 * 60))
# Past a limit's stated reset, in case the clocks differ a little.
SATCHEL_SESSION_LOG_LIMIT_MARGIN_SECONDS=60
SECONDS_PER_DAY=$((60 * 60 * 24))
# A sweep gate directory this old was left by a hook that was killed while holding it.
SATCHEL_SESSION_LOG_GATE_STALE_MINUTES=1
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

# Seconds between the automatic sweeps SessionStart starts; fails when they are switched off.
satchel_session_log_sweep_interval() {
  case "${SATCHEL_SESSION_LOG_SWEEP:-}" in
    off | 0 | false | no) return 1 ;;
  esac
  satchel_number "${SATCHEL_SESSION_LOG_SWEEP:-}" "$SATCHEL_SESSION_LOG_DEFAULT_SWEEP"
}

# How many failed runs in a row the sweep retries before it waits for the transcript to grow.
satchel_session_log_max_failures() {
  satchel_number "${SATCHEL_SESSION_LOG_MAX_FAILURES:-}" "$SATCHEL_SESSION_LOG_DEFAULT_MAX_FAILURES"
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

# Where a session's state is, without creating it: a read-only look (the sweep's --dry-run)
# must not leave a folder behind for every transcript.
satchel_session_log_dir_path() { # session_id
  state_name=$(printf '%s' "$1" | tr -c 'A-Za-z0-9_.-' '_')
  [ -n "$state_name" ] || return 1
  printf '%s\n' "$(satchel_session_log_root)/$state_name"
}

satchel_session_log_dir() { # session_id
  state_path=$(satchel_session_log_dir_path "$1") || return 1
  mkdir -p "$state_path" 2>/dev/null || return 1
  printf '%s\n' "$state_path"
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

# Runs a command fully detached, its output appended to a file, and returns at once.
satchel_run_detached() { # logfile command...
  detached_log=$1
  shift
  if command -v setsid >/dev/null 2>&1; then
    setsid nohup "$@" </dev/null >>"$detached_log" 2>&1 &
  else
    nohup "$@" </dev/null >>"$detached_log" 2>&1 &
  fi
}

# Starts the job fully detached and returns at once: SessionEnd hooks get about 1.5 seconds,
# and a Stop hook must not hold up the next turn.
satchel_session_log_launch() { # transcript delay_seconds
  mkdir -p "$(satchel_session_log_root)" 2>/dev/null || return 0
  satchel_run_detached "$(satchel_session_log_root)/job.log" \
    sh "$(dirname "$0")/session-log-job.sh" "$1" "$2"
}

# Claims the right to start a sweep: succeeds for one caller per interval, however many
# sessions start together. The check and the timestamp write happen under a mkdir gate; a
# caller that finds the gate taken lets the other one decide.
satchel_take_sweep_slot() { # interval_seconds
  slot_root=$(satchel_session_log_root)
  slot_gate="$slot_root/sweep.gate"
  mkdir -p "$slot_root" 2>/dev/null || return 1
  if ! mkdir "$slot_gate" 2>/dev/null; then
    [ -n "$(find "$slot_gate" -maxdepth 0 -mmin "+$SATCHEL_SESSION_LOG_GATE_STALE_MINUTES" 2>/dev/null)" ] || return 1
    rm -rf "$slot_gate"
    mkdir "$slot_gate" 2>/dev/null || return 1
  fi
  slot_last=$(satchel_number "$(cat "$slot_root/sweep-last" 2>/dev/null)" 0)
  slot_now=$(date +%s)
  if [ "$((slot_now - slot_last))" -lt "$1" ]; then
    rmdir "$slot_gate"
    return 1
  fi
  printf '%s\n' "$slot_now" >"$slot_root/sweep-last"
  rmdir "$slot_gate"
}

# SessionStart: starts the sweep detached, at most once per interval on this machine. Local
# only: no network, and it returns at once.
satchel_session_log_sweep_launch() {
  satchel_session_log_enabled || return 0
  sweep_every=$(satchel_session_log_sweep_interval) || return 0
  satchel_take_sweep_slot "$sweep_every" || return 0
  satchel_run_detached "$(satchel_session_log_root)/job.log" \
    sh "$(dirname "$0")/session-log-sweep.sh"
}
