import { describe, expect, it } from 'vitest'
import type { SessionLog } from '../types.ts'
import { parseSession, renderSession, sessionPath } from './session-files.ts'

const FULL: SessionLog = {
  id: 's_abcdefgh',
  sessionId: '0b6c3f2e-1111-4222-8333-944455556666',
  host: 'agent',
  context: 'github.com/me/app',
  thread: 'feat/ui',
  cwd: '/workspace/app',
  transcriptPath: '/home/me/.claude/projects/-workspace-app/0b6c.jsonl',
  started: '2026-11-27T14:02:00Z',
  lastActivity: '2026-11-27T16:40:00Z',
  topics: ['front-end design', 'svelte'],
  touched: ['src/App.svelte', 'PR #12'],
  created: '2026-11-27T14:12:00Z',
  updated: '2026-11-27T16:50:00Z',
  source: 'claude-code',
  summary: 'Redesigned the landing page.\n\nSettled on a two-column layout.',
}

describe('session files', () => {
  it('round-trips every field', () => {
    expect(parseSession(renderSession(FULL))).toEqual(FULL)
  })

  it('round-trips an entry with only the required fields, leaving the rest absent', () => {
    const minimal: SessionLog = {
      id: 's_abcdefgh',
      sessionId: 'abc',
      host: 'agent',
      context: 'notes',
      created: '2026-11-27T14:12:00Z',
      updated: '2026-11-27T14:12:00Z',
      source: 'claude-code',
      summary: 'Short.',
    }
    const rendered = renderSession(minimal)
    expect(rendered).not.toContain('topics')
    expect(parseSession(rendered)).toEqual(minimal)
  })

  it('writes snake_case keys and inline lists', () => {
    const rendered = renderSession(FULL)
    expect(rendered).toContain('session_id: 0b6c3f2e-1111-4222-8333-944455556666')
    expect(rendered).toContain('last_activity: 2026-11-27T16:40:00Z')
    expect(rendered).toContain('topics: [ front-end design, svelte ]')
  })

  it('refuses a file without a summary, a session id or a valid time', () => {
    const header = (extra: string) =>
      `---\nid: s_abcdefgh\nsession_id: x\nhost: a\ncontext: c\ncreated: 2026-11-27T14:12:00Z\n${extra}---\n`
    expect(() => parseSession(`${header('')}`)).toThrow(/empty session summary/)
    expect(() => parseSession(`${header('started: soon\n')}Body`)).toThrow(/not a date/)
    expect(() =>
      parseSession('---\nid: s_abcdefgh\nhost: a\ncontext: c\ncreated: x\n---\nBody'),
    ).toThrow(/session_id/)
    expect(() =>
      parseSession(
        '---\nid: m_abcdefgh\nsession_id: x\nhost: a\ncontext: c\ncreated: x\n---\nBody',
      ),
    ).toThrow(/invalid id/)
  })

  it('files an entry under its context, with names that cannot leave the directory', () => {
    expect(sessionPath({ context: 'github.com/me/app', sessionId: 'abc-1' })).toMatch(
      /^sessions\/github\.com-me-app-[0-9a-f]{6}\/abc-1\.md$/,
    )
    expect(sessionPath({ context: '../..', sessionId: '../x' })).not.toContain('..')
  })
})
