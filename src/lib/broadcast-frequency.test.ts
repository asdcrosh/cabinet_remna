import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: { broadcastDelivery: { findMany: vi.fn() } },
}))

vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))

import { applyPromoFrequencyLimit, findRecentPromoRecipientIds, PROMO_FREQUENCY_DAYS } from './broadcast-frequency'

const now = new Date('2026-12-05T12:00:00Z')

describe('broadcast frequency limit', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prisma.broadcastDelivery.findMany.mockResolvedValue([])
  })

  it('queries recent non-canceled deliveries of non-service campaigns in one request', async () => {
    mocks.prisma.broadcastDelivery.findMany.mockResolvedValue([{ userId: 'u1' }])
    const ids = await findRecentPromoRecipientIds(['u1', 'u2'], now)
    expect(ids).toEqual(new Set(['u1']))
    expect(PROMO_FREQUENCY_DAYS).toBe(7)
    expect(mocks.prisma.broadcastDelivery.findMany).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.broadcastDelivery.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        userId: { in: ['u1', 'u2'] },
        createdAt: { gte: new Date('2026-11-28T12:00:00Z') },
        status: { not: 'CANCELED' },
        campaign: { service: false },
      },
    }))
  })

  it('removes users who got a promo recently and counts them as skipped', async () => {
    mocks.prisma.broadcastDelivery.findMany.mockResolvedValue([{ userId: 'u1' }])
    const result = await applyPromoFrequencyLimit([{ id: 'u1' }, { id: 'u2' }], { service: false, now })
    expect(result).toEqual({ users: [{ id: 'u2' }], skipped: 1 })
  })

  it('keeps everyone when the database finds no recent promo deliveries', async () => {
    const result = await applyPromoFrequencyLimit([{ id: 'u1' }], { service: false, now })
    expect(result).toEqual({ users: [{ id: 'u1' }], skipped: 0 })
  })

  it('does not query and returns everyone for service campaigns', async () => {
    const users = [{ id: 'u1' }, { id: 'u2' }]
    const result = await applyPromoFrequencyLimit(users, { service: true, now })
    expect(result).toEqual({ users, skipped: 0 })
    expect(mocks.prisma.broadcastDelivery.findMany).not.toHaveBeenCalled()
  })

  it('does not query for an empty audience', async () => {
    const result = await applyPromoFrequencyLimit([], { service: false, now })
    expect(result).toEqual({ users: [], skipped: 0 })
    expect(mocks.prisma.broadcastDelivery.findMany).not.toHaveBeenCalled()
  })
})
