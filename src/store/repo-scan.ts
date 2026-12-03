import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Checkpoint, Memory, Reference, SessionLog, Technique } from '../types.ts'
import {
  hashContent,
  parseCheckpoint,
  parseMemory,
  parseReference,
  parseTechnique,
} from './memory-files.ts'
import { parseSession } from './session-files.ts'

export type ScannedFile =
  | { kind: 'memory'; path: string; hash: string; memory: Memory }
  | { kind: 'checkpoint'; path: string; hash: string; checkpoint: Checkpoint }
  | { kind: 'reference'; path: string; hash: string; reference: Reference }
  | { kind: 'technique'; path: string; hash: string; technique: Technique }
  | { kind: 'session'; path: string; hash: string; session: SessionLog }
  | { kind: 'malformed'; path: string; hash: string; error: string }

const ROOTS = ['memories', 'references', 'techniques', 'checkpoints', 'sessions'] as const

const PARSERS = {
  memories: (path: string, hash: string, raw: string): ScannedFile => ({
    kind: 'memory',
    path,
    hash,
    memory: parseMemory(raw),
  }),
  references: (path: string, hash: string, raw: string): ScannedFile => ({
    kind: 'reference',
    path,
    hash,
    reference: parseReference(raw),
  }),
  techniques: (path: string, hash: string, raw: string): ScannedFile => ({
    kind: 'technique',
    path,
    hash,
    technique: parseTechnique(raw),
  }),
  checkpoints: (path: string, hash: string, raw: string): ScannedFile => ({
    kind: 'checkpoint',
    path,
    hash,
    checkpoint: parseCheckpoint(raw),
  }),
  sessions: (path: string, hash: string, raw: string): ScannedFile => ({
    kind: 'session',
    path,
    hash,
    session: parseSession(raw),
  }),
} satisfies Record<(typeof ROOTS)[number], (path: string, hash: string, raw: string) => ScannedFile>

function isVisibleMarkdown(relative: string): boolean {
  return relative.endsWith('.md') && relative.split('/').every((part) => !part.startsWith('.'))
}

async function listMarkdown(repoDir: string, root: string): Promise<string[]> {
  const entries = await readdir(join(repoDir, root), { recursive: true }).catch(() => [])
  return entries
    .map((entry) => entry.split('\\').join('/'))
    .filter(isVisibleMarkdown)
    .map((entry) => `${root}/${entry}`)
    .toSorted()
}

async function scanFile(
  repoDir: string,
  root: (typeof ROOTS)[number],
  path: string,
): Promise<ScannedFile[]> {
  const raw = await readFile(join(repoDir, path), 'utf8').catch(() => undefined)
  if (raw === undefined) return []
  const hash = hashContent(raw)
  try {
    return [PARSERS[root](path, hash, raw)]
  } catch (error) {
    return [{ kind: 'malformed', path, hash, error: String(error) }]
  }
}

/** Reads and parses every memory, reference, technique, checkpoint and session file under `repoDir`. */
export async function scanRepo(repoDir: string): Promise<ScannedFile[]> {
  const perRoot = await Promise.all(
    ROOTS.map(async (root) => {
      const paths = await listMarkdown(repoDir, root)
      const scanned = await Promise.all(paths.map((path) => scanFile(repoDir, root, path)))
      return scanned.flat()
    }),
  )
  return perRoot.flat()
}
