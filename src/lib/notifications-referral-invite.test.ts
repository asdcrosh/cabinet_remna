import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  paymentFindUnique: vi.fn(),
  paymentCount: vi.fn(),
  userFindUnique: vi.fn(),
  notificationLogCreateMany: vi.fn(),
  notificationLogUpdateMany: vi.fn(),
  userNotificationCreateMany: vi.fn(),
  createAdminNotification: vi.fn(),
  recordPaymentEvent: vi.fn(),
  sendBroadcastBotMessage: vi.fn(),
  enabled: vi.fn(),
  settings: vi.fn(),
}))

vi.mock('./prisma', () => ({
  prisma: {
    payment: { findUnique: mocks.paymentFindUnique, count: mocks.paymentCount },
    user: { findUnique: mocks.userFindUnique },
    notificationLog: { createMany: mocks.notificationLogCreateMany, updateMany: mocks.notificationLogUpdateMany },
    userNotification: { createMany: mocks.userNotificationCreateMany },
  },
}))
vi.mock('./admin-notifications', () => ({ createAdminNotification: mocks.createAdminNotification }))
vi.mock('./payment-events', () => ({ recordPaymentEvent: mocks.recordPaymentEvent }))
vi.mock('./app-url', () => ({ getAppUrl: () => 'https://cabinet.example.test' }))
vi.mock('./branding', () => ({ getBrandName: () => 'Cabinet' }))
vi.mock('./email-template', () => ({ renderActionEmail: () => '<p>Email</p>' }))
vi.mock('./remnawave', () => ({ remnawave: {} }))
vi.mock('./miniapp/broadcast-notify', () => ({ sendBroadcastBotMessage: mocks.sendBroadcastBotMessage }))
vi.mock('./miniapp/support-notify', () => ({ sendSupportReplyBotMessage: vi.fn() }))
vi.mock('./push', () => ({ sendPushToUser: vi.fn() }))
vi.mock('./feature-flags', () => ({ isFeatureEnabled: mocks.enabled }))
vi.mock('./referral-settings', () => ({ getEffectiveReferralSettings: mocks.settings }))

import { notifyPaymentSucceeded } from './notifications'

function payment(over: Record<string, unknown> = {}) {
  return {
    id: 'payment-1',
    userId: 'user-1',
    purchaseType: 'PLAN',
    amountKopecks: 29900,
    provider: 'LOCAL',
    providerStatus: 'succeeded',
    externalPaymentId: null,
    promoCodeSnapshot: null,
    planSnapshot: null,
    deviceLimit: 1,
    createdAt: new Date('2026-12-02T10:00:00.000Z'),
    paidAt: new Date('2026-12-02T10:00:00.000Z'),
    user: { id: 'user-1', name: 'Иван', email: 'user@example.test', telegramUsername: null, remnawaveUsername: null },
    plan: { name: 'Месяц', durationDays: 30, unlimitedDuration: false, trafficLimitGb: null, deviceLimit: 1, unlimitedDevices: false },
    subscription: { startAt: new Date('2026-12-02T10:00:00.000Z'), expireAt: new Date('2027-01-01T10:00:00.000Z'), deviceLimit: 1 },
    ...over,
  }
}

function sentBotMessage() {
  return mocks.sendBroadcastBotMessage.mock.calls[0]?.[1] as { text: string; buttons: Array<{ label: string; data?: string; url?: string }> } | undefined
}

describe('payment success: invite a friend', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.TELEGRAM_BOT_TOKEN = 'test-token'
    mocks.paymentCount.mockResolvedValue(0)
    mocks.userFindUnique.mockResolvedValue({
      id: 'user-1', email: 'user@example.test', emailVerifiedAt: null, name: 'Иван', telegramId: 123n,
    })
    mocks.notificationLogCreateMany.mockResolvedValue({ count: 1 })
    mocks.userNotificationCreateMany.mockResolvedValue({ count: 1 })
    mocks.sendBroadcastBotMessage.mockResolvedValue(true)
    mocks.enabled.mockResolvedValue(true)
    mocks.settings.mockResolvedValue({ referrerBonusDays: 30 })
  })

  it('adds the invite line and button for a paid plan', async () => {
    mocks.paymentFindUnique.mockResolvedValue(payment())
    await notifyPaymentSucceeded('payment-1')
    const sent = sentBotMessage()
    expect(sent?.text).toContain('Пригласите друга — получите 30 дней.')
    expect(sent?.buttons).toContainEqual({ label: '🤝 Пригласить друга', data: 'avp:referrals' })
    expect(sent?.buttons[0]).toEqual({ label: '🔑 Открыть подписку', data: 'avp:subscription' })
  })

  it('uses the configured number of days', async () => {
    mocks.settings.mockResolvedValue({ referrerBonusDays: 21 })
    mocks.paymentFindUnique.mockResolvedValue(payment())
    await notifyPaymentSucceeded('payment-1')
    expect(sentBotMessage()?.text).toContain('Пригласите друга — получите 21 день.')
  })

  it('does not add the invite line when the reward is 0 days', async () => {
    mocks.settings.mockResolvedValue({ referrerBonusDays: 0 })
    mocks.paymentFindUnique.mockResolvedValue(payment())
    await notifyPaymentSucceeded('payment-1')
    expect(mocks.sendBroadcastBotMessage).not.toHaveBeenCalled()
    expect(mocks.userNotificationCreateMany).toHaveBeenCalled()
  })

  it('does not add the invite for a 0 RUB trial payment', async () => {
    mocks.paymentFindUnique.mockResolvedValue(payment({ amountKopecks: 0 }))
    await notifyPaymentSucceeded('payment-1')
    expect(mocks.sendBroadcastBotMessage).not.toHaveBeenCalled()
    expect(mocks.enabled).not.toHaveBeenCalled()
  })

  it('does not add the invite when the feature is off', async () => {
    mocks.enabled.mockResolvedValue(false)
    mocks.paymentFindUnique.mockResolvedValue(payment())
    await notifyPaymentSucceeded('payment-1')
    expect(mocks.sendBroadcastBotMessage).not.toHaveBeenCalled()
  })

  it('still sends the payment message when the invite lookup fails', async () => {
    mocks.settings.mockRejectedValue(new Error('db down'))
    mocks.paymentFindUnique.mockResolvedValue(payment())
    await notifyPaymentSucceeded('payment-1')
    expect(mocks.userNotificationCreateMany).toHaveBeenCalled()
    expect(mocks.recordPaymentEvent).toHaveBeenCalledWith(expect.objectContaining({ stage: 'NOTIFICATION' }))
  })
})
