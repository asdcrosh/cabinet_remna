import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    subscription: { findFirst: vi.fn() },
    payment: { count: vi.fn() },
    user: { count: vi.fn() },
  },
}))

vi.mock('./prisma', () => ({ prisma: mocks.prisma }))

import { countPayingUsers, getPayingStatus, isPayingSubscription } from './paying-user'

const now = new Date('2026-12-01T12:00:00Z')
const future = new Date('2026-12-20T00:00:00Z')

describe('isPayingSubscription', () => {
  it('counts an active paid subscription with a real payment', () => {
    expect(isPayingSubscription({ accessType: 'PAID', status: 'ACTIVE', expireAt: future, hasPaidPayment: true }, now)).toBe(true)
  })

  it('does not count a trial without payments', () => {
    expect(isPayingSubscription({ accessType: 'PAID', status: 'ACTIVE', expireAt: future, hasPaidPayment: false }, now)).toBe(false)
  })

  it('does not count free and test access', () => {
    expect(isPayingSubscription({ accessType: 'FREE', status: 'ACTIVE', expireAt: future, hasPaidPayment: true }, now)).toBe(false)
    expect(isPayingSubscription({ accessType: 'TEST', status: 'ACTIVE', expireAt: future, hasPaidPayment: true }, now)).toBe(false)
  })

  it('does not count expired or disabled subscriptions', () => {
    expect(isPayingSubscription({ accessType: 'PAID', status: 'ACTIVE', expireAt: new Date('2026-11-30T00:00:00Z'), hasPaidPayment: true }, now)).toBe(false)
    expect(isPayingSubscription({ accessType: 'PAID', status: 'DISABLED', expireAt: future, hasPaidPayment: true }, now)).toBe(false)
  })

  it('counts LIMITED as active', () => {
    expect(isPayingSubscription({ accessType: 'PAID', status: 'LIMITED', expireAt: future, hasPaidPayment: true }, now)).toBe(true)
  })
})

describe('getPayingStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('returns not paying for a user without active subscriptions', async () => {
    mocks.prisma.subscription.findFirst.mockResolvedValue(null)
    mocks.prisma.payment.count.mockResolvedValue(3)

    await expect(getPayingStatus('user-1', now)).resolves.toEqual({
      paying: false,
      accessType: null,
      subscriptionId: null,
    })
    expect(mocks.prisma.subscription.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { userId: 'user-1', status: { in: ['ACTIVE', 'LIMITED'] }, expireAt: { gt: now } },
      orderBy: { expireAt: 'desc' },
    }))
  })

  it('returns paying for an active paid subscription with a succeeded payment', async () => {
    mocks.prisma.subscription.findFirst.mockResolvedValue({
      id: 'sub-1', accessType: 'PAID', status: 'ACTIVE', expireAt: future,
    })
    mocks.prisma.payment.count.mockResolvedValue(1)

    await expect(getPayingStatus('user-1', now)).resolves.toEqual({
      paying: true,
      accessType: 'PAID',
      subscriptionId: 'sub-1',
    })
    expect(mocks.prisma.payment.count).toHaveBeenCalledWith({
      where: { userId: 'user-1', status: 'SUCCEEDED', amountKopecks: { gt: 0 } },
    })
  })

  it('does not count free access even with past payments', async () => {
    mocks.prisma.subscription.findFirst.mockResolvedValue({
      id: 'sub-2', accessType: 'FREE', status: 'ACTIVE', expireAt: future,
    })
    mocks.prisma.payment.count.mockResolvedValue(2)

    await expect(getPayingStatus('user-1', now)).resolves.toEqual({
      paying: false,
      accessType: 'FREE',
      subscriptionId: 'sub-2',
    })
  })
})

describe('countPayingUsers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('counts customers with a real payment and an active paid subscription in one query', async () => {
    mocks.prisma.user.count.mockResolvedValue(7)

    await expect(countPayingUsers(now)).resolves.toBe(7)

    expect(mocks.prisma.user.count).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.user.count).toHaveBeenCalledWith({
      where: {
        role: 'USER',
        payments: { some: { status: 'SUCCEEDED', amountKopecks: { gt: 0 } } },
        subscriptions: {
          some: { accessType: 'PAID', status: { in: ['ACTIVE', 'LIMITED'] }, expireAt: { gt: now } },
        },
      },
    })
  })
})
