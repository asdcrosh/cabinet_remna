import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const prisma = {
    user: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    notificationLog: {
      createMany: vi.fn(),
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    userNotification: {
      createMany: vi.fn(),
    },
    supportTicket: {
      findUnique: vi.fn(),
    },
    payment: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
    plan: { findUnique: vi.fn() },
    promoCode: { findUnique: vi.fn() },
    supportMessage: {
      findUnique: vi.fn(),
    },
  }

  return { prisma }
})

const botReplyMock = vi.hoisted(() => ({ sendSupportReplyBotMessage: vi.fn(async () => false) }))
const broadcastBotMock = vi.hoisted(() => ({ sendBroadcastBotMessage: vi.fn(async () => false) }))

vi.mock('./prisma', () => ({ prisma: mocks.prisma }))
vi.mock('./app-url', () => ({ getAppUrl: () => 'https://cabinet.example.test' }))
vi.mock('./branding', () => ({ getBrandName: () => 'Cabinet' }))
const emailMock = vi.hoisted(() => ({ renderActionEmail: vi.fn((_input: unknown) => '<p>Email</p>') }))
const promoMock = vi.hoisted(() => ({ validate: vi.fn() }))
const sideEffectMocks = vi.hoisted(() => ({
  createAdminNotification: vi.fn(),
  recordPaymentEvent: vi.fn(),
}))

vi.mock('./email-template', () => emailMock)
vi.mock('./admin-notifications', () => ({ createAdminNotification: sideEffectMocks.createAdminNotification }))
vi.mock('./payment-events', () => ({ recordPaymentEvent: sideEffectMocks.recordPaymentEvent }))
vi.mock('./promo-codes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./promo-codes')>()),
  validatePromoCodeForPlan: promoMock.validate,
}))
vi.mock('./miniapp/support-notify', () => botReplyMock)
vi.mock('./miniapp/broadcast-notify', () => broadcastBotMock)

import {
  notifyPaymentCanceled,
  notifySubscriptionExpiring,
  notifySubscriptionTerminated,
  notifySupportReply,
  notifyUser,
  notifyWhitelistAddonExpiring,
  notifyAbandonedCheckoutReminder,
  notifyRewardDeviceEnding,
  notifyRewardDeviceEnded,
  notifyDeviceLimitReached,
  notifyWhitelistRewardEnded,
  notifyPaymentStuck,
  notifyTrafficLimit,
} from './notifications'
import { deviceLimitOfferDedupeKey } from './device-limit-offers'

describe('notifyUser', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.TELEGRAM_BOT_TOKEN = 'telegram-token'
    process.env.EMAIL_VERIFICATION_WEBHOOK_URL = 'https://mail.example.test/send'
    process.env.EMAIL_VERIFICATION_WEBHOOK_SECRET = 'mail-secret'
    global.fetch = vi.fn(async () => new Response('{}', { status: 200 })) as typeof fetch
    mocks.prisma.notificationLog.findUnique.mockResolvedValue({ status: 'SENT' })
    mocks.prisma.notificationLog.updateMany.mockResolvedValue({ count: 1 })
  })

  it('sends verified users Telegram and email notifications once per channel', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })

    const result = await notifyUser({
      userId: 'user-1',
      type: 'PAYMENT_SUCCESS',
      dedupeKey: 'payment-1',
      title: 'Оплата прошла',
      body: 'Оплата прошла',
      telegramText: '<b>Оплата прошла</b>',
      emailSubject: 'Оплата прошла',
      emailText: 'Оплата прошла',
      emailHtml: '<p>Оплата прошла</p>',
    })

    expect(result).toEqual({ telegram: 'sent', email: 'sent' })
    expect(mocks.prisma.userNotification.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: 'user-1',
          type: 'PAYMENT_SUCCESS',
          title: 'Оплата прошла',
        }),
      })
    )
    expect(mocks.prisma.notificationLog.createMany).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenCalledWith(
      'https://api.telegram.org/bottelegram-token/sendMessage',
      expect.objectContaining({ method: 'POST' })
    )
    expect(fetch).toHaveBeenCalledWith(
      'https://mail.example.test/send',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ Authorization: 'Bearer mail-secret' }),
      })
    )
  })

  it('skips email for users without verified email', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: null,
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })

    const result = await notifyUser({
      userId: 'user-1',
      type: 'SUPPORT_REPLY',
      dedupeKey: 'message-1',
      title: 'Ответ поддержки',
      body: 'Ответ поддержки',
      telegramText: 'Ответ поддержки',
      emailSubject: 'Ответ поддержки',
      emailText: 'Ответ поддержки',
      emailHtml: '<p>Ответ поддержки</p>',
    })

    expect(result).toEqual({ telegram: 'sent', email: 'skipped' })
    expect(mocks.prisma.notificationLog.createMany).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('delivers broadcast with bot button through the miniapp bot', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: null,
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })
    broadcastBotMock.sendBroadcastBotMessage.mockClear().mockResolvedValue(true)

    const result = await notifyUser({
      userId: 'user-1',
      type: 'BROADCAST',
      dedupeKey: 'broadcast-bot-1',
      title: 'Акция',
      body: 'Акция',
      telegramText: 'Скидка 20% до конца недели',
      telegramBotButton: { label: '💎 Выбрать тариф', data: 'avp:plans' },
    })

    expect(result).toEqual({ telegram: 'sent', email: 'skipped' })
    expect(broadcastBotMock.sendBroadcastBotMessage).toHaveBeenCalledWith(123, {
      text: 'Скидка 20% до конца недели',
      imageUrl: undefined,
      imageFileId: undefined,
      buttons: [{ label: '💎 Выбрать тариф', data: 'avp:plans' }],
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('passes several bot buttons in order and falls back to the first url button', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: null,
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })
    broadcastBotMock.sendBroadcastBotMessage.mockClear().mockResolvedValue(true)
    const buttons = [
      { label: 'Подключиться', data: 'avp:connect' },
      { label: 'Поддержка', data: 'avp:sup:new' },
    ]

    await notifyUser({
      userId: 'user-1', type: 'BROADCAST', dedupeKey: 'broadcast-bot-multi',
      title: 'Привет', body: 'Привет', telegramText: 'Привет', telegramBotButtons: buttons,
    })

    expect(broadcastBotMock.sendBroadcastBotMessage).toHaveBeenCalledWith(123, expect.objectContaining({ buttons }))

    broadcastBotMock.sendBroadcastBotMessage.mockClear().mockResolvedValue(false)
    vi.mocked(fetch).mockClear()
    await notifyUser({
      userId: 'user-1', type: 'BROADCAST', dedupeKey: 'broadcast-bot-multi-2',
      title: 'Привет', body: 'Привет', telegramText: 'Привет',
      telegramBotButtons: [...buttons, { label: 'Сайт', url: 'https://example.test/x' }],
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    const body = JSON.parse(String((vi.mocked(fetch).mock.calls[0]![1] as RequestInit).body))
    expect(JSON.stringify(body)).toContain('https://example.test/x')
  })

  it('falls back to the legacy bot when the rich broadcast fails', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: null,
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })
    broadcastBotMock.sendBroadcastBotMessage.mockClear().mockResolvedValue(false)

    const result = await notifyUser({
      userId: 'user-1',
      type: 'BROADCAST',
      dedupeKey: 'broadcast-bot-2',
      title: 'Акция',
      body: 'Акция',
      telegramText: 'Скидка 20% до конца недели',
      telegramBotButton: { label: '💎 Выбрать тариф', data: 'avp:plans' },
    })

    expect(result).toEqual({ telegram: 'sent', email: 'skipped' })
    expect(broadcastBotMock.sendBroadcastBotMessage).toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledWith(
      'https://api.telegram.org/bottelegram-token/sendMessage',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('honors disabled user notification channels', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: 123n,
      notificationPreference: {
        inAppEnabled: false,
        telegramEnabled: false,
        emailEnabled: false,
        broadcastsEnabled: true,
      },
    })

    const result = await notifyUser({
      userId: 'user-1',
      type: 'SUPPORT_REPLY',
      dedupeKey: 'support-disabled',
      title: 'Ответ поддержки',
      body: 'Ответ поддержки',
      telegramText: 'Ответ поддержки',
      emailSubject: 'Ответ поддержки',
      emailText: 'Ответ поддержки',
      emailHtml: '<p>Ответ поддержки</p>',
    })

    expect(result).toEqual({ telegram: 'skipped', email: 'skipped' })
    expect(mocks.prisma.userNotification.createMany).not.toHaveBeenCalled()
    expect(mocks.prisma.notificationLog.createMany).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('suppresses broadcasts while keeping important notification channels enabled', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: 123n,
      notificationPreference: {
        inAppEnabled: true,
        telegramEnabled: true,
        emailEnabled: true,
        broadcastsEnabled: false,
      },
    })

    const result = await notifyUser({
      userId: 'user-1',
      type: 'BROADCAST',
      dedupeKey: 'broadcast-disabled',
      title: 'Новость',
      body: 'Новость',
      telegramText: 'Новость',
      emailSubject: 'Новость',
      emailText: 'Новость',
      emailHtml: '<p>Новость</p>',
    })

    expect(result).toEqual({ telegram: 'skipped', email: 'skipped' })
    expect(mocks.prisma.userNotification.createMany).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('logs delivery errors without throwing', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: null,
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.notificationLog.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })
    global.fetch = vi.fn(async () => new Response('bad token', { status: 401 })) as typeof fetch

    const result = await notifyUser({
      userId: 'user-1',
      type: 'PAYMENT_FAILED',
      dedupeKey: 'payment-1',
      title: 'Платёж отменён',
      body: 'Платёж отменён',
      telegramText: 'Платёж отменён',
    })

    expect(result).toEqual({ telegram: 'failed', email: 'skipped' })
    expect(mocks.prisma.notificationLog.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'FAILED', error: expect.stringContaining('Telegram failed') }) })
    )
  })

  it('does not send Telegram to a user who blocked the bot', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: 123n,
      telegramBlockedAt: new Date(),
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })

    const result = await notifyUser({
      userId: 'user-1',
      type: 'PAYMENT_SUCCESS',
      dedupeKey: 'payment-1',
      title: 'Оплата прошла',
      body: 'Оплата прошла',
      telegramText: '<b>Оплата прошла</b>',
      emailSubject: 'Оплата прошла',
      emailText: 'Оплата прошла',
      emailHtml: '<p>Оплата прошла</p>',
      emailDeliveryMode: 'fallback',
    })

    expect(result).toEqual({ telegram: 'skipped', email: 'sent' })
    expect(mocks.prisma.userNotification.createMany).toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining('api.telegram.org'), expect.anything())
  })

  it('marks the user blocked when Telegram answers 403', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: null,
      name: 'User',
      telegramId: 123n,
      telegramBlockedAt: null,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.user.updateMany.mockResolvedValue({ count: 1 })
    global.fetch = vi.fn(async () => new Response('Forbidden: bot was blocked by the user', { status: 403 })) as typeof fetch

    const result = await notifyUser({
      userId: 'user-1',
      type: 'PAYMENT_FAILED',
      dedupeKey: 'payment-1',
      title: 'Платёж отменён',
      body: 'Платёж отменён',
      telegramText: 'Платёж отменён',
    })

    expect(result.telegram).toBe('failed')
    expect(mocks.prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'user-1', telegramBlockedAt: null },
      data: { telegramBlockedAt: expect.any(Date) },
    })
  })

  it('does not mark on network failure', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: null,
      name: 'User',
      telegramId: 123n,
      telegramBlockedAt: null,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })
    global.fetch = vi.fn(async () => { throw new Error('fetch failed') }) as typeof fetch

    const result = await notifyUser({
      userId: 'user-1',
      type: 'PAYMENT_FAILED',
      dedupeKey: 'payment-1',
      title: 'Платёж отменён',
      body: 'Платёж отменён',
      telegramText: 'Платёж отменён',
    })

    expect(result.telegram).toBe('unknown')
    expect(mocks.prisma.user.updateMany).not.toHaveBeenCalled()
  })

  it('keeps an ambiguous network result as unknown and does not resend it', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: null,
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 })
    mocks.prisma.notificationLog.findUnique.mockResolvedValue({ status: 'UNKNOWN' })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })
    global.fetch = vi.fn(async () => { throw new TypeError('fetch failed') }) as typeof fetch

    const input = {
      userId: 'user-1',
      type: 'PAYMENT_FAILED' as const,
      dedupeKey: 'payment-network-1',
      title: 'Платёж отменён',
      body: 'Платёж отменён',
      telegramText: 'Платёж отменён',
    }
    await expect(notifyUser(input)).resolves.toEqual({ telegram: 'unknown', email: 'skipped' })
    await expect(notifyUser(input)).resolves.toEqual({ telegram: 'unknown', email: 'skipped' })

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.notificationLog.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'UNKNOWN', error: 'fetch failed' }) })
    )
  })

  it('sends Telegram photo notifications with inline action button', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: null,
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })

    const result = await notifyUser({
      userId: 'user-1',
      type: 'BROADCAST',
      dedupeKey: 'broadcast-1',
      title: 'Новость',
      body: 'Новость',
      telegramText: '<b>Новость</b>',
      telegramImageUrl: 'https://cdn.example.test/image.jpg',
      telegramActionUrl: 'https://cabinet.example.test/dashboard/plans',
      telegramActionLabel: 'Выбрать тариф',
    })

    expect(result).toEqual({ telegram: 'sent', email: 'skipped' })
    expect(fetch).toHaveBeenCalledWith(
      'https://api.telegram.org/bottelegram-token/sendPhoto',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"photo":"https://cdn.example.test/image.jpg"'),
      })
    )
    const request = (fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as { body: string } | undefined
    expect(request).toBeDefined()
    if (!request) throw new Error('Expected Telegram request')
    const payload = JSON.parse(request.body)
    expect(payload).toEqual(
      expect.objectContaining({
        chat_id: '123',
        caption: '<b>Новость</b>',
        reply_markup: { inline_keyboard: [[{ text: 'Выбрать тариф', url: 'https://cabinet.example.test/dashboard/plans' }]] },
      })
    )
  })

  it('quietly skips duplicate channel notifications', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 0 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 0 })

    const result = await notifyUser({
      userId: 'user-1',
      type: 'SUBSCRIPTION_EXPIRING',
      dedupeKey: 'subscription-expiring:subscription-1:3d',
      title: 'Подписка скоро закончится',
      body: 'Подписка скоро закончится',
      telegramText: 'Подписка скоро закончится',
      emailSubject: 'Подписка скоро закончится',
      emailText: 'Подписка скоро закончится',
      emailHtml: '<p>Подписка скоро закончится</p>',
    })

    expect(result).toEqual({ telegram: 'duplicate', email: 'duplicate' })
    expect(mocks.prisma.notificationLog.createMany).toHaveBeenCalledTimes(2)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('warns about whitelist add-on expiry in the cabinet and Telegram', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })

    await notifyWhitelistAddonExpiring({
      userId: 'user-1',
      subscriptionId: 'subscription-1',
      expireAt: new Date('2026-08-26T12:00:00.000Z'),
    })

    expect(mocks.prisma.userNotification.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: 'WHITELIST_ADDON_EXPIRING',
          title: 'Расширенный доступ скоро закончится',
          body: expect.stringContaining('не потерять доступ к безграничному интернету'),
          actionHref: '/dashboard?whitelistAddon=renew',
          actionLabel: 'Продлить БС',
        }),
      })
    )
    expect(mocks.prisma.notificationLog.createMany).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(
      'https://api.telegram.org/bottelegram-token/sendMessage',
      expect.objectContaining({ body: expect.stringContaining('Продлить БС') })
    )
  })

  it('warns in the cabinet and Telegram before the grace period ends', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })

    await notifySubscriptionExpiring({
      userId: 'user-1',
      subscriptionId: 'subscription-1',
      expireAt: new Date('2026-08-25T12:00:00.000Z'),
      stage: 'grace_1d',
      planId: 'plan-1',
      planName: 'Стандарт',
    })

    expect(mocks.prisma.userNotification.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          type: 'SUBSCRIPTION_EXPIRING',
          title: 'Льготный период закончится через сутки',
          body: expect.stringContaining('сохранить устройства и настройки'),
          actionHref: '/dashboard/plans?intent=renew',
          actionLabel: 'Продлить',
        }),
      })
    )
    expect(fetch).toHaveBeenCalledWith(
      'https://api.telegram.org/bottelegram-token/sendMessage',
      expect.objectContaining({ body: expect.stringContaining('Льготный период закончится через сутки') })
    )
    expect(broadcastBotMock.sendBroadcastBotMessage).toHaveBeenCalledWith(123, expect.objectContaining({
      buttons: expect.arrayContaining([{ label: '💎 Продлить подписку', data: 'avp:pay:plan-1' }]),
    }))
  })

  it('lets the user check a delayed payment and contact support in the bot', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({ id: 'pay-1', userId: 'user-1', amountKopecks: 29_900,
      provider: 'YOOKASSA', providerStatus: 'succeeded', externalPaymentId: 'external-1',
      plan: { name: 'Стандарт' }, user: { name: 'User', email: 'user@example.test', telegramUsername: null } })
    mocks.prisma.user.findUnique.mockResolvedValue({ id: 'user-1', telegramId: 123n, email: null, name: 'User' })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })
    await notifyPaymentStuck('pay-1')
    expect(broadcastBotMock.sendBroadcastBotMessage).toHaveBeenCalledWith(123, expect.objectContaining({
      buttons: [{ label: '💳 Проверить платежи', data: 'avp:billing' },
        { label: '🛟 Написать в поддержку', data: 'avp:sup:new' }],
    }))
  })

  it('opens subscription and plans from the traffic warning', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ id: 'user-1', telegramId: 123n, email: null, name: 'User' })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })
    await notifyTrafficLimit({ userId: 'user-1', subscriptionId: 'sub-1', stage: '95',
      usedBytes: 95n, limitBytes: 100n })
    expect(broadcastBotMock.sendBroadcastBotMessage).toHaveBeenCalledWith(123, expect.objectContaining({
      buttons: [{ label: '📊 Моя подписка', data: 'avp:subscription' },
        { label: '💎 Посмотреть тарифы', data: 'avp:plans' }],
    }))
  })

  it('sends Telegram action button as Web App when requested', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: null,
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })

    const result = await notifyUser({
      userId: 'user-1',
      type: 'BROADCAST',
      dedupeKey: 'broadcast-1',
      title: 'Рассылка',
      body: 'Сообщение',
      telegramText: 'Сообщение',
      telegramActionUrl: 'https://cabinet.example.test/dashboard/plans',
      telegramActionLabel: 'Выбрать тариф',
      telegramActionOpenInTelegram: true,
      inApp: false,
    })

    expect(result.telegram).toBe('sent')
    expect(fetch).toHaveBeenCalledWith(
      'https://api.telegram.org/bottelegram-token/sendMessage',
      expect.objectContaining({
        body: expect.stringContaining('"web_app":{"url":"https://cabinet.example.test/dashboard/plans"}'),
      })
    )
    const request = (fetch as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as { body: string } | undefined
    expect(request).toBeDefined()
    if (!request) throw new Error('Expected Telegram request')
    const payload = JSON.parse(request.body)
    expect(payload.reply_markup.inline_keyboard[0][0]).toEqual({
      text: 'Выбрать тариф',
      web_app: { url: 'https://cabinet.example.test/dashboard/plans' },
    })
    expect(payload.reply_markup.inline_keyboard[0][0].url).toBeUndefined()
  })

  it('sends fallback email when Telegram is not linked', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: null,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })

    const result = await notifyUser({
      userId: 'user-1',
      type: 'PAYMENT_SUCCESS',
      dedupeKey: 'payment-1',
      title: 'Оплата прошла',
      body: 'Оплата прошла',
      telegramText: '<b>Оплата прошла</b>',
      emailSubject: 'Оплата прошла',
      emailText: 'Оплата прошла',
      emailHtml: '<p>Оплата прошла</p>',
      emailDeliveryMode: 'fallback',
    })

    expect(result).toEqual({ telegram: 'skipped', email: 'sent' })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(
      'https://mail.example.test/send',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('does not send fallback email when Telegram was delivered', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })

    const result = await notifyUser({
      userId: 'user-1',
      type: 'PAYMENT_SUCCESS',
      dedupeKey: 'payment-1',
      title: 'Оплата прошла',
      body: 'Оплата прошла',
      telegramText: '<b>Оплата прошла</b>',
      emailSubject: 'Оплата прошла',
      emailText: 'Оплата прошла',
      emailHtml: '<p>Оплата прошла</p>',
      emailDeliveryMode: 'fallback',
    })

    expect(result).toEqual({ telegram: 'sent', email: 'skipped' })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledWith(
      'https://api.telegram.org/bottelegram-token/sendMessage',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('sends an expired subscription message through all channels', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })
    const expireAt = new Date('2026-07-17T09:00:00.000Z')

    await notifySubscriptionExpiring({
      userId: 'user-1',
      subscriptionId: 'subscription-1',
      expireAt,
      stage: 'expired',
      planName: 'Стандарт',
    })

    expect(mocks.prisma.userNotification.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        title: 'Подписка закончилась',
        body: expect.stringContaining('Продлите её'),
        dedupeKey: expect.stringContaining(expireAt.toISOString()),
      }),
    }))
    expect(mocks.prisma.notificationLog.createMany).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('uses separate dedupe keys after a subscription renewal', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: null,
      name: 'User',
      telegramId: null,
    })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })

    await notifySubscriptionExpiring({
      userId: 'user-1',
      subscriptionId: 'subscription-1',
      expireAt: new Date('2026-07-20T09:00:00.000Z'),
      stage: '3d',
    })
    await notifySubscriptionExpiring({
      userId: 'user-1',
      subscriptionId: 'subscription-1',
      expireAt: new Date('2026-08-20T09:00:00.000Z'),
      stage: '3d',
    })

    const firstCall = mocks.prisma.userNotification.createMany.mock.calls[0]
    const secondCall = mocks.prisma.userNotification.createMany.mock.calls[1]
    expect(firstCall).toBeDefined()
    expect(secondCall).toBeDefined()
    if (!firstCall || !secondCall) throw new Error('Expected two notifications')
    const first = firstCall[0].data.dedupeKey
    const second = secondCall[0].data.dedupeKey
    expect(first).not.toBe(second)
  })

  it('notifies the user when an administrator removes the subscription', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })

    await notifySubscriptionTerminated({
      userId: 'user-1',
      source: 'ADMIN_REQUEST',
      dedupeId: 'subscription:subscription-1',
    })

    expect(mocks.prisma.userNotification.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        type: 'SUBSCRIPTION_TERMINATED',
        dedupeKey: 'SUBSCRIPTION_TERMINATED:subscription-terminated:subscription:subscription-1',
        title: 'Подписка отключена администратором',
        actionHref: '/dashboard/support',
      }),
    }))
    expect(mocks.prisma.notificationLog.createMany).toHaveBeenCalledTimes(2)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('ответ поддержки ведёт сразу в обращение — в кабинете, письме и приложении', async () => {
    mocks.prisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket 1',
      subject: 'Проблема с подключением',
      userId: 'user-1',
      user: { name: 'User' },
    })
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: null,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })

    await notifySupportReply({ ticketId: 'ticket 1', messageId: 'message-1' })

    expect(mocks.prisma.userNotification.createMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        type: 'SUPPORT_REPLY',
        actionHref: '/dashboard/support?ticket=ticket%201',
      }),
    }))
    const emailCall = vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes('mail.example.test'))
    expect(String(emailCall?.[1]?.body)).toContain('https://cabinet.example.test/dashboard/support?ticket=ticket%201')
  })

  it('доставляет ответ поддержки в бот с текстом и не дублирует обычным сообщением', async () => {
    botReplyMock.sendSupportReplyBotMessage.mockClear().mockResolvedValue(true)
    mocks.prisma.supportTicket.findUnique.mockResolvedValue({
      id: 'ticket-1',
      subject: 'Проблема с подключением',
      userId: 'user-1',
      user: { name: 'User', telegramId: 777n, notificationPreference: { telegramEnabled: true } },
    })
    mocks.prisma.supportMessage.findUnique.mockResolvedValue({ body: 'Переподключитесь и проверьте снова.' })
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: 777n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })

    await notifySupportReply({ ticketId: 'ticket-1', messageId: 'message-1' })

    expect(botReplyMock.sendSupportReplyBotMessage).toHaveBeenCalledWith(777, {
      ticketId: 'ticket-1',
      subject: 'Проблема с подключением',
      excerpt: 'Переподключитесь и проверьте снова.',
    })
    const legacyTelegramCall = vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes('api.telegram.org'))
    expect(legacyTelegramCall).toBeUndefined()
  })
})

function inAppData() {
  const call = mocks.prisma.userNotification.createMany.mock.calls[0] as unknown as [{ data: Record<string, string> }]
  return call[0].data
}

describe('notifyPaymentCanceled', () => {
  const basePayment = {
    id: 'pay-1',
    userId: 'user-1',
    planId: 'plan-1',
    deviceLimit: 3,
    purchaseType: 'SUBSCRIPTION',
    origin: 'MANUAL',
    amountKopecks: 19900,
    createdAt: new Date('2026-12-03T10:00:00.000Z'),
    promoCodeId: null,
    promoCodeSnapshot: null,
    addonSnapshot: null,
    user: { id: 'user-1', name: 'User' },
    plan: { name: 'Стандарт' },
  }

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.APP_URL = 'https://cabinet.example.test'
    process.env.TELEGRAM_BOT_TOKEN = 'telegram-token'
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.test',
      emailVerifiedAt: new Date(),
      name: 'User',
      telegramId: 777n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.notificationLog.findUnique.mockResolvedValue({ status: 'SENT' })
    mocks.prisma.notificationLog.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.payment.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.payment.findFirst.mockResolvedValue(null)
    broadcastBotMock.sendBroadcastBotMessage.mockResolvedValue(true)
    global.fetch = vi.fn(async () => new Response('{}', { status: 200 })) as typeof fetch
  })

  it('для ручной оплаты тарифа шлёт сообщение с заказом, пятью кнопками и ссылкой на тот же заказ', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(basePayment)

    await notifyPaymentCanceled('pay-1')

    const [, message] = broadcastBotMock.sendBroadcastBotMessage.mock.calls[0] as unknown as [number, { text: string; buttons: unknown[] }]
    expect(message.text).toBe(
      '<b>Оплата не завершена</b>\nЗаказ «Стандарт», 3 устройства сохранён — можно оплатить в один шаг. Что помешало?'
    )
    expect(inAppData().body).toBe('Заказ «Стандарт», 3 устройства сохранён — можно оплатить в один шаг.')
    expect(message.buttons).toEqual([
      { label: '💳 Оплатить заново', data: 'avp:retry:pay-1' },
      { label: 'Дорого', data: 'avp:why:pay-1:exp' },
      { label: 'Нет подходящего способа оплаты', data: 'avp:why:pay-1:method' },
      { label: 'Ошибка при оплате', data: 'avp:why:pay-1:error' },
      { label: 'Передумал', data: 'avp:why:pay-1:no' },
    ])
    const inApp = inAppData()
    expect(inApp).toMatchObject({
      title: 'Оплата не завершена',
      actionHref: '/dashboard/plans?plan=plan-1&devices=3&checkout=1',
      actionLabel: 'Оплатить заново',
    })
    expect(inApp.dedupeKey).toContain('payment-canceled:pay-1')
  })

  it('в письме: кнопка на тот же заказ и четыре ссылки с причинами', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(basePayment)

    await notifyPaymentCanceled('pay-1')

    const input = emailMock.renderActionEmail.mock.calls[0]?.[0] as { ctaUrl: string; ctaLabel: string; links: Array<{ url: string }> }
    expect(input.ctaLabel).toBe('Оплатить заново')
    expect(input.ctaUrl).toBe('https://cabinet.example.test/dashboard/plans?plan=plan-1&devices=3&checkout=1')
    expect(input.links.map((link) => link.url)).toEqual(
      ['exp', 'method', 'error', 'no'].map(
        (code) => `https://cabinet.example.test/dashboard/payments/feedback?payment=pay-1&reason=${code}`
      )
    )
  })

  it('напоминание: текст, две кнопки, путь в приложении и ссылка в письме', async () => {
    await notifyAbandonedCheckoutReminder(basePayment)

    const [, message] = broadcastBotMock.sendBroadcastBotMessage.mock.calls[0] as unknown as [number, { text: string; buttons: unknown[] }]
    expect(message.text).toBe('<b>Заказ ещё ждёт вас</b>\nТариф «Стандарт» сохранён — оплатить можно в один шаг.')
    expect(message.buttons).toEqual([
      { label: '💳 Оплатить заново', data: 'avp:retry:pay-1' },
      { label: 'Передумал', data: 'avp:why:pay-1:no' },
    ])
    const inApp = inAppData()
    expect(inApp).toMatchObject({
      title: 'Заказ ещё ждёт вас',
      actionHref: '/dashboard/plans?plan=plan-1&devices=3&checkout=1',
    })
    expect(inApp.dedupeKey).toContain('abandoned-reminder:pay-1')
    const email = emailMock.renderActionEmail.mock.calls[0]?.[0] as { ctaUrl: string; links?: unknown }
    expect(email.ctaUrl).toBe('https://cabinet.example.test/dashboard/plans?plan=plan-1&devices=3&checkout=1')
    expect(email.links).toBeUndefined()
  })

  it('ставит abandonedAt один раз только для подходящей оплаты', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(basePayment)
    await notifyPaymentCanceled('pay-1')
    expect(mocks.prisma.payment.updateMany).toHaveBeenCalledWith({
      where: { id: 'pay-1', abandonedAt: null },
      data: { abandonedAt: expect.any(Date) },
    })

    mocks.prisma.payment.updateMany.mockClear()
    mocks.prisma.payment.findUnique.mockResolvedValue({ ...basePayment, origin: 'AUTO_RENEWAL' })
    await notifyPaymentCanceled('pay-1')
    expect(mocks.prisma.payment.updateMany).not.toHaveBeenCalled()
  })

  it('без числа устройств не пишет его и запятую; склоняет 1 и 5', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({ ...basePayment, deviceLimit: null })
    await notifyPaymentCanceled('pay-1')
    expect(inAppData().body)
      .toBe('Заказ «Стандарт» сохранён — можно оплатить в один шаг.')

    mocks.prisma.userNotification.createMany.mockClear()
    mocks.prisma.payment.findUnique.mockResolvedValue({ ...basePayment, deviceLimit: 1 })
    await notifyPaymentCanceled('pay-1')
    expect(inAppData().body).toContain('», 1 устройство сохранён')

    mocks.prisma.userNotification.createMany.mockClear()
    mocks.prisma.payment.findUnique.mockResolvedValue({ ...basePayment, deviceLimit: 5 })
    await notifyPaymentCanceled('pay-1')
    expect(inAppData().body).toContain('», 5 устройств сохранён')
  })

  it('если позже оплата прошла (отмена по причине «другая оплата завершена»), шлёт прежнее сообщение и не ставит abandonedAt', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(basePayment)
    mocks.prisma.payment.findFirst.mockResolvedValue({ id: 'pay-2' })

    await notifyPaymentCanceled('pay-1', 'Платёж отменён, потому что другая оплата уже завершена.')

    expect(mocks.prisma.payment.findFirst).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        status: 'SUCCEEDED',
        purchaseType: 'SUBSCRIPTION',
        amountKopecks: { gt: 0 },
        OR: [
          { paidAt: { gte: basePayment.createdAt } },
          { paidAt: null, createdAt: { gte: basePayment.createdAt } },
        ],
      },
      select: { id: true },
    })
    expect(mocks.prisma.payment.updateMany).not.toHaveBeenCalled()
    expect(broadcastBotMock.sendBroadcastBotMessage).not.toHaveBeenCalled()
    expect(inAppData()).toMatchObject({
      title: 'Платёж не завершён',
      body: 'Платёж отменён, потому что другая оплата уже завершена. Тариф Стандарт можно оплатить заново в кабинете.',
      actionHref: '/dashboard/plans?intent=renew',
    })
  })

  it('отмена, пришедшая после более поздней успешной оплаты, не считается брошенной', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(basePayment)
    mocks.prisma.payment.findFirst.mockResolvedValue({ id: 'pay-later' })

    await notifyPaymentCanceled('pay-1')

    expect(mocks.prisma.payment.updateMany).not.toHaveBeenCalled()
    expect(inAppData().title).toBe('Платёж не завершён')
  })

  it('без более поздней успешной оплаты отмена остаётся брошенной оплатой', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(basePayment)
    mocks.prisma.payment.findFirst.mockResolvedValue(null)

    await notifyPaymentCanceled('pay-1', 'Платёж отменён, потому что другая оплата уже завершена.')

    expect(mocks.prisma.payment.updateMany).toHaveBeenCalledTimes(1)
    expect(inAppData().title).toBe('Оплата не завершена')
  })

  it('автосписание получает прежнее сообщение', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({ ...basePayment, origin: 'AUTO_RENEWAL' })

    await notifyPaymentCanceled('pay-1')

    expect(broadcastBotMock.sendBroadcastBotMessage).not.toHaveBeenCalled()
    const inApp = inAppData()
    expect(inApp).toMatchObject({
      title: 'Платёж не завершён',
      body: 'Платёж отменён или не был завершён вовремя. Тариф Стандарт можно оплатить заново в кабинете.',
      actionHref: '/dashboard/plans?intent=renew',
    })
    expect(inAppData().actionHref).not.toContain('checkout')
  })

  it('использованный промокод не попадает в ссылку', async () => {
    const { PromoCodeError } = await import('./promo-codes')
    mocks.prisma.payment.findUnique.mockResolvedValue({
      ...basePayment,
      promoCodeSnapshot: { code: 'SAVE10' },
    })
    mocks.prisma.plan.findUnique.mockResolvedValue({ id: 'plan-1', priceKopecks: 19900, promoCodesEnabled: true })
    promoMock.validate.mockRejectedValue(new PromoCodeError('Промокод уже использован'))

    await notifyPaymentCanceled('pay-1')

    const inApp = inAppData()
    expect(inApp.actionHref).toBe('/dashboard/plans?plan=plan-1&devices=3&checkout=1')
  })

  it('действующий промокод и доп. белые списки остаются в ссылке', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      ...basePayment,
      promoCodeSnapshot: { code: 'SAVE10' },
    })
    mocks.prisma.plan.findUnique.mockResolvedValue({ id: 'plan-1', priceKopecks: 19900, promoCodesEnabled: true })
    promoMock.validate.mockResolvedValue({})

    await notifyPaymentCanceled('pay-1')

    const inApp = inAppData()
    expect(inApp.actionHref).toBe('/dashboard/plans?plan=plan-1&devices=3&checkout=1&promo=SAVE10')
  })

  it('админу и в события оплаты уходит прежнее', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(basePayment)
    await notifyPaymentCanceled('pay-1')
    expect(sideEffectMocks.createAdminNotification).toHaveBeenCalledWith(
      expect.objectContaining({ dedupeKey: 'admin:payment-canceled:pay-1', title: 'Платёж не завершён' })
    )
    expect(sideEffectMocks.recordPaymentEvent).toHaveBeenCalledWith(
      expect.objectContaining({ dedupeKey: 'notification-payment-canceled' })
    )
  })
})

describe('roulette reward ending notifications', () => {
  const rewardExpireAt = new Date('2026-12-08T12:00:00.000Z')

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.TELEGRAM_BOT_TOKEN = 'telegram-token'
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1', email: null, emailVerifiedAt: null, name: 'User', telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.notificationLog.findUnique.mockResolvedValue({ status: 'SENT' })
    mocks.prisma.notificationLog.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })
    broadcastBotMock.sendBroadcastBotMessage.mockResolvedValue(true as never)
  })

  it('warns two days ahead with the price, the extra-device line and a keep button', async () => {
    await notifyRewardDeviceEnding({
      userId: 'user-1', subscriptionId: 'sub-1', rewardExpireAt, priceKopecks: 15_000, hasExtraDevices: true,
    })
    const data = mocks.prisma.userNotification.createMany.mock.calls[0]![0].data
    expect(data).toEqual(expect.objectContaining({
      dedupeKey: `BONUS_GRANTED:reward-device:ending:sub-1:${rewardExpireAt.toISOString()}`,
      title: 'Дополнительное устройство скоро отключится',
      actionHref: '/dashboard',
      actionLabel: 'Оставить устройство',
    }))
    expect(data.title).not.toContain('2 дня')
    expect(data.body).toContain('Устройство из рулетки работает до')
    expect(data.body).toContain('Оставить его — 150 ₽ до конца подписки.')
    expect(data.body).toContain('Если не оставить, лишнее устройство отключится.')
    expect(broadcastBotMock.sendBroadcastBotMessage).toHaveBeenCalledWith(123, expect.objectContaining({
      buttons: [{ label: '📱 Оставить устройство', data: 'avp:devices' }],
    }))
  })

  it('omits the price and extra-device sentences when they do not apply', async () => {
    await notifyRewardDeviceEnding({
      userId: 'user-1', subscriptionId: 'sub-1', rewardExpireAt, priceKopecks: null, hasExtraDevices: false,
    })
    const data = mocks.prisma.userNotification.createMany.mock.calls[0]![0].data
    expect(data.body).not.toContain('Оставить его')
    expect(data.body).not.toContain('лишнее устройство')
    expect(data.actionHref).toBeUndefined()
    expect(data.actionLabel).toBeUndefined()
    expect(broadcastBotMock.sendBroadcastBotMessage).not.toHaveBeenCalled()
  })

  it('drops the keep button from the ended message when there is no price', async () => {
    await notifyRewardDeviceEnded({ userId: 'user-1', subscriptionId: 'sub-1', rewardExpireAt, priceKopecks: null })
    const data = mocks.prisma.userNotification.createMany.mock.calls[0]![0].data
    expect(data.body).toBe('Срок устройства из рулетки закончился.')
    expect(data.actionHref).toBeUndefined()
    expect(data.actionLabel).toBeUndefined()
    expect(broadcastBotMock.sendBroadcastBotMessage).not.toHaveBeenCalled()
  })

  it('tells that the device is off and offers to buy it back', async () => {
    await notifyRewardDeviceEnded({ userId: 'user-1', subscriptionId: 'sub-1', rewardExpireAt, priceKopecks: 15_000 })
    const data = mocks.prisma.userNotification.createMany.mock.calls[0]![0].data
    expect(data).toEqual(expect.objectContaining({
      dedupeKey: `BONUS_GRANTED:reward-device:ended:sub-1:${rewardExpireAt.toISOString()}`,
      title: 'Дополнительное устройство отключено',
      body: 'Срок устройства из рулетки закончился. Вернуть его можно за 150 ₽ до конца подписки.',
    }))
    expect(broadcastBotMock.sendBroadcastBotMessage).toHaveBeenCalledWith(123, expect.objectContaining({
      buttons: [{ label: '📱 Оставить устройство', data: 'avp:devices' }],
    }))
  })

  it('tells that roulette whitelists ended and links to the subscription', async () => {
    await notifyWhitelistRewardEnded({ userId: 'user-1', subscriptionId: 'sub-1', expireAt: rewardExpireAt })
    const data = mocks.prisma.userNotification.createMany.mock.calls[0]![0].data
    expect(data).toEqual(expect.objectContaining({
      dedupeKey: `BONUS_GRANTED:whitelist-reward:ended:sub-1:${rewardExpireAt.toISOString()}`,
      title: 'Белые списки закончились',
      body: 'Подключить их снова можно в подписке.',
      actionHref: '/dashboard?whitelistAddon=renew',
    }))
    expect(broadcastBotMock.sendBroadcastBotMessage).toHaveBeenCalledWith(123, expect.objectContaining({
      buttons: [{ label: '🔑 Открыть подписку', data: 'avp:subscription' }],
    }))
  })
})

describe('device limit reached notification', () => {
  const expireAt = new Date('2026-12-24T12:00:00.000Z')

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.TELEGRAM_BOT_TOKEN = 'telegram-token'
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1', email: null, emailVerifiedAt: null, name: 'User', telegramId: 123n,
    })
    mocks.prisma.notificationLog.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.notificationLog.findUnique.mockResolvedValue({ status: 'SENT' })
    mocks.prisma.notificationLog.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.userNotification.createMany.mockResolvedValue({ count: 1 })
    broadcastBotMock.sendBroadcastBotMessage.mockResolvedValue(true as never)
  })

  it('tells that all slots are taken and offers one more with the price and a bot button', async () => {
    await notifyDeviceLimitReached({
      userId: 'user-1', subscriptionId: 'sub-1', expireAt, deviceCount: 2, deviceLimit: 2, priceKopecks: 5_000,
    })
    const data = mocks.prisma.userNotification.createMany.mock.calls[0]![0].data
    expect(data).toEqual(expect.objectContaining({
      type: 'DEVICE_LIMIT_REACHED',
      dedupeKey: `DEVICE_LIMIT_REACHED:${deviceLimitOfferDedupeKey('sub-1', expireAt)}`,
      title: 'Заняты все устройства',
      body: 'Занято 2 из 2 устройств. Добавить ещё одно — 50 ₽ до конца подписки.',
      actionHref: '/dashboard#device-addon',
      actionLabel: 'Добавить устройство',
    }))
    expect(broadcastBotMock.sendBroadcastBotMessage).toHaveBeenCalledWith(123, expect.objectContaining({
      text: '<b>Заняты все устройства</b>\nЗанято 2 из 2 устройств. Добавить ещё одно — 50 ₽ до конца подписки.',
      buttons: [{ label: '➕ Добавить устройство', data: 'avp:addev' }],
    }))
  })

  it('sends email only as a fallback, linking to the add-on card', async () => {
    process.env.EMAIL_VERIFICATION_WEBHOOK_URL = 'https://mail.example.test/send'
    process.env.EMAIL_VERIFICATION_WEBHOOK_SECRET = 'mail-secret'
    global.fetch = vi.fn(async () => new Response('{}', { status: 200 })) as typeof fetch
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1', email: 'user@example.test', emailVerifiedAt: new Date(), name: 'User', telegramId: 123n,
    })
    const input = { userId: 'user-1', subscriptionId: 'sub-1', expireAt, deviceCount: 2, deviceLimit: 2, priceKopecks: 5_000 }
    await notifyDeviceLimitReached(input)
    // Telegram доставлен — письмо не уходит.
    expect(fetch).not.toHaveBeenCalledWith('https://mail.example.test/send', expect.anything())

    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1', email: 'user@example.test', emailVerifiedAt: new Date(), name: 'User', telegramId: null,
    })
    await notifyDeviceLimitReached(input)
    const call = vi.mocked(fetch).mock.calls.find(([url]) => url === 'https://mail.example.test/send')!
    const payload = JSON.parse(String((call[1] as RequestInit).body))
    expect(JSON.stringify(payload)).toContain('Заняты все устройства')
    expect(JSON.stringify(payload)).toContain('https://cabinet.example.test/dashboard#device-addon')
  })
})
