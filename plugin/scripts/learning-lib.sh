#!/bin/sh
# Shared by the learning sweep scripts. Sourced after lib.sh and session-log-lib.sh, never run.
# See docs/design.md "Learning sweep" and plugin/README.md for the settings.
# The defaults below are read by the scripts that source this file.
# shellcheck disable=SC2034

SATCHEL_LEARNING_DEFAULT_INTERVAL=$((60 * 60 * 24))
SATCHEL_LEARNING_DEFAULT_MODEL=claude-sonnet-5-5
SATCHEL_LEARNING_DEFAULT_VET_MODEL=claude-opus-5-5
SATCHEL_LEARNING_DEFAULT_TIMEOUT=$((60 * 5))
SATCHEL_LEARNING_DEFAULT_VET_TIMEOUT=$((60 * 15))
SATCHEL_LEARNING_DEFAULT_MAX_BYTES=80000
SATCHEL_LEARNING_DEFAULT_BATCH=20
SATCHEL_LEARNING_DEFAULT_MAX_CANDIDATES=8
SATCHEL_LEARNING_DEFAULT_MAX_FAILURES=3
SATCHEL_LEARNING_DEFAULT_SESSIONS=10
# What learning-extract.sh exits with when it started no model run (nothing new, no signal,
# waiting to retry): the sweep does not count such a session against its --sessions limit.
SATCHEL_LEARNING_NO_MODEL_STATUS=4
SATCHEL_LEARNING_DEFAULT_DAYS=2
# A failed extraction is retried after this long, doubling with each failure in a row.
SATCHEL_LEARNING_RETRY_BASE_SECONDS=$((60 * 60))
# Quotes in the transcript are clipped to these lengths (errors say more than successes).
SATCHEL_LEARNING_CLIP_ERROR=400
SATCHEL_LEARNING_CLIP_RESULT=160

# Satchel's tools that write, under both names the server's tools can have.
SATCHEL_LEARNING_WRITE_TOOLS="memorize forget save_reference save_technique checkpoint log_session"

# Records that the sweep hit a usage limit, for the sweep to read: it stops, and does not
# start again early. Prints the time (epoch seconds) after which to try again.
satchel_learning_record_limit() { # result_json_file
  limit_reset=$(satchel_limit_reset_epoch "$1")
  if [ -n "$limit_reset" ]; then
    limit_retry_at=$((limit_reset + SATCHEL_SESSION_LOG_LIMIT_MARGIN_SECONDS))
  else
    limit_retry_at=$(($(date +%s) + SATCHEL_SESSION_LOG_LIMIT_FALLBACK_SECONDS))
  fi
  mkdir -p "$(satchel_learning_root)" 2>/dev/null
  printf '%s\n' "$limit_retry_at" >"$(satchel_learning_root)/limit-until"
  printf '%s\n' "$limit_retry_at"
}

# Where the learning sweep keeps its state: apart from the session log's, which has its own
# lifetime. Not CLAUDE_PLUGIN_DATA, for the same reasons as the session log.
satchel_learning_root() {
  printf '%s\n' "${SATCHEL_LEARNING_STATE:-${XDG_STATE_HOME:-$HOME/.local/state}/satchel-plugin/learning}"
}

# The seconds between automatic sweeps; fails when they are switched off.
satchel_learning_interval() {
  case "${SATCHEL_LEARNING_SWEEP:-}" in
    off | 0 | false | no) return 1 ;;
  esac
  satchel_number "${SATCHEL_LEARNING_SWEEP:-}" "$SATCHEL_LEARNING_DEFAULT_INTERVAL"
}

satchel_learning_claude() {
  printf '%s\n' "${SATCHEL_LEARNING_CLAUDE:-$(satchel_session_log_claude)}"
}

# Off unless the plugin is configured with jq and claude, and SATCHEL_LEARNING is not off.
# The learning sweep reads transcripts: it is its own switch, apart from the session log's.
satchel_learning_enabled() {
  satchel_enabled || return 1
  case "${SATCHEL_LEARNING:-on}" in
    off | 0 | false | no) return 1 ;;
  esac
  command -v jq >/dev/null 2>&1 || return 1
  command -v "$(satchel_learning_claude)" >/dev/null 2>&1
}

# on (vetted memories are written), dry (decisions are logged, nothing is written) or off
# (candidates are only queued).
satchel_learning_vet_mode() {
  case "${SATCHEL_LEARNING_VET:-on}" in
    dry | off) printf '%s\n' "$SATCHEL_LEARNING_VET" ;;
    *) printf 'on\n' ;;
  esac
}

# Where a session's learning position is, without creating it.
satchel_learning_session_path() { # session_id
  learning_name=$(printf '%s' "$1" | tr -c 'A-Za-z0-9_.-' '_')
  [ -n "$learning_name" ] || return 1
  printf '%s\n' "$(satchel_learning_root)/sessions/$learning_name"
}

satchel_learning_log_line() { # message
  mkdir -p "$(satchel_session_log_root)" 2>/dev/null
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "learning: $1" >>"$(satchel_session_log_root)/job.log" 2>/dev/null
}

# SessionStart: starts the learning sweep detached, at most once per interval on this machine.
# Local only: no network, and it returns at once.
satchel_learning_launch() {
  satchel_learning_enabled || return 0
  learning_every=$(satchel_learning_interval) || return 0
  satchel_take_slot "$(satchel_learning_root)" sweep "$learning_every" || return 0
  mkdir -p "$(satchel_session_log_root)" 2>/dev/null || return 0
  satchel_run_detached "$(satchel_session_log_root)/job.log" \
    sh "$(dirname "$0")/learning-sweep.sh"
}

# The disallowed-tools list: every Satchel writing tool the run must not have, minus the ones
# named (a stage that may call that tool).
satchel_learning_disallowed() { # tool_not_to_disallow...
  for learning_tool in $SATCHEL_LEARNING_WRITE_TOOLS; do
    skip=false
    for allowed in "$@"; do
      [ "$allowed" != "$learning_tool" ] || skip=true
    done
    [ "$skip" = true ] ||
      printf 'mcp__satchel__%s mcp__plugin_satchel_satchel__%s ' "$learning_tool" "$learning_tool"
  done
}

# Both names a Satchel tool can have, for --allowedTools.
satchel_learning_allowed() { # tool...
  for learning_tool in "$@"; do
    printf 'mcp__satchel__%s mcp__plugin_satchel_satchel__%s ' "$learning_tool" "$learning_tool"
  done
}

# Matches what looks like a credential. Candidates that match are dropped before anyone
# vets them; vetting is a second check, this one cannot be talked out of it.
SATCHEL_SECRET_PATTERN='(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[abpr]-[A-Za-z0-9-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}|[A-Za-z][A-Za-z0-9+.-]*://[^/[:space:]:@]+:[^/[:space:]@]+@|(password|passwd|secret|api[_-]?key|token)[[:space:]]*[=:][[:space:]]*[^[:space:]]{6,})'
