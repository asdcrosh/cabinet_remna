import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const prisma = {
    user: {
      findUnique: vi.fn(),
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
vi.mock('./email-template', () => ({ renderActionEmail: () => '<p>Email</p>' }))
vi.mock('./miniapp/support-notify', () => botReplyMock)
vi.mock('./miniapp/broadcast-notify', () => broadcastBotMock)

import {
  notifySubscriptionExpiring,
  notifySubscriptionTerminated,
  notifySupportReply,
  notifyUser,
  notifyWhitelistAddonExpiring,
} from './notifications'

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
