// The session log's tables in index.sqlite: one row per entry plus a full-text index over
// what it was about. search-index.ts owns the database and the `files` table; this module
// owns these two tables. See docs/design.md "Session log".
import type { SQLInputValue, SQLOutputValue } from 'node:sqlite'
import type { SessionLog, SessionQuery } from '../types.ts'
import { toMatchQuery } from './fts-query.ts'
import { reciprocalRankFusion } from './rank.ts'

export const SESSION_TABLES = ['sessions', 'sessions_fts']

export const CREATE_SESSION_TABLES = `
  CREATE TABLE sessions(
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL UNIQUE, host TEXT NOT NULL,
    context TEXT NOT NULL, thread TEXT, cwd TEXT, transcript_path TEXT,
    started TEXT, last_activity TEXT, topics TEXT NOT NULL, touched TEXT NOT NULL,
    created TEXT NOT NULL, updated TEXT NOT NULL, source TEXT NOT NULL, summary TEXT NOT NULL);
  CREATE INDEX sessions_recent ON sessions(coalesce(last_activity, updated));
  CREATE VIRTUAL TABLE sessions_fts USING fts5(
    id UNINDEXED, summary, topics, touched, thread, tokenize = 'porter unicode61');
`

/** Full-text candidates ranked before recency is fused in. */
const SEARCH_CANDIDATES = 100
// bm25 column weights (id, summary, topics, touched, thread): topics are chosen keywords.
const BM25_WEIGHTS = '0, 1.0, 2.0, 0.5, 0.5'
const NEWEST_FIRST = 'ORDER BY coalesce(s.last_activity, s.updated) DESC, s.id'

type Row = Record<string, SQLOutputValue>

export interface SessionDb {
  all(sql: string, params?: SQLInputValue[]): Row[]
  one(sql: string, params?: SQLInputValue[]): Row | undefined
  run(sql: string, params?: SQLInputValue[]): void
}

export interface SessionIndex {
  /** Inserts the rows of an entry; the caller has removed any old ones in the same transaction. */
  insert(session: SessionLog): void
  remove(id: string): void
  get(id: string): SessionLog | undefined
  findBySessionId(sessionId: string): SessionLog | undefined
  find(input: SessionQuery & { limit: number }): SessionLog[]
}

function text(row: Row, key: string): string {
  const value = row[key]
  return typeof value === 'string' ? value : ''
}

function optionalText(row: Row, key: string): string | undefined {
  const value = row[key]
  return typeof value === 'string' ? value : undefined
}

function list(row: Row, key: string): string[] {
  const parsed: unknown = JSON.parse(text(row, key) || '[]')
  return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : []
}

function toSession(row: Row): SessionLog {
  const optional = {
    thread: optionalText(row, 'thread'),
    cwd: optionalText(row, 'cwd'),
    transcriptPath: optionalText(row, 'transcript_path'),
    started: optionalText(row, 'started'),
    lastActivity: optionalText(row, 'last_activity'),
  }
  const topics = list(row, 'topics')
  const touched = list(row, 'touched')
  return {
    id: text(row, 'id'),
    sessionId: text(row, 'session_id'),
    host: text(row, 'host'),
    context: text(row, 'context'),
    ...Object.fromEntries(Object.entries(optional).filter(([, value]) => value !== undefined)),
    ...(topics.length === 0 ? {} : { topics }),
    ...(touched.length === 0 ? {} : { touched }),
    created: text(row, 'created'),
    updated: text(row, 'updated'),
    source: text(row, 'source'),
    summary: text(row, 'summary'),
  }
}

function filterClause(input: SessionQuery): { sql: string; params: SQLInputValue[] } {
  const parts = [
    { sql: 's.context = ?', value: input.context },
    { sql: 's.host = ?', value: input.host },
    { sql: 's.thread = ?', value: input.thread },
  ].filter((part) => part.value !== undefined)
  return {
    sql: ['1 = 1', ...parts.map((part) => part.sql)].join(' AND '),
    params: parts.map((part) => part.value ?? null),
  }
}

export function createSessionIndex(db: SessionDb): SessionIndex {
  function insert(session: SessionLog): void {
    db.run(
      `INSERT INTO sessions(id, session_id, host, context, thread, cwd, transcript_path, started,
         last_activity, topics, touched, created, updated, source, summary)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        session.id,
        session.sessionId,
        session.host,
        session.context,
        session.thread ?? null,
        session.cwd ?? null,
        session.transcriptPath ?? null,
        session.started ?? null,
        session.lastActivity ?? null,
        JSON.stringify(session.topics ?? []),
        JSON.stringify(session.touched ?? []),
        session.created,
        session.updated,
        session.source,
        session.summary,
      ],
    )
    db.run(
      'INSERT INTO sessions_fts(id, summary, topics, touched, thread) VALUES (?, ?, ?, ?, ?)',
      [
        session.id,
        session.summary,
        (session.topics ?? []).join(' '),
        (session.touched ?? []).join(' '),
        session.thread ?? '',
      ],
    )
  }

  function remove(id: string): void {
    db.run('DELETE FROM sessions WHERE id = ?', [id])
    db.run('DELETE FROM sessions_fts WHERE id = ?', [id])
  }

  function newest(input: SessionQuery & { limit: number }): SessionLog[] {
    const clause = filterClause(input)
    return db
      .all(`SELECT s.* FROM sessions s WHERE ${clause.sql} ${NEWEST_FIRST} LIMIT ?`, [
        ...clause.params,
        input.limit,
      ])
      .map(toSession)
  }

  /**
   * "The latest session where we worked on X": relevance and recency count equally, fused by
   * rank, so a strong older match and a weaker recent one both stay near the top.
   */
  function search(input: SessionQuery & { match: string; limit: number }): SessionLog[] {
    const clause = filterClause(input)
    const relevant = db
      .all(
        `SELECT s.* FROM sessions_fts JOIN sessions s ON s.id = sessions_fts.id
         WHERE sessions_fts MATCH ? AND ${clause.sql}
         ORDER BY bm25(sessions_fts, ${BM25_WEIGHTS}), s.id LIMIT ?`,
        [input.match, ...clause.params, SEARCH_CANDIDATES],
      )
      .map(toSession)
    const activity = (session: SessionLog) => session.lastActivity ?? session.updated
    const recent = relevant.toSorted(
      (a, b) => activity(b).localeCompare(activity(a)) || a.id.localeCompare(b.id),
    )
    const scores = reciprocalRankFusion([relevant.map(idOf), recent.map(idOf)])
    const byId = new Map(relevant.map((session) => [session.id, session]))
    return [...scores.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, input.limit)
      .flatMap(([id]) => byId.get(id) ?? [])
  }

  function find(input: SessionQuery & { limit: number }): SessionLog[] {
    if (!input.query?.trim()) return newest(input)
    const match = toMatchQuery(input.query)
    if (match === undefined) return []
    return search({ ...input, match })
  }

  return {
    insert,
    remove,
    get(id) {
      const row = db.one('SELECT * FROM sessions WHERE id = ?', [id])
      return row ? toSession(row) : undefined
    },
    findBySessionId(sessionId) {
      const row = db.one('SELECT * FROM sessions WHERE session_id = ?', [sessionId])
      return row ? toSession(row) : undefined
    },
    find,
  }
}

function idOf(session: SessionLog): string {
  return session.id
}
