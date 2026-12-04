import { describe, expect, it } from 'vitest'
import { bonusBoxAudienceFor, prizeMatchesAudience } from './bonus-box-audience'

const now = new Date('2026-12-05T12:00:00Z')
const future = new Date('2027-01-05T12:00:00Z')
const past = new Date('2026-12-01T12:00:00Z')

function sub(accessType: 'PAID' | 'FREE' | 'TEST', status: 'ACTIVE' | 'LIMITED' | 'EXPIRED' = 'ACTIVE', expireAt = future) {
  return { accessType, status, expireAt } as const
}

describe('bonusBoxAudienceFor', () => {
  it('платная подписка с оплатой — PAYING', () => {
    expect(bonusBoxAudienceFor({ subscription: sub('PAID'), hasPaidPayment: true }, now)).toBe('PAYING')
  })
  it('платная подписка без оплаты (пробный) — NON_PAYING', () => {
    expect(bonusBoxAudienceFor({ subscription: sub('PAID'), hasPaidPayment: false }, now)).toBe('NON_PAYING')
  })
  it('бесплатная без оплаты — PAYING', () => {
    expect(bonusBoxAudienceFor({ subscription: sub('FREE'), hasPaidPayment: false }, now)).toBe('PAYING')
  })
  it('тестовая — PAYING', () => {
    expect(bonusBoxAudienceFor({ subscription: sub('TEST'), hasPaidPayment: false }, now)).toBe('PAYING')
  })
  it('LIMITED бесплатная — PAYING', () => {
    expect(bonusBoxAudienceFor({ subscription: sub('FREE', 'LIMITED'), hasPaidPayment: false }, now)).toBe('PAYING')
  })
  it('истёкшая по дате или без подписки — NON_PAYING', () => {
    expect(bonusBoxAudienceFor({ subscription: sub('PAID', 'ACTIVE', past), hasPaidPayment: true }, now)).toBe('NON_PAYING')
    expect(bonusBoxAudienceFor({ subscription: sub('FREE', 'ACTIVE', past), hasPaidPayment: false }, now)).toBe('NON_PAYING')
    expect(bonusBoxAudienceFor({ subscription: null, hasPaidPayment: true }, now)).toBe('NON_PAYING')
  })
  it('статус EXPIRED — NON_PAYING', () => {
    expect(bonusBoxAudienceFor({ subscription: sub('PAID', 'EXPIRED'), hasPaidPayment: true }, now)).toBe('NON_PAYING')
    expect(bonusBoxAudienceFor({ subscription: sub('TEST', 'EXPIRED'), hasPaidPayment: false }, now)).toBe('NON_PAYING')
  })
})

describe('prizeMatchesAudience', () => {
  it('ALL подходит обоим', () => {
    expect(prizeMatchesAudience({ audience: 'ALL' }, 'PAYING')).toBe(true)
    expect(prizeMatchesAudience({ audience: 'ALL' }, 'NON_PAYING')).toBe(true)
  })
  it('PAYING только PAYING', () => {
    expect(prizeMatchesAudience({ audience: 'PAYING' }, 'PAYING')).toBe(true)
    expect(prizeMatchesAudience({ audience: 'PAYING' }, 'NON_PAYING')).toBe(false)
  })
  it('NON_PAYING только NON_PAYING', () => {
    expect(prizeMatchesAudience({ audience: 'NON_PAYING' }, 'NON_PAYING')).toBe(true)
    expect(prizeMatchesAudience({ audience: 'NON_PAYING' }, 'PAYING')).toBe(false)
  })
})
