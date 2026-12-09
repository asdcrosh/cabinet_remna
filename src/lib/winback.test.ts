import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  subFindMany: vi.fn(),
  paymentCount: vi.fn(),
  notifFindFirst: vi.fn(),
  logFindFirst: vi.fn(),
  notifyUser: vi.fn(),
  grantNextPurchaseDiscount: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    subscription: { findMany: mocks.subFindMany },
    payment: { count: mocks.paymentCount },
    userNotification: { findFirst: mocks.notifFindFirst },
    notificationLog: { findFirst: mocks.logFindFirst },
  },
}))

vi.mock('@/lib/notifications', () => ({ notifyUser: mocks.notifyUser }))
vi.mock('@/lib/user-discounts', () => ({ grantNextPurchaseDiscount: mocks.grantNextPurchaseDiscount }))
vi.mock('@/lib/app-url', () => ({ getAppUrl: () => 'https://example.test' }))

import { reconcileWinbackNotifications } from './winback'

const NOW = new Date('2026-12-09T12:00:00Z')
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000)

describe('reconcileWinbackNotifications', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.paymentCount.mockResolvedValue(0)
    mocks.notifFindFirst.mockResolvedValue(null)
    mocks.logFindFirst.mockResolvedValue(null)
    mocks.notifyUser.mockResolvedValue(undefined)
    mocks.grantNextPurchaseDiscount.mockResolvedValue({ applied: true })
  })

  it('sends day-7 reminder without granting discount', async () => {
    mocks.subFindMany.mockResolvedValue([
      { id: 'sub-7', userId: 'u-7', expireAt: daysAgo(8) },
    ])

    const res = await reconcileWinbackNotifications({ now: NOW })
    expect(res).toEqual({ checked: 1, day7Sent: 1, day25Sent: 0 })
    expect(mocks.grantNextPurchaseDiscount).not.toHaveBeenCalled()
    expect(mocks.notifyUser).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u-7',
      dedupeKey: 'winback:day7:sub-7',
    }))
  })

  it('grants 20% discount for 72h and sends day-25 offer', async () => {
    mocks.subFindMany.mockResolvedValue([
      { id: 'sub-25', userId: 'u-25', expireAt: daysAgo(27) },
    ])

    const res = await reconcileWinbackNotifications({ now: NOW })
    expect(res).toEqual({ checked: 1, day7Sent: 0, day25Sent: 1 })
    expect(mocks.grantNextPurchaseDiscount).toHaveBeenCalledWith({
      userId: 'u-25',
      percent: 20,
      expiresAt: new Date('2026-12-12T12:00:00Z'),
    }, NOW)
    expect(mocks.notifyUser).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u-25',
      dedupeKey: 'winback:day25:sub-25',
      type: 'BONUS_GRANTED',
    }))
  })

  it('skips users who already notified or paid after expiry', async () => {
    mocks.subFindMany.mockResolvedValue([
      { id: 'sub-dup', userId: 'u-dup', expireAt: daysAgo(9) },
      { id: 'sub-paid', userId: 'u-paid', expireAt: daysAgo(26) },
    ])
    mocks.notifFindFirst.mockResolvedValueOnce({ id: 'n-1' })
    mocks.paymentCount.mockResolvedValueOnce(0).mockResolvedValueOnce(1)

    const res = await reconcileWinbackNotifications({ now: NOW })
    expect(res).toEqual({ checked: 2, day7Sent: 0, day25Sent: 0 })
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })
})
