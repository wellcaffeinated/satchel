// Environment parsing and limits. See docs/design.md "Configuration".
import { isIP } from 'node:net'
import { resolve } from 'node:path'

export const CORE_MAX_CHARS = 4_000
// Claude Code truncates instructions at 4,096; the margin is for its own framing.
export const INSTRUCTIONS_MAX_CHARS = 3_800
// A rule plus its examples; the first paragraph is the rule. See docs/design.md.
export const MEMORY_MAX_CHARS = 6_000
export const CHECKPOINT_SUMMARY_MAX_CHARS = 3_000
export const REFERENCE_MAX_CHARS = 64_000
export const REFERENCE_TITLE_MAX_CHARS = 120
export const REFERENCE_DESCRIPTION_MAX_CHARS = 300
export const REFERENCE_FORMAT_PATTERN = /^[a-z0-9][a-z0-9+#-]{0,19}$/
export const REFERENCES_LISTED_MAX = 20
// Techniques: the owner's steps for a kind of task. See docs/design.md "Techniques".
export const TECHNIQUE_MAX_CHARS = 12_000
export const TECHNIQUE_TITLE_MAX_CHARS = 120
export const TECHNIQUE_WHEN_MAX_CHARS = 300
// The brief's Techniques section; past it, the ids left out are named on one line.
export const BRIEF_TECHNIQUES_MAX_CHARS = 2_000
// How many techniques the brief considers before cutting to its size; listings elsewhere.
export const BRIEF_TECHNIQUES_CONSIDERED_MAX = 100
export const TECHNIQUES_LISTED_MAX = 10
// save_technique names up to this many existing techniques that may cover the same tasks,
// compared by title and `when` (see src/store/technique-similarity.ts). With bge-small, 8
// hand-written duplicate pairs scored 0.794-0.943 and 10 look-alike pairs for different tasks
// 0.656-0.836, so no cosine separates them: the cut sits below every duplicate and the agent
// reading the reply judges the look-alikes. Without embeddings, shared task words: the same
// duplicates scored 0-0.714 and look-alikes 0.125-0.6.
export const TECHNIQUE_SIMILAR_MIN_COSINE = 0.78
// A recall query lists a technique whose trigger vector is at least this close, fused by
// rank with the full-text matches. With bge-small, 9 queries worded unlike their target
// ("fresh laptop install" for "New machine setup") scored the target 0.612-0.781 against the
// 30 fixture triggers; 5 unrelated queries ("bake sourdough bread") reached 0.480-0.616.
export const TECHNIQUE_SEARCH_MIN_COSINE = 0.6
// Short queries sit close to many triggers, so a vector match must also be within this of the
// best one. On the same queries: the target kept for 9/9 either way, unrelated triggers kept
// 48 with no margin, 14 with 0.04, and the target lost once with 0.02.
export const TECHNIQUE_SEARCH_BEST_MARGIN = 0.04
export const TECHNIQUE_SIMILAR_MIN_WORD_OVERLAP = 0.4
export const TECHNIQUE_SIMILAR_MAX = 3
// How many existing techniques a save compares against.
export const TECHNIQUE_SIMILAR_CANDIDATES_MAX = 200
export const LABELS_MAX_COUNT = 10
export const LABEL_MAX_CHARS = 32
export const FILETYPE_PATTERN = /^[a-z0-9]+$/
export const TAG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
// An entity: "alice" or "person:alice". See docs/design.md "Kind, origin, dates and about".
export const ABOUT_MAX_CHARS = 48
export const ABOUT_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*(?::[a-z0-9]+(?:-[a-z0-9]+)*)?$/
export const MEMORY_KINDS = ['rule', 'fact', 'event', 'preference'] as const
export const MEMORY_ORIGINS = ['stated', 'inferred', 'imported'] as const
export const DEFAULT_MEMORY_KIND = 'fact'
export const DEFAULT_MEMORY_ORIGIN = 'inferred'
export const RECENT_CHECKPOINTS_MAX = 10
// The session log: one entry per client session. See docs/design.md "Session log".
export const SESSION_SUMMARY_MAX_CHARS = 3_000
export const SESSION_ID_MAX_CHARS = 100
export const SESSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
export const SESSION_PATH_MAX_CHARS = 1_000
export const SESSION_LIST_MAX_COUNT = 20
export const SESSION_TOPIC_MAX_CHARS = 48
export const SESSION_RELATED_MAX_CHARS = 200
export const SESSIONS_DEFAULT_LIMIT = 5
export const SESSIONS_MAX_LIMIT = 50
// A brief with a context lists this many of its latest sessions, one line each.
export const BRIEF_RECENT_SESSIONS_MAX = 3
// Expired memories and references are hidden at once and deleted by a sweep this often.
export const EXPIRY_SWEEP_INTERVAL_MS = 1000 * 60 * 60 * 24
// Dates are rendered in this zone; stored values stay UTC.
export const DEFAULT_TIME_ZONE = 'UTC'
export const TOPIC_NAME_MAX_CHARS = 32
export const TOPIC_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const TRIGGER_MAX_CHARS = 160
export const RECALL_DEFAULT_LIMIT = 8
export const RECALL_MAX_LIMIT = 100
// Pages hold whole memories up to these sizes; see docs/design.md "Paging".
export const RECALL_PAGE_MAX_CHARS = 24_000
export const BRIEF_LOADED_MAX_CHARS = 32_000
// A client may describe its work with many labels (every dependency, say).
export const REQUEST_LABELS_MAX_COUNT = 100
export const CLIENT_NAME_MAX_CHARS = 64
export const CONTEXT_MAX_CHARS = 200
export const THREAD_MAX_CHARS = 200
export const DEFAULT_THREAD = 'main'
export const HOST_MAX_CHARS = 100
export const COMMIT_MAX_CHARS = 64
export const JSON_BODY_LIMIT_BYTES = 256 * 1024

export const DEFAULT_PORT = 8787
export const DEFAULT_HOST = '127.0.0.1'
export const DEFAULT_DATA_DIR = './data'
export const DEFAULT_MODELS_DIR = './models'
export const DEFAULT_EMBED_MODEL = 'Xenova/bge-small-en-v1.5'

// Every variable loadConfig reads; each may also come from a file (src/env-files.ts).
export const CONFIG_VARIABLES = [
  'SATCHEL_DATA',
  'SATCHEL_MODELS',
  'SATCHEL_HOST',
  'SATCHEL_PORT',
  'SATCHEL_EMBED_MODEL',
  'SATCHEL_TIMEZONE',
  'SATCHEL_TOKEN',
  'SATCHEL_AUTH',
  'CF_ACCESS_TEAM_DOMAIN',
  'CF_ACCESS_AUD',
] as const

const MAX_PORT = 2 ** 16 - 1
const HOSTNAME_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?'
const HOSTNAME_PATTERN = new RegExp(`^(?=.{1,253}$)${HOSTNAME_LABEL}(?:\\.${HOSTNAME_LABEL})+$`)
const IPV6_LOOPBACK_PATTERN = /^(?:0{0,4}:){2,7}0{0,3}1$/
const IPV4_MAPPED_PREFIX = '::ffff:'

export interface CfAccessConfig {
  teamDomain: string // bare hostname, e.g. example.cloudflareaccess.com
  aud: string
}

export interface AuthConfig {
  cfAccess?: CfAccessConfig
  token?: string
  none: boolean
}

export interface Config {
  dataDir: string // absolute; the memories, and all that needs backing up
  modelsDir: string // absolute; embedding model cache, safe to lose
  host: string
  port: number
  embedModel: string // model id or "off"
  timeZone: string // an IANA name, for rendering dates
  auth: AuthConfig
}

export type ConfigResult = { ok: true; config: Config } | { ok: false; error: string }

type Env = Record<string, string | undefined>

export function isLoopback(host: string): boolean {
  const bare = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
  if (bare === 'localhost') return true
  const v4 = bare.startsWith(IPV4_MAPPED_PREFIX) ? bare.slice(IPV4_MAPPED_PREFIX.length) : bare
  if (isIP(v4) === 4) return v4.split('.')[0] === '127'
  if (isIP(bare) === 6) return IPV6_LOOPBACK_PATTERN.test(bare)
  return false
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function fail(error: string): ConfigResult {
  return { ok: false, error }
}

function parsePort(raw: string | undefined): number | undefined {
  const trimmed = nonEmpty(raw)
  if (trimmed === undefined) return DEFAULT_PORT
  if (!/^\d+$/.test(trimmed)) return undefined
  const port = Number(trimmed)
  return port <= MAX_PORT ? port : undefined
}

function normaliseTeamDomain(raw: string): string | undefined {
  const domain = raw
    .toLowerCase()
    .replace(/^https:\/\//, '')
    .replace(/\/+$/, '')
  return HOSTNAME_PATTERN.test(domain) ? domain : undefined
}

function parseCfAccess(env: Env): { cfAccess?: CfAccessConfig; error?: string } {
  const team = nonEmpty(env.CF_ACCESS_TEAM_DOMAIN)
  const aud = nonEmpty(env.CF_ACCESS_AUD)
  if (!team && !aud) return {}
  if (!team || !aud) {
    return { error: 'Cloudflare Access needs both CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD' }
  }
  const teamDomain = normaliseTeamDomain(team)
  if (!teamDomain) {
    return {
      error: 'CF_ACCESS_TEAM_DOMAIN must be a hostname such as example.cloudflareaccess.com',
    }
  }
  return { cfAccess: { teamDomain, aud } }
}

function parseNoneMode(env: Env, host: string): { none: boolean; error?: string } {
  const mode = nonEmpty(env.SATCHEL_AUTH)
  if (mode === undefined) return { none: false }
  if (mode !== 'none') return { none: false, error: `SATCHEL_AUTH accepts only "none"` }
  if (!isLoopback(host)) {
    return {
      none: false,
      error: `SATCHEL_AUTH=none is only allowed on a loopback bind; SATCHEL_HOST is ${host}`,
    }
  }
  return { none: true }
}

export function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: value })
    return true
  } catch {
    return false
  }
}

/**
 * SATCHEL_TIMEZONE must be valid when set. Otherwise TZ (the usual container variable) is
 * used if it names an IANA zone, since TZ may also hold a POSIX rule or a path Intl rejects.
 */
function parseTimeZone(env: Env): { timeZone: string; error?: string } {
  const explicit = nonEmpty(env.SATCHEL_TIMEZONE)
  if (explicit !== undefined && !isTimeZone(explicit)) {
    return {
      timeZone: DEFAULT_TIME_ZONE,
      error: `SATCHEL_TIMEZONE must be an IANA zone name such as America/Toronto, not "${explicit}"`,
    }
  }
  const fromTz = nonEmpty(env.TZ)
  const inherited = fromTz !== undefined && isTimeZone(fromTz) ? fromTz : undefined
  return { timeZone: explicit ?? inherited ?? DEFAULT_TIME_ZONE }
}

/** The token is kept byte for byte; only an all-blank value counts as unset. */
function parseToken(env: Env): string | undefined {
  return nonEmpty(env.SATCHEL_TOKEN) === undefined ? undefined : env.SATCHEL_TOKEN
}

export function loadConfig(env: Env): ConfigResult {
  const host = nonEmpty(env.SATCHEL_HOST) ?? DEFAULT_HOST
  const port = parsePort(env.SATCHEL_PORT)
  if (port === undefined) return fail('SATCHEL_PORT must be an integer from 0 to 65535')

  const { cfAccess, error: cfError } = parseCfAccess(env)
  if (cfError) return fail(cfError)
  const { none, error: noneError } = parseNoneMode(env, host)
  if (noneError) return fail(noneError)
  const token = parseToken(env)
  const { timeZone, error: timeZoneError } = parseTimeZone(env)
  if (timeZoneError) return fail(timeZoneError)

  if (!cfAccess && !token && !none) {
    return fail(
      'No authentication configured. Set CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD, ' +
        'or SATCHEL_TOKEN, or SATCHEL_AUTH=none with a loopback SATCHEL_HOST.',
    )
  }

  const config: Config = {
    dataDir: resolve(nonEmpty(env.SATCHEL_DATA) ?? DEFAULT_DATA_DIR),
    modelsDir: resolve(nonEmpty(env.SATCHEL_MODELS) ?? DEFAULT_MODELS_DIR),
    host,
    port,
    embedModel: nonEmpty(env.SATCHEL_EMBED_MODEL) ?? DEFAULT_EMBED_MODEL,
    timeZone,
    auth: { cfAccess, token, none },
  }
  return { ok: true, config }
}

/** Enabled auth modes for the startup log. Never includes secrets. */
export function authModeNames(auth: AuthConfig): string[] {
  const cf = auth.cfAccess ? [`cloudflare-access(${auth.cfAccess.teamDomain})`] : []
  const token = auth.token ? ['token'] : []
  const none = auth.none ? ['none'] : []
  return [...cf, ...token, ...none]
}
