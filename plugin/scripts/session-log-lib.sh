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
# After a run that could not reach the Satchel server (signed out, or the server down).
SATCHEL_SESSION_LOG_UNREACHABLE_RETRY_SECONDS=$((60 * 60))
# Past a limit's stated reset, in case the clocks differ a little.
SATCHEL_SESSION_LOG_LIMIT_MARGIN_SECONDS=60
SECONDS_PER_DAY=$((60 * 60 * 24))
# Of the characters kept when a text is cut, the share taken from its start.
SATCHEL_TRIM_HEAD_SHARE_PERCENT=25
TIMED_OUT_STATUS=124
# What a job exits with when its run hit a usage limit, or could not reach the Satchel server;
# a sweep stops on either, since every run after it would fail the same way.
USAGE_LIMIT_STATUS=3
UNREACHABLE_STATUS=4
# A sweep gate directory this old was left by a hook that was killed while holding it.
SATCHEL_SESSION_LOG_GATE_STALE_MINUTES=1
# A lock directory without a pid file is being taken right now; only after this long is it
# treated as left behind by a job that died between mkdir and writing its pid.
SATCHEL_SESSION_LOG_LOCK_UNCLAIMED_SECONDS=4
# Claude Code records how a session was started (entrypoint) within its first few entries.
SATCHEL_ENTRYPOINT_SCAN_LINES=50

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

# Sessions started by `claude -p` or the Agent SDK (entrypoint sdk-cli, sdk-ts, sdk-py) are
# other tools' one-shot calls: naming a chat, summarising a meeting, picking a branch name.
# Logging them would bury the sessions a person worked in. Reads only the transcript's start,
# so the sweep can ask it of every candidate.
satchel_is_headless_transcript() { # path
  headless_entrypoint=$(head -n "$SATCHEL_ENTRYPOINT_SCAN_LINES" "$1" 2>/dev/null |
    jq -R -r 'fromjson? | .entrypoint? // empty' 2>/dev/null | head -n 1)
  case "$headless_entrypoint" in
    sdk-*) return 0 ;;
  esac
  return 1
}

# Subagents write their own transcripts under <session>/subagents/; those are not sessions.
satchel_is_subagent_transcript() { # path
  case "$1" in
    */subagents/*) return 0 ;;
  esac
  return 1
}

satchel_log_line() { # message
  mkdir -p "$(satchel_session_log_root)" 2>/dev/null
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

# Claims the right to start a recurring job: succeeds for one caller per interval, however
# many sessions start together. The check and the timestamp write happen under a mkdir gate; a
# caller that finds the gate taken lets the other one decide. The timestamp is <name>-last in
# the root folder.
satchel_take_slot() { # root name interval_seconds
  slot_root=$1
  slot_gate="$slot_root/$2.gate"
  mkdir -p "$slot_root" 2>/dev/null || return 1
  if ! mkdir "$slot_gate" 2>/dev/null; then
    [ -n "$(find "$slot_gate" -maxdepth 0 -mmin "+$SATCHEL_SESSION_LOG_GATE_STALE_MINUTES" 2>/dev/null)" ] || return 1
    rm -rf "$slot_gate"
    mkdir "$slot_gate" 2>/dev/null || return 1
  fi
  slot_last=$(satchel_number "$(cat "$slot_root/$2-last" 2>/dev/null)" 0)
  slot_now=$(date +%s)
  if [ "$((slot_now - slot_last))" -lt "$3" ]; then
    rmdir "$slot_gate"
    return 1
  fi
  printf '%s\n' "$slot_now" >"$slot_root/$2-last"
  rmdir "$slot_gate"
}

satchel_take_sweep_slot() { # interval_seconds
  satchel_take_slot "$(satchel_session_log_root)" sweep "$1"
}

# Runs a command for at most `seconds`, then stops it; exit status 124 means it was stopped.
# Without a `timeout` command (stock macOS) the command runs unbounded.
satchel_with_time_limit() { # seconds command...
  limit_seconds=$1
  shift
  if command -v timeout >/dev/null 2>&1; then
    timeout -k 10 "$limit_seconds" "$@"
  else
    "$@"
  fi
}

# A `claude -p` run reports a usage or rate limit as an API error 429 in its JSON result.
satchel_hit_usage_limit() { # result_json_file
  jq -e '.is_error == true and (.api_error_status == 429 or .api_error == "usage_limit_reached")' \
    "$1" >/dev/null 2>&1
}

# The Satchel server's status in a `claude -p` stream's init event ("connected", "needs-auth",
# "failed", "pending"), under its own name or the plugin's; "missing" when the run started
# without it, and nothing when the run never got as far as its init event.
satchel_server_status() { # stream_jsonl_file
  jq -r 'select(.type == "system" and .subtype == "init")
    | [.mcp_servers[]? | select(.name == "satchel" or .name == "plugin:satchel:satchel")
      | .status][0] // "missing"' "$1" 2>/dev/null | head -n 1
}

# The limit's message names when it lifts: "resets 9pm (America/Toronto)". Prints that moment
# as epoch seconds, or nothing when the message does not say it that way or `date` cannot
# convert it (only GNU date takes -d).
satchel_limit_reset_epoch() { # result_json_file
  stated=$(jq -r '.result // empty' "$1" 2>/dev/null | sed -n \
    's/.*resets \([0-9]\{1,2\}\(:[0-9][0-9]\)\{0,1\} \{0,1\}[ap]m\) (\([A-Za-z_/+-]*\)).*/\1 \3/p' | head -n 1)
  [ -n "$stated" ] || return 0
  clock=${stated% *}
  zone=${stated##* }
  reset=$(TZ=$zone date -d "$clock" +%s 2>/dev/null) || return 0
  now=$(date +%s)
  [ "$reset" -gt "$now" ] || reset=$((reset + SECONDS_PER_DAY))
  printf '%s\n' "$reset"
}

# Keeps the first and last parts of a long text read from stdin, with a marker saying how much
# was dropped (the start says what the session was for, the end where it stands).
satchel_cut_to_size() { # max_bytes
  cut_max=$1
  cut_text=$(cat)
  cut_size=$(printf '%s' "$cut_text" | wc -c | tr -d ' ')
  if [ "$cut_size" -le "$cut_max" ]; then
    printf '%s\n' "$cut_text"
    return
  fi
  cut_head=$((cut_max * SATCHEL_TRIM_HEAD_SHARE_PERCENT / 100))
  cut_tail=$((cut_max - cut_head))
  printf '%s' "$cut_text" | head -c "$cut_head" | satchel_whole_characters
  printf '\n[... about %s bytes left out ...]\n' "$((cut_size - cut_max))"
  printf '%s\n' "$cut_text" | tail -c "$cut_tail" | satchel_whole_characters
}

# Drops the bytes of a character that a byte-count cut split in two.
satchel_whole_characters() {
  if command -v iconv >/dev/null 2>&1; then
    # iconv -c drops the invalid bytes and then exits 1 for them; that is the point here.
    iconv -c -f UTF-8 -t UTF-8 2>/dev/null || true
  else
    cat
  fi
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
