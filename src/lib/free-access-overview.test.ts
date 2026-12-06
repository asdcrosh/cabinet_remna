import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const getUsageRange = vi.hoisted(() => vi.fn())
vi.mock('@/lib/remnawave', async () => {
  const actual = await vi.importActual<typeof import('@/lib/remnawave')>('@/lib/remnawave')
  return { ...actual, remnawave: { getUsageRange } }
})
vi.mock('@/lib/logger', () => ({ logWarn: vi.fn(), logError: vi.fn(), logInfo: vi.fn() }))

import {
  isAccessOverdue,
  loadThirtyDayTraffic,
  pickSubscriptionForAccess,
  sumUsageBytes,
} from './free-access-overview'

const now = new Date('2026-12-01T00:00:00Z')
const future = new Date('2027-01-01T00:00:00Z')
const past = new Date('2026-11-01T00:00:00Z')

describe('isAccessOverdue', () => {
  it('true только для прошедшего срока', () => {
    expect(isAccessOverdue(past, now)).toBe(true)
    expect(isAccessOverdue(future, now)).toBe(false)
    expect(isAccessOverdue(null, now)).toBe(false)
  })
})

describe('pickSubscriptionForAccess', () => {
  it('выбирает бесплатную, когда первой идёт активная платная', () => {
    const paid = { id: 'p', accessType: 'PAID' as const, status: 'ACTIVE' as const, expireAt: future }
    const free = { id: 'f', accessType: 'FREE' as const, status: 'ACTIVE' as const, expireAt: future }
    expect(pickSubscriptionForAccess([paid, free], 'FREE', now)).toBe(free)
  })

  it('null, если подходящая истекла', () => {
    const free = { accessType: 'FREE' as const, status: 'ACTIVE' as const, expireAt: past }
    expect(pickSubscriptionForAccess([free], 'FREE', now)).toBeNull()
  })

  it('игнорирует отключённую', () => {
    const free = { accessType: 'FREE' as const, status: 'DISABLED' as const, expireAt: future }
    expect(pickSubscriptionForAccess([free], 'FREE', now)).toBeNull()
  })
})

describe('sumUsageBytes', () => {
  it('суммирует байты', () => {
    expect(sumUsageBytes([{ bytes: '1000' }, { bytes: '2500' }])).toBe(3500n)
  })
})

function usage(bytes: number, date = '2026-12-01') {
  return { response: { categories: [date], sparklineData: [bytes] } }
}

describe('loadThirtyDayTraffic', () => {
  const at = new Date('2026-12-06T12:00:00Z')
  const u = (id: string, name: string | null = id) => ({ id, remnawaveUsername: name })

  beforeEach(() => {
    getUsageRange.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('возвращает суммы, null без связи и при ошибке', async () => {
    getUsageRange.mockImplementation(async (ref: { username: string }) => {
      if (ref.username === 'bad') throw new Error('boom')
      return usage(ref.username === 'a' ? 1000 : 2500)
    })
    const result = await loadThirtyDayTraffic([u('a'), u('b'), u('n', null), u('bad')], at)
    expect(result.get('a')).toBe(1000n)
    expect(result.get('b')).toBe(2500n)
    expect(result.get('n')).toBeNull()
    expect(result.get('bad')).toBeNull()
    expect(getUsageRange).toHaveBeenCalledTimes(3)
  })

  it('по таймауту даёт null', async () => {
    vi.useFakeTimers()
    getUsageRange.mockImplementation(() => new Promise(() => {}))
    const promise = loadThirtyDayTraffic([u('a')], at, { timeoutMs: 5000 })
    await vi.advanceTimersByTimeAsync(5001)
    expect((await promise).get('a')).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('не больше concurrency одновременных запросов', async () => {
    let running = 0
    let max = 0
    getUsageRange.mockImplementation(async () => {
      running += 1
      max = Math.max(max, running)
      await new Promise((r) => setTimeout(r, 5))
      running -= 1
      return usage(1)
    })
    const users = Array.from({ length: 7 }, (_, i) => u(`u${i}`))
    const result = await loadThirtyDayTraffic(users, at, { concurrency: 2 })
    expect(max).toBe(2)
    expect(result.size).toBe(7)
  })

  it('окно: 29 дней назад .. now', async () => {
    getUsageRange.mockResolvedValue(usage(1))
    await loadThirtyDayTraffic([u('a')], at)
    const [, start, end] = getUsageRange.mock.calls[0] as [unknown, Date, Date]
    expect(start.toISOString().slice(0, 10)).toBe('2026-11-07')
    expect(end).toBe(at)
  })
})
