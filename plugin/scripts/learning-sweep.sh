#!/bin/sh
# The learning sweep: finds lessons in recent Claude Code transcripts (stage 1, one model run
# per session that passes a cheap pre-filter, writing candidates to a queue) and has one
# stronger model run vet the queue and write what it approves (stage 2). See
# docs/design.md "Learning sweep" and plugin/README.md.
#   learning-sweep.sh [--days N] [--sessions N] [--vet on|dry|off] [--list] [--extract-only]
#                     [--vet-only]
# Looks at main-session transcripts under ${CLAUDE_CONFIG_DIR:-~/.claude}/projects modified
# in the last N days (default 2) and quiet for SATCHEL_SESSION_LOG_IDLE, newest first, that
# have lines past this sweep's own position (apart from the session log's); at most
# --sessions sessions where a model ran (default 10): a session the pre-filter skips, or one
# waiting to retry, does not count. --list shows what would run (with the pre-filter's
# counts) and writes nothing. --vet overrides SATCHEL_LEARNING_VET: dry logs the decisions and
# writes nothing, off only queues. One sweep runs at a time. SessionStart starts it detached,
# at most once a day (SATCHEL_LEARNING_SWEEP).

# shellcheck source-path=SCRIPTDIR

dir_of_this_script=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=lib.sh
. "$dir_of_this_script/lib.sh" || exit 1
# shellcheck source=session-log-lib.sh
. "$dir_of_this_script/session-log-lib.sh" || exit 1
# shellcheck source=learning-lib.sh
. "$dir_of_this_script/learning-lib.sh" || exit 1

SECONDS_PER_MINUTE=60
STATE_MAX_AGE_DAYS=30
days=$SATCHEL_LEARNING_DEFAULT_DAYS
sessions=$(satchel_number "${SATCHEL_LEARNING_SESSIONS:-}" "$SATCHEL_LEARNING_DEFAULT_SESSIONS")
vet=$(satchel_learning_vet_mode)
list_only=false
do_extract=true
do_vet=true
while [ $# -gt 0 ]; do
  case "$1" in
    --days) days=$(satchel_number "${2:-}" "$days") && shift ;;
    --sessions) sessions=$(satchel_number "${2:-}" "$sessions") && shift ;;
    --vet) vet=${2:-on} && shift ;;
    --list) list_only=true ;;
    --extract-only) do_vet=false ;;
    --vet-only) do_extract=false ;;
    *)
      printf 'usage: %s [--days N] [--sessions N] [--vet on|dry|off] [--list] [--extract-only] [--vet-only]\n' "$0" >&2
      exit 2
      ;;
  esac
  shift
done

if ! satchel_learning_enabled; then
  printf 'learning sweep is off: needs SATCHEL_URL, jq and claude, and SATCHEL_LEARNING not off\n' >&2
  exit 1
fi

projects="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects"
root=$(satchel_learning_root)
quiet_minutes=$(($(satchel_session_log_idle) / SECONDS_PER_MINUTE))

# Main transcripts sit directly in a project directory; subagents' are deeper. Newest first.
candidates() {
  find "$projects" -mindepth 2 -maxdepth 2 -name '*.jsonl' -type f \
    -mtime "-$days" -mmin "+$quiet_minutes" -exec ls -t {} + 2>/dev/null
}

# Reads only: --list must not create state.
has_new_lines() { # transcript
  state=$(satchel_learning_session_path "$(satchel_session_of_transcript "$1")") || return 1
  position=$(satchel_number "$(cat "$state/position" 2>/dev/null)" 0)
  [ "$(wc -l <"$1" | tr -d ' ')" -gt "$position" ]
}

limit_is_active() {
  [ "$(satchel_number "$(cat "$root/limit-until" 2>/dev/null)" 0)" -gt "$(date +%s)" ]
}

# ---- one sweep at a time ---------------------------------------------------------------

lock="$root/lock"
owns_lock=false

take_lock() {
  mkdir -p "$root" || return 1
  if ! mkdir "$lock" 2>/dev/null; then
    holder=$(cat "$lock/pid" 2>/dev/null)
    if [ -n "$holder" ] && kill -0 "$holder" 2>/dev/null; then
      return 1
    fi
    [ -n "$holder" ] || [ -n "$(find "$lock" -maxdepth 0 -mmin "+1" 2>/dev/null)" ] || return 1
    rm -rf "$lock"
    mkdir "$lock" 2>/dev/null || return 1
  fi
  printf '%s\n' "$$" >"$lock/pid"
  owns_lock=true
}

release_lock() {
  [ "$owns_lock" = true ] && rm -rf "$lock"
  owns_lock=false
}

forget_old_state() {
  [ -d "$root/sessions" ] || return 0
  find "$root/sessions" -mindepth 1 -maxdepth 1 -type d -mtime "+$STATE_MAX_AGE_DAYS" \
    -exec rm -rf {} + 2>/dev/null
}

list_sessions() {
  candidates | while IFS= read -r transcript; do
    has_new_lines "$transcript" || continue
    state=$(satchel_learning_session_path "$(satchel_session_of_transcript "$transcript")")
    position=$(satchel_number "$(cat "$state/position" 2>/dev/null)" 0)
    signals=$(tail -n "+$((position + 1))" "$transcript" |
      jq -R -n -c -f "$dir_of_this_script/learning-signals.jq" 2>/dev/null)
    printf '%s %s\n' "$transcript" "$signals"
  done
}

extract_sessions() {
  done_count=0
  limited=false
  candidates | while IFS= read -r transcript && [ "$done_count" -lt "$sessions" ] && [ "$limited" = false ]; do
    has_new_lines "$transcript" || continue
    printf 'looking at %s\n' "$transcript"
    sh "$dir_of_this_script/learning-extract.sh" "$transcript"
    outcome=$?
    [ "$outcome" -ne "$USAGE_LIMIT_STATUS" ] || limited=true
    [ "$outcome" -eq "$SATCHEL_LEARNING_NO_MODEL_STATUS" ] || done_count=$((done_count + 1))
  done
}

if [ "$list_only" = true ]; then
  list_sessions
  exit 0
fi

take_lock || {
  printf 'another learning sweep is running\n' >&2
  exit 0
}
trap release_lock EXIT
# dash carries on after a signal trap that does not exit.
trap 'exit 1' INT TERM
forget_old_state
if limit_is_active; then
  satchel_learning_log_line "sweep: waiting for a usage limit to lift"
  exit 0
fi
satchel_learning_log_line "sweep: started (up to $sessions sessions, vet $vet)"
[ "$do_extract" = false ] || extract_sessions
if [ "$do_vet" = true ] && [ "$vet" != off ] && ! limit_is_active; then
  sh "$dir_of_this_script/learning-vet.sh" --mode "$vet"
fi
satchel_learning_log_line "sweep: finished"
