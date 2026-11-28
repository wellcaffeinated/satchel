// Session log entry files: `sessions/<context>/<session id>.md`. See docs/design.md.
import type { SessionLog } from '../types.ts'
import {
  optionalString,
  optionalStringList,
  parseFrontmatter,
  renderFrontmatter,
  requiredString,
} from './frontmatter.ts'
import { requireId } from './memory-files.ts'
import { safePathSegment } from './slug.ts'
import { normaliseTime } from './time.ts'

export function sessionPath(session: Pick<SessionLog, 'context' | 'sessionId'>): string {
  return `sessions/${safePathSegment(session.context)}/${safePathSegment(session.sessionId)}.md`
}

/** A timestamp field, normalised; one that is not a date makes the file malformed. */
function optionalTime(data: Record<string, unknown>, key: string): string | undefined {
  const raw = optionalString(data, key)
  if (raw === undefined) return undefined
  const time = normaliseTime(raw)
  if (time === undefined) throw new Error(`"${key}" is not a date: ${raw}`)
  return time
}

/** The optional fields, present only when set, so a parsed entry equals the one rendered. */
function optionalFields(data: Record<string, unknown>) {
  const fields = {
    thread: optionalString(data, 'thread'),
    cwd: optionalString(data, 'cwd'),
    transcriptPath: optionalString(data, 'transcript_path'),
    started: optionalTime(data, 'started'),
    lastActivity: optionalTime(data, 'last_activity'),
    topics: optionalStringList(data, 'topics'),
    touched: optionalStringList(data, 'touched'),
  }
  return definedOnly(fields)
}

type DefinedOnly<T> = { [K in keyof T]?: Exclude<T[K], undefined> }

/** The entries that are set, so absent fields stay absent rather than `undefined`. */
function definedOnly<T extends object>(value: T): DefinedOnly<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as DefinedOnly<T>
}

export function parseSession(raw: string): SessionLog {
  const { data, body } = parseFrontmatter(raw)
  if (body === '') throw new Error('empty session summary')
  const created = requiredString(data, 'created')
  return {
    id: requireId(data, 's'),
    sessionId: requiredString(data, 'session_id'),
    host: requiredString(data, 'host'),
    context: requiredString(data, 'context'),
    ...optionalFields(data),
    created,
    updated: optionalString(data, 'updated') ?? created,
    source: optionalString(data, 'source') ?? 'unknown',
    summary: body,
  }
}

export function renderSession(session: SessionLog): string {
  const optional = {
    thread: session.thread,
    cwd: session.cwd,
    // biome-ignore lint/style/useNamingConvention: frontmatter keys are snake_case, as the tool arguments
    transcript_path: session.transcriptPath,
    started: session.started,
    // biome-ignore lint/style/useNamingConvention: frontmatter keys are snake_case, as the tool arguments
    last_activity: session.lastActivity,
    topics: session.topics?.length ? session.topics : undefined,
    touched: session.touched?.length ? session.touched : undefined,
  }
  return renderFrontmatter({
    data: {
      id: session.id,
      // biome-ignore lint/style/useNamingConvention: frontmatter keys are snake_case, as the tool arguments
      session_id: session.sessionId,
      host: session.host,
      context: session.context,
      ...definedOnly(optional),
      created: session.created,
      updated: session.updated,
      source: session.source,
    },
    body: session.summary,
  })
}
