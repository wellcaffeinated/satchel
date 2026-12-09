#!/bin/sh
# Logs every Claude Code transcript that changed since its last summary: a fallback for
# session-log jobs that failed or never ran (a crash, a reboot). Safe to run by hand or from cron; runs
# the jobs one after another, in the foreground.
#   session-log-sweep.sh [--days N] [--limit N] [--dry-run]
# Looks at main-session transcripts under ${CLAUDE_CONFIG_DIR:-~/.claude}/projects modified in
# the last N days (default 2) and quiet for SATCHEL_SESSION_LOG_IDLE, at most --limit of them
# (default 20), newest first. A session the job found too short, or failed on too often, is
# skipped until its transcript grows; one whose run failed waits until its retry-after time
# (a usage limit's reset). A usage limit, or a run that could not reach Satchel, ends the
# sweep. Headless sessions (claude -p, the Agent SDK) are never logged. --dry-run writes nothing.
# SessionStart starts it detached, at most once an hour (SATCHEL_SESSION_LOG_SWEEP). Also drops
# state untouched for STATE_MAX_AGE_DAYS and keeps job.log short. Needs the same environment
# as Claude Code: SATCHEL_URL, and whatever lets `claude` reach the Satchel MCP server.

# shellcheck source-path=SCRIPTDIR

dir_of_this_script=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$dir_of_this_script/lib.sh" || exit 1
# shellcheck source=session-log-lib.sh
. "$dir_of_this_script/session-log-lib.sh" || exit 1

SECONDS_PER_MINUTE=60
STATE_MAX_AGE_DAYS=30
JOB_LOG_MAX_BYTES=$((1024 * 1024))
JOB_LOG_KEPT_LINES=2000
days=2
limit=20
dry_run=false
while [ $# -gt 0 ]; do
  case "$1" in
    --days) days=$(satchel_number "${2:-}" "$days") && shift ;;
    --limit) limit=$(satchel_number "${2:-}" "$limit") && shift ;;
    --dry-run) dry_run=true ;;
    *)
      printf 'usage: %s [--days N] [--limit N] [--dry-run]\n' "$0" >&2
      exit 2
      ;;
  esac
  shift
done

if ! satchel_session_log_enabled; then
  printf 'session log is off: needs SATCHEL_URL, jq and claude, and SATCHEL_SESSION_LOG not off\n' >&2
  exit 1
fi

projects="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects"
quiet_minutes=$(($(satchel_session_log_idle) / SECONDS_PER_MINUTE))

# Main transcripts sit directly in a project directory; subagents' are deeper. Newest first.
candidates() {
  find "$projects" -mindepth 2 -maxdepth 2 -name '*.jsonl' -type f \
    -mtime "-$days" -mmin "+$quiet_minutes" -exec ls -t {} + 2>/dev/null
}

# A failed run says when to try again (a usage limit's reset, or a backoff).
waiting_to_retry() { # state_dir
  retry_after=$(satchel_number "$(cat "$1/retry-after" 2>/dev/null)" 0)
  [ "$retry_after" -gt "$(date +%s)" ]
}

# Lines past the last summary, and past where the job last found the session too short or
# gave up on it. Reads only: --dry-run must not create state.
needs_logging() { # transcript
  ! satchel_is_headless_transcript "$1" || return 1
  state=$(satchel_session_log_dir_path "$(satchel_session_of_transcript "$1")") || return 1
  ! waiting_to_retry "$state" || return 1
  position=$(satchel_number "$(cat "$state/position" 2>/dev/null)" 0)
  short=$(satchel_number "$(cat "$state/short" 2>/dev/null)" 0)
  [ "$short" -le "$position" ] || position=$short
  [ "$(wc -l <"$1" | tr -d ' ')" -gt "$position" ]
}

# A session not seen for a month has its state dropped; if it is ever resumed, the next
# summary covers the whole transcript again.
forget_old_state() {
  root=$(satchel_session_log_root)
  [ -d "$root" ] || return 0
  find "$root" -mindepth 1 -maxdepth 1 -type d -mtime "+$STATE_MAX_AGE_DAYS" \
    -exec rm -rf {} + 2>/dev/null
  log="$root/job.log"
  [ -f "$log" ] && [ "$(wc -c <"$log" | tr -d ' ')" -gt "$JOB_LOG_MAX_BYTES" ] || return 0
  tail -n "$JOB_LOG_KEPT_LINES" "$log" >"$log.tmp" && mv "$log.tmp" "$log"
}

[ "$dry_run" = true ] || forget_old_state
done_count=0
blocked=false
candidates | while IFS= read -r transcript && [ "$done_count" -lt "$limit" ] && [ "$blocked" = false ]; do
  needs_logging "$transcript" || continue
  done_count=$((done_count + 1))
  if [ "$dry_run" = true ]; then
    printf 'would log %s\n' "$transcript"
  else
    printf 'logging %s\n' "$transcript"
    sh "$dir_of_this_script/session-log-job.sh" "$transcript" 0
    case "$?" in
      "$USAGE_LIMIT_STATUS" | "$UNREACHABLE_STATUS") blocked=true ;;
    esac
  fi
done
