// Checks a `log_session` call and merges it into the stored entry. See docs/design.md.
import {
  CONTEXT_MAX_CHARS,
  HOST_MAX_CHARS,
  SESSION_ID_MAX_CHARS,
  SESSION_ID_PATTERN,
  SESSION_LIST_MAX_COUNT,
  SESSION_PATH_MAX_CHARS,
  SESSION_RELATED_MAX_CHARS,
  SESSION_SUMMARY_MAX_CHARS,
  SESSION_TOPIC_MAX_CHARS,
  THREAD_MAX_CHARS,
} from '../config.ts'
import { definedOnly } from '../defined-only.ts'
import { type LogSessionInput, SatchelError, type SessionLog } from '../types.ts'
import { normaliseTime } from './time.ts'

export type ValidSessionFields = Omit<SessionLog, 'id' | 'created' | 'updated' | 'source'>

type SessionPatch = Omit<LogSessionInput, 'source'>

const WHITESPACE = /\s+/g

function tooLong(name: string, length: number, maxChars: number): SatchelError {
  return new SatchelError('too_long', `${name} is ${length} characters; the limit is ${maxChars}.`)
}

function requireLine(value: string | undefined, name: string, maxChars: number): string {
  const line = value?.replace(WHITESPACE, ' ').trim() ?? ''
  if (line === '') throw new SatchelError('invalid', `log_session needs \`${name}\`.`)
  if (line.length > maxChars) throw tooLong(name, line.length, maxChars)
  return line
}

/** Undefined when absent or blank. */
function optionalLine(value: string | undefined, name: string, maxChars: number) {
  const line = value?.replace(WHITESPACE, ' ').trim() ?? ''
  if (line === '') return undefined
  if (line.length > maxChars) throw tooLong(name, line.length, maxChars)
  return line
}

function optionalTime(value: string | undefined, name: string): string | undefined {
  if (value === undefined || value.trim() === '') return undefined
  const time = asTimestamp(normaliseTime(value))
  if (time === undefined) {
    throw new SatchelError('invalid', `${name} "${value.slice(0, 40)}" is not an ISO 8601 time.`)
  }
  return time
}

// Entries are listed newest first by comparing these as text, so a bare day becomes its
// midnight UTC, the instant `normaliseTime` gives the day.
const DAY = /^\d{4}-\d{2}-\d{2}$/
function asTimestamp(time: string | undefined): string | undefined {
  return time !== undefined && DAY.test(time) ? `${time}T00:00:00Z` : time
}

function requireSessionId(value: string): string {
  const id = value.trim()
  if (id.length > SESSION_ID_MAX_CHARS) throw tooLong('session_id', id.length, SESSION_ID_MAX_CHARS)
  if (!SESSION_ID_PATTERN.test(id)) {
    throw new SatchelError(
      'invalid',
      'session_id is the client\'s session id: letters, digits, ".", "_" and "-".',
    )
  }
  return id
}

function requireSummary(value: string | undefined): string {
  const summary = value?.replace(/\r\n/g, '\n').trim() ?? ''
  if (summary === '') throw new SatchelError('invalid', 'log_session needs `summary`.')
  if (summary.length > SESSION_SUMMARY_MAX_CHARS) {
    throw tooLong('summary', summary.length, SESSION_SUMMARY_MAX_CHARS)
  }
  return summary
}

/** Trimmed, de-duplicated, without empties; undefined when nothing is left. */
function shortList(values: string[] | undefined, name: string, maxChars: number) {
  if (values === undefined) return undefined
  const items = [...new Set(values.map((value) => value.replace(WHITESPACE, ' ').trim()))].filter(
    (value) => value !== '',
  )
  if (items.length > SESSION_LIST_MAX_COUNT) {
    throw new SatchelError('invalid', `At most ${SESSION_LIST_MAX_COUNT} ${name}.`)
  }
  const long = items.find((item) => item.length > maxChars)
  if (long !== undefined) throw tooLong(`One of ${name}`, long.length, maxChars)
  return items.length === 0 ? undefined : items
}

function sessionAsPatch(session: SessionLog): SessionPatch {
  return {
    sessionId: session.sessionId,
    host: session.host,
    context: session.context,
    thread: session.thread,
    cwd: session.cwd,
    transcriptPath: session.transcriptPath,
    started: session.started,
    lastActivity: session.lastActivity,
    summary: session.summary,
    topics: session.topics,
    related: session.related,
  }
}

/** A blank text field is not a change: the tool cannot clear one, and a patch keeps it. */
function given(input: SessionPatch): Partial<SessionPatch> {
  const isBlank = (value: unknown) => typeof value === 'string' && value.trim() === ''
  return definedOnly(
    Object.fromEntries(
      Object.entries(input).map(([key, value]) => [key, isBlank(value) ? undefined : value]),
    ),
  )
}

/**
 * The fields the entry ends up with. With `existing`, the input is a patch: what it leaves
 * out keeps the stored value, and the merged entry is checked as a whole.
 */
export function validateLogSession(
  input: LogSessionInput,
  existing?: SessionLog,
): ValidSessionFields {
  const { source: _source, ...patch } = input
  const merged: SessionPatch = existing ? { ...sessionAsPatch(existing), ...given(patch) } : patch
  return {
    sessionId: requireSessionId(merged.sessionId),
    host: requireLine(merged.host, 'host', HOST_MAX_CHARS),
    context: requireLine(merged.context, 'context', CONTEXT_MAX_CHARS),
    ...definedOnly({
      thread: optionalLine(merged.thread, 'thread', THREAD_MAX_CHARS),
      cwd: optionalLine(merged.cwd, 'cwd', SESSION_PATH_MAX_CHARS),
      transcriptPath: optionalLine(
        merged.transcriptPath,
        'transcript_path',
        SESSION_PATH_MAX_CHARS,
      ),
      started: optionalTime(merged.started, 'started'),
      lastActivity: optionalTime(merged.lastActivity, 'last_activity'),
      topics: shortList(merged.topics, 'topics', SESSION_TOPIC_MAX_CHARS),
      related: shortList(merged.related, 'related', SESSION_RELATED_MAX_CHARS),
    }),
    summary: requireSummary(merged.summary),
  }
}
