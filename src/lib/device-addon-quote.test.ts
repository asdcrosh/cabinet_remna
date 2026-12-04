import { beforeEach, describe, expect, it, vi } from 'vitest'

const { findFirst } = vi.hoisted(() => ({ findFirst: vi.fn() }))
vi.mock('./prisma', () => ({ prisma: { subscription: { findFirst } } }))

import { getDeviceAddonQuote, quoteDeviceAddon, type DeviceAddonQuoteSubscription } from './device-addon-quote'

const now = new Date('2026-12-04T12:00:00.000Z')
const day = 24 * 60 * 60 * 1000

function subscription(overrides: Partial<DeviceAddonQuoteSubscription> = {}, plan: Partial<DeviceAddonQuoteSubscription['plan'] & object> = {}): DeviceAddonQuoteSubscription {
  return {
    id: 'sub-1',
    planId: 'plan-1',
    accessType: 'PAID',
    status: 'ACTIVE',
    expireAt: new Date(now.getTime() + 15 * day),
    deviceLimit: 2,
    rewardDeviceSlots: 0,
    rewardDeviceExpireAt: null,
    plan: {
      deviceAddonEnabled: true,
      unlimitedDevices: false,
      deviceLimit: 2,
      maxDeviceLimit: 10,
      extraDevicePriceKopecks: 10000,
      durationDays: 30,
      ...plan,
    },
    ...overrides,
  }
}

describe('quoteDeviceAddon', () => {
  it('prices up to five options prorated to the remaining days', () => {
    const quote = quoteDeviceAddon(subscription(), now)
    expect(quote).toMatchObject({ planId: 'plan-1', subscriptionId: 'sub-1', currentLimit: 2, maxLimit: 10 })
    expect(quote?.expireAt).toBe(new Date(now.getTime() + 15 * day).toISOString())
    expect(quote?.options[0]).toEqual({ targetLimit: 3, priceKopecks: 5000 })
    expect(quote?.options.map((o) => o.targetLimit)).toEqual([3, 4, 5, 6, 7])
  })

  it('caps options at the maximum limit', () => {
    const quote = quoteDeviceAddon(subscription({ deviceLimit: 9 }), now)
    expect(quote?.options.map((o) => o.targetLimit)).toEqual([10])
  })

  it('returns null when the add-on cannot be sold', () => {
    expect(quoteDeviceAddon(subscription({ accessType: 'FREE' }), now)).toBeNull()
    expect(quoteDeviceAddon(subscription({}, { deviceAddonEnabled: false }), now)).toBeNull()
    expect(quoteDeviceAddon(subscription({}, { extraDevicePriceKopecks: 0 }), now)).toBeNull()
    expect(quoteDeviceAddon(subscription({ deviceLimit: 10 }), now)).toBeNull()
    expect(quoteDeviceAddon(subscription({ status: 'EXPIRED' }), now)).toBeNull()
    expect(quoteDeviceAddon(subscription({ expireAt: now }), now)).toBeNull()
    expect(quoteDeviceAddon(subscription({ expireAt: new Date(now.getTime() - day) }), now)).toBeNull()
  })

  it('does not count the temporary roulette device in the paid limit', () => {
    const quote = quoteDeviceAddon(subscription({ rewardDeviceSlots: 1, rewardDeviceExpireAt: new Date(now.getTime() + 2 * day) }), now)
    expect(quote?.currentLimit).toBe(2)
    expect(quote?.options[0]?.targetLimit).toBe(3)
  })
})

describe('getDeviceAddonQuote', () => {
  beforeEach(() => findFirst.mockReset())

  it('uses the active subscription with the latest expiry', async () => {
    findFirst.mockResolvedValue(subscription())
    const quote = await getDeviceAddonQuote('user-1', now)
    expect(quote?.options).toHaveLength(5)
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: 'user-1', status: { in: ['ACTIVE', 'LIMITED'] }, expireAt: { gt: now } },
      orderBy: { expireAt: 'desc' },
      include: { plan: true },
    }))
  })

  it('returns null without a subscription', async () => {
    findFirst.mockResolvedValue(null)
    expect(await getDeviceAddonQuote('user-1', now)).toBeNull()
  })
})
