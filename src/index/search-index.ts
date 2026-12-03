import { createHash } from 'node:crypto'
import { renameSync, rmSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite'
import {
  DEFAULT_MEMORY_KIND,
  DEFAULT_MEMORY_ORIGIN,
  MEMORY_KINDS,
  MEMORY_ORIGINS,
  TECHNIQUE_SEARCH_BEST_MARGIN,
  TECHNIQUE_SEARCH_MIN_COSINE,
} from '../config.ts'
import { log } from '../log.ts'
import { triggerText, whenWithoutConnective } from '../technique-trigger.ts'
import type {
  Checkpoint,
  Memory,
  MemoryKind,
  MemoryOrigin,
  MemoryUsage,
  Placement,
  RecallLogInput,
  Reference,
  ReferenceSummary,
  Scope,
  SessionLog,
  SessionQuery,
  Technique,
  TechniqueQuery,
  TechniqueSummary,
} from '../types.ts'
import { matchQueryFromTokens, tokenize, toMatchQuery } from './fts-query.ts'
import { cosine, reciprocalRankFusion } from './rank.ts'
import { CREATE_SESSION_TABLES, createSessionIndex, SESSION_TABLES } from './session-index.ts'

const SCHEMA_VERSION = 10
/** Candidates taken from each ranked list before fusion. */
const CANDIDATES_PER_LIST = 100
/** Cosine below this is noise, not a paraphrase. Tuned against bge-small. */
const VECTOR_MIN_SCORE = 0.52
/** Cosine at or above this counts as "the same fact" for memorize's similar list. */
const SIMILAR_MIN_SCORE = 0.75
const SIMILAR_FTS_CANDIDATES = 10
// In a search, a memory of the caller's own context or machine counts as ranking this many
// places higher in each ranked list: it wins among similarly relevant results, but a weak
// match stays below strong ones. Fused scores carry only rank, so a multiplier would not.
const LOCAL_RANK_BONUS = 3
const SIMILAR_MIN_TERM_LENGTH = 4
const SIMILAR_MIN_SHARED_TERMS = 2
const SIMILAR_MIN_SHARED_RATIO = 0.3
const BYTES_PER_FLOAT = 4

const INDEX_TABLES = [
  'files',
  'memories',
  'labels',
  'documents',
  'documents_fts',
  'checkpoints',
  'memories_fts',
  'vectors',
  ...SESSION_TABLES,
]

// Tables of older schema versions, dropped by a rebuild so they do not linger.
const RETIRED_TABLES = ['reference_docs', 'reference_docs_fts']

// References and techniques share `documents`: both are a title, a one-line description
// (a technique's is its `when`) and a body, placed and labelled like memories. `doc_type`
// tells them apart; a technique has no topic ('') and a reference no origin (NULL).
// `embed_text` is what a technique's vector is made from (its trigger); NULL for references,
// which are not embedded.
const CREATE_INDEX_TABLES = `
  CREATE TABLE files(path TEXT PRIMARY KEY, hash TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL);
  CREATE INDEX files_id ON files(id);
  CREATE TABLE memories(
    id TEXT PRIMARY KEY, topic TEXT NOT NULL, kind TEXT NOT NULL, origin TEXT NOT NULL,
    date TEXT, expires TEXT, expires_at TEXT,
    scope TEXT NOT NULL, context TEXT, host TEXT,
    filetypes TEXT NOT NULL, tags TEXT NOT NULL, about TEXT NOT NULL, core INTEGER NOT NULL,
    created TEXT NOT NULL, updated TEXT NOT NULL, source TEXT NOT NULL, text TEXT NOT NULL,
    text_hash TEXT NOT NULL);
  CREATE INDEX memories_topic ON memories(topic);
  CREATE TABLE labels(id TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL);
  CREATE INDEX labels_id ON labels(id, kind);
  CREATE INDEX labels_value ON labels(kind, value);
  CREATE TABLE documents(
    id TEXT PRIMARY KEY, doc_type TEXT NOT NULL, topic TEXT NOT NULL, title TEXT NOT NULL,
    description TEXT NOT NULL, origin TEXT,
    scope TEXT NOT NULL, context TEXT, host TEXT,
    filetypes TEXT NOT NULL, tags TEXT NOT NULL, about TEXT NOT NULL, expires TEXT, expires_at TEXT,
    format TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL, source TEXT NOT NULL,
    content TEXT NOT NULL, embed_text TEXT, embed_hash TEXT);
  CREATE INDEX documents_type ON documents(doc_type);
  CREATE VIRTUAL TABLE documents_fts USING fts5(
    id UNINDEXED, title, description, topic, tokenize = 'porter unicode61');
  CREATE TABLE checkpoints(
    id TEXT PRIMARY KEY, context TEXT NOT NULL, thread TEXT NOT NULL, commit_hash TEXT,
    updated TEXT NOT NULL, source TEXT NOT NULL, summary TEXT NOT NULL, UNIQUE(context, thread));
  CREATE VIRTUAL TABLE memories_fts USING fts5(
    id UNINDEXED, text, topic, tokenize = 'porter unicode61');
  CREATE TABLE vectors(id TEXT PRIMARY KEY, model TEXT NOT NULL, hash TEXT NOT NULL, vec BLOB NOT NULL);
  ${CREATE_SESSION_TABLES}
`

// The recall log is usage data: it is created here but never dropped by a rebuild.
// `via` and `context` came later, so rows written before them hold NULL there.
const CREATE_RECALL_LOG = `
  CREATE TABLE IF NOT EXISTS recall_log(
    memory_id TEXT NOT NULL, ts TEXT NOT NULL, client TEXT NOT NULL, via TEXT, context TEXT);
  CREATE INDEX IF NOT EXISTS recall_log_memory ON recall_log(memory_id);
  CREATE INDEX IF NOT EXISTS recall_log_ts ON recall_log(ts);
`
const RECALL_LOG_ADDED_COLUMNS = ['via', 'context']

type Row = Record<string, SQLOutputValue>

export interface SearchFilter {
  topic?: string
  /** Hides other contexts' context-scoped memories. */
  context?: string
  /** Hides other machines' host-scoped memories. */
  host?: string
  /** Only host-scoped memories (of `host`, when given). */
  hostScopedOnly?: boolean
  /** Labels of the work: a memory matches when every label field it sets overlaps. */
  filetypes?: string[]
  tags?: string[]
  /** Entities: a memory matches when it carries any of them. */
  about?: string[]
  kind?: MemoryKind
}

export interface SearchInput extends SearchFilter {
  query?: string
  /** Search results kept (listing returns every match). */
  limit?: number
  /** Embedding of `query`, with the model that produced it. */
  queryVector?: { model: string; vector: Float32Array }
}

export interface SimilarInput {
  text: string
  excludeId: string
  limit: number
  vector?: { model: string; vector: Float32Array }
}

/** Two memories whose first-paragraph vectors are close. */
export interface VectorPair {
  a: string
  b: string
  score: number
}

export interface PendingEmbedding {
  id: string
  text: string
  textHash: string
}

export interface SearchIndex {
  /** Content hash per indexed file path. */
  fileHashes(): Map<string, string>
  upsertMemory(input: { path: string; hash: string; memory: Memory }): void
  upsertCheckpoint(input: { path: string; hash: string; checkpoint: Checkpoint }): void
  upsertSession(input: { path: string; hash: string; session: SessionLog }): void
  deleteByPath(path: string): void
  pathOfId(id: string): string | undefined
  kindOfId(id: string): FileKind | undefined
  getMemory(id: string): Memory | undefined
  upsertReference(input: { path: string; hash: string; reference: Reference }): void
  getReference(id: string): Reference | undefined
  /** References matching the filter (and query, when given), without content. */
  findReferences(input: SearchFilter & { query?: string; limit: number }): ReferenceSummary[]
  upsertTechnique(input: { path: string; hash: string; technique: Technique }): void
  getTechnique(id: string): Technique | undefined
  /**
   * Live techniques the request can see (see TechniqueQuery), without their bodies. With a
   * query, full-text and (given `queryVector`) vector matches fused by rank.
   */
  findTechniques(
    input: TechniqueQuery & {
      limit: number
      queryVector?: { model: string; vector: Float32Array }
    },
  ): TechniqueSummary[]
  /** The stored vectors from `model` of these techniques, where they match their current trigger. */
  techniqueVectors(input: { ids: string[]; model: string }): Map<string, Float32Array>
  /** topic -> number of references. */
  referenceTopicCounts(): Map<string, number>
  findCheckpoint(context: string, thread: string): Checkpoint | undefined
  getCheckpoint(id: string): Checkpoint | undefined
  /** A context's checkpoints, most recently updated first; one when thread is given. */
  listCheckpoints(context: string, thread?: string): Checkpoint[]
  recentCheckpoints(limit: number): Checkpoint[]
  getSession(id: string): SessionLog | undefined
  findSessionById(sessionId: string): SessionLog | undefined
  /** Matching entries: by relevance and recency with a query, else newest activity first. */
  findSessions(input: SessionQuery & { limit: number }): SessionLog[]
  topicCounts(): Map<string, number>
  /** kind ('filetype' | 'tag' | 'about') -> value -> count, most used first. */
  labelCounts(): { kind: string; value: string; count: number }[]
  contextMemoryCount(context: string): number
  /** host -> number of host-scoped memories. */
  hostCounts(): Map<string, number>
  search(input: SearchInput): Memory[]
  similar(input: SimilarInput): Memory[]
  setVector(input: { id: string; model: string; textHash: string; vector: Float32Array }): void
  /** Memories and techniques lacking a vector from `model` for their current text. */
  pendingEmbeddings(input: { model: string; limit: number }): PendingEmbedding[]
  /** How many memories have a vector from `model`. */
  vectorCount(model: string): number
  logRecall(input: RecallLogInput): void
  /**
   * Live pinned memories that are global, or scoped to the given context or machine, by topic
   * then creation. Stricter than search: with no context, no context-scoped memory shows.
   */
  pinned(input: { context?: string; host?: string }): Memory[]
  /** Every live memory, by topic then creation. */
  liveMemories(): Memory[]
  /**
   * Usage since `since`; only memories used at all. Core showings and search results are
   * left out: a search returns loose matches, so appearing in one says little about use.
   */
  usage(since: string): MemoryUsage[]
  /** Contexts named in logged calls since `since`. */
  activeContexts(since: string): string[]
  /** Pairs of live memories with vectors from `model` at least `minScore` apart, closest first. */
  vectorPairs(input: { model: string; minScore: number }): VectorPair[]
  /** Memories, references and techniques whose `expires` has passed, with their files. */
  expiredEntries(): { id: string; path: string }[]
  /** Drops and recreates every index table except recall_log. */
  rebuild(): void
  close(): void
}

function text(row: Row, key: string): string {
  const value = row[key]
  return typeof value === 'string' ? value : ''
}

function optionalText(row: Row, key: string): string | undefined {
  const value = row[key]
  return typeof value === 'string' ? value : undefined
}

const SCOPE_BY_NAME: Record<string, Scope> = { global: 'global', context: 'context', host: 'host' }
const KIND_BY_NAME = new Map<string, MemoryKind>(MEMORY_KINDS.map((kind) => [kind, kind]))
const ORIGIN_BY_NAME = new Map<string, MemoryOrigin>(
  MEMORY_ORIGINS.map((origin) => [origin, origin]),
)
const MILLIS = /\.\d{3}Z$/
const DAY = /^\d{4}-\d{2}-\d{2}$/

/** Label lists are stored as JSON text beside the row, and one row each in `labels`. */
function labelList(row: Row, key: string): string[] {
  const parsed: unknown = JSON.parse(text(row, key) || '[]')
  return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : []
}

/** The scope and label columns shared by memories and references, present only when set. */
function scopedAndLabelled(row: Row) {
  const context = optionalText(row, 'context')
  const host = optionalText(row, 'host')
  const filetypes = labelList(row, 'filetypes')
  const tags = labelList(row, 'tags')
  const about = labelList(row, 'about')
  return {
    scope: SCOPE_BY_NAME[text(row, 'scope')] ?? 'global',
    ...(context === undefined ? {} : { context }),
    ...(host === undefined ? {} : { host }),
    ...(filetypes.length === 0 ? {} : { filetypes }),
    ...(tags.length === 0 ? {} : { tags }),
    ...(about.length === 0 ? {} : { about }),
  }
}

function toMemory(row: Row): Memory {
  const date = optionalText(row, 'date')
  const expires = optionalText(row, 'expires')
  return {
    id: text(row, 'id'),
    topic: text(row, 'topic'),
    kind: KIND_BY_NAME.get(text(row, 'kind')) ?? DEFAULT_MEMORY_KIND,
    origin: ORIGIN_BY_NAME.get(text(row, 'origin')) ?? DEFAULT_MEMORY_ORIGIN,
    ...(date === undefined ? {} : { date }),
    ...(expires === undefined ? {} : { expires }),
    ...scopedAndLabelled(row),
    ...(row.core === 1 ? { core: true as const } : {}),
    created: text(row, 'created'),
    updated: text(row, 'updated'),
    source: text(row, 'source'),
    text: text(row, 'text'),
  }
}

/** A log entry that found the memory on purpose, rather than `brief` loading it for the work. */
const LOOKUP_VIAS = new Set(['recall', 'read'])

/** One log row per showing, folded into per-memory usage: distinct days, contexts, last use. */
function summariseUsage(rows: Row[]): MemoryUsage[] {
  const byId = Map.groupBy(rows, (row) => text(row, 'memory_id'))
  return [...byId].map(([id, entries]) => {
    const dayOf = (row: Row) => text(row, 'ts').slice(0, 10)
    // Rows logged before `via` existed are counted as lookups.
    const isLookup = (row: Row) => row.via === null || LOOKUP_VIAS.has(text(row, 'via'))
    const lookupDays = new Set(entries.filter(isLookup).map(dayOf))
    const loadDays = new Set(entries.filter((row) => !isLookup(row)).map(dayOf))
    const contexts = new Set(entries.flatMap((row) => optionalText(row, 'context') ?? []))
    return {
      id,
      lookupDays: lookupDays.size,
      loadOnlyDays: [...loadDays].filter((day) => !lookupDays.has(day)).length,
      contexts: [...contexts].sort(),
      // ISO 8601 UTC timestamps sort as text.
      lastUsed:
        entries
          .map((row) => text(row, 'ts'))
          .toSorted()
          .at(-1) ?? '',
    }
  })
}

/** Every pair at least `minScore` apart by cosine, closest first. */
function closePairs(vectors: { id: string; vector: Float32Array }[], minScore: number) {
  return vectors
    .flatMap((first, index) =>
      vectors.slice(index + 1).map((second) => ({
        a: first.id,
        b: second.id,
        score: cosine(first.vector, second.vector),
      })),
    )
    .filter((pair) => pair.score >= minScore)
    .sort((x, y) => y.score - x.score || x.a.localeCompare(y.a) || x.b.localeCompare(y.b))
}

function toReferenceSummary(row: Row): ReferenceSummary {
  const expires = optionalText(row, 'expires')
  return {
    id: text(row, 'id'),
    topic: text(row, 'topic'),
    title: text(row, 'title'),
    description: text(row, 'description'),
    ...scopedAndLabelled(row),
    ...(expires === undefined ? {} : { expires }),
    format: text(row, 'format'),
    created: text(row, 'created'),
    updated: text(row, 'updated'),
    source: text(row, 'source'),
  }
}

function toTechniqueSummary(row: Row): TechniqueSummary {
  const expires = optionalText(row, 'expires')
  return {
    id: text(row, 'id'),
    title: text(row, 'title'),
    when: text(row, 'description'),
    origin: ORIGIN_BY_NAME.get(text(row, 'origin')) ?? DEFAULT_MEMORY_ORIGIN,
    ...scopedAndLabelled(row),
    ...(expires === undefined ? {} : { expires }),
    created: text(row, 'created'),
    updated: text(row, 'updated'),
    source: text(row, 'source'),
  }
}

function toCheckpoint(row: Row): Checkpoint {
  const commit = optionalText(row, 'commit_hash')
  return {
    id: text(row, 'id'),
    context: text(row, 'context'),
    thread: text(row, 'thread'),
    ...(commit === undefined ? {} : { commit }),
    updated: text(row, 'updated'),
    source: text(row, 'source'),
    summary: text(row, 'summary'),
  }
}

/**
 * A stored timestamp as a sortable UTC instant, for the expiry comparison. A day has none:
 * it applies through that whole day in the owner's zone, which `liveClause` checks.
 */
function instantOf(value: string | undefined): string | null {
  if (value === undefined || DAY.test(value)) return null
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().replace(MILLIS, 'Z')
}

export function hashText(value: string): string {
  return createHash('sha1').update(value).digest('hex')
}

function vectorToBlob(vector: Float32Array): Uint8Array {
  return new Uint8Array(
    vector.buffer.slice(vector.byteOffset, vector.byteOffset + vector.byteLength),
  )
}

function blobToVector(value: SQLOutputValue | undefined): Float32Array {
  if (!(value instanceof Uint8Array)) return new Float32Array(0)
  const copy = value.slice()
  return new Float32Array(copy.buffer, 0, Math.floor(copy.byteLength / BYTES_PER_FLOAT))
}

type FileKind = 'memory' | 'reference' | 'technique' | 'checkpoint' | 'session'
const FILE_KINDS: FileKind[] = ['memory', 'reference', 'technique', 'checkpoint', 'session']
type DocType = 'reference' | 'technique'

/** One row of `documents`: the columns a reference and a technique both fill. */
interface DocumentRow extends Placement {
  id: string
  docType: DocType
  topic: string
  title: string
  description: string
  origin: string | null
  format: string
  created: string
  updated: string
  source: string
  content: string
  /** What full-text search matches in the description column. */
  searchDescription: string
  embedText: string | null
}
const FILE_KIND_BY_NAME = new Map<string, FileKind>(FILE_KINDS.map((kind) => [kind, kind]))

const LABEL_KINDS = { filetypes: 'filetype', tags: 'tag', about: 'about' } as const
/** The label kinds that drive loading by work; `about` only filters. */
const WORK_LABEL_KINDS = `('${LABEL_KINDS.filetypes}', '${LABEL_KINDS.tags}')`

type Clause = { sql: string; params: SQLInputValue[] }

/** Now, as a UTC instant and as the owner's calendar day. */
type Moment = { instant: string; day: string }

/**
 * One label field of the matching rule: a memory that sets this field must share a value
 * with the request; when the request has no values for it, the memory must not set it.
 */
function labelFieldClause(kind: string, values: string[]): Clause {
  const hasField = `EXISTS (SELECT 1 FROM labels l WHERE l.id = m.id AND l.kind = '${kind}')`
  if (values.length === 0) return { sql: `NOT ${hasField}`, params: [] }
  const placeholders = values.map(() => '?').join(', ')
  return {
    sql: `(NOT ${hasField} OR EXISTS (SELECT 1 FROM labels l WHERE l.id = m.id AND l.kind = '${kind}' AND l.value IN (${placeholders})))`,
    params: values,
  }
}

function labelClause(filter: SearchFilter): Clause[] {
  if (filter.filetypes === undefined && filter.tags === undefined) return []
  return [
    {
      sql: `EXISTS (SELECT 1 FROM labels l WHERE l.id = m.id AND l.kind IN ${WORK_LABEL_KINDS})`,
      params: [],
    },
    labelFieldClause(LABEL_KINDS.filetypes, filter.filetypes ?? []),
    labelFieldClause(LABEL_KINDS.tags, filter.tags ?? []),
  ]
}

/** Any shared entity is a match; an empty request list matches nothing. */
function aboutClause(about: string[] | undefined): Clause[] {
  if (about === undefined) return []
  if (about.length === 0) return [{ sql: '0 = 1', params: [] }]
  const placeholders = about.map(() => '?').join(', ')
  return [
    {
      sql: `EXISTS (SELECT 1 FROM labels l WHERE l.id = m.id AND l.kind = '${LABEL_KINDS.about}' AND l.value IN (${placeholders}))`,
      params: about,
    },
  ]
}

/** "2026-11-30": the calendar day `date` falls on in `timeZone`. */
function localDay(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' }).format(date)
}

/**
 * Expired rows are hidden everywhere but `getMemory`. Every branch is true or false, never
 * NULL, so `NOT` of this clause selects exactly the expired rows.
 */
function liveClause(now: Moment): Clause {
  return {
    sql: `(m.expires IS NULL
      OR (m.expires_at IS NOT NULL AND m.expires_at > ?)
      OR (m.expires_at IS NULL AND m.expires >= ?))`,
    params: [now.instant, now.day],
  }
}

function filterClause(filter: SearchFilter, now: Moment): Clause {
  const { topic, context, host, hostScopedOnly, kind } = filter
  const parts = [
    { sql: 'm.topic = ?', value: topic },
    { sql: "(m.scope != 'context' OR m.context = ?)", value: context },
    { sql: "(m.scope != 'host' OR m.host = ?)", value: host },
    { sql: 'm.kind = ?', value: kind },
  ].filter((part) => part.value !== undefined)
  const hostOnly = hostScopedOnly ? [{ sql: "m.scope = 'host'", params: [] }] : []
  const clauses = [
    liveClause(now),
    ...parts.map((part) => ({ sql: part.sql, params: [part.value ?? null] })),
    ...hostOnly,
    ...labelClause(filter),
    ...aboutClause(filter.about),
  ]
  return {
    sql: ['1 = 1', ...clauses.map((clause) => clause.sql)].join(' AND '),
    params: clauses.flatMap((clause) => clause.params),
  }
}

/**
 * Live techniques the request can see: other contexts' and machines' are hidden, and for each
 * label list the request gives, a technique that sets that field needs a shared value.
 */
function techniqueClause(request: TechniqueQuery, now: Moment): Clause {
  const labelClauses = [
    ...(request.filetypes === undefined
      ? []
      : [labelFieldClause(LABEL_KINDS.filetypes, request.filetypes)]),
    ...(request.tags === undefined ? [] : [labelFieldClause(LABEL_KINDS.tags, request.tags)]),
  ]
  const clauses = [
    liveClause(now),
    { sql: "(m.scope != 'context' OR m.context = ?)", params: [request.context ?? null] },
    { sql: "(m.scope != 'host' OR m.host = ?)", params: [request.host ?? null] },
    ...labelClauses,
  ]
  return {
    sql: clauses.map((clause) => clause.sql).join(' AND '),
    params: clauses.flatMap((clause) => clause.params),
  }
}

function prepareDatabase(db: DatabaseSync): DatabaseSync {
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA busy_timeout = 5000')
  const versionRow = db.prepare('PRAGMA user_version').get()
  const version = Number(versionRow?.user_version ?? 0)
  if (version !== SCHEMA_VERSION) {
    dropIndexTables(db)
    db.exec(CREATE_INDEX_TABLES)
    db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
  }
  db.exec(CREATE_RECALL_LOG)
  addMissingRecallLogColumns(db)
  return db
}

/** A log created before `via` and `context` existed gains them, its old rows holding NULL. */
function addMissingRecallLogColumns(db: DatabaseSync): void {
  const present = new Set(
    db
      .prepare('PRAGMA table_info(recall_log)')
      .all()
      .map((row) => String(row.name)),
  )
  for (const column of RECALL_LOG_ADDED_COLUMNS.filter((name) => !present.has(name))) {
    db.exec(`ALTER TABLE recall_log ADD COLUMN ${column} TEXT`)
  }
}

function dropIndexTables(db: DatabaseSync): void {
  for (const table of [...INDEX_TABLES, ...RETIRED_TABLES]) {
    db.exec(`DROP TABLE IF EXISTS ${table}`)
  }
}

function discardFile(path: string): void {
  for (const suffix of ['', '-wal', '-shm']) rmSync(path + suffix, { force: true })
}

function openDatabase(path: string): DatabaseSync {
  try {
    return prepareDatabase(new DatabaseSync(path))
  } catch (error) {
    const quarantined = `${path}.corrupt-${Date.now()}`
    log.warn('index.sqlite unreadable, starting a fresh index', {
      error: String(error),
      quarantined,
    })
    try {
      renameSync(path, quarantined)
    } catch {
      discardFile(path)
    }
    return prepareDatabase(new DatabaseSync(path))
  }
}

export function createSearchIndex({
  path,
  now = () => new Date(),
  timeZone = 'UTC',
}: {
  path: string
  now?: () => Date
  /** The owner's IANA zone: a day-valued `expires` lasts until that day ends there. */
  timeZone?: string
}): SearchIndex {
  const db = openDatabase(path)
  const moment = (): Moment => {
    const date = now()
    return { instant: date.toISOString().replace(MILLIS, 'Z'), day: localDay(date, timeZone) }
  }
  const liveFilter = (filter: SearchFilter) => filterClause(filter, moment())

  function all(sql: string, params: SQLInputValue[] = []): Row[] {
    return db.prepare(sql).all(...params)
  }

  function one(sql: string, params: SQLInputValue[] = []): Row | undefined {
    return db.prepare(sql).get(...params)
  }

  function run(sql: string, params: SQLInputValue[] = []): void {
    db.prepare(sql).run(...params)
  }

  const sessions = createSessionIndex({ all, one, run })

  function transaction(work: () => void): void {
    db.exec('BEGIN')
    try {
      work()
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function removeRowsForId(id: string): void {
    run('DELETE FROM memories WHERE id = ?', [id])
    run('DELETE FROM labels WHERE id = ?', [id])
    run('DELETE FROM memories_fts WHERE id = ?', [id])
    run('DELETE FROM vectors WHERE id = ?', [id])
    run('DELETE FROM checkpoints WHERE id = ?', [id])
    run('DELETE FROM documents WHERE id = ?', [id])
    run('DELETE FROM documents_fts WHERE id = ?', [id])
    sessions.remove(id)
  }

  function claimId({ id, path: filePath }: { id: string; path: string }): void {
    const owner = one('SELECT path FROM files WHERE id = ? AND path != ?', [id, filePath])
    if (owner) throw new Error(`id ${id} is already used by ${text(owner, 'path')}`)
  }

  function upsertMemory({
    path: filePath,
    hash,
    memory,
  }: Parameters<SearchIndex['upsertMemory']>[0]) {
    transaction(() => {
      claimId({ id: memory.id, path: filePath })
      removeRowsForId(memory.id)
      run('DELETE FROM files WHERE path = ?', [filePath])
      run('INSERT INTO files(path, hash, kind, id) VALUES (?, ?, ?, ?)', [
        filePath,
        hash,
        'memory',
        memory.id,
      ])
      run(
        `INSERT INTO memories(id, topic, kind, origin, date, expires, expires_at, scope, context,
           host, filetypes, tags, about, core, created, updated, source, text, text_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          memory.id,
          memory.topic,
          memory.kind,
          memory.origin,
          memory.date ?? null,
          memory.expires ?? null,
          instantOf(memory.expires),
          memory.scope,
          memory.context ?? null,
          memory.host ?? null,
          JSON.stringify(memory.filetypes ?? []),
          JSON.stringify(memory.tags ?? []),
          JSON.stringify(memory.about ?? []),
          memory.core ? 1 : 0,
          memory.created,
          memory.updated,
          memory.source,
          memory.text,
          hashText(memory.text),
        ],
      )
      run('INSERT INTO memories_fts(id, text, topic) VALUES (?, ?, ?)', [
        memory.id,
        memory.text,
        memory.topic,
      ])
      insertLabels(memory)
    })
  }

  function insertLabels(input: {
    id: string
    filetypes?: string[]
    tags?: string[]
    about?: string[]
  }): void {
    const rows = [
      ...(input.filetypes ?? []).map((value) => [LABEL_KINDS.filetypes, value]),
      ...(input.tags ?? []).map((value) => [LABEL_KINDS.tags, value]),
      ...(input.about ?? []).map((value) => [LABEL_KINDS.about, value]),
    ]
    for (const [kind, value] of rows) {
      run('INSERT INTO labels(id, kind, value) VALUES (?, ?, ?)', [
        input.id,
        kind ?? '',
        value ?? '',
      ])
    }
  }

  function upsertDocument({
    path: filePath,
    hash,
    document,
  }: {
    path: string
    hash: string
    document: DocumentRow
  }) {
    transaction(() => {
      claimId({ id: document.id, path: filePath })
      removeRowsForId(document.id)
      run('DELETE FROM files WHERE path = ?', [filePath])
      run('INSERT INTO files(path, hash, kind, id) VALUES (?, ?, ?, ?)', [
        filePath,
        hash,
        document.docType,
        document.id,
      ])
      run(
        `INSERT INTO documents(id, doc_type, topic, title, description, origin, scope, context,
           host, filetypes, tags, about, expires, expires_at, format, created, updated, source,
           content, embed_text, embed_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          document.id,
          document.docType,
          document.topic,
          document.title,
          document.description,
          document.origin,
          document.scope,
          document.context ?? null,
          document.host ?? null,
          JSON.stringify(document.filetypes ?? []),
          JSON.stringify(document.tags ?? []),
          JSON.stringify(document.about ?? []),
          document.expires ?? null,
          instantOf(document.expires),
          document.format,
          document.created,
          document.updated,
          document.source,
          document.content,
          document.embedText,
          document.embedText === null ? null : hashText(document.embedText),
        ],
      )
      run('INSERT INTO documents_fts(id, title, description, topic) VALUES (?, ?, ?, ?)', [
        document.id,
        document.title,
        document.searchDescription,
        document.topic,
      ])
      insertLabels(document)
    })
  }

  function upsertReference({
    path: filePath,
    hash,
    reference,
  }: Parameters<SearchIndex['upsertReference']>[0]) {
    upsertDocument({
      path: filePath,
      hash,
      document: {
        ...reference,
        docType: 'reference',
        origin: null,
        searchDescription: reference.description,
        embedText: null,
      },
    })
  }

  function upsertTechnique({
    path: filePath,
    hash,
    technique,
  }: Parameters<SearchIndex['upsertTechnique']>[0]) {
    upsertDocument({
      path: filePath,
      hash,
      document: {
        ...technique,
        docType: 'technique',
        topic: '',
        description: technique.when,
        format: 'markdown',
        content: technique.body,
        // Every `when` says "before", so a query with that word would match them all.
        searchDescription: whenWithoutConnective(technique.when),
        embedText: triggerText(technique),
      },
    })
  }

  function getReference(id: string): Reference | undefined {
    const row = one("SELECT * FROM documents WHERE id = ? AND doc_type = 'reference'", [id])
    return row ? { ...toReferenceSummary(row), content: text(row, 'content') } : undefined
  }

  function getTechnique(id: string): Technique | undefined {
    const row = one("SELECT * FROM documents WHERE id = ? AND doc_type = 'technique'", [id])
    return row ? { ...toTechniqueSummary(row), body: text(row, 'content') } : undefined
  }

  /** Documents of one type matching `clause`, by full-text rank when `query` is given. */
  function findDocuments(input: {
    docType: DocType
    clause: Clause
    query?: string
    orderBy: string
    limit: number
  }): Row[] {
    const { docType, clause, query, limit } = input
    const match = query?.trim() ? toMatchQuery(query) : undefined
    if (query?.trim() && !match) return []
    const typed = `m.doc_type = '${docType}' AND ${clause.sql}`
    if (match) {
      return all(
        `SELECT m.* FROM documents_fts JOIN documents m ON m.id = documents_fts.id
         WHERE documents_fts MATCH ? AND ${typed}
         ORDER BY bm25(documents_fts, 0, 2.0, 1.0, 0.5), m.id LIMIT ?`,
        [match, ...clause.params, limit],
      )
    }
    return all(`SELECT m.* FROM documents m WHERE ${typed} ORDER BY ${input.orderBy} LIMIT ?`, [
      ...clause.params,
      limit,
    ])
  }

  function findReferences(input: SearchFilter & { query?: string; limit: number }) {
    return findDocuments({
      docType: 'reference',
      clause: liveFilter(input),
      query: input.query,
      orderBy: 'm.topic, m.title, m.id',
      limit: input.limit,
    }).map(toReferenceSummary)
  }

  function findTechniques(input: Parameters<SearchIndex['findTechniques']>[0]) {
    const clause = techniqueClause(input, moment())
    const listed = (query: string | undefined, limit: number) =>
      findDocuments({
        docType: 'technique',
        clause,
        query,
        // The caller's own context and machine first: they are the most specific.
        orderBy: "CASE WHEN m.scope = 'global' THEN 1 ELSE 0 END, m.title, m.id",
        limit,
      })
    if (!input.query?.trim()) return listed(undefined, input.limit).map(toTechniqueSummary)
    const textHits = listed(input.query, CANDIDATES_PER_LIST)
    const vectorHits = input.queryVector
      ? techniqueVectorHits({ ...input.queryVector, clause })
      : []
    const byId = new Map(
      [...textHits, ...vectorHits.map((hit) => hit.row)].map((row) => [text(row, 'id'), row]),
    )
    const scores = reciprocalRankFusion([
      textHits.map((row) => text(row, 'id')),
      vectorHits.map((hit) => text(hit.row, 'id')),
    ])
    return [...scores.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, input.limit)
      .map(([id]) => byId.get(id))
      .filter((row) => row !== undefined)
      .map(toTechniqueSummary)
  }

  /**
   * Techniques within `clause` whose trigger vector is close to `vector`, and nearly as close
   * as the best one, closest first.
   */
  function techniqueVectorHits({
    model,
    vector,
    clause,
  }: {
    model: string
    vector: Float32Array
    clause: Clause
  }): { row: Row; score: number }[] {
    const hits = all(
      `SELECT m.*, v.vec AS vec FROM vectors v JOIN documents m ON m.id = v.id
       WHERE m.doc_type = 'technique' AND v.model = ? AND v.hash = m.embed_hash AND ${clause.sql}`,
      [model, ...clause.params],
    )
      .map((row) => ({ row, score: cosine(vector, blobToVector(row.vec)) }))
      .filter((hit) => hit.score >= TECHNIQUE_SEARCH_MIN_COSINE)
      .sort((a, b) => b.score - a.score)
    const best = hits[0]?.score ?? 0
    return hits
      .filter((hit) => hit.score >= best - TECHNIQUE_SEARCH_BEST_MARGIN)
      .slice(0, CANDIDATES_PER_LIST)
  }

  function techniqueVectors({ ids, model }: { ids: string[]; model: string }) {
    if (ids.length === 0) return new Map<string, Float32Array>()
    const placeholders = ids.map(() => '?').join(', ')
    const rows = all(
      `SELECT v.id AS id, v.vec AS vec FROM vectors v JOIN documents m ON m.id = v.id
       WHERE m.doc_type = 'technique' AND v.model = ? AND v.hash = m.embed_hash
         AND v.id IN (${placeholders})`,
      [model, ...ids],
    )
    return new Map(rows.map((row) => [text(row, 'id'), blobToVector(row.vec)]))
  }

  function upsertCheckpoint({
    path: filePath,
    hash,
    checkpoint,
  }: Parameters<SearchIndex['upsertCheckpoint']>[0]) {
    transaction(() => {
      claimId({ id: checkpoint.id, path: filePath })
      const twin = one('SELECT id FROM checkpoints WHERE context = ? AND thread = ? AND id != ?', [
        checkpoint.context,
        checkpoint.thread,
        checkpoint.id,
      ])
      if (twin)
        throw new Error(`checkpoint for ${checkpoint.context}@${checkpoint.thread} already exists`)
      removeRowsForId(checkpoint.id)
      run('DELETE FROM files WHERE path = ?', [filePath])
      run('INSERT INTO files(path, hash, kind, id) VALUES (?, ?, ?, ?)', [
        filePath,
        hash,
        'checkpoint',
        checkpoint.id,
      ])
      run(
        `INSERT INTO checkpoints(id, context, thread, commit_hash, updated, source, summary)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          checkpoint.id,
          checkpoint.context,
          checkpoint.thread,
          checkpoint.commit ?? null,
          checkpoint.updated,
          checkpoint.source,
          checkpoint.summary,
        ],
      )
    })
  }

  function upsertSession({
    path: filePath,
    hash,
    session,
  }: Parameters<SearchIndex['upsertSession']>[0]) {
    transaction(() => {
      claimId({ id: session.id, path: filePath })
      const twin = sessions.findBySessionId(session.sessionId)
      if (twin && twin.id !== session.id) {
        throw new Error(`session log for ${session.sessionId} already exists as ${twin.id}`)
      }
      removeRowsForId(session.id)
      run('DELETE FROM files WHERE path = ?', [filePath])
      run('INSERT INTO files(path, hash, kind, id) VALUES (?, ?, ?, ?)', [
        filePath,
        hash,
        'session',
        session.id,
      ])
      sessions.insert(session)
    })
  }

  function deleteByPath(filePath: string): void {
    const file = one('SELECT id FROM files WHERE path = ?', [filePath])
    if (!file) return
    transaction(() => {
      removeRowsForId(text(file, 'id'))
      run('DELETE FROM files WHERE path = ?', [filePath])
    })
  }

  function getMemory(id: string): Memory | undefined {
    const row = one('SELECT * FROM memories WHERE id = ?', [id])
    return row ? toMemory(row) : undefined
  }

  function memoriesByIds(ids: string[]): Map<string, Memory> {
    return new Map(ids.flatMap((id) => getMemory(id) ?? []).map((memory) => [memory.id, memory]))
  }

  function ftsCandidates({
    match,
    filter,
    limit,
  }: {
    match: string
    filter: SearchFilter
    limit: number
  }): Memory[] {
    const clause = liveFilter(filter)
    return all(
      `SELECT m.* FROM memories_fts JOIN memories m ON m.id = memories_fts.id
       WHERE memories_fts MATCH ? AND ${clause.sql}
       ORDER BY bm25(memories_fts, 0, 1.0, 0.5) LIMIT ?`,
      [match, ...clause.params, limit],
    ).map(toMemory)
  }

  function vectorCandidates({
    model,
    vector,
    filter,
    minScore,
    limit,
  }: {
    model: string
    vector: Float32Array
    filter: SearchFilter
    minScore: number
    limit: number
  }): { id: string; score: number }[] {
    const clause = liveFilter(filter)
    return all(
      `SELECT m.id AS id, v.vec AS vec FROM vectors v JOIN memories m ON m.id = v.id
       WHERE v.model = ? AND ${clause.sql}`,
      [model, ...clause.params],
    )
      .map((row) => ({ id: text(row, 'id'), score: cosine(vector, blobToVector(row.vec)) }))
      .filter((candidate) => candidate.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
  }

  /** Whether a memory belongs to the caller's own context or machine. */
  function isLocalTo(filter: SearchFilter, memory: Memory): boolean {
    return (
      (filter.context !== undefined && memory.context === filter.context) ||
      (filter.host !== undefined && memory.host === filter.host)
    )
  }

  /** Every match: rules for any file type first, then local, then topic and creation order. */
  function listMatching(input: SearchFilter): Memory[] {
    const clause = liveFilter(input)
    return all(
      `SELECT m.* FROM memories m WHERE ${clause.sql}
       ORDER BY
         CASE WHEN EXISTS (SELECT 1 FROM labels l WHERE l.id = m.id AND l.kind = 'filetype')
           THEN 1 ELSE 0 END,
         CASE WHEN m.context = ? OR m.host = ? THEN 0 ELSE 1 END,
         m.topic, m.created, m.id`,
      [...clause.params, input.context ?? null, input.host ?? null],
    ).map(toMemory)
  }

  function hybridSearch({
    query,
    topic,
    context,
    host,
    hostScopedOnly,
    filetypes,
    tags,
    about,
    kind,
    limit = CANDIDATES_PER_LIST,
    queryVector,
  }: SearchInput & { query: string }) {
    const filter = { topic, context, host, hostScopedOnly, filetypes, tags, about, kind }
    const match = toMatchQuery(query)
    const textHits = match ? ftsCandidates({ match, filter, limit: CANDIDATES_PER_LIST }) : []
    const vectorHits = queryVector
      ? vectorCandidates({
          ...queryVector,
          filter,
          minScore: VECTOR_MIN_SCORE,
          limit: CANDIDATES_PER_LIST,
        })
      : []
    const known = new Map(textHits.map((memory) => [memory.id, memory]))
    const vectorOnly = vectorHits.map((hit) => hit.id).filter((id) => !known.has(id))
    const byId = new Map([...known, ...memoriesByIds(vectorOnly)])
    const isLocal = (id: string) => {
      const memory = byId.get(id)
      return memory !== undefined && isLocalTo(filter, memory)
    }
    const scores = reciprocalRankFusion(
      [textHits.map((memory) => memory.id), vectorHits.map((hit) => hit.id)],
      { rankBonus: (id) => (isLocal(id) ? LOCAL_RANK_BONUS : 0) },
    )
    // On equal scores the local memory goes first, then id order.
    const localFirst = (id: string) => (isLocal(id) ? 0 : 1)
    return [...scores.entries()]
      .sort(
        (a, b) => b[1] - a[1] || localFirst(a[0]) - localFirst(b[0]) || a[0].localeCompare(b[0]),
      )
      .slice(0, limit)
      .flatMap(([id]) => byId.get(id) ?? [])
  }

  function search(input: SearchInput): Memory[] {
    if (input.query?.trim()) return hybridSearch({ ...input, query: input.query })
    return listMatching(input)
  }

  function similarByVector({
    vector,
    excludeId,
    limit,
  }: {
    vector: { model: string; vector: Float32Array }
    excludeId: string
    limit: number
  }) {
    const hits = vectorCandidates({
      ...vector,
      filter: {},
      minScore: SIMILAR_MIN_SCORE,
      limit: limit + 1,
    }).filter((hit) => hit.id !== excludeId)
    return [...memoriesByIds(hits.slice(0, limit).map((hit) => hit.id)).values()]
  }

  function similarByText({ text: body, excludeId, limit }: SimilarInput): Memory[] {
    const terms = tokenize(body).filter((term) => term.length >= SIMILAR_MIN_TERM_LENGTH)
    const match = matchQueryFromTokens(terms)
    if (!match || terms.length < SIMILAR_MIN_SHARED_TERMS) return []
    const required = Math.max(
      SIMILAR_MIN_SHARED_TERMS,
      Math.ceil(terms.length * SIMILAR_MIN_SHARED_RATIO),
    )
    const termSet = new Set(terms)
    const sharedTerms = (memory: Memory) =>
      tokenize(memory.text).filter((term) => termSet.has(term)).length
    return ftsCandidates({ match, filter: {}, limit: SIMILAR_FTS_CANDIDATES })
      .filter((memory) => memory.id !== excludeId && sharedTerms(memory) >= required)
      .slice(0, limit)
  }

  function similar(input: SimilarInput): Memory[] {
    if (input.vector) return similarByVector({ ...input, vector: input.vector })
    return similarByText(input)
  }

  function setVector({
    id,
    model,
    textHash,
    vector,
  }: Parameters<SearchIndex['setVector']>[0]): void {
    // Only for the text the entry holds now: a memory's text, a technique's trigger.
    const current = one(
      `SELECT text_hash FROM memories WHERE id = ?
       UNION ALL SELECT embed_hash AS text_hash FROM documents WHERE id = ? AND embed_hash IS NOT NULL`,
      [id, id],
    )
    if (!current || text(current, 'text_hash') !== textHash) return
    run('INSERT OR REPLACE INTO vectors(id, model, hash, vec) VALUES (?, ?, ?, ?)', [
      id,
      model,
      textHash,
      vectorToBlob(vector),
    ])
  }

  return {
    fileHashes: () =>
      new Map(all('SELECT path, hash FROM files').map((r) => [text(r, 'path'), text(r, 'hash')])),
    upsertMemory,
    upsertCheckpoint,
    upsertSession,
    deleteByPath,
    pathOfId(id) {
      return optionalText(one('SELECT path FROM files WHERE id = ?', [id]) ?? {}, 'path')
    },
    kindOfId(id) {
      const kind = optionalText(one('SELECT kind FROM files WHERE id = ?', [id]) ?? {}, 'kind')
      return kind === undefined ? undefined : FILE_KIND_BY_NAME.get(kind)
    },
    getMemory,
    getCheckpoint(id) {
      const row = one('SELECT * FROM checkpoints WHERE id = ?', [id])
      return row ? toCheckpoint(row) : undefined
    },
    findCheckpoint(context, thread) {
      const row = one('SELECT * FROM checkpoints WHERE context = ? AND thread = ?', [
        context,
        thread,
      ])
      return row ? toCheckpoint(row) : undefined
    },
    listCheckpoints(context, thread) {
      const rows =
        thread === undefined
          ? all('SELECT * FROM checkpoints WHERE context = ? ORDER BY updated DESC, id', [context])
          : all('SELECT * FROM checkpoints WHERE context = ? AND thread = ?', [context, thread])
      return rows.map(toCheckpoint)
    },
    recentCheckpoints(limit) {
      return all('SELECT * FROM checkpoints ORDER BY updated DESC, id LIMIT ?', [limit]).map(
        toCheckpoint,
      )
    },
    getSession: sessions.get,
    findSessionById: sessions.findBySessionId,
    findSessions: sessions.find,
    upsertReference,
    getReference,
    findReferences,
    upsertTechnique,
    getTechnique,
    findTechniques,
    techniqueVectors,
    referenceTopicCounts() {
      const live = liveClause(moment())
      const rows = all(
        `SELECT topic, count(*) AS n FROM documents m WHERE m.doc_type = 'reference' AND ${live.sql}
         GROUP BY topic`,
        live.params,
      )
      return new Map(rows.map((row) => [text(row, 'topic'), Number(row.n)]))
    },
    labelCounts() {
      // Memories only: these lines say what can be loaded, and references never are.
      const live = liveClause(moment())
      return all(
        `SELECT l.kind, l.value, count(*) AS n FROM labels l JOIN memories m ON m.id = l.id
         WHERE ${live.sql} GROUP BY l.kind, l.value ORDER BY l.kind, n DESC, l.value`,
        live.params,
      ).map((row) => ({ kind: text(row, 'kind'), value: text(row, 'value'), count: Number(row.n) }))
    },
    topicCounts() {
      const live = liveClause(moment())
      const rows = all(
        `SELECT topic, count(*) AS n FROM memories m WHERE ${live.sql} GROUP BY topic`,
        live.params,
      )
      return new Map(rows.map((row) => [text(row, 'topic'), Number(row.n)]))
    },
    contextMemoryCount(context) {
      const live = liveClause(moment())
      const row = one(
        `SELECT count(*) AS n FROM memories m WHERE scope = 'context' AND context = ? AND ${live.sql}`,
        [context, ...live.params],
      )
      return Number(row?.n ?? 0)
    },
    hostCounts() {
      const live = liveClause(moment())
      const rows = all(
        `SELECT host, count(*) AS n FROM memories m
         WHERE scope = 'host' AND host IS NOT NULL AND ${live.sql} GROUP BY host`,
        live.params,
      )
      return new Map(rows.map((row) => [text(row, 'host'), Number(row.n)]))
    },
    search,
    similar,
    setVector,
    pendingEmbeddings({ model, limit }) {
      return all(
        `SELECT m.id, m.text, m.text_hash FROM memories m LEFT JOIN vectors v ON v.id = m.id
         WHERE v.id IS NULL OR v.model != ? OR v.hash != m.text_hash
         UNION ALL
         SELECT d.id, d.embed_text AS text, d.embed_hash AS text_hash
         FROM documents d LEFT JOIN vectors v ON v.id = d.id
         WHERE d.embed_text IS NOT NULL
           AND (v.id IS NULL OR v.model != ? OR v.hash != d.embed_hash)
         LIMIT ?`,
        [model, model, limit],
      ).map((row) => ({
        id: text(row, 'id'),
        text: text(row, 'text'),
        textHash: text(row, 'text_hash'),
      }))
    },
    vectorCount(model) {
      return Number(
        one(
          'SELECT count(*) AS n FROM vectors v JOIN memories m ON m.id = v.id WHERE v.model = ?',
          [model],
        )?.n ?? 0,
      )
    },
    logRecall({ ids, client, via, context }) {
      const ts = now().toISOString()
      transaction(() => {
        for (const id of ids) {
          run(
            'INSERT INTO recall_log(memory_id, ts, client, via, context) VALUES (?, ?, ?, ?, ?)',
            [id, ts, client, via, context ?? null],
          )
        }
      })
    },
    pinned({ context, host }) {
      const live = liveClause(moment())
      return all(
        `SELECT m.* FROM memories m WHERE m.core = 1 AND ${live.sql}
           AND (m.scope = 'global'
             OR (m.scope = 'context' AND m.context = ?)
             OR (m.scope = 'host' AND m.host = ?))
         ORDER BY m.topic, m.created, m.id`,
        [...live.params, context ?? null, host ?? null],
      ).map(toMemory)
    },
    liveMemories() {
      const live = liveClause(moment())
      return all(
        `SELECT m.* FROM memories m WHERE ${live.sql} ORDER BY m.topic, m.created, m.id`,
        live.params,
      ).map(toMemory)
    },
    usage(since) {
      const rows = all(
        `SELECT memory_id, ts, via, context FROM recall_log
         WHERE ts >= ? AND (via IS NULL OR via NOT IN ('core', 'search'))`,
        [since],
      )
      return summariseUsage(rows)
    },
    activeContexts(since) {
      return all(
        `SELECT DISTINCT context FROM recall_log WHERE ts >= ? AND context IS NOT NULL
         ORDER BY context`,
        [since],
      ).map((row) => text(row, 'context'))
    },
    vectorPairs({ model, minScore }) {
      const live = liveClause(moment())
      const vectors = all(
        `SELECT m.id AS id, v.vec AS vec FROM vectors v JOIN memories m ON m.id = v.id
         WHERE v.model = ? AND ${live.sql} ORDER BY m.id`,
        [model, ...live.params],
      ).map((row) => ({ id: text(row, 'id'), vector: blobToVector(row.vec) }))
      return closePairs(vectors, minScore)
    },
    expiredEntries() {
      const live = liveClause(moment())
      return all(
        `SELECT f.id AS id, f.path AS path FROM files f JOIN memories m ON m.id = f.id
           WHERE NOT ${live.sql}
         UNION ALL
         SELECT f.id AS id, f.path AS path FROM files f JOIN documents m ON m.id = f.id
           WHERE NOT ${live.sql}
         ORDER BY id`,
        [...live.params, ...live.params],
      ).map((row) => ({ id: text(row, 'id'), path: text(row, 'path') }))
    },
    rebuild() {
      dropIndexTables(db)
      db.exec(CREATE_INDEX_TABLES)
    },
    close() {
      db.close()
    },
  }
}
