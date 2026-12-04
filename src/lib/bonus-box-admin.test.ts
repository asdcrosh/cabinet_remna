import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    bonusBoxOpening: { findMany: vi.fn() },
    payment: { findMany: vi.fn() },
  },
}))

vi.mock('./prisma', () => ({ prisma: mocks.prisma }))

import { bonusBoxHistoryWhere, bonusBoxPoolChances, getBonusBoxAdminAnalytics, getBonusBoxCostByAudience } from './bonus-box-admin'

describe('bonus-box admin analytics', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-24T12:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('attributes a payment made within seven days after an opening', async () => {
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([
      {
        userId: 'user-1',
        createdAt: new Date('2026-07-20T12:00:00.000Z'),
        expectedChance: 0.5,
        expectedDistribution: [
          { prizeId: 'prize-1', title: 'Два открытия', probability: 0.5 },
          { prizeId: 'prize-2', title: 'Промокод', probability: 0.5 },
        ],
        prize: {
          id: 'prize-1',
          title: 'Два открытия',
          type: 'BONUS_ATTEMPTS',
          estimatedCostKopecks: 1000,
        },
      },
    ])
    mocks.prisma.payment.findMany.mockResolvedValue([
      {
        userId: 'user-1',
        amountKopecks: 30_000,
        paidAt: new Date('2026-07-22T12:00:00.000Z'),
      },
    ])

    const analytics = await getBonusBoxAdminAnalytics()

    expect(analytics.convertedUsers).toBe(1)
    expect(analytics.attributedRevenueKopecks).toBe(30_000)
    expect(analytics.estimatedCostKopecks).toBe(1000)
    expect(analytics.roiPercent).toBe(2900)
    expect(analytics.distribution).toEqual(expect.arrayContaining([
      expect.objectContaining({
        prizeId: 'prize-1',
        actual: 1,
        expected: 0.5,
      }),
      expect.objectContaining({
        prizeId: 'prize-2',
        actual: 0,
        expected: 0.5,
      }),
    ]))
  })

  it('builds combined history filters', () => {
    const where = bonusBoxHistoryWhere({
      q: 'alex',
      prizeId: 'prize-1',
      sync: 'pending',
      from: '2026-07-01',
      to: '2026-07-24',
    })

    expect(where).toMatchObject({
      prizeId: 'prize-1',
      remoteSynced: false,
      user: {
        OR: [
          { email: { contains: 'alex', mode: 'insensitive' } },
          { name: { contains: 'alex', mode: 'insensitive' } },
        ],
      },
    })
  })
})

describe('getBonusBoxCostByAudience', () => {
  it('groups openings of the last 30 days by audience, sums cost and counts unestimated prizes', async () => {
    const now = new Date('2026-12-04T12:00:00.000Z')
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([
      { audience: 'PAYING', prize: { estimatedCostKopecks: 1000, type: 'SUBSCRIPTION_DAYS' } },
      { audience: 'PAYING', prize: { estimatedCostKopecks: 500, type: 'WHITELIST_DAYS' } },
      { audience: 'PAYING', prize: { estimatedCostKopecks: 0, type: 'DEVICE_SLOT_DAYS' } },
      { audience: 'PAYING', prize: { estimatedCostKopecks: 0, type: 'BONUS_ATTEMPTS' } },
      { audience: 'NON_PAYING', prize: { estimatedCostKopecks: 300, type: 'PROMO_CODE_PERCENT' } },
      { audience: 'NON_PAYING', prize: { estimatedCostKopecks: 0, type: 'NO_PRIZE' } },
      { audience: 'NON_PAYING', prize: { estimatedCostKopecks: 0, type: 'SUBSCRIPTION_DAYS' } },
      { audience: 'NON_PAYING', prize: { estimatedCostKopecks: -5, type: 'PROMO_CODE_PERCENT' } },
      { audience: null, prize: { estimatedCostKopecks: 200, type: 'SUBSCRIPTION_DAYS' } },
    ])
    const rows = await getBonusBoxCostByAudience(now)
    expect(mocks.prisma.bonusBoxOpening.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { createdAt: { gte: new Date('2026-11-04T12:00:00.000Z') } },
    }))
    expect(rows).toEqual([
      { audience: 'PAYING', openings: 4, costKopecks: 1500, unestimatedOpenings: 1 },
      { audience: 'NON_PAYING', openings: 4, costKopecks: 300, unestimatedOpenings: 2 },
      { audience: 'UNKNOWN', openings: 1, costKopecks: 200, unestimatedOpenings: 0 },
    ])
  })

  it('returns zero rows for every audience when nothing was opened', async () => {
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([])
    expect(await getBonusBoxCostByAudience(new Date())).toEqual([
      { audience: 'PAYING', openings: 0, costKopecks: 0, unestimatedOpenings: 0 },
      { audience: 'NON_PAYING', openings: 0, costKopecks: 0, unestimatedOpenings: 0 },
      { audience: 'UNKNOWN', openings: 0, costKopecks: 0, unestimatedOpenings: 0 },
    ])
  })
})

describe('bonusBoxPoolChances', () => {
  it('computes each chance within the audience pool, counting ALL prizes in both', () => {
    const prizes = [
      { audience: 'ALL' as const, weight: 100 },
      { audience: 'PAYING' as const, weight: 300 },
      { audience: 'NON_PAYING' as const, weight: 100 },
      { audience: 'PAYING' as const, weight: 0 },
    ]
    expect(bonusBoxPoolChances(prizes, (prize) => prize.weight)).toEqual([
      { PAYING: 0.25, NON_PAYING: 0.5 },
      { PAYING: 0.75, NON_PAYING: 0 },
      { PAYING: 0, NON_PAYING: 0.5 },
      { PAYING: 0, NON_PAYING: 0 },
    ])
  })

  it('returns zero chances for an empty pool', () => {
    expect(bonusBoxPoolChances([{ audience: 'PAYING' as const, weight: 0 }], (prize) => prize.weight))
      .toEqual([{ PAYING: 0, NON_PAYING: 0 }])
  })
})
