import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ updateMany: vi.fn() }))

vi.mock('./prisma', () => ({ prisma: { user: { updateMany: mocks.updateMany } } }))

import {
  calculatePersonalDiscount,
  calculateUserDiscount,
  effectiveNextPurchaseDiscountPercent,
  grantNextPurchaseDiscount,
  preferUserDiscount,
} from './user-discounts'

const now = new Date('2026-12-01T12:00:00Z')

describe('next-purchase discount expiry', () => {
  beforeEach(() => mocks.updateMany.mockReset())

  it('ignores an expired next-purchase discount', () => {
    expect(calculateUserDiscount(40_000, {
      personalDiscountPercent: 0,
      nextPurchaseDiscountPercent: 20,
      nextPurchaseDiscountExpiresAt: new Date('2026-12-01T11:59:59Z'),
    }, now)).toBeNull()
  })

  it('applies a next-purchase discount before its expiry', () => {
    expect(calculateUserDiscount(40_000, {
      personalDiscountPercent: 0,
      nextPurchaseDiscountPercent: 20,
      nextPurchaseDiscountExpiresAt: new Date('2026-12-03T12:00:00Z'),
    }, now)?.finalAmountKopecks).toBe(32_000)
  })

  it('treats a discount without expiry as permanent', () => {
    expect(effectiveNextPurchaseDiscountPercent({
      nextPurchaseDiscountPercent: 15,
      nextPurchaseDiscountExpiresAt: null,
    }, now)).toBe(15)
  })

  it('treats a discount expiring exactly now as expired', () => {
    expect(effectiveNextPurchaseDiscountPercent({
      nextPurchaseDiscountPercent: 15,
      nextPurchaseDiscountExpiresAt: now,
    }, now)).toBe(0)
  })

  it('grants a larger discount or replaces an expired one', async () => {
    mocks.updateMany.mockResolvedValue({ count: 1 })
    const expiresAt = new Date('2026-12-04T12:00:00Z')

    await expect(grantNextPurchaseDiscount({ userId: 'u1', percent: 20, expiresAt }, now))
      .resolves.toEqual({ applied: true })
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'u1',
        OR: [
          { nextPurchaseDiscountPercent: { lt: 20 } },
          { nextPurchaseDiscountExpiresAt: { lte: now } },
        ],
      },
      data: { nextPurchaseDiscountPercent: 20, nextPurchaseDiscountExpiresAt: expiresAt },
    })
  })

  it.each([
    ['a non-integer percent', 10.5, null],
    ['a zero percent', 0, null],
    ['a percent above 99', 100, null],
    ['an already expired grant', 20, new Date('2026-12-01T12:00:00Z')],
  ])('does not touch the database for %s', async (_name, percent, expiresAt) => {
    await expect(grantNextPurchaseDiscount({ userId: 'u1', percent, expiresAt }, now))
      .resolves.toEqual({ applied: false })
    expect(mocks.updateMany).not.toHaveBeenCalled()
  })

  it('writes through the passed transaction client instead of the global prisma', async () => {
    const txUpdateMany = vi.fn().mockResolvedValue({ count: 1 })
    const expiresAt = new Date('2026-12-04T12:00:00Z')

    await expect(grantNextPurchaseDiscount(
      { userId: 'u1', percent: 20, expiresAt },
      now,
      { user: { updateMany: txUpdateMany } } as never
    )).resolves.toEqual({ applied: true })
    expect(txUpdateMany).toHaveBeenCalledTimes(1)
    expect(mocks.updateMany).not.toHaveBeenCalled()
  })

  it('keeps a larger active discount', async () => {
    mocks.updateMany.mockResolvedValue({ count: 0 })
    await expect(grantNextPurchaseDiscount({ userId: 'u1', percent: 10, expiresAt: null }, now))
      .resolves.toEqual({ applied: false })
  })
})

describe('user discounts', () => {
  it('applies the persistent personal discount', () => {
    expect(calculatePersonalDiscount(30_000, 15)).toEqual({
      source: 'PERSONAL',
      discountPercent: 15,
      discountKopecks: 4_500,
      finalAmountKopecks: 25_500,
    })
  })

  it('selects a larger next-purchase discount', () => {
    expect(calculateUserDiscount(30_000, {
      personalDiscountPercent: 10,
      nextPurchaseDiscountPercent: 25,
    })?.source).toBe('NEXT_PURCHASE')
  })

  it('preserves a next-purchase discount when an equal promo code exists', () => {
    const userDiscount = calculateUserDiscount(30_000, {
      personalDiscountPercent: 0,
      nextPurchaseDiscountPercent: 20,
    })
    const promoDiscount = { discountPercent: 20, discountKopecks: 6_000, code: 'SAVE20' }

    expect(preferUserDiscount(userDiscount, promoDiscount)).toEqual({
      userDiscount: null,
      promoDiscount,
    })
  })

  it('keeps a persistent discount instead of consuming an equal promo code', () => {
    const userDiscount = calculatePersonalDiscount(30_000, 20)
    const promoDiscount = { discountPercent: 20, discountKopecks: 6_000, code: 'SAVE20' }

    expect(preferUserDiscount(userDiscount, promoDiscount)).toEqual({
      userDiscount,
      promoDiscount: null,
    })
  })
})
