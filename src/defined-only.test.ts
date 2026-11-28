import { describe, expect, it } from 'vitest'
import { definedOnly } from './defined-only.ts'

describe('definedOnly', () => {
  it('drops undefined entries and keeps every other value, null and empty ones included', () => {
    const result = definedOnly({ a: 1, b: undefined, c: null, d: '', e: [] })
    expect(result).toEqual({ a: 1, c: null, d: '', e: [] })
    expect('b' in result).toBe(false)
  })
})
