import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  paymentFindMany: vi.fn(),
  syncEventFindMany: vi.fn(),
}))

vi.mock('./prisma', () => ({
  prisma: {
    payment: { findMany: mocks.paymentFindMany },
    syncEvent: { findMany: mocks.syncEventFindMany },
  },
}))

import {
  REMNASHOP_SKIPPED_RETRY_INTERVAL_MS,
  findRemnashopReverseSyncPaymentIds,
} from './remnashop-reverse-sync-queue'

describe('findRemnashopReverseSyncPaymentIds', () => {
  const now = new Date('2026-12-06T12:00:00.000Z')

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.syncEventFindMany.mockResolvedValue([])
  })

  it('selects unsynced or failed payments changed within the lookback window', async () => {
    mocks.paymentFindMany.mockResolvedValue([{ id: 'pay-1' }, { id: 'pay-2' }])

    await expect(findRemnashopReverseSyncPaymentIds({ now, lookbackDays: 14, batchSize: 25 }))
      .resolves.toEqual(['pay-1', 'pay-2'])
    expect(mocks.paymentFindMany).toHaveBeenCalledWith({
      where: {
        status: 'SUCCEEDED',
        purchaseType: 'SUBSCRIPTION',
        subscriptionProvisionedAt: { not: null },
        OR: [
          { remnashopSyncedAt: null },
          { remnashopSyncError: { not: null } },
        ],
        updatedAt: { gte: new Date('2026-11-22T12:00:00.000Z') },
      },
      orderBy: { updatedAt: 'desc' },
      take: 25,
      select: { id: true },
    })
  })

  it('delays failed payments until their retry time and skipped payments for six hours', async () => {
    mocks.paymentFindMany.mockResolvedValue([{ id: 'pay-failed' }, { id: 'pay-skipped' }, { id: 'pay-free' }])
    mocks.syncEventFindMany.mockResolvedValue([{ entityId: 'pay-failed' }, { entityId: 'pay-skipped' }])

    await expect(findRemnashopReverseSyncPaymentIds({ now, lookbackDays: 14, batchSize: 25 }))
      .resolves.toEqual(['pay-free'])
    expect(REMNASHOP_SKIPPED_RETRY_INTERVAL_MS).toBe(6 * 60 * 60 * 1000)
    expect(mocks.syncEventFindMany).toHaveBeenCalledWith({
      where: {
        direction: 'CABINET_TO_REMNASHOP',
        entityType: 'payment',
        entityId: { in: ['pay-failed', 'pay-skipped', 'pay-free'] },
        operation: 'upsert',
        OR: [
          { status: 'FAILED', nextRetryAt: { gt: now } },
          { status: 'SKIPPED', updatedAt: { gt: new Date('2026-12-06T06:00:00.000Z') } },
        ],
      },
      select: { entityId: true },
    })
  })

  it('does not query sync events when nothing is pending', async () => {
    mocks.paymentFindMany.mockResolvedValue([])

    await expect(findRemnashopReverseSyncPaymentIds({ now, lookbackDays: 14, batchSize: 25 }))
      .resolves.toEqual([])
    expect(mocks.syncEventFindMany).not.toHaveBeenCalled()
  })
})
