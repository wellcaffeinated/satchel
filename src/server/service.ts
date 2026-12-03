// The operations behind the MCP tools. Each returns the text a model reads
// and throws SatchelError for caller mistakes.
import {
  ABOUT_PATTERN,
  BRIEF_LOADED_MAX_CHARS,
  BRIEF_RECENT_SESSIONS_MAX,
  BRIEF_TECHNIQUES_CONSIDERED_MAX,
  BRIEF_TECHNIQUES_MAX_CHARS,
  CONTEXT_MAX_CHARS,
  CORE_MAX_CHARS,
  DEFAULT_THREAD,
  DEFAULT_TIME_ZONE,
  FILETYPE_PATTERN,
  RECALL_DEFAULT_LIMIT,
  RECALL_PAGE_MAX_CHARS,
  RECENT_CHECKPOINTS_MAX,
  SESSIONS_DEFAULT_LIMIT,
  TAG_PATTERN,
  THREAD_MAX_CHARS,
} from '../config.ts'
import {
  type Forgotten,
  type Memory,
  SatchelError,
  type Store,
  type TechniqueSummary,
} from '../types.ts'
import { type Page, pageOf } from './paging.ts'
import {
  checkpointCommit,
  createRenderer,
  fitCore,
  fitTechniques,
  type LoadedAbout,
  type LoadedForWork,
  pageFooter,
  recallFooter,
  renderReferenceLine,
  renderReferenceList,
  renderTechniqueLine,
  renderTechniqueList,
  type WorkLabels,
} from './render.ts'
import { createReviewer } from './review.ts'
import type {
  BriefArgs,
  CheckpointArgs,
  FindSessionsArgs,
  ForgetArgs,
  LogSessionArgs,
  MemorizeArgs,
  ReadArgs,
  RecallArgs,
  ReviewArgs,
  SaveReferenceArgs,
  SaveTechniqueArgs,
} from './schemas.ts'
import { flattenLine } from './text.ts'

const FORGOTTEN_SHOWN_CHARS = 100
// find_sessions pages through at most this many matches.
const SESSION_CANDIDATES_MAX = 100

export interface SatchelService {
  brief(args: BriefArgs, client: string): Promise<string>
  recall(args: RecallArgs, client: string): Promise<string>
  memorize(args: MemorizeArgs, client: string): Promise<string>
  saveReference(args: SaveReferenceArgs, client: string): Promise<string>
  saveTechnique(args: SaveTechniqueArgs, client: string): Promise<string>
  read(args: ReadArgs, client: string): Promise<string>
  forget(args: ForgetArgs, client: string): Promise<string>
  checkpoint(args: CheckpointArgs, client: string): Promise<string>
  review(args: ReviewArgs): Promise<string>
  logSession(args: LogSessionArgs, client: string): Promise<string>
  findSessions(args: FindSessionsArgs): Promise<string>
}

type ScopedArgs = Pick<MemorizeArgs, 'scope' | 'context' | 'host'>

const SCOPE_REQUIREMENTS = {
  global: () => undefined,
  context: (args: ScopedArgs) =>
    args.context
      ? undefined
      : 'scope "context" needs `context` (the project id, or the undertaking).',
  host: (args: ScopedArgs) => (args.host ? undefined : 'scope "host" needs `host`.'),
} satisfies Record<NonNullable<ScopedArgs['scope']>, (args: ScopedArgs) => string | undefined>

/** For a new memory the scope fields must arrive together; a patch is checked once merged. */
function assertScopeFields(args: ScopedArgs & { replaces?: string }): void {
  if (args.replaces !== undefined) return
  const problem = SCOPE_REQUIREMENTS[args.scope ?? 'global'](args)
  if (problem) throw new SatchelError('invalid', problem)
}

function assertNewMemoryFields(args: MemorizeArgs): void {
  if (args.replaces !== undefined) return
  if (args.text === undefined || args.topic === undefined) {
    throw new SatchelError(
      'invalid',
      'A new memory needs `text` and `topic`; give `replaces` to update an existing one.',
    )
  }
}

function assertNewReferenceFields(args: SaveReferenceArgs): void {
  if (args.replaces !== undefined) return
  const missing = ['title', 'description', 'content', 'topic'].filter(
    (field) => args[field as keyof SaveReferenceArgs] === undefined,
  )
  if (missing.length > 0) {
    throw new SatchelError(
      'invalid',
      `A new reference needs ${missing.map((field) => `\`${field}\``).join(', ')}; give \`replaces\` to update an existing one.`,
    )
  }
}

function assertNewTechniqueFields(args: SaveTechniqueArgs): void {
  if (args.replaces !== undefined) return
  const missing = (['title', 'when', 'body'] as const).filter((field) => args[field] === undefined)
  if (missing.length > 0) {
    throw new SatchelError(
      'invalid',
      `A new technique needs ${missing.map((field) => `\`${field}\``).join(', ')}; give \`replaces\` to update an existing one.`,
    )
  }
}

function requireContext(args: CheckpointArgs): string {
  if (args.context !== undefined) return args.context
  throw new SatchelError(
    'invalid',
    'checkpoint needs `context`: in a repository the project id (host/owner/repo) with the branch as `thread`, as `brief` took them; outside one, a short name for the undertaking, e.g. "grant-proposal".',
  )
}

// Requests are lenient: a client describing its work (every dependency, say) should not fail
// on one odd name, so values are normalised and the ones that cannot be labels are dropped.
const REQUEST_LABEL_RULES = {
  filetypes: {
    normalise: (value: string) => value.trim().toLowerCase().replace(/^\./, ''),
    pattern: FILETYPE_PATTERN,
  },
  tags: { normalise: (value: string) => value.trim().toLowerCase(), pattern: TAG_PATTERN },
  about: { normalise: (value: string) => value.trim().toLowerCase(), pattern: ABOUT_PATTERN },
}

function requestLabels(
  kind: keyof typeof REQUEST_LABEL_RULES,
  values: string[] | undefined,
): string[] | undefined {
  if (values === undefined) return undefined
  const rule = REQUEST_LABEL_RULES[kind]
  return [...new Set(values.map(rule.normalise))].filter((value) => rule.pattern.test(value))
}

function workLabels(args: { filetypes?: string[]; tags?: string[] }): WorkLabels | undefined {
  const filetypes = requestLabels('filetypes', args.filetypes)
  const tags = requestLabels('tags', args.tags)
  if (!filetypes?.length && !tags?.length) return undefined
  return { ...(filetypes?.length ? { filetypes } : {}), ...(tags?.length ? { tags } : {}) }
}

function threadLabel(context: string, thread: string): string {
  return `${flattenLine(context, CONTEXT_MAX_CHARS)} @ ${flattenLine(thread, THREAD_MAX_CHARS)}`
}

/** What a deleted entry was, in a few words, so the model can confirm it was the right one. */
function describeForgotten(gone: Forgotten): string {
  const describers: Record<Forgotten['kind'], () => string> = {
    memory: () =>
      gone.kind === 'memory' ? flattenLine(gone.memory.text, FORGOTTEN_SHOWN_CHARS) : '',
    reference: () =>
      gone.kind === 'reference'
        ? `reference "${flattenLine(gone.reference.title, FORGOTTEN_SHOWN_CHARS)}"`
        : '',
    technique: () =>
      gone.kind === 'technique'
        ? `technique "${flattenLine(gone.technique.title, FORGOTTEN_SHOWN_CHARS)}"`
        : '',
    checkpoint: () =>
      gone.kind === 'checkpoint'
        ? `checkpoint for ${threadLabel(gone.checkpoint.context, gone.checkpoint.thread)}`
        : '',
    session: () =>
      gone.kind === 'session'
        ? `session log entry for ${flattenLine(gone.session.sessionId, FORGOTTEN_SHOWN_CHARS)}`
        : '',
  }
  return describers[gone.kind]()
}

export function createSatchelService(options: {
  store: Store
  timeZone?: string
  now?: () => Date
}): SatchelService {
  const { store, timeZone = DEFAULT_TIME_ZONE, now = () => new Date() } = options
  const render = createRenderer({ timeZone })
  const reviewer = createReviewer({ store, render, now })

  /** Size of a memory as recall prints it, newline included. */
  function renderedSize(memory: Memory): number {
    return render.renderMemory(memory).length + 1
  }

  async function loadedPage(
    request: Parameters<Store['recall']>[0],
    client: string,
  ): Promise<{ page: Page<Memory>; references: Awaited<ReturnType<Store['findReferences']>> }> {
    const [memories, references] = await Promise.all([
      store.recall(request),
      store.findReferences(request),
    ])
    const page = pageOf({
      items: memories,
      offset: 0,
      maxChars: BRIEF_LOADED_MAX_CHARS,
      size: renderedSize,
    })
    await store.logRecall({
      ids: page.items.map((memory) => memory.id),
      client,
      via: 'loaded',
      context: request.context,
    })
    return { page, references }
  }

  /** core.md and the pinned memories the caller can see, cut to the core's size. */
  async function coreFor(args: BriefArgs, client: string) {
    const [text, pinned] = await Promise.all([
      store.core(),
      store.pinned({ context: args.context, host: args.host }),
    ])
    const view = fitCore({ text, pinned, maxChars: CORE_MAX_CHARS })
    await store.logRecall({
      ids: view.shown.map((memory) => memory.id),
      client,
      via: 'core',
      context: args.context,
    })
    return view
  }

  async function loadedForWork(
    args: BriefArgs,
    client: string,
  ): Promise<LoadedForWork | undefined> {
    const work = workLabels(args)
    if (work === undefined) return undefined
    const request = { ...work, context: args.context, host: args.host }
    return { work, ...(await loadedPage(request, client)) }
  }

  async function loadedAbout(args: BriefArgs, client: string): Promise<LoadedAbout | undefined> {
    const about = requestLabels('about', args.about)
    if (!about?.length) return undefined
    const request = { about, context: args.context, host: args.host }
    return { about, ...(await loadedPage(request, client)) }
  }

  /**
   * The techniques the caller can see, cut to the section's size. Labelled ones show only for
   * work that shares a label, so a brief that describes no work lists the unlabelled ones.
   */
  async function techniquesFor(args: BriefArgs) {
    const work = workLabels(args)
    const techniques = await store.techniques({
      context: args.context,
      host: args.host,
      filetypes: work?.filetypes ?? [],
      tags: work?.tags ?? [],
      limit: BRIEF_TECHNIQUES_CONSIDERED_MAX,
    })
    return fitTechniques({ techniques, maxChars: BRIEF_TECHNIQUES_MAX_CHARS })
  }

  async function brief(args: BriefArgs, client: string): Promise<string> {
    const { context, thread } = args
    const [
      core,
      techniques,
      topics,
      hosts,
      labels,
      loaded,
      about,
      checkpoints,
      recent,
      contextMemoryCount,
      sessions,
    ] = await Promise.all([
      coreFor(args, client),
      techniquesFor(args),
      store.topics(),
      store.hosts(),
      store.labels(),
      loadedForWork(args, client),
      loadedAbout(args, client),
      context === undefined ? [] : store.checkpoints(context, thread),
      context === undefined ? store.recentCheckpoints(RECENT_CHECKPOINTS_MAX) : [],
      context === undefined ? 0 : store.contextMemoryCount(context),
      context === undefined
        ? []
        : store.findSessions({ context, limit: BRIEF_RECENT_SESSIONS_MAX }),
    ])
    return render.renderBrief({
      core,
      techniques,
      topics,
      hosts,
      host: args.host,
      labels,
      loaded,
      loadedAbout: about,
      context,
      thread,
      checkpoints,
      recent,
      contextMemoryCount,
      sessions,
    })
  }

  async function recall(args: RecallArgs, client: string): Promise<string> {
    const work = workLabels(args)
    const about = requestLabels('about', args.about)
    const asked = [args.query, args.topic, args.host, args.kind, work, about].some(
      (value) => value !== undefined,
    )
    if (!asked) {
      throw new SatchelError(
        'invalid',
        'Give `query`, `topic`, `host`, `kind`, `filetypes`, `tags` or `about` (or a combination).',
      )
    }
    const request = {
      query: args.query,
      topic: args.topic,
      context: args.context,
      host: args.host,
      kind: args.kind,
      ...work,
      ...(about === undefined ? {} : { about }),
    }
    const [memories, references, techniques] = await Promise.all([
      store.recall(request),
      store.findReferences(request),
      searchTechniques(args),
    ])
    // References and techniques are short lines, listed once, on the first page.
    const firstPage = (args.offset ?? 0) === 0
    const documentLines = firstPage
      ? [...renderTechniqueList(techniques), ...renderReferenceList(references)]
      : []
    if (memories.length === 0) {
      return documentLines.length > 0 ? documentLines.join('\n') : 'No matching memories.'
    }
    const page = pageOf({
      items: memories,
      offset: args.offset ?? 0,
      limit: args.limit ?? (args.query === undefined ? undefined : RECALL_DEFAULT_LIMIT),
      maxChars: RECALL_PAGE_MAX_CHARS,
      size: renderedSize,
    })
    await store.logRecall({
      ids: page.items.map((memory) => memory.id),
      client,
      via: args.query === undefined ? 'recall' : 'search',
      context: args.context,
    })
    const shown = page.items.length === 0 ? [] : [render.renderMemories(page.items)]
    return [...shown, ...recallFooter(page), ...documentLines].join('\n')
  }

  /** Techniques are found by a search, not by topic or kind: they have neither. */
  async function searchTechniques(args: RecallArgs) {
    if (args.query === undefined || args.kind !== undefined) return []
    return store.techniques({ query: args.query, context: args.context, host: args.host })
  }

  async function saveReference(args: SaveReferenceArgs, client: string): Promise<string> {
    assertNewReferenceFields(args)
    assertScopeFields(args)
    const reference = await store.saveReference({
      title: args.title,
      description: args.description,
      content: args.content,
      format: args.format,
      topic: args.topic,
      scope: args.scope,
      context: args.context,
      host: args.host,
      filetypes: args.filetypes,
      tags: args.tags,
      about: args.about,
      expires: args.expires,
      topicTrigger: args.topic_trigger,
      replaces: args.replaces,
      source: client,
    })
    const verb = args.replaces ? 'Updated' : 'Saved'
    return `${verb} reference (content ${reference.content.length} characters):\n${renderReferenceLine(reference)}`
  }

  async function saveTechnique(args: SaveTechniqueArgs, client: string): Promise<string> {
    assertNewTechniqueFields(args)
    assertScopeFields(args)
    const { technique, similar } = await store.saveTechnique({
      title: args.title,
      when: args.when,
      body: args.body,
      origin: args.origin,
      scope: args.scope,
      context: args.context,
      host: args.host,
      filetypes: args.filetypes,
      tags: args.tags,
      about: args.about,
      expires: args.expires,
      replaces: args.replaces,
      source: client,
    })
    const verb = args.replaces ? 'Updated' : 'Saved'
    // An update that keeps the title and `when` cannot have become a duplicate.
    const triggerUnchanged =
      args.replaces !== undefined && args.title === undefined && args.when === undefined
    return [
      `${verb} technique (${technique.origin}, steps ${technique.body.length} characters); the brief lists it as:`,
      renderTechniqueLine(technique),
      ...(triggerUnchanged ? [] : similarTechniqueSection(technique.id, similar)),
    ].join('\n')
  }

  /**
   * Close triggers are not always the same task ("outlining a document" and "proofreading a
   * document" score alike), so the reply asks the agent to judge rather than to merge.
   */
  function similarTechniqueSection(newId: string, similar: TechniqueSummary[]): string[] {
    if (similar.length === 0) return []
    return [
      'Existing techniques with similar triggers. Judge each: if one is for the same tasks, merge',
      `into it (call \`save_technique\` with replaces=<its id> and the combined steps, then \`forget\` ${newId});`,
      'if it is for different tasks, keep both, and make sure each `when` line says what sets it apart.',
      ...similar.map(renderTechniqueLine),
    ]
  }

  async function read(args: ReadArgs, client: string): Promise<string> {
    const found = await store.read(args.id)
    if (found.kind === 'reference') return render.renderReference(found.reference)
    if (found.kind === 'technique') {
      await store.logRecall({ ids: [found.technique.id], client, via: 'read' })
      return render.renderTechnique(found.technique)
    }
    await store.logRecall({ ids: [found.memory.id], client, via: 'read' })
    return render.renderMemory(found.memory)
  }

  function similarSection(newId: string, similar: Memory[]): string[] {
    if (similar.length === 0) return []
    return [
      'Similar existing memories. If one states the same fact, merge: call `memorize` with',
      `replaces=<its id> and the combined text, then \`forget\` ${newId}.`,
      render.renderMemories(similar),
    ]
  }

  async function memorize(args: MemorizeArgs, client: string): Promise<string> {
    assertNewMemoryFields(args)
    assertScopeFields(args)
    const { memory, similar } = await store.memorize({
      text: args.text,
      topic: args.topic,
      kind: args.kind,
      origin: args.origin,
      date: args.date,
      expires: args.expires,
      about: args.about,
      scope: args.scope,
      context: args.context,
      host: args.host,
      filetypes: args.filetypes,
      tags: args.tags,
      core: args.core,
      topicTrigger: args.topic_trigger,
      replaces: args.replaces,
      source: client,
    })
    // The kind and origin are spelled out here even when they are the defaults, so a model
    // that left them out sees what it saved.
    const verb = args.replaces ? 'Updated' : 'Saved'
    // An update that leaves the text alone cannot have created a duplicate.
    const textUnchanged = args.replaces !== undefined && args.text === undefined
    return [
      `${verb} (${memory.kind}, ${memory.origin}):`,
      render.renderMemory(memory),
      ...(textUnchanged ? [] : similarSection(memory.id, similar)),
    ].join('\n')
  }

  async function forget(args: ForgetArgs, client: string): Promise<string> {
    const gone = await store.forget(args.id, client)
    return `Deleted ${flattenLine(args.id, 16)}: ${describeForgotten(gone)}`
  }

  async function checkpoint(args: CheckpointArgs, client: string): Promise<string> {
    const context = requireContext(args)
    const thread = args.thread ?? DEFAULT_THREAD
    if (args.done) {
      await store.dropCheckpoint(context, thread, client)
      return `Checkpoint for ${threadLabel(context, thread)} removed.`
    }
    const [previous] = await store.checkpoints(context, thread)
    const saved = await store.checkpoint({
      context,
      thread,
      commit: args.commit,
      summary: args.summary,
      source: client,
    })
    const at = saved.commit === undefined ? '' : ` at ${checkpointCommit(saved)}`
    const kept = args.summary === undefined && saved.summary !== '' ? ' (stored summary kept)' : ''
    // Said outright, because a default `thread` can silently replace someone else's summary.
    const verb = previous === undefined ? 'saved' : 'updated, replacing the previous one,'
    return `Checkpoint ${saved.id} ${verb} for ${threadLabel(saved.context, saved.thread)}${at}${kept}.`
  }

  async function logSession(args: LogSessionArgs, client: string): Promise<string> {
    const { session, created } = await store.logSession({
      sessionId: args.session_id,
      host: args.host,
      context: args.context,
      thread: args.thread,
      cwd: args.cwd,
      transcriptPath: args.transcript_path,
      started: args.started,
      lastActivity: args.last_activity,
      summary: args.summary,
      topics: args.topics,
      related: args.related,
      source: client,
    })
    const verb = created ? 'saved' : 'updated'
    return `Session log ${session.id} ${verb} for session ${flattenLine(session.sessionId, 100)} (${threadLabel(session.context, session.thread ?? '-')}, host ${flattenLine(session.host, 100)}).`
  }

  async function findSessions(args: FindSessionsArgs): Promise<string> {
    const sessions = await store.findSessions({
      query: args.query,
      context: args.context,
      host: args.host,
      thread: args.thread,
      limit: SESSION_CANDIDATES_MAX + 1,
    })
    if (sessions.length === 0) return 'No matching sessions in the session log.'
    const candidates = sessions.slice(0, SESSION_CANDIDATES_MAX)
    const page = pageOf({
      items: candidates,
      offset: args.offset ?? 0,
      limit: args.limit ?? SESSIONS_DEFAULT_LIMIT,
      maxChars: RECALL_PAGE_MAX_CHARS,
      size: (session) => render.renderSession(session).length + 1,
    })
    const shown = page.items.map(render.renderSession)
    const capped =
      sessions.length > SESSION_CANDIDATES_MAX
        ? [
            `More than ${SESSION_CANDIDATES_MAX} sessions match; only the first ${SESSION_CANDIDATES_MAX} are paged. Narrow with query, context, host or thread to reach the rest.`,
          ]
        : []
    return [...shown, ...pageFooter(page, 'find_sessions'), ...capped].join('\n')
  }

  return {
    brief,
    logSession,
    findSessions,
    recall,
    memorize,
    saveReference,
    saveTechnique,
    read,
    forget,
    checkpoint,
    review: reviewer.review,
  }
}
