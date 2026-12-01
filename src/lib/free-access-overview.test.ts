import { describe, expect, it } from 'vitest'
import { isAccessOverdue, pickSubscriptionForAccess } from './free-access-overview'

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
