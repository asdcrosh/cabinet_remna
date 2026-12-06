import { describe, expect, it } from 'vitest'
import { parseRubles, resolvePaidAtIso, toDateInput } from './manual-payment-actions-model'

describe('manual payment actions model', () => {
  it('parses rubles to kopecks', () => {
    expect(parseRubles('1 000,50')).toBe(100050)
    expect(parseRubles('199.9')).toBe(19990)
    expect(parseRubles('')).toBeNull()
    expect(parseRubles('abc')).toBeNull()
    expect(parseRubles('0')).toBeNull()
  })

  it('returns original ISO when the date is unchanged', () => {
    const original = '2026-12-06T03:17:45.123Z'
    expect(resolvePaidAtIso(toDateInput(original), original, new Date('2026-12-06T04:00:00Z'))).toBe(original)
  })

  it('never returns a moment later than now for today', () => {
    const now = new Date(2026, 11, 6, 9, 0, 0)
    const original = new Date(2026, 11, 1, 15, 0, 0).toISOString()
    const result = resolvePaidAtIso('2026-12-06', original, now)!
    expect(new Date(result).getTime()).toBeLessThanOrEqual(now.getTime())
  })

  it('uses local noon for a past day', () => {
    const now = new Date(2026, 11, 6, 9, 0, 0)
    const original = new Date(2026, 11, 6, 8, 0, 0).toISOString()
    expect(resolvePaidAtIso('2026-12-01', original, now)).toBe(new Date(2026, 11, 1, 12, 0, 0).toISOString())
  })

  it('returns null for an empty date', () => {
    expect(resolvePaidAtIso('', '2026-12-06T03:00:00Z')).toBeNull()
  })
})
