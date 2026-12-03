// Shared types and the seam between storage and the server.
// See docs/design.md. server/ depends on Store only, never on store/ internals.

/** Where a memory holds: everywhere, in one context (a repository or an undertaking), or on one machine. */
export type Scope = 'global' | 'context' | 'host'

/** What sort of thing a memory states. See docs/design.md "Kind, origin, dates and about". */
export type MemoryKind = 'rule' | 'fact' | 'event' | 'preference'

/** Where a memory came from: the owner's words, the agent's conclusion, or another system. */
export type MemoryOrigin = 'stated' | 'inferred' | 'imported'

/**
 * Where an entry applies and which work it belongs to, shared by memories, references and
 * techniques: scope, labels and expiry mean the same thing on all three.
 */
export interface Placement {
  scope: Scope
  context?: string // set when scope is "context": a project id or an undertaking
  host?: string // set when scope is "host"
  filetypes?: string[] // extensions without the dot; absent when empty
  tags?: string[] // lowercase kebab-case labels; absent when empty
  about?: string[] // entities the entry concerns, "name" or "kind:name"; absent when empty
  expires?: string // after this the entry no longer applies; ISO 8601
}

/** When an entry was written and by which client. */
export interface Stamp {
  created: string // ISO 8601 UTC
  updated: string
  source: string // client name of the writer
}

export interface Memory extends Placement, Stamp {
  id: string // "m_" + 8 base32 chars
  topic: string
  kind: MemoryKind
  origin: MemoryOrigin
  date?: string // the day an event happened or will happen; ISO 8601
  core?: true // pinned into the core every brief shows; absent when not pinned
  text: string
}

/** Verbatim material an agent consults or copies, found by title and description. */
export interface Reference extends Placement, Stamp {
  id: string // "r_" + 8 base32 chars
  topic: string
  title: string
  description: string // one line
  format: string // the content's language, e.g. "jsonc"; "markdown" is stored unfenced
  content: string
}

/** A reference without its content, as listings show it. */
export type ReferenceSummary = Omit<Reference, 'content'>

/**
 * Fields of a save. With `replaces`, every field left undefined keeps its stored value, so
 * the required ones are only required for a new reference. `null` clears `expires`; an empty
 * list clears a label list.
 */
export interface SaveReferenceInput {
  title?: string
  description?: string
  content?: string
  format?: string // default "markdown"
  topic?: string
  scope?: Scope
  context?: string
  host?: string
  filetypes?: string[]
  tags?: string[]
  about?: string[]
  expires?: string | null
  topicTrigger?: string
  replaces?: string // id of a reference to update in place
  source: string
}

/**
 * How the owner wants one kind of task done, step by step. Unlike a memory it is meant to be
 * followed: `brief` lists each one by its `when` line, and an agent reads it before such a
 * task. See docs/design.md "Techniques".
 */
export interface Technique extends Placement, Stamp {
  id: string // "t_" + 8 base32 chars
  title: string
  when: string // one line: the tasks it is for, e.g. "before outlining anything"
  origin: MemoryOrigin
  body: string // the steps, markdown
}

/** A technique without its body, as listings show it. */
export type TechniqueSummary = Omit<Technique, 'body'>

export interface SaveTechniqueResult {
  technique: Technique
  /** Up to 3 existing techniques whose title and `when` are close to the saved one's. */
  similar: TechniqueSummary[]
}

/** Fields of a save; with `replaces`, the same patch rules as `SaveReferenceInput`. */
export interface SaveTechniqueInput {
  title?: string
  when?: string
  body?: string
  origin?: MemoryOrigin // default "inferred"
  scope?: Scope
  context?: string
  host?: string
  filetypes?: string[]
  tags?: string[]
  about?: string[]
  expires?: string | null
  replaces?: string // id of a technique to update in place
  source: string
}

/**
 * Which techniques to list. Scope works as in recall. Given label lists describe the work: a
 * technique that sets a label field is listed only when the request shares a value in it (an
 * empty list shares none); a list left out does not filter. With `query`, only techniques
 * whose title or `when` match it, best first.
 */
export interface TechniqueQuery {
  query?: string
  context?: string
  host?: string
  filetypes?: string[]
  tags?: string[]
  limit?: number // default TECHNIQUES_LISTED_MAX
}

/** Where work left off on one thread of one context. See docs/design.md. */
export interface Checkpoint {
  id: string // "c_" + 8 base32 chars
  context: string // a project id, or any undertaking
  thread: string // a branch, or "main"
  commit?: string // only code threads have one
  updated: string
  source: string
  summary: string // may be empty
}

/**
 * What one Claude Code session (or any client's conversation) was for, so a later session can
 * find it before reading its transcript. One entry per `sessionId`. See docs/design.md.
 */
export interface SessionLog {
  id: string // "s_" + 8 base32 chars
  sessionId: string // the client's own session id
  host: string // the machine the transcript lives on
  context: string
  thread?: string
  cwd?: string
  transcriptPath?: string
  started?: string // ISO 8601 UTC
  lastActivity?: string
  topics?: string[] // short keywords; absent when empty
  related?: string[] // PRs, issues, commits; absent when empty
  created: string
  updated: string
  source: string
  summary: string
}

/**
 * Fields of a `log_session` call. An existing entry for `sessionId` is patched: fields left
 * undefined keep their stored values, and an empty list clears one.
 */
export interface LogSessionInput {
  sessionId: string
  host?: string
  context?: string
  thread?: string
  cwd?: string
  transcriptPath?: string
  started?: string
  lastActivity?: string
  summary?: string
  topics?: string[]
  related?: string[]
  source: string
}

/** Which session log entries to find: all of them filter, `query` also ranks. */
export interface SessionQuery {
  query?: string
  context?: string
  host?: string
  thread?: string
}

export interface Topic {
  name: string
  trigger: string
  count: number // memories in this topic
  references?: number // references in this topic, when any
}

/** A machine that has host-scoped memories. */
export interface Host {
  name: string
  count: number // host-scoped memories for this machine
}

/**
 * Fields of a save. With `replaces`, every field left undefined keeps its stored value, so
 * `text` and `topic` are only required for a new memory. `null` clears `date` or `expires`;
 * an empty list clears a label list.
 */
export interface MemorizeInput {
  text?: string
  topic?: string
  kind?: MemoryKind // default "fact"
  origin?: MemoryOrigin // default "inferred"
  date?: string | null
  expires?: string | null
  about?: string[]
  scope?: Scope // default "global"
  context?: string
  host?: string
  filetypes?: string[]
  tags?: string[]
  core?: boolean // true pins the memory into the core, false unpins it
  topicTrigger?: string // required when the topic does not exist yet
  replaces?: string // id of a memory to update in place
  source: string
}

export interface MemorizeResult {
  memory: Memory
  similar: Memory[] // up to 3 existing memories close to the new one, excluding itself
}

export interface RecallInput {
  query?: string
  topic?: string
  /** The caller's context: its context-scoped memories rank first and other contexts' are hidden. */
  context?: string
  /**
   * The caller's machine: its host-scoped memories rank first and other machines' are hidden.
   * Given without query or topic, lists that machine's host-scoped memories.
   */
  host?: string
  /** Labels of the work at hand: memories match when every label field they set overlaps. */
  filetypes?: string[]
  tags?: string[]
  /** Entities: memories match when they carry any of these. */
  about?: string[]
  /** Keeps only memories of this kind. */
  kind?: MemoryKind
}

/**
 * How a memory reached a client, for the recall log: shown in the core, loaded by `brief`
 * for the work or entities it described, listed by `recall` (a topic, entity, label, kind or
 * machine), returned by a `recall` search, or fetched with `read`.
 */
export type RecallVia = 'core' | 'loaded' | 'recall' | 'search' | 'read'

export interface RecallLogInput {
  ids: string[]
  client: string
  via: RecallVia
  /** The caller's context, when it said. */
  context?: string
}

/** How one memory was used since some time, leaving out core showings and search results. */
export interface MemoryUsage {
  id: string
  /** Days with at least one `recall` listing or `read` of it (or a log entry older than `via`). */
  lookupDays: number
  /** Days on which `brief` loaded it for the work, and nothing looked it up. */
  loadOnlyDays: number
  /** The callers' contexts, where they said. */
  contexts: string[]
  lastUsed: string // ISO 8601 UTC
}

/** Two memories that may state the same thing. */
export interface SimilarPair {
  a: Memory
  b: Memory
  /** Cosine similarity of the first paragraphs, or the share of words they have in common. */
  score: number
  method: 'vector' | 'text'
}

/** How many memories carry one label value. */
export interface LabelCount {
  value: string
  count: number
}

export interface Labels {
  filetypes: LabelCount[]
  tags: LabelCount[]
  about: LabelCount[]
}

export interface CheckpointInput {
  context: string
  thread: string
  commit?: string // undefined keeps the existing commit; empty string clears it
  summary?: string // undefined keeps the existing summary
  source: string
}

/** What `forget` removed, so the caller can say what went. */
export type Forgotten =
  | { kind: 'memory'; memory: Memory }
  | { kind: 'reference'; reference: ReferenceSummary }
  | { kind: 'technique'; technique: TechniqueSummary }
  | { kind: 'checkpoint'; checkpoint: Checkpoint }
  | { kind: 'session'; session: SessionLog }

/** Thrown by Store for caller mistakes; the message is safe to show to a model. */
export class SatchelError extends Error {
  readonly code: 'unknown_topic' | 'not_found' | 'invalid' | 'too_long'
  constructor(code: SatchelError['code'], message: string) {
    super(message)
    this.name = 'SatchelError'
    this.code = code
  }
}

export interface Store {
  /** Contents of core.md, already capped. */
  core(): Promise<string>
  /** All topics with counts, most-used first. Expired memories are not counted. */
  topics(): Promise<Topic[]>
  /**
   * Every live match, in the order docs/design.md "Paging" sets: by relevance for a query
   * (at most the search candidates), otherwise all matching memories. Paging is the caller's.
   */
  recall(input: RecallInput): Promise<Memory[]>
  /** Records that these memories were shown to a client. */
  logRecall(input: RecallLogInput): Promise<void>
  /** Live pinned memories the caller can see (other contexts' and machines' left out), by topic. */
  pinned(input: { context?: string; host?: string }): Promise<Memory[]>
  /** Every live memory, by topic then creation. */
  liveMemories(): Promise<Memory[]>
  /** Usage since `since` (ISO 8601) of each memory used at all; core and search left out. */
  usage(input: { since: string }): Promise<MemoryUsage[]>
  /** Contexts any client named in a logged call since `since`. */
  activeContexts(input: { since: string }): Promise<string[]>
  /** Pairs of live memories whose first paragraphs are close, closest first. */
  similarPairs(): Promise<SimilarPair[]>
  /** Every label used by a live memory, most used first. */
  labels(): Promise<Labels>
  /** References matching a recall request, without content; at most REFERENCES_LISTED_MAX. */
  findReferences(input: RecallInput): Promise<ReferenceSummary[]>
  saveReference(input: SaveReferenceInput): Promise<Reference>
  /** Live techniques the caller can see, best match first with a query, else local then by title. */
  techniques(input: TechniqueQuery): Promise<TechniqueSummary[]>
  saveTechnique(input: SaveTechniqueInput): Promise<SaveTechniqueResult>
  /** A memory, reference or technique by id, expired or not. Throws SatchelError("not_found"). */
  read(
    id: string,
  ): Promise<
    | { kind: 'memory'; memory: Memory }
    | { kind: 'reference'; reference: Reference }
    | { kind: 'technique'; technique: Technique }
  >
  memorize(input: MemorizeInput): Promise<MemorizeResult>
  /** Deletes a memory, reference, technique, checkpoint or session log entry by id. Throws SatchelError("not_found"). */
  forget(id: string, source: string): Promise<Forgotten>
  checkpoint(input: CheckpointInput): Promise<Checkpoint>
  /** Removes the checkpoint for a thread; no error when there is none. */
  dropCheckpoint(context: string, thread: string, source: string): Promise<void>
  /** Checkpoints of a context, most recently updated first; one entry when thread is given and exists. */
  checkpoints(context: string, thread?: string): Promise<Checkpoint[]>
  /** The most recently updated checkpoints across every context. */
  recentCheckpoints(limit: number): Promise<Checkpoint[]>
  /** Creates or patches the session log entry for `sessionId`; says which it did. */
  logSession(input: LogSessionInput): Promise<{ session: SessionLog; created: boolean }>
  /**
   * Session log entries matching the filters. With `query`, by relevance and recency together
   * (at most the search candidates); without, newest activity first.
   */
  findSessions(input: SessionQuery & { limit: number }): Promise<SessionLog[]>
  /** Number of live context-scoped memories of a context. */
  contextMemoryCount(context: string): Promise<number>
  /** Machines that have host-scoped memories, most memories first. */
  hosts(): Promise<Host[]>
  close(): Promise<void>
}
