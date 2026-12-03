import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  paymentFindFirst: vi.fn(),
  paymentUpdate: vi.fn(),
  promoFindUnique: vi.fn(),
  planFindUnique: vi.fn(),
  validatePromo: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    payment: { findFirst: mocks.paymentFindFirst, update: mocks.paymentUpdate },
    promoCode: { findUnique: mocks.promoFindUnique },
    plan: { findUnique: mocks.planFindUnique },
  },
}))
vi.mock('@/lib/app-url', () => ({ getAppUrl: () => 'https://app.test' }))
vi.mock('@/lib/miniapp/config', () => ({ miniAppUrl: () => 'https://app.test/miniapp' }))
vi.mock('@/lib/promo-codes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/promo-codes')>()),
  validatePromoCodeForPlan: mocks.validatePromo,
}))

import { PromoCodeError } from '@/lib/promo-codes'
import {
  ABANDON_REASON_CODES,
  buildRetryUrls,
  findOwnAbandonedPayment,
  isAbandonableCheckout,
  parseAbandonReasonCode,
  recordAbandonReason,
  resolveRetryOrder,
} from './abandoned-checkout'

const manual = { purchaseType: 'SUBSCRIPTION', origin: 'MANUAL', amountKopecks: 19900 }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.planFindUnique.mockResolvedValue({ id: 'plan-1', priceKopecks: 19900, promoCodesEnabled: true })
})

describe('isAbandonableCheckout', () => {
  it('accepts a manual plan payment', () => {
    expect(isAbandonableCheckout(manual)).toBe(true)
  })
  it('rejects auto-renewal, add-ons and zero amount', () => {
    expect(isAbandonableCheckout({ ...manual, origin: 'AUTO_RENEWAL' })).toBe(false)
    expect(isAbandonableCheckout({ ...manual, purchaseType: 'WHITELIST_ADDON' })).toBe(false)
    expect(isAbandonableCheckout({ ...manual, purchaseType: 'DEVICE_LIMIT_ADDON' })).toBe(false)
    expect(isAbandonableCheckout({ ...manual, amountKopecks: 0 })).toBe(false)
  })
})

describe('abandon reason codes', () => {
  it('round-trips all reasons and keeps codes short', () => {
    for (const [reason, code] of Object.entries(ABANDON_REASON_CODES)) {
      expect(parseAbandonReasonCode(code)).toBe(reason)
    }
    expect(Object.values(ABANDON_REASON_CODES)).toEqual(['exp', 'method', 'error', 'no'])
  })
  it('returns null for garbage', () => {
    expect(parseAbandonReasonCode('zzz')).toBeNull()
    expect(parseAbandonReasonCode('')).toBeNull()
    expect(parseAbandonReasonCode('EXPENSIVE')).toBeNull()
  })
})

describe('findOwnAbandonedPayment / recordAbandonReason', () => {
  it('queries only own canceled payments', async () => {
    mocks.paymentFindFirst.mockResolvedValue({ id: 'p1', ...manual })
    await expect(findOwnAbandonedPayment('u1', 'p1')).resolves.toMatchObject({ id: 'p1' })
    expect(mocks.paymentFindFirst).toHaveBeenCalledWith({ where: { id: 'p1', userId: 'u1', status: 'CANCELED' } })
  })

  it('returns null for a non-abandonable payment', async () => {
    mocks.paymentFindFirst.mockResolvedValue({ id: 'p1', ...manual, origin: 'AUTO_RENEWAL' })
    await expect(findOwnAbandonedPayment('u1', 'p1')).resolves.toBeNull()
  })

  it('NOT_FOUND for foreign or not canceled payment', async () => {
    mocks.paymentFindFirst.mockResolvedValue(null)
    await expect(recordAbandonReason({ userId: 'u1', paymentId: 'p1', reason: 'EXPENSIVE' }))
      .resolves.toEqual({ ok: false, error: 'NOT_FOUND' })
    expect(mocks.paymentUpdate).not.toHaveBeenCalled()
  })

  it('writes reason and time for own payment', async () => {
    mocks.paymentFindFirst.mockResolvedValue({ id: 'p1', ...manual })
    const now = new Date('2026-12-03T10:00:00.000Z')
    await expect(recordAbandonReason({ userId: 'u1', paymentId: 'p1', reason: 'NO_METHOD' }, now))
      .resolves.toEqual({ ok: true })
    expect(mocks.paymentUpdate).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { abandonReason: 'NO_METHOD', abandonReasonAt: now },
    })
  })
})

describe('resolveRetryOrder', () => {
  const base = { userId: 'u1', planId: 'plan-1', deviceLimit: 3, promoCodeId: null, promoCodeSnapshot: null, addonSnapshot: null }

  it('keeps a valid promo code from the snapshot', async () => {
    mocks.validatePromo.mockResolvedValue({})
    await expect(resolveRetryOrder({ ...base, promoCodeId: 'pc1', promoCodeSnapshot: { code: 'save10' } }))
      .resolves.toEqual({ planId: 'plan-1', deviceLimit: 3, whitelistAddon: false, promoCode: 'SAVE10' })
    expect(mocks.validatePromo).toHaveBeenCalledWith(expect.objectContaining({ code: 'SAVE10', userId: 'u1' }))
  })

  it('drops a used or expired promo code without error', async () => {
    mocks.validatePromo.mockRejectedValue(new PromoCodeError('used', 409, 'PROMO_USER_LIMIT_REACHED'))
    const order = await resolveRetryOrder({ ...base, promoCodeSnapshot: { code: 'SAVE10' } })
    expect(order.promoCode).toBeNull()
  })

  it('rethrows unexpected errors', async () => {
    mocks.validatePromo.mockRejectedValue(new Error('db down'))
    await expect(resolveRetryOrder({ ...base, promoCodeSnapshot: { code: 'SAVE10' } })).rejects.toThrow('db down')
  })

  it('reads the code from the PromoCode row when there is no snapshot', async () => {
    mocks.promoFindUnique.mockResolvedValue({ code: 'ROW1' })
    mocks.validatePromo.mockResolvedValue({})
    const order = await resolveRetryOrder({ ...base, promoCodeId: 'pc1' })
    expect(order.promoCode).toBe('ROW1')
  })

  it('has no promo and no validation when the payment had none', async () => {
    const order = await resolveRetryOrder(base)
    expect(order.promoCode).toBeNull()
    expect(mocks.validatePromo).not.toHaveBeenCalled()
  })

  it('detects the bundled whitelist add-on', async () => {
    const order = await resolveRetryOrder({
      ...base,
      addonSnapshot: { type: 'WHITELIST_ADDON_BUNDLE', name: 'WL', planId: 'plan-1', priceKopecks: 5000, internalSquads: ['s1'] },
    })
    expect(order.whitelistAddon).toBe(true)
  })
})

describe('buildRetryUrls', () => {
  it('builds exact links with all options', () => {
    expect(buildRetryUrls({ planId: 'plan-1', deviceLimit: 3, whitelistAddon: true, promoCode: 'SAVE10' })).toEqual({
      web: 'https://app.test/dashboard/plans?plan=plan-1&devices=3&checkout=1&promo=SAVE10&whitelistAddon=true',
      miniApp: 'https://app.test/miniapp?plan=plan-1&devices=3&promo=SAVE10&whitelistAddon=true',
    })
  })
  it('omits optional parts', () => {
    expect(buildRetryUrls({ planId: 'plan-1', deviceLimit: 2, whitelistAddon: false, promoCode: null })).toEqual({
      web: 'https://app.test/dashboard/plans?plan=plan-1&devices=2&checkout=1',
      miniApp: 'https://app.test/miniapp?plan=plan-1&devices=2',
    })
  })
})
