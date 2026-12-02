import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  redemptions: vi.fn(),
  subscriptions: vi.fn(),
  notifyUser: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    trialPlanRedemption: { findMany: mocks.redemptions },
    subscription: { findMany: mocks.subscriptions },
  },
}))
vi.mock('@/lib/notifications', () => ({ notifyUser: mocks.notifyUser }))
vi.mock('@/lib/app-url', () => ({ getAppUrl: () => 'https://app.test' }))

import { reconcileOnboardingNotifications } from './onboarding-notifications'

const now = new Date('2026-12-02T12:00:00.000Z')
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3600_000)

function redemption(ageHours: number, overrides: { connected?: Date | null } = {}) {
  const at = hoursAgo(ageHours)
  return {
    id: 'red-1',
    userId: 'user-1',
    planId: 'plan-1',
    createdAt: at,
    payment: { subscriptionProvisionedAt: at },
    user: { vpnFirstConnectedAt: overrides.connected ?? null },
  }
}

describe('onboarding connect reminders', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.notifyUser.mockResolvedValue({ telegram: 'sent', email: 'sent' })
    mocks.subscriptions.mockResolvedValue([
      { userId: 'user-1', planId: 'plan-1', expireAt: new Date(now.getTime() + 2 * 86400_000) },
    ])
  })

  it('sends the 1-hour reminder to a user who has not connected', async () => {
    mocks.redemptions.mockResolvedValue([redemption(1.5)])

    const result = await reconcileOnboardingNotifications({ now })

    expect(result).toEqual({ connectReminders: 1, trialEnding: 0, trialDiscounts: 0 })
    expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
    const input = mocks.notifyUser.mock.calls[0]?.[0]
    expect(input).toMatchObject({
      userId: 'user-1',
      type: 'BONUS_GRANTED',
      dedupeKey: 'onboarding:connect-1h:red-1',
      title: 'Вы ещё не подключили VPN',
      actionHref: '/dashboard/subscription',
      actionLabel: 'Подключить',
      telegramBotButtons: [
        { label: '🔌 Подключить', data: 'avp:connect' },
        { label: '🛟 Не получается — написать в поддержку', data: 'avp:sup:new' },
      ],
    })
    expect(input?.telegramText).toContain('Вы ещё не подключили VPN')
    expect(input?.emailHtml).toContain('https://app.test/dashboard/subscription')
  })

  it('sends the 24-hour reminder only inside its window', async () => {
    mocks.redemptions.mockResolvedValue([redemption(25)])
    await reconcileOnboardingNotifications({ now })
    expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
    expect(mocks.notifyUser.mock.calls[0]?.[0].dedupeKey).toBe('onboarding:connect-24h:red-1')

    mocks.notifyUser.mockClear()
    mocks.redemptions.mockResolvedValue([redemption(31)])
    await reconcileOnboardingNotifications({ now })
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('skips reminders once the user has connected', async () => {
    mocks.redemptions.mockResolvedValue([redemption(2, { connected: hoursAgo(1) })])
    await reconcileOnboardingNotifications({ now })
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('does not send stale reminders after downtime', async () => {
    mocks.redemptions.mockResolvedValue([redemption(7)])
    await reconcileOnboardingNotifications({ now })
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('skips reminders when the trial subscription is no longer active', async () => {
    mocks.redemptions.mockResolvedValue([redemption(2)])
    mocks.subscriptions.mockResolvedValue([
      { userId: 'user-1', planId: 'plan-1', expireAt: hoursAgo(1) },
    ])
    await reconcileOnboardingNotifications({ now })
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('skips trials that were not provisioned', async () => {
    mocks.redemptions.mockResolvedValue([])
    await reconcileOnboardingNotifications({ now, batchSize: 10 })
    const args = mocks.redemptions.mock.calls[0]?.[0]
    expect(args?.where.payment).toEqual({ subscriptionProvisionedAt: { not: null } })
    expect(args?.where.createdAt).toEqual({ gte: new Date(now.getTime() - 7 * 86400_000) })
    expect(args?.take).toBe(10)
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })
})
