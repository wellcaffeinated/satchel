#!/bin/sh
# Logs every Claude Code transcript that changed since its last summary: a fallback for
# session-log jobs that failed or never ran (a crash, a reboot). Safe to run from cron; runs
# the jobs one after another, in the foreground.
#   session-log-sweep.sh [--days N] [--limit N] [--dry-run]
# Looks at main-session transcripts under ${CLAUDE_CONFIG_DIR:-~/.claude}/projects modified in
# the last N days (default 2) and quiet for SATCHEL_SESSION_LOG_IDLE, at most --limit of them
# (default 20), newest first. Needs the same environment as Claude Code: SATCHEL_URL, and
# whatever lets `claude` reach the Satchel MCP server.

dir_of_this_script=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
# shellcheck source-path=SCRIPTDIR
. "$dir_of_this_script/lib.sh" || exit 1
# shellcheck source=session-log-lib.sh
. "$dir_of_this_script/session-log-lib.sh" || exit 1

SECONDS_PER_MINUTE=60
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

needs_logging() { # transcript
  state=$(satchel_session_log_dir "$(satchel_session_of_transcript "$1")") || return 1
  position=$(satchel_number "$(cat "$state/position" 2>/dev/null)" 0)
  [ "$(wc -l <"$1" | tr -d ' ')" -gt "$position" ]
}

done_count=0
candidates | while IFS= read -r transcript && [ "$done_count" -lt "$limit" ]; do
  needs_logging "$transcript" || continue
  done_count=$((done_count + 1))
  if [ "$dry_run" = true ]; then
    printf 'would log %s\n' "$transcript"
  else
    printf 'logging %s\n' "$transcript"
    sh "$dir_of_this_script/session-log-job.sh" "$transcript" 0
  fi
done
