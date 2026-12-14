import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  redemptions: vi.fn(),
  payments: vi.fn(),
  notify: vi.fn(),
}))

vi.mock('./prisma', () => ({
  prisma: {
    subscription: { findMany: mocks.findMany },
    trialPlanRedemption: { findMany: mocks.redemptions },
    payment: { findMany: mocks.payments },
  },
}))
vi.mock('./notifications', () => ({
  notifySubscriptionExpiring: mocks.notify,
}))

import { reconcileSubscriptionExpiryNotifications } from './subscription-expiry-notifications'

describe('subscription expiry notifications', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.notify.mockResolvedValue(undefined)
    mocks.redemptions.mockResolvedValue([])
    mocks.payments.mockResolvedValue([])
  })

  it('sends tariff, grace period and expired stages in one reconciliation', async () => {
    const now = new Date('2026-07-17T12:00:00.000Z')
    mocks.findMany
      .mockResolvedValueOnce([
        { id: 'sub-3d', userId: 'user-1', planId: 'plan-3d', expireAt: new Date('2026-07-20T11:00:00.000Z'), plan: { name: 'Три дня' } },
        { id: 'sub-1d', userId: 'user-2', planId: 'plan-1d', expireAt: new Date('2026-07-18T11:00:00.000Z'), plan: { name: 'Сутки' } },
      ])
      .mockResolvedValueOnce([
        { id: 'sub-grace', userId: 'user-4', planId: 'plan-grace', graceExpireAt: new Date('2026-07-18T10:00:00.000Z'), plan: { name: 'Льготный' } },
      ])
      .mockResolvedValueOnce([
        { id: 'sub-expired', userId: 'user-3', planId: 'plan-expired', expireAt: new Date('2026-07-17T11:59:00.000Z'), plan: { name: 'Истёк' } },
      ])

    await expect(reconcileSubscriptionExpiryNotifications({ now, batchSize: 50 })).resolves.toEqual({
      checked: 4,
      sent: 4,
    })
    expect(mocks.notify).toHaveBeenNthCalledWith(1, expect.objectContaining({ subscriptionId: 'sub-3d', stage: '3d', planId: 'plan-3d' }))
    expect(mocks.notify).toHaveBeenNthCalledWith(2, expect.objectContaining({ subscriptionId: 'sub-1d', stage: '1d', planId: 'plan-1d' }))
    expect(mocks.notify).toHaveBeenNthCalledWith(3, expect.objectContaining({ subscriptionId: 'sub-grace', stage: 'grace_1d', planId: 'plan-grace' }))
    expect(mocks.notify).toHaveBeenNthCalledWith(4, expect.objectContaining({ subscriptionId: 'sub-expired', stage: 'expired', planId: 'plan-expired' }))
  })

  it('only scans subscriptions expired within the last day', async () => {
    const now = new Date('2026-07-17T12:00:00.000Z')
    mocks.findMany.mockResolvedValue([])

    await reconcileSubscriptionExpiryNotifications({ now })

    const expiredQuery = mocks.findMany.mock.calls[2]?.[0]
    expect(expiredQuery.where.expireAt).toEqual({
      gt: new Date('2026-07-16T12:00:00.000Z'),
      lte: now,
    })
    expect(expiredQuery.where.status.in).toContain('EXPIRED')
  })

  describe('unpaid trial subscriptions', () => {
    const now = new Date('2026-07-17T12:00:00.000Z')
    const sub = (id: string, userId: string, planId: string, expireAt: string) =>
      ({ id, userId, planId, expireAt: new Date(expireAt), plan: { name: id } })

    beforeEach(() => {
      mocks.findMany
        .mockResolvedValueOnce([
          sub('trial-3d', 'trial-user', 'trial-plan', '2026-07-20T11:00:00.000Z'),
          sub('trial-1d', 'trial-user-2', 'trial-plan', '2026-07-18T11:00:00.000Z'),
          sub('paid-1d', 'paid-user', 'month-plan', '2026-07-18T11:00:00.000Z'),
          sub('trial-paid-1d', 'trial-payer', 'trial-plan', '2026-07-18T11:00:00.000Z'),
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([
          sub('trial-expired', 'trial-user-3', 'trial-plan', '2026-07-17T11:00:00.000Z'),
          sub('paid-expired', 'paid-user-2', 'month-plan', '2026-07-17T11:00:00.000Z'),
        ])
      mocks.redemptions.mockResolvedValue([
        { userId: 'trial-user', planId: 'trial-plan' },
        { userId: 'trial-user-2', planId: 'trial-plan' },
        { userId: 'trial-user-3', planId: 'trial-plan' },
        { userId: 'trial-payer', planId: 'trial-plan' },
        // Пробный был, но подписка — на платный тариф: обычное напоминание.
        { userId: 'paid-user', planId: 'trial-plan' },
      ])
      mocks.payments.mockResolvedValue([{ userId: 'trial-payer' }])
    })

    it('skips 3d, 1d and expired messages for an unpaid trial, keeps them for paid subscriptions and payers', async () => {
      const result = await reconcileSubscriptionExpiryNotifications({ now })

      expect(mocks.notify.mock.calls.map(([input]) => [input.subscriptionId, input.stage])).toEqual([
        ['paid-1d', '1d'],
        ['trial-paid-1d', '1d'],
        ['paid-expired', 'expired'],
      ])
      expect(result).toEqual({ checked: 6, sent: 3 })
    })

    it('loads trial redemptions and paid purchases in one batch query each', async () => {
      await reconcileSubscriptionExpiryNotifications({ now })

      expect(mocks.redemptions).toHaveBeenCalledTimes(1)
      expect(mocks.redemptions.mock.calls[0]?.[0].where.userId.in).toEqual(expect.arrayContaining([
        'trial-user', 'trial-user-2', 'paid-user', 'trial-payer', 'trial-user-3', 'paid-user-2',
      ]))
      expect(mocks.payments).toHaveBeenCalledTimes(1)
      expect(mocks.payments.mock.calls[0]?.[0].where).toMatchObject({
        status: 'SUCCEEDED',
        amountKopecks: { gt: 0 },
      })
    })
  })
})
