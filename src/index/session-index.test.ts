import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTempDir } from '../store/test-helpers.ts'
import type { SessionLog } from '../types.ts'
import { createSearchIndex, type SearchIndex } from './search-index.ts'

function session(id: string, extra: Partial<SessionLog> = {}): SessionLog {
  return {
    id,
    sessionId: `uuid-${id}`,
    host: 'agent',
    context: 'github.com/me/app',
    created: '2026-11-01T00:00:00Z',
    updated: '2026-11-01T00:00:00Z',
    source: 'test',
    summary: 'Something unrelated.',
    ...extra,
  }
}

describe('session index', () => {
  const temp = { path: '', remove: (): undefined => undefined }
  const open: SearchIndex[] = []

  function create(): SearchIndex {
    const index = createSearchIndex({ path: join(temp.path, 'index.sqlite') })
    open.push(index)
    return index
  }

  function add(index: SearchIndex, entry: SessionLog) {
    index.upsertSession({ path: `sessions/${entry.id}.md`, hash: entry.id, session: entry })
  }

  beforeEach(() => {
    Object.assign(temp, createTempDir())
  })

  afterEach(() => {
    for (const index of open.splice(0)) index.close()
    temp.remove()
  })

  it('stores, reads back by id and by session id, and deletes by path', () => {
    const index = create()
    const entry = session('s_aaaaaaaa', { topics: ['oauth'], thread: 'main', cwd: '/w' })
    add(index, entry)
    expect(index.getSession('s_aaaaaaaa')).toEqual(entry)
    expect(index.findSessionById('uuid-s_aaaaaaaa')).toEqual(entry)
    expect(index.kindOfId('s_aaaaaaaa')).toBe('session')
    index.deleteByPath('sessions/s_aaaaaaaa.md')
    expect(index.getSession('s_aaaaaaaa')).toBeUndefined()
    expect(index.findSessions({ query: 'oauth', limit: 10 })).toEqual([])
  })

  it('refuses a second entry for the same client session id', () => {
    const index = create()
    add(index, session('s_aaaaaaaa'))
    expect(() => add(index, session('s_bbbbbbbb', { sessionId: 'uuid-s_aaaaaaaa' }))).toThrow(
      /already exists/,
    )
  })

  it('lists newest activity first, falling back to updated, and filters exactly', () => {
    const index = create()
    add(index, session('s_aaaaaaaa', { lastActivity: '2026-11-03T00:00:00Z' }))
    add(index, session('s_bbbbbbbb', { updated: '2026-11-05T00:00:00Z' }))
    add(index, session('s_cccccccc', { lastActivity: '2026-11-04T00:00:00Z', host: 'nas' }))
    add(index, session('s_dddddddd', { context: 'other', thread: 'x' }))
    const ids = (entries: SessionLog[]) => entries.map((entry) => entry.id)
    expect(ids(index.findSessions({ limit: 10 }))).toEqual([
      's_bbbbbbbb',
      's_cccccccc',
      's_aaaaaaaa',
      's_dddddddd',
    ])
    expect(ids(index.findSessions({ host: 'nas', limit: 10 }))).toEqual(['s_cccccccc'])
    expect(ids(index.findSessions({ context: 'other', limit: 10 }))).toEqual(['s_dddddddd'])
    expect(ids(index.findSessions({ thread: 'x', limit: 10 }))).toEqual(['s_dddddddd'])
    expect(ids(index.findSessions({ limit: 2 }))).toEqual(['s_bbbbbbbb', 's_cccccccc'])
  })

  it('searches summary, topics and touched, fusing relevance with recency', () => {
    const index = create()
    add(
      index,
      session('s_strongol', {
        summary: 'Front-end design review: new layout and front-end design tokens.',
        topics: ['front-end design'],
        lastActivity: '2026-11-01T00:00:00Z',
      }),
    )
    add(
      index,
      session('s_weaknew2', {
        summary: 'Fixed a database migration; touched the design doc once.',
        lastActivity: '2026-11-20T00:00:00Z',
      }),
    )
    add(index, session('s_touched2', { touched: ['src/Login.svelte'] }))
    add(index, session('s_nomatch2', { lastActivity: '2026-11-25T00:00:00Z' }))
    const found = index.findSessions({ query: 'front-end design', limit: 10 }).map((e) => e.id)
    expect(found).toEqual(['s_strongol', 's_weaknew2'])
    expect(index.findSessions({ query: 'login svelte', limit: 10 }).map((e) => e.id)).toEqual([
      's_touched2',
    ])
    expect(index.findSessions({ query: '*** ""', limit: 10 })).toEqual([])
  })

  it('a recent match beats an equally relevant older one', () => {
    const index = create()
    add(
      index,
      session('s_older222', { summary: 'Worked on oauth.', lastActivity: '2026-11-01T00:00:00Z' }),
    )
    add(
      index,
      session('s_newer222', { summary: 'Worked on oauth.', lastActivity: '2026-11-09T00:00:00Z' }),
    )
    expect(index.findSessions({ query: 'oauth', limit: 10 }).map((e) => e.id)).toEqual([
      's_newer222',
      's_older222',
    ])
  })
})
