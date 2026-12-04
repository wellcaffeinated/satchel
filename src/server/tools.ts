// MCP tool registration. Descriptions are the main prompt a model sees: they say when to call.
import type { CallToolResult, McpServer, ServerContext } from '@modelcontextprotocol/server'
import type { log } from '../log.ts'
import { SatchelError } from '../types.ts'
import { clientFromEnvelope } from './client-identity.ts'
import {
  briefSchema,
  checkpointSchema,
  findSessionsSchema,
  forgetSchema,
  logSessionSchema,
  memorizeSchema,
  readSchema,
  recallSchema,
  reviewSchema,
  saveReferenceSchema,
  saveTechniqueSchema,
} from './schemas.ts'
import type { SatchelService } from './service.ts'

type Log = typeof log
type ToolName =
  | 'brief'
  | 'recall'
  | 'memorize'
  | 'save_reference'
  | 'save_technique'
  | 'read'
  | 'forget'
  | 'checkpoint'
  | 'review'
  | 'log_session'
  | 'find_sessions'

export const TOOL_DESCRIPTIONS = {
  brief:
    'Load your long-term memory. Call this once at the start of every conversation, before other work, even if you already saw Satchel instructions. Returns standing facts and preferences (core), techniques (the user\'s steps for kinds of task), the topic map with the tags, file types and `about` entities in use, machines with their own memories, and where work stopped: the checkpoint for `context` and `thread`, else the latest checkpoints. In a git repo pass `context` (origin as host/owner/repo, else the directory name), the current branch as `thread`, and `host` (this machine\'s short hostname); outside one, `context` is a short name for the undertaking. If you will write code, also pass `tags: ["code"]`, the `filetypes` involved and a tag for each library in use ("svelte"): the rules for that work are then loaded in full, and a rule labelled with a library loads only when its tag is given. Pass `about` (["person:alice"]) to load what is known about who or what the conversation concerns.',
  recall:
    'Fetch stored memories. Call before work that matches a topic trigger, before guessing at a convention or preference, and before writing code that the brief did not load rules for. Give `query` to search, `topic` to list a topic, `about` to list what concerns a person, place or thing (e.g. ["person:alice"]), or `filetypes` and `tags` to load the rules for some work (e.g. filetypes ["py"], tags ["code"]); they combine, and `kind` (one of rule, fact, event, preference) narrows to that kind, or alone lists every memory of it. Pass `context` and `host` so local memories come first in listings and are preferred in searches. A `query` also lists matching techniques and references. Expired memories are left out. Results are whole memories in pages: when a page ends with "Next page", call again with that `offset` until you have them all.',
  memorize:
    'Save one memory when the user asks you to remember something or states a preference, or you learn a non-obvious fact that would have saved time. A correction may only fix the task at hand. A judgement call: save it only if the lesson applies elsewhere, as the general rule; if unsure, ask the user. First paragraph: the rule or fact, 1-5 sentences. Not for repo facts, secrets, or task progress (`checkpoint`). `kind`: rule, fact (default), event (with `date`) or preference; `origin`: stated if the user said it, else inferred (default). `about`: who or what it concerns (["person:alice"]); `expires`: when it stops applying. scope: global by default (preferences too); context for one repository or undertaking; host for one machine. Set `filetypes` or `tags` only for a rule limited to that work: it auto-loads. Use an existing topic; a new one needs `topic_trigger`. To update, give `replaces` plus only the changed fields; the rest are kept ([] clears a list, null clears date or expires).',
  // biome-ignore lint/style/useNamingConvention: tool name fixed by docs/design.md
  save_reference:
    'Save verbatim material to consult or copy later: a config file (biome.json), a template, a checklist, a script. Give a short `title` and a one-line `description` of what it is for: they are what search matches and what listings show. `content` is stored exactly as given; `format` is its language. Use `memorize` for rules and facts; references are never loaded automatically, only listed by `recall` and `brief`, and fetched with `read`. topic, scope, filetypes, tags, about and expires work as for `memorize`; `replaces` updates one in place, keeping the fields left out.',
  // biome-ignore lint/style/useNamingConvention: tool name fixed by docs/design.md
  save_technique:
    'Save a technique: the user\'s own steps for a kind of task (how they want an outline written, a release done, a review run), to be followed whenever that task comes up. Call when the user describes how they want such a task done, or asks you to keep a way of working; a single rule or preference belongs in `memorize`, material to copy in `save_reference`. `title` names the task in a few words. `when` is one line starting "before" that names the tasks it is for ("before outlining anything: a document, a plan, a talk"): the brief lists every technique by this line, so word it the way such tasks get asked for. `body` holds the steps, in markdown. `origin`: stated when the user gave the steps, inferred (default) when you worked them out. scope, filetypes, tags, about and expires work as for `memorize`; with labels, the brief lists it only for work that has them. `replaces` updates one in place, keeping the fields left out.',
  read: 'Return the full content of a technique (t_...) or reference (r_...) that `brief` or `recall` listed, or of a memory (m_...), expired or not. Read a technique before the task it is for.',
  forget:
    'Delete a memory (m_...), reference (r_...), technique (t_...), checkpoint (c_...) or session log entry (s_...) by id; the reply says what went. Call when the user asks you to forget something, or a memory is wrong or obsolete and not worth rewriting with `memorize` + `replaces`.',
  checkpoint:
    'Record where work stopped on one thread of one context so a later session can resume. `context` and `thread` are what `brief` took: in a git repo the project id (host/owner/repo, else the directory name) and the branch; outside one, a short name for the undertaking ("grant-proposal") and "main" by default. Call when stopping work (end of session, hand-off, switching threads) with a 1-3 sentence summary: what is done, what is next, what blocks, and the HEAD `commit` for code. Overwrites the previous checkpoint for that thread; omitting `summary` or `commit` keeps the stored one. `done: true` deletes it once the thread is merged, finished or abandoned.',
  review:
    'Report on the memory store for upkeep, not for normal work: the core (pinned memories, size, ranked candidates with scores), pairs of memories that may be duplicates, memories with an expires date, and memories nothing has used lately with hints about their metadata. Read-only. The overview ends with how to act on it. Call it when the user asks to tidy memory, or from a scheduled upkeep job.',
  // biome-ignore lint/style/useNamingConvention: tool name fixed by docs/design.md
  find_sessions:
    'Find past sessions (conversations with an agent) by what they were about. Call this first when the user refers to an earlier session ("continue from the last session where we worked on the front-end design"), before searching transcripts. `query` searches the summaries, topics and related PRs, issues and commits, favouring recent sessions; without it, newest first. Filter with `context` (the project id, as `brief` took it), `host` and `thread`. Each result gives the session id, machine, times, summary and transcript path: when its host is this machine, read the transcript for detail; the summary is a claim, so check it there.',
  // biome-ignore lint/style/useNamingConvention: tool name fixed by docs/design.md
  log_session:
    "Record what one session was for, so later sessions can find it with `find_sessions`. Usually called by a background job that reads the transcript, not during normal work. One entry per `session_id`: calling again updates it, keeping the fields left out ([] clears a list). A new entry needs `host`, `context` and `summary`. `summary` says the session's purpose, main ideas, decisions and outcome in a few sentences; it replaces the stored one, so carry over what still matters. `topics` are search keywords; `related` names the PRs, issues and commits worked on, not files.",
} satisfies Record<ToolName, string>

const INTERNAL_ERROR_TEXT = 'Satchel hit an internal error; the operation did not complete.'

function textResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] }
}

function errorResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}

export async function runTool(
  options: { tool: string; log: Log },
  operation: () => Promise<string>,
): Promise<CallToolResult> {
  try {
    return textResult(await operation())
  } catch (error) {
    if (error instanceof SatchelError) return errorResult(error.message)
    options.log.error('tool failed', { tool: options.tool, error: String(error) })
    return errorResult(INTERNAL_ERROR_TEXT)
  }
}

export function registerSatchelTools(
  server: McpServer,
  options: {
    service: SatchelService
    /** Who is writing when the request's `_meta` envelope does not say (2025 clients). */
    fallbackClient: string
    log: Log
  },
): void {
  const { service, fallbackClient, log } = options
  const run = (tool: string, operation: () => Promise<string>) => runTool({ tool, log }, operation)
  const clientOf = (context: ServerContext) =>
    clientFromEnvelope(context.mcpReq.envelope) ?? fallbackClient

  server.registerTool(
    'brief',
    {
      title: 'Load memory brief',
      description: TOOL_DESCRIPTIONS.brief,
      inputSchema: briefSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args, context) => run('brief', () => service.brief(args, clientOf(context))),
  )
  server.registerTool(
    'recall',
    {
      title: 'Recall memories',
      description: TOOL_DESCRIPTIONS.recall,
      inputSchema: recallSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args, context) => run('recall', () => service.recall(args, clientOf(context))),
  )
  server.registerTool(
    'memorize',
    {
      title: 'Memorize a fact',
      description: TOOL_DESCRIPTIONS.memorize,
      inputSchema: memorizeSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args, context) => run('memorize', () => service.memorize(args, clientOf(context))),
  )
  server.registerTool(
    'save_reference',
    {
      title: 'Save a reference',
      description: TOOL_DESCRIPTIONS.save_reference,
      inputSchema: saveReferenceSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args, context) => run('save_reference', () => service.saveReference(args, clientOf(context))),
  )
  server.registerTool(
    'save_technique',
    {
      title: 'Save a technique',
      description: TOOL_DESCRIPTIONS.save_technique,
      inputSchema: saveTechniqueSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    (args, context) => run('save_technique', () => service.saveTechnique(args, clientOf(context))),
  )
  server.registerTool(
    'read',
    {
      title: 'Read a technique, reference or memory',
      description: TOOL_DESCRIPTIONS.read,
      inputSchema: readSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args, context) => run('read', () => service.read(args, clientOf(context))),
  )
  server.registerTool(
    'forget',
    {
      title: 'Forget a memory',
      description: TOOL_DESCRIPTIONS.forget,
      inputSchema: forgetSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, context) => run('forget', () => service.forget(args, clientOf(context))),
  )
  server.registerTool(
    'checkpoint',
    {
      title: 'Save work checkpoint',
      description: TOOL_DESCRIPTIONS.checkpoint,
      inputSchema: checkpointSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, context) => run('checkpoint', () => service.checkpoint(args, clientOf(context))),
  )
  server.registerTool(
    'find_sessions',
    {
      title: 'Find past sessions',
      description: TOOL_DESCRIPTIONS.find_sessions,
      inputSchema: findSessionsSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args) => run('find_sessions', () => service.findSessions(args)),
  )
  server.registerTool(
    'log_session',
    {
      title: 'Log a session',
      description: TOOL_DESCRIPTIONS.log_session,
      inputSchema: logSessionSchema,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    (args, context) => run('log_session', () => service.logSession(args, clientOf(context))),
  )
  server.registerTool(
    'review',
    {
      title: 'Review memory',
      description: TOOL_DESCRIPTIONS.review,
      inputSchema: reviewSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    (args) => run('review', () => service.review(args)),
  )
}
