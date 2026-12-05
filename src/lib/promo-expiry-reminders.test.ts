import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    promoCodeReminder: {
      updateMany: vi.fn(), createMany: vi.fn(), findUnique: vi.fn(),
    },
    promoCode: { findMany: vi.fn() },
    user: { findMany: vi.fn(), findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
  send: vi.fn(),
  resolve: vi.fn(),
  mark: vi.fn(),
}))
vi.mock('./prisma', () => ({ prisma: mocks.prisma }))
vi.mock('./notifications', () => ({ sendPromoReminderExternal: mocks.send }))
vi.mock('./promo-reminder-checkout', () => ({
  promoReminderRecipients: () => ({}),
  resolvePromoReminderCheckout: mocks.resolve,
}))
vi.mock('./push', () => ({ sendPushToUser: vi.fn() }))
vi.mock('./telegram-blocked', () => ({ markTelegramBlocked: mocks.mark }))

import { reconcilePromoExpiryReminders } from './promo-expiry-reminders'

const now = new Date('2026-12-07T10:00:00Z')

function userRow(telegramBlockedAt: Date | null) {
  return {
    telegramId: 123n,
    telegramBlockedAt,
    email: 'user@example.test',
    emailVerifiedAt: new Date('2026-01-01'),
    notificationPreference: null,
    mobileSessions: [],
  }
}

describe('promo expiry reminders and blocked Telegram', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.TELEGRAM_BOT_TOKEN = 'telegram-token'
    process.env.EMAIL_VERIFICATION_WEBHOOK_URL = 'https://mail.example.test/send'
    mocks.prisma.promoCodeReminder.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.promoCodeReminder.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.promoCodeReminder.findUnique.mockResolvedValue({
      status: 'PENDING', channel: 'APP', nextAttemptAt: now,
    })
    mocks.prisma.promoCode.findMany
      .mockResolvedValueOnce([{ id: 'promo-1', audience: 'ALL', allowedEmails: [] }])
      .mockResolvedValue([])
    mocks.prisma.user.findMany
      .mockResolvedValueOnce([{ id: 'user-1' }])
      .mockResolvedValue([])
    mocks.resolve.mockResolvedValue({ code: 'PROMO', discountPercent: 25, renewalOnly: false, expiresAt: new Date('2026-12-08T10:00:00Z') })
    mocks.send.mockResolvedValue('sent')
  })

  it('reminds a user who blocked the bot by email only', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(userRow(new Date('2026-12-01')))

    await reconcilePromoExpiryReminders({ now })

    expect(mocks.send).toHaveBeenCalledTimes(1)
    expect(mocks.send).toHaveBeenCalledWith({ channel: 'EMAIL', email: 'user@example.test' }, expect.anything())
    expect(mocks.mark).not.toHaveBeenCalled()
  })

  it('marks the user blocked when Telegram is unavailable', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue(userRow(null))
    mocks.send.mockImplementation(async (recipient: { channel: string }) =>
      recipient.channel === 'TELEGRAM' ? 'unavailable' : 'sent')

    await reconcilePromoExpiryReminders({ now })

    expect(mocks.mark).toHaveBeenCalledWith('user-1')
    expect(mocks.send).toHaveBeenCalledWith({ channel: 'EMAIL', email: 'user@example.test' }, expect.anything())
  })
})
