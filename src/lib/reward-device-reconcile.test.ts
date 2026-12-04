import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    subscription: { findMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    device: { count: vi.fn() },
    userNotification: { findMany: vi.fn() },
    notificationLog: { findMany: vi.fn() },
  },
  remnawave: { updateUser: vi.fn() },
  trim: vi.fn(),
  notifyEnding: vi.fn(),
  notifyEnded: vi.fn(),
  logError: vi.fn(),
}))

vi.mock('./distributed-lock', () => ({
  withDistributedLock: async (_key: string, task: () => Promise<unknown>) => ({ acquired: true, value: await task() }),
}))
vi.mock('./prisma', () => ({ prisma: mocks.prisma }))
const { RemnawaveError } = vi.hoisted(() => ({
  RemnawaveError: class RemnawaveError extends Error {
    constructor(public status: number, public body: unknown, message: string) {
      super(message)
    }
  },
}))

vi.mock('./remnawave', () => ({
  RemnawaveError,
  remnawave: mocks.remnawave,
  hasRemnawaveUserReference: (user: { remnawaveUuid?: string }) => Boolean(user.remnawaveUuid),
  remnawaveUserReference: (user: { remnawaveUuid?: string }) => ({ uuid: user.remnawaveUuid }),
}))
vi.mock('./hwid-device-limit', () => ({ trimUserDevicesToLimit: mocks.trim }))
vi.mock('./notifications', () => ({
  notifyRewardDeviceEnding: mocks.notifyEnding,
  notifyRewardDeviceEnded: mocks.notifyEnded,
}))
vi.mock('./logger', () => ({ logError: mocks.logError, logInfo: vi.fn(), logWarn: vi.fn() }))

import { reconcileRewardDeviceSlots } from './reward-device-reconcile'

const now = new Date('2026-12-04T12:00:00.000Z')
const hours = (n: number) => new Date(now.getTime() + n * 3600_000)

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sub-1',
    userId: 'user-1',
    status: 'ACTIVE',
    expireAt: hours(24 * 20),
    deviceLimit: 3,
    rewardDeviceSlots: 1,
    rewardDeviceExpireAt: hours(-1),
    user: { id: 'user-1', remnawaveUuid: 'rw-1' },
    plan: { durationDays: 30, extraDevicePriceKopecks: 15_000, maxDeviceLimit: 10, deviceAddonEnabled: true },
    ...overrides,
  }
}

function setRows(warn: unknown[], expiry: unknown[]) {
  mocks.prisma.subscription.findMany.mockImplementation(async (args: { where: { rewardDeviceExpireAt?: { gt?: Date } } }) =>
    args.where.rewardDeviceExpireAt?.gt ? warn : expiry)
  mocks.prisma.subscription.findUnique.mockImplementation(async () => expiry[0] ?? null)
}

describe('reconcileRewardDeviceSlots', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.prisma.subscription.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.subscription.findFirst.mockResolvedValue(null)
    mocks.prisma.device.count.mockResolvedValue(0)
    mocks.prisma.userNotification.findMany.mockResolvedValue([])
    mocks.prisma.notificationLog.findMany.mockResolvedValue([])
    mocks.remnawave.updateUser.mockResolvedValue({})
    mocks.trim.mockResolvedValue({ total: 0, removed: 0 })
  })

  it('warns once with the price when the reward ends in 30 hours', async () => {
    const expireAt = hours(30)
    setRows([row({ rewardDeviceExpireAt: expireAt })], [])
    mocks.prisma.device.count.mockResolvedValue(4)

    const result = await reconcileRewardDeviceSlots({ now })

    expect(result).toEqual({ warned: 1, ended: 0 })
    expect(mocks.notifyEnding).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1', subscriptionId: 'sub-1', rewardExpireAt: expireAt, hasExtraDevices: true,
      priceKopecks: expect.any(Number),
    }))
    expect(mocks.notifyEnding.mock.calls[0]![0].priceKopecks).toBeGreaterThan(0)
  })

  it('skips rows already warned for this expiry and moves on to the next ones', async () => {
    const warnedAt = hours(30)
    const freshAt = hours(40)
    setRows([
      row({ id: 'sub-warned', userId: 'user-w', rewardDeviceExpireAt: warnedAt }),
      row({ id: 'sub-fresh', userId: 'user-f', rewardDeviceExpireAt: freshAt }),
    ], [])
    mocks.prisma.userNotification.findMany.mockResolvedValue([
      { userId: 'user-w', dedupeKey: `BONUS_GRANTED:reward-device:ending:sub-warned:${warnedAt.toISOString()}` },
    ])

    const result = await reconcileRewardDeviceSlots({ now, batchSize: 1 })

    expect(result).toEqual({ warned: 1, ended: 0 })
    expect(mocks.notifyEnding).toHaveBeenCalledTimes(1)
    expect(mocks.notifyEnding).toHaveBeenCalledWith(expect.objectContaining({ subscriptionId: 'sub-fresh' }))
  })

  it('does not flag extra devices when the user is within the paid limit', async () => {
    setRows([row({ rewardDeviceExpireAt: hours(30) })], [])
    mocks.prisma.device.count.mockResolvedValue(3)
    await reconcileRewardDeviceSlots({ now })
    expect(mocks.notifyEnding).toHaveBeenCalledWith(expect.objectContaining({ hasExtraDevices: false }))
  })

  it('looks only 48 hours ahead', async () => {
    setRows([], [])
    await reconcileRewardDeviceSlots({ now })
    const warnWhere = mocks.prisma.subscription.findMany.mock.calls
      .map((c) => c[0].where).find((w) => w.rewardDeviceExpireAt?.gt)
    expect(warnWhere.rewardDeviceExpireAt).toEqual({ gt: now, lte: hours(48) })
  })

  it('does not warn when the reward ends together with the subscription', async () => {
    const subEnd = hours(30)
    setRows([
      row({ id: 'sub-capped', expireAt: subEnd, rewardDeviceExpireAt: subEnd }),
      row({ id: 'sub-after', expireAt: hours(20), rewardDeviceExpireAt: hours(30) }),
    ], [])

    const result = await reconcileRewardDeviceSlots({ now })

    expect(result).toEqual({ warned: 0, ended: 0 })
    expect(mocks.notifyEnding).not.toHaveBeenCalled()
  })

  it('sends the paid limit to Remnawave, then trims, clears and notifies on expiry', async () => {
    const expired = row()
    setRows([], [expired])

    const result = await reconcileRewardDeviceSlots({ now })

    expect(result).toEqual({ warned: 0, ended: 1 })
    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith({ uuid: 'rw-1' }, { hwidDeviceLimit: 3 })
    expect(mocks.prisma.subscription.updateMany).toHaveBeenCalledWith({
      where: { id: 'sub-1', rewardDeviceSlots: 1, rewardDeviceExpireAt: expired.rewardDeviceExpireAt },
      data: { rewardDeviceSlots: 0, rewardDeviceExpireAt: null },
    })
    expect(mocks.trim).toHaveBeenCalledWith({ localUserId: 'user-1', deviceLimit: 3 })
    expect(mocks.notifyEnded).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1', subscriptionId: 'sub-1', rewardExpireAt: expired.rewardDeviceExpireAt,
    }))
    const order = [
      mocks.remnawave.updateUser.mock.invocationCallOrder[0]!,
      mocks.trim.mock.invocationCallOrder[0]!,
      mocks.prisma.subscription.updateMany.mock.invocationCallOrder[0]!,
      mocks.notifyEnded.mock.invocationCallOrder[0]!,
    ]
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('sends the new paid limit when an add-on was bought during the reward', async () => {
    setRows([], [row({ deviceLimit: 4 })])
    await reconcileRewardDeviceSlots({ now })
    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith({ uuid: 'rw-1' }, { hwidDeviceLimit: 4 })
    expect(mocks.trim).toHaveBeenCalledWith({ localUserId: 'user-1', deviceLimit: 4 })
  })

  it('only clears the fields when the subscription already ended', async () => {
    setRows([], [row({ status: 'EXPIRED', expireAt: hours(-5) })])

    const result = await reconcileRewardDeviceSlots({ now })

    expect(result).toEqual({ warned: 0, ended: 0 })
    expect(mocks.prisma.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { rewardDeviceSlots: 0, rewardDeviceExpireAt: null },
    }))
    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith({ uuid: 'rw-1' }, { hwidDeviceLimit: 3 })
    expect(mocks.remnawave.updateUser.mock.invocationCallOrder[0]!)
      .toBeLessThan(mocks.prisma.subscription.updateMany.mock.invocationCallOrder[0]!)
    expect(mocks.trim).not.toHaveBeenCalled()
    expect(mocks.notifyEnded).not.toHaveBeenCalled()
  })

  it('still clears an ended subscription when the Remnawave user is gone', async () => {
    setRows([], [row({ status: 'EXPIRED', expireAt: hours(-5) })])
    mocks.remnawave.updateUser.mockRejectedValue(new RemnawaveError(404, null, 'not found'))

    await expect(reconcileRewardDeviceSlots({ now })).resolves.toEqual({ warned: 0, ended: 0 })

    expect(mocks.prisma.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { rewardDeviceSlots: 0, rewardDeviceExpireAt: null },
    }))
    expect(mocks.logError).toHaveBeenCalledWith('reward_device.inactive_reset_failed', expect.any(Error), expect.any(Object))
    expect(mocks.notifyEnded).not.toHaveBeenCalled()
  })

  it('keeps the fields of an ended subscription when the Remnawave reset fails for another reason', async () => {
    setRows([], [row({ status: 'EXPIRED', expireAt: hours(-5) })])
    mocks.remnawave.updateUser.mockRejectedValue(new RemnawaveError(503, null, 'rw down'))

    await expect(reconcileRewardDeviceSlots({ now })).resolves.toEqual({ warned: 0, ended: 0 })

    expect(mocks.prisma.subscription.updateMany).not.toHaveBeenCalled()
    expect(mocks.logError).toHaveBeenCalledWith('reward_device.inactive_reset_failed', expect.any(Error), expect.any(Object))
  })

  it('does not overwrite Remnawave from an ended row when the user has another active subscription', async () => {
    setRows([], [row({ status: 'EXPIRED', expireAt: hours(-5) })])
    mocks.prisma.subscription.findFirst.mockResolvedValue({ id: 'sub-2' })

    await reconcileRewardDeviceSlots({ now })

    expect(mocks.prisma.subscription.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        userId: 'user-1',
        id: { not: 'sub-1' },
        status: { in: ['ACTIVE', 'LIMITED'] },
        expireAt: { gt: now },
      }),
    }))
    expect(mocks.remnawave.updateUser).not.toHaveBeenCalled()
    expect(mocks.prisma.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { rewardDeviceSlots: 0, rewardDeviceExpireAt: null },
    }))
  })

  it('clears an active row without trim or message when the Remnawave user is gone', async () => {
    setRows([], [row()])
    mocks.remnawave.updateUser.mockRejectedValue(new RemnawaveError(404, null, 'not found'))

    const result = await reconcileRewardDeviceSlots({ now })

    expect(result).toEqual({ warned: 0, ended: 0 })
    expect(mocks.prisma.subscription.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { rewardDeviceSlots: 0, rewardDeviceExpireAt: null },
    }))
    expect(mocks.trim).not.toHaveBeenCalled()
    expect(mocks.notifyEnded).not.toHaveBeenCalled()
    expect(mocks.logError).toHaveBeenCalledWith('reward_device.remnawave_user_missing', expect.any(Error), expect.any(Object))
  })

  it('leaves the fields untouched and logs when Remnawave fails', async () => {
    setRows([], [row()])
    mocks.remnawave.updateUser.mockRejectedValue(new Error('rw down'))

    const result = await reconcileRewardDeviceSlots({ now })

    expect(result).toEqual({ warned: 0, ended: 0 })
    expect(mocks.prisma.subscription.updateMany).not.toHaveBeenCalled()
    expect(mocks.trim).not.toHaveBeenCalled()
    expect(mocks.notifyEnded).not.toHaveBeenCalled()
    expect(mocks.logError).toHaveBeenCalledWith('reward_device.expiry_failed', expect.any(Error), expect.any(Object))
  })

  it('does not notify when a newer grant replaced the reward', async () => {
    setRows([], [row()])
    mocks.prisma.subscription.updateMany.mockResolvedValue({ count: 0 })
    const result = await reconcileRewardDeviceSlots({ now })
    expect(result).toEqual({ warned: 0, ended: 0 })
    expect(mocks.notifyEnded).not.toHaveBeenCalled()
  })

  it('keeps the fields for a retry when the trim fails', async () => {
    setRows([], [row()])
    mocks.trim.mockRejectedValue(new Error('trim failed'))
    const result = await reconcileRewardDeviceSlots({ now })
    expect(result.ended).toBe(0)
    expect(mocks.logError).toHaveBeenCalledWith('reward_device.trim_failed', expect.any(Error), expect.any(Object))
    expect(mocks.prisma.subscription.updateMany).not.toHaveBeenCalled()
    expect(mocks.notifyEnded).not.toHaveBeenCalled()
  })

  it('sends the message without a price when the plan has no add-on price', async () => {
    setRows([], [row({ plan: { durationDays: 30, extraDevicePriceKopecks: 0, maxDeviceLimit: 10, deviceAddonEnabled: true } })])
    await reconcileRewardDeviceSlots({ now })
    expect(mocks.notifyEnded).toHaveBeenCalledWith(expect.objectContaining({ priceKopecks: null }))
  })
})
