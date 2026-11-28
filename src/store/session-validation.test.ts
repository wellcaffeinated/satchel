import { describe, expect, it } from 'vitest'
import { SESSION_LIST_MAX_COUNT, SESSION_SUMMARY_MAX_CHARS } from '../config.ts'
import type { LogSessionInput, SessionLog } from '../types.ts'
import { validateLogSession } from './session-validation.ts'

const NEW: LogSessionInput = {
  sessionId: 'abc-123',
  host: 'agent',
  context: 'github.com/me/app',
  summary: 'Worked on the login form.',
  source: 'test',
}

const STORED: SessionLog = {
  id: 's_abcdefgh',
  sessionId: 'abc-123',
  host: 'agent',
  context: 'github.com/me/app',
  thread: 'main',
  started: '2026-11-27T14:00:00Z',
  topics: ['login'],
  touched: ['src/login.ts'],
  created: '2026-11-27T14:10:00Z',
  updated: '2026-11-27T14:10:00Z',
  source: 'test',
  summary: 'Worked on the login form.',
}

describe('validateLogSession', () => {
  it('accepts a new entry and normalises times and lists', () => {
    const fields = validateLogSession({
      ...NEW,
      started: '2026-11-27T14:00:00.123+01:00',
      topics: [' oauth ', 'oauth', '', 'login  flow'],
      thread: '   ',
    })
    expect(fields).toEqual({
      sessionId: 'abc-123',
      host: 'agent',
      context: 'github.com/me/app',
      started: '2026-11-27T13:00:00Z',
      topics: ['oauth', 'login flow'],
      summary: 'Worked on the login form.',
    })
  })

  it.each([
    ['host', { host: undefined }],
    ['context', { context: undefined }],
    ['summary', { summary: '  ' }],
  ])('a new entry needs %s', (name, change) => {
    expect(() => validateLogSession({ ...NEW, ...change })).toThrow(name)
  })

  it('stores a bare day as its midnight UTC, so it sorts among timestamps', () => {
    expect(validateLogSession({ ...NEW, lastActivity: '2026-11-28' }).lastActivity).toBe(
      '2026-11-28T00:00:00Z',
    )
  })

  it('refuses odd session ids, bad times and oversized fields', () => {
    expect(() => validateLogSession({ ...NEW, sessionId: '../etc' })).toThrow(/session_id/)
    expect(() => validateLogSession({ ...NEW, lastActivity: 'yesterday' })).toThrow(/ISO 8601/)
    expect(() =>
      validateLogSession({ ...NEW, summary: 'x'.repeat(SESSION_SUMMARY_MAX_CHARS + 1) }),
    ).toThrow(/limit/)
    const many = Array.from({ length: SESSION_LIST_MAX_COUNT + 1 }, (_, index) => `t${index}`)
    expect(() => validateLogSession({ ...NEW, topics: many })).toThrow(/At most/)
  })

  it('patches a stored entry: left out or blank keeps, given replaces, [] clears', () => {
    const fields = validateLogSession(
      {
        sessionId: 'abc-123',
        summary: 'Login form done; next the signup page.',
        topics: [],
        thread: '',
        source: 'job',
      },
      STORED,
    )
    expect(fields).toEqual({
      sessionId: 'abc-123',
      host: 'agent',
      context: 'github.com/me/app',
      thread: 'main',
      started: '2026-11-27T14:00:00Z',
      touched: ['src/login.ts'],
      summary: 'Login form done; next the signup page.',
    })
  })
})
