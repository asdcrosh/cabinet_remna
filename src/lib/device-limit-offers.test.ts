import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    subscription: { findMany: vi.fn() },
    device: { count: vi.fn() },
    userNotification: { findMany: vi.fn() },
    notificationLog: { findMany: vi.fn() },
  },
  sync: vi.fn(),
  notify: vi.fn(),
  logError: vi.fn(),
}))

vi.mock('./prisma', () => ({ prisma: mocks.prisma }))
vi.mock('./remnawave', () => ({
  hasRemnawaveUserReference: (user: { remnawaveUuid?: string }) => Boolean(user.remnawaveUuid),
  remnawaveUserReference: (user: { remnawaveUuid?: string }) => ({ uuid: user.remnawaveUuid }),
}))
vi.mock('./remnawave-device-sync', () => ({ syncLocalDevicesFromRemnawave: mocks.sync }))
vi.mock('./notifications', () => ({ notifyDeviceLimitReached: mocks.notify }))
vi.mock('./logger', () => ({ logError: mocks.logError, logInfo: vi.fn(), logWarn: vi.fn() }))

import { deviceLimitOfferDedupeKey, reconcileDeviceLimitOffers } from './device-limit-offers'

const now = new Date('2026-12-04T12:00:00.000Z')
const days = (n: number) => new Date(now.getTime() + n * 86_400_000)

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sub-1',
    userId: 'user-1',
    planId: 'plan-1',
    accessType: 'PAID',
    status: 'ACTIVE',
    expireAt: days(20),
    deviceLimit: 2,
    rewardDeviceSlots: 0,
    rewardDeviceExpireAt: null,
    user: { id: 'user-1', remnawaveUuid: 'rw-1' },
    plan: {
      deviceAddonEnabled: true,
      unlimitedDevices: false,
      deviceLimit: 2,
      maxDeviceLimit: 5,
      extraDevicePriceKopecks: 15_000,
      durationDays: 30,
    },
    ...overrides,
  }
}

describe('deviceLimitOfferDedupeKey', () => {
  it('is bound to the subscription and its paid period', () => {
    expect(deviceLimitOfferDedupeKey('sub-1', days(20))).toBe(`device-full:sub-1:${days(20).toISOString()}`)
  })
})

describe('reconcileDeviceLimitOffers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prisma.subscription.findMany.mockResolvedValue([row()])
    mocks.prisma.userNotification.findMany.mockResolvedValue([])
    mocks.prisma.notificationLog.findMany.mockResolvedValue([])
    mocks.prisma.device.count.mockResolvedValue(2)
    mocks.sync.mockResolvedValue(undefined)
    mocks.notify.mockResolvedValue(undefined)
  })

  it('selects candidates in the database', async () => {
    await reconcileDeviceLimitOffers({ now })
    expect(mocks.prisma.subscription.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: { in: ['ACTIVE', 'LIMITED'] },
        accessType: 'PAID',
        expireAt: { gt: days(3) },
        plan: { deviceAddonEnabled: true },
        deviceLimit: { not: null },
      }),
      include: { user: true, plan: true },
    }))
  })

  it('offers one more device when all paid slots are taken', async () => {
    const result = await reconcileDeviceLimitOffers({ now })
    expect(mocks.sync).toHaveBeenCalledWith({ localUserId: 'user-1', reference: { uuid: 'rw-1' } })
    expect(mocks.prisma.device.count).toHaveBeenCalledWith({ where: { userId: 'user-1' } })
    expect(mocks.notify).toHaveBeenCalledWith({
      userId: 'user-1',
      subscriptionId: 'sub-1',
      expireAt: days(20),
      deviceCount: 2,
      deviceLimit: 2,
      priceKopecks: 10_000,
    })
    expect(result).toEqual({ checked: 1, offered: 1, failed: 0, nextAfterId: null })
  })

  it('stays silent while a slot is free', async () => {
    mocks.prisma.device.count.mockResolvedValue(1)
    const result = await reconcileDeviceLimitOffers({ now })
    expect(mocks.notify).not.toHaveBeenCalled()
    expect(result).toEqual({ checked: 1, offered: 0, failed: 0, nextAfterId: null })
  })

  it.each([
    ['free access', { accessType: 'FREE' }],
    ['plan without add-on', { plan: { ...row().plan, deviceAddonEnabled: false } }],
    ['limit at max', { deviceLimit: 5, plan: { ...row().plan, maxDeviceLimit: 5 } }],
    ['active roulette device', { rewardDeviceSlots: 1, rewardDeviceExpireAt: days(2) }],
  ])('skips %s without calling Remnawave', async (_name, overrides) => {
    mocks.prisma.subscription.findMany.mockResolvedValue([row(overrides)])
    const result = await reconcileDeviceLimitOffers({ now })
    expect(mocks.sync).not.toHaveBeenCalled()
    expect(mocks.notify).not.toHaveBeenCalled()
    expect(result.offered).toBe(0)
  })

  it('drops already offered subscriptions before syncing', async () => {
    const key = `DEVICE_LIMIT_REACHED:${deviceLimitOfferDedupeKey('sub-1', days(20))}`
    mocks.prisma.userNotification.findMany.mockResolvedValue([{ dedupeKey: key }])
    const result = await reconcileDeviceLimitOffers({ now })
    expect(mocks.prisma.userNotification.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { dedupeKey: { in: [key] } },
    }))
    expect(mocks.sync).not.toHaveBeenCalled()
    expect(result).toEqual({ checked: 0, offered: 0, failed: 0, nextAfterId: null })
  })

  it('also honours a delivery log row', async () => {
    const key = `DEVICE_LIMIT_REACHED:${deviceLimitOfferDedupeKey('sub-1', days(20))}`
    mocks.prisma.notificationLog.findMany.mockResolvedValue([{ dedupeKey: key }])
    await reconcileDeviceLimitOffers({ now })
    expect(mocks.sync).not.toHaveBeenCalled()
  })

  it('offers again after renewal because the period key changes', async () => {
    const oldKey = `DEVICE_LIMIT_REACHED:${deviceLimitOfferDedupeKey('sub-1', days(2))}`
    mocks.prisma.userNotification.findMany.mockResolvedValue([{ dedupeKey: oldKey }])
    const result = await reconcileDeviceLimitOffers({ now })
    expect(mocks.notify).toHaveBeenCalledTimes(1)
    expect(result.offered).toBe(1)
  })

  it('skips users without a Remnawave reference', async () => {
    mocks.prisma.subscription.findMany.mockResolvedValue([row({ user: { id: 'user-1' } })])
    const result = await reconcileDeviceLimitOffers({ now })
    expect(mocks.sync).not.toHaveBeenCalled()
    expect(mocks.notify).not.toHaveBeenCalled()
    expect(result.failed).toBe(0)
  })

  it('does not decide on stale data when sync fails, and continues', async () => {
    mocks.prisma.subscription.findMany.mockResolvedValue([
      row(),
      row({ id: 'sub-2', userId: 'user-2', user: { id: 'user-2', remnawaveUuid: 'rw-2' } }),
    ])
    mocks.sync.mockRejectedValueOnce(new Error('remnawave down'))
    const result = await reconcileDeviceLimitOffers({ now })
    expect(mocks.logError).toHaveBeenCalledWith('device_limit_offers.sync_failed', expect.any(Error), expect.anything())
    expect(mocks.notify).toHaveBeenCalledTimes(1)
    expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ subscriptionId: 'sub-2' }))
    expect(result).toEqual({ checked: 2, offered: 1, failed: 1, nextAfterId: null })
  })

  it('limits syncs per pass with batchSize applied after filtering', async () => {
    mocks.prisma.subscription.findMany.mockResolvedValue([
      row({ id: 'sub-0', userId: 'user-0', accessType: 'FREE' }),
      row({ id: 'sub-1' }),
      row({ id: 'sub-2', userId: 'user-2', user: { id: 'user-2', remnawaveUuid: 'rw-2' } }),
      row({ id: 'sub-3', userId: 'user-3', user: { id: 'user-3', remnawaveUuid: 'rw-3' } }),
    ])
    const result = await reconcileDeviceLimitOffers({ now, batchSize: 2 })
    expect(mocks.sync).toHaveBeenCalledTimes(2)
    expect(result.checked).toBe(2)
  })

  const ref = (id: string) => row({ id, userId: `u-${id}`, user: { id: `u-${id}`, remnawaveUuid: `rw-${id}` } })
  const syncedIds = () => mocks.sync.mock.calls.map((call) => call[0].localUserId)

  it('rotates through all subscriptions with a cursor and wraps around', async () => {
    mocks.prisma.subscription.findMany.mockResolvedValue([ref('a'), ref('b'), ref('c')])
    const first = await reconcileDeviceLimitOffers({ now, batchSize: 2 })
    expect(syncedIds()).toEqual(['u-a', 'u-b'])
    expect(first.nextAfterId).toBe('b')
    mocks.sync.mockClear()
    const second = await reconcileDeviceLimitOffers({ now, batchSize: 2, afterId: 'b' })
    expect(syncedIds()).toEqual(['u-c', 'u-a'])
    expect(second.nextAfterId).toBe('a')
  })

  it('does not spend a batch slot on a user without a Remnawave reference', async () => {
    mocks.prisma.subscription.findMany.mockResolvedValue([row({ id: 'a', user: { id: 'user-1' } }), ref('b')])
    await reconcileDeviceLimitOffers({ now, batchSize: 1 })
    expect(syncedIds()).toEqual(['u-b'])
  })

  it('stops when asked', async () => {
    mocks.prisma.subscription.findMany.mockResolvedValue([
      row(),
      row({ id: 'sub-2', userId: 'user-2', user: { id: 'user-2', remnawaveUuid: 'rw-2' } }),
    ])
    let calls = 0
    await reconcileDeviceLimitOffers({ now, shouldStop: () => calls++ >= 1 })
    expect(mocks.sync).toHaveBeenCalledTimes(1)
  })
})
