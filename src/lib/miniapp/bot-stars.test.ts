import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  botCall: vi.fn(), findUser: vi.fn(), catalog: vi.fn(), limitKey: vi.fn(),
  lock: vi.fn(), checkout: vi.fn(), paymentScreen: vi.fn(),
  settle: vi.fn(), refund: vi.fn(), getBotScreen: vi.fn(),
  findPayment: vi.fn(), updatePayment: vi.fn(),
  yookassaConfigured: vi.fn(),
  findFirstUser: vi.fn(), updateManyUser: vi.fn(),
  retryScreen: vi.fn(), abandonReplyScreen: vi.fn(), deviceAddonScreen: vi.fn(),
  validatePromo: vi.fn(),
  screenInput: vi.fn(), connectionGuide: vi.fn(), connectionCheck: vi.fn(), refreshConnection: vi.fn(),
}))

vi.mock('./bot-api', () => ({ miniAppBotCall: mocks.botCall }))
vi.mock('./config', () => ({ miniAppUrl: () => 'https://cabinet.example.test/miniapp' }))
vi.mock('./stars', () => ({ starsEnabled: () => true }))
vi.mock('./ruble-payments', () => ({ botPaymentReturnUrl: () => 'https://t.me/example_bot?start=subscription',
  telegramRubleMethods: () => ['sbp'] }))
vi.mock('@/lib/yookassa', () => ({ isYookassaConfigured: mocks.yookassaConfigured }))
vi.mock('./stars-payments', () => ({ answerStarsPreCheckout: vi.fn(), isOurStarsPayload: vi.fn(),
  refundStarsPayment: mocks.refund, settleStarsPayment: mocks.settle }))
vi.mock('./bot-screens', () => ({ getBotScreen: mocks.getBotScreen, getBotPaymentScreen: mocks.paymentScreen,
  getBotRetryScreen: mocks.retryScreen, getBotAbandonReplyScreen: mocks.abandonReplyScreen,
  getBotDeviceAddonScreen: mocks.deviceAddonScreen, getBotScreenInput: mocks.screenInput,
  validateBotPromoCode: mocks.validatePromo }))
vi.mock('./rich-screens', () => ({ botScreens: [],
  buildStarsInvoiceScreen: vi.fn(() => '<h3>⭐ Счёт на оплату</h3>'),
  buildSbpInvoiceScreen: vi.fn(() => '<h3>🏦 Счёт СБП готов</h3>'),
  buildRichConnectionGuide: mocks.connectionGuide, buildRichConnectionCheck: mocks.connectionCheck }))
vi.mock('@/lib/vpn-connection-sync', () => ({ refreshUserVpnConnection: mocks.refreshConnection }))
vi.mock('./channel-referrals', () => ({ claimChannelReward: vi.fn(), channelGate: vi.fn(async () => null) }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  user: { findUnique: mocks.findUser, findFirst: mocks.findFirstUser, updateMany: mocks.updateManyUser },
  payment: { findUnique: mocks.findPayment, update: mocks.updatePayment },
} }))
vi.mock('@/lib/plan-catalog', () => ({ buildPlanCatalog: mocks.catalog }))
vi.mock('@/lib/rate-limit', () => ({ rateLimitKey: mocks.limitKey }))
vi.mock('@/lib/distributed-lock', () => ({ withDistributedLock: mocks.lock }))
vi.mock('@/lib/payment-checkout', () => ({ createPaymentForUser: mocks.checkout }))

import { handleMiniAppUpdate } from './bot'

describe('Telegram bot Stars checkout', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.botCall.mockResolvedValue(true)
    mocks.findUser.mockResolvedValue({ id: 'account-1' })
    mocks.catalog.mockResolvedValue({ plans: [{ id: 'plan-1', name: 'Стандарт 7 дн.',
      initialDeviceLimit: 1, durationDays: 7, unlimitedDuration: false }] })
    mocks.limitKey.mockResolvedValue({ ok: true })
    mocks.lock.mockImplementation(async (_key: string, task: () => Promise<Response>) => ({ acquired: true, value: await task() }))
    mocks.checkout.mockResolvedValue(Response.json({ confirmationUrl: 'https://t.me/$invoice',
      localPaymentId: 'ck12345678901234567890', starsAmount: 44 }))
    mocks.paymentScreen.mockResolvedValue('<h3>Выберите способ оплаты</h3>')
    mocks.deviceAddonScreen.mockResolvedValue('<h3>Докупка устройства</h3>')
    mocks.findPayment.mockResolvedValue(null)
    mocks.updatePayment.mockResolvedValue({})
    mocks.yookassaConfigured.mockResolvedValue(true)
    mocks.validatePromo.mockResolvedValue(null)
    mocks.screenInput.mockResolvedValue({ screen: 'connect', overview: {}, appUrl: 'https://cabinet.example.test/miniapp' })
    mocks.connectionGuide.mockReturnValue('<h3>Инструкция Android</h3>')
    mocks.connectionCheck.mockReturnValue('<h3>Проверка подключения</h3>')
    mocks.refreshConnection.mockResolvedValue({ updated: true })
    mocks.findFirstUser.mockResolvedValue(null)
    mocks.updateManyUser.mockResolvedValue({ count: 1 })
    mocks.settle.mockResolvedValue({ alreadySettled: false })
    mocks.refund.mockResolvedValue({})
    mocks.getBotScreen.mockResolvedValue('<h3>💎 Тарифы</h3>')
  })

  it('creates an invoice without requiring an IP address on the internal bot request', async () => {
    await handleMiniAppUpdate({ update_id: 1, callback_query: { id: 'callback-1', from: { id: 123 },
      data: 'avp:buy:plan-1', message: { message_id: 1, chat: { id: 123, type: 'private' } } } })

    expect(mocks.limitKey).toHaveBeenCalledWith(expect.stringMatching(/^bot-stars:[0-9a-f]{64}$/), 10, 60_000)
    expect(mocks.limitKey.mock.calls[0]?.[0]).not.toContain('123')
    expect(mocks.checkout).toHaveBeenCalledWith(expect.any(Request), 'account-1', { telegramBot: true, channel: 'BOT' })
    expect(mocks.botCall).toHaveBeenCalledWith('sendInvoice', expect.objectContaining({
      chat_id: 123, currency: 'XTR', prices: [{ label: 'Стандарт 7 дн.', amount: 44 }],
    }))
  })

  it('creates a direct SBP checkout and shows its payment link in the chat', async () => {
    mocks.checkout.mockResolvedValue(Response.json({ confirmationUrl: 'https://yoomoney.ru/checkout/123', localPaymentId: 'payment-1' }))
    mocks.findPayment.mockResolvedValue({ amountKopecks: 29_900 })
    await handleMiniAppUpdate({ update_id: 8, callback_query: { id: 'callback-sbp', from: { id: 123 },
      data: 'avp:sbp:plan-1', message: { message_id: 8, chat: { id: 123, type: 'private' } } } })

    const request = mocks.checkout.mock.calls[0]?.[0] as Request
    expect(await request.json()).toMatchObject({ provider: 'YOOKASSA', planId: 'plan-1', deviceLimit: 1 })
    expect(mocks.checkout.mock.calls[0]?.[2]).toEqual({ telegramBot: true, paymentMethodType: 'sbp',
      channel: 'BOT', returnUrl: 'https://t.me/example_bot?start=subscription' })
    expect(mocks.botCall).toHaveBeenCalledWith('editMessageText', expect.objectContaining({
      chat_id: 123, rich_message: { html: '<h3>🏦 Счёт СБП готов</h3>' },
    }))
  })

  it('rejects an expired SBP promo before creating a payment', async () => {
    await handleMiniAppUpdate({ update_id: 9, callback_query: { id: 'callback-promo', from: { id: 123 },
      data: 'avp:sbpp:plan-1:EXPIRED', message: { message_id: 9, chat: { id: 123, type: 'private' } } } })
    expect(mocks.checkout).not.toHaveBeenCalled()
  })

  it('passes a valid SBP promo to the shared checkout', async () => {
    mocks.validatePromo.mockResolvedValue({ code: 'SALE10', discountPercent: 10 })
    mocks.checkout.mockResolvedValue(Response.json({ confirmationUrl: 'https://yoomoney.ru/checkout/123', localPaymentId: 'payment-2' }))
    mocks.findPayment.mockResolvedValue({ amountKopecks: 26_910 })
    await handleMiniAppUpdate({ update_id: 10, callback_query: { id: 'callback-promo-valid', from: { id: 123 },
      data: 'avp:sbpp:plan-1:SALE10', message: { message_id: 10, chat: { id: 123, type: 'private' } } } })
    const request = mocks.checkout.mock.calls[0]?.[0] as Request
    expect(await request.json()).toMatchObject({ provider: 'YOOKASSA', promoCode: 'SALE10' })
  })

  it('opens the selected platform guide in the bot chat', async () => {
    await handleMiniAppUpdate({ update_id: 11, callback_query: { id: 'connect-android', from: { id: 123 },
      data: 'avp:conn:android', message: { message_id: 11, chat: { id: 123, type: 'private' } } } })
    expect(mocks.connectionGuide).toHaveBeenCalledWith(expect.objectContaining({ screen: 'connect' }), 'android')
    expect(mocks.refreshConnection).not.toHaveBeenCalled()
    expect(mocks.botCall).toHaveBeenCalledWith('editMessageText', expect.objectContaining({
      rich_message: { html: '<h3>Инструкция Android</h3>' },
    }))
  })

  it('checks first connection against the panel before showing success', async () => {
    mocks.findUser.mockResolvedValueOnce({ id: 'account-1', vpnFirstConnectedAt: null })
      .mockResolvedValueOnce({ vpnFirstConnectedAt: new Date('2026-12-14T12:00:00Z') })
    await handleMiniAppUpdate({ update_id: 12, callback_query: { id: 'connect-check', from: { id: 123 },
      data: 'avp:conn:check:android', message: { message_id: 12, chat: { id: 123, type: 'private' } } } })
    expect(mocks.refreshConnection).toHaveBeenCalledWith('account-1')
    expect(mocks.connectionCheck).toHaveBeenCalledWith(expect.anything(), 'android', true, false)
  })

  it('sends the existing invoice link if Telegram cannot deliver an invoice message', async () => {
    mocks.botCall.mockImplementation(async (method: string) => {
      if (method === 'sendInvoice') throw new Error('Telegram sendInvoice failed')
      if (method === 'sendMessage') return { message_id: 555 }
      return true
    })
    await handleMiniAppUpdate({ update_id: 2, callback_query: { id: 'callback-2', from: { id: 123 },
      data: 'avp:buy:plan-1', message: { message_id: 2, chat: { id: 123, type: 'private' } } } })

    expect(mocks.botCall).toHaveBeenCalledWith('sendMessage', expect.objectContaining({
      chat_id: 123, reply_markup: { inline_keyboard: [[{ text: 'Оплатить 44 Stars', url: 'https://t.me/$invoice' }]] },
    }))
    expect(mocks.updatePayment).toHaveBeenCalledWith({ where: { id: 'ck12345678901234567890' },
      data: { botInvoiceMessageId: 555 } })
  })

  it('routes avp:retry:<id> to the retry screen', async () => {
    mocks.retryScreen.mockResolvedValue('<h3>Повтор</h3>')
    await handleMiniAppUpdate({ update_id: 3, callback_query: { id: 'callback-3', from: { id: 123 },
      data: 'avp:retry:pay-1', message: { message_id: 3, chat: { id: 123, type: 'private' } } } })

    expect(mocks.retryScreen).toHaveBeenCalledWith(123, 'pay-1')
    expect(mocks.botCall).toHaveBeenCalledWith('editMessageText', expect.objectContaining({
      chat_id: 123, message_id: 3, rich_message: { html: '<h3>Повтор</h3>' },
    }))
  })

  it('routes avp:why:<id>:<code> to the reason reply, splitting at the last colon', async () => {
    mocks.abandonReplyScreen.mockResolvedValue('<h3>Ответ</h3>')
    await handleMiniAppUpdate({ update_id: 4, callback_query: { id: 'callback-4', from: { id: 123 },
      data: 'avp:why:pay-1:exp', message: { message_id: 4, chat: { id: 123, type: 'private' } } } })

    expect(mocks.abandonReplyScreen).toHaveBeenCalledWith(123, 'pay-1', 'exp')
    expect(mocks.botCall).toHaveBeenCalledWith('editMessageText', expect.objectContaining({
      chat_id: 123, message_id: 4, rich_message: { html: '<h3>Ответ</h3>' },
    }))
  })

  it('opens the device add-on screen without creating a charge', async () => {
    await handleMiniAppUpdate({ update_id: 2, callback_query: { id: 'callback-2', from: { id: 123 },
      data: 'avp:addev', message: { message_id: 2, chat: { id: 123, type: 'private' } } } })

    expect(mocks.deviceAddonScreen).toHaveBeenCalledWith(123)
    expect(mocks.botCall).toHaveBeenCalledWith('editMessageText', expect.objectContaining({
      chat_id: 123, message_id: 2, rich_message: { html: '<h3>Докупка устройства</h3>' },
    }))
    expect(mocks.checkout).not.toHaveBeenCalled()
  })

  it('opens the payment method screen without creating a charge', async () => {
    await handleMiniAppUpdate({ update_id: 2, callback_query: { id: 'callback-2', from: { id: 123 },
      data: 'avp:pay:plan-1', message: { message_id: 2, chat: { id: 123, type: 'private' } } } })

    expect(mocks.paymentScreen).toHaveBeenCalledWith(123, 'plan-1')
    expect(mocks.botCall).toHaveBeenCalledWith('editMessageText', expect.objectContaining({
      chat_id: 123, message_id: 2, rich_message: { html: '<h3>Выберите способ оплаты</h3>' },
    }))
    expect(mocks.checkout).not.toHaveBeenCalled()
  })

  it('successful stars payment removes the invoice and refreshes the single window', async () => {
    process.env.TELEGRAM_RICH_MESSAGES_ENABLED = 'true'
    mocks.settle.mockResolvedValue({ alreadySettled: false })
    mocks.findPayment.mockResolvedValue({ botInvoiceMessageId: 555 })
    mocks.updatePayment.mockResolvedValue({})
    mocks.getBotScreen.mockResolvedValue('<h3>📡 Моя подписка</h3>')
    mocks.botCall.mockImplementation(async (method: string) =>
      method === 'sendRichMessage' ? { message_id: 901 } : true)

    await handleMiniAppUpdate({ update_id: 3, message: { message_id: 600, from: { id: 123 },
      chat: { id: 123, type: 'private' },
      successful_payment: { currency: 'XTR', total_amount: 44, invoice_payload: 'avp:ck12345678901234567890',
        telegram_payment_charge_id: 'charge-1' } } })

    expect(mocks.settle).toHaveBeenCalledWith(123, expect.objectContaining({ telegram_payment_charge_id: 'charge-1' }))
    // Счёт и сервисное сообщение удалены, окно обновлено свежим экраном подписки.
    expect(mocks.botCall).toHaveBeenCalledWith('deleteMessage', { chat_id: 123, message_id: 555 })
    expect(mocks.botCall).toHaveBeenCalledWith('deleteMessage', { chat_id: 123, message_id: 600 })
    const send = mocks.botCall.mock.calls.find(([method]) => method === 'sendRichMessage')
    expect(send?.[1]?.rich_message?.html).toBe('<h3>📡 Моя подписка</h3>')
    expect(mocks.updatePayment).toHaveBeenCalledWith({ where: { id: 'ck12345678901234567890' },
      data: { botInvoiceMessageId: null } })
    delete process.env.TELEGRAM_RICH_MESSAGES_ENABLED
  })

  it('invoice screen is shown in the single window before sending the invoice', async () => {
    process.env.TELEGRAM_RICH_MESSAGES_ENABLED = 'true'
    mocks.getBotScreen.mockResolvedValue('<h3>💎 Тарифы</h3>')
    mocks.botCall.mockImplementation(async (method: string) =>
      method === 'sendRichMessage' ? { message_id: 901 } : method === 'sendInvoice' ? { message_id: 777 } : true)
    mocks.findFirstUser.mockResolvedValue(null)
    mocks.updateManyUser.mockResolvedValue({ count: 1 })

    await handleMiniAppUpdate({ update_id: 4, callback_query: { id: 'callback-4', from: { id: 123 },
      data: 'avp:buy:plan-1', message: { message_id: 40, chat: { id: 123, type: 'private' } } } })

    expect(mocks.botCall).toHaveBeenCalledWith('sendRichMessage', expect.objectContaining({
      chat_id: 123, rich_message: { html: '<h3>⭐ Счёт на оплату</h3>' } }))
    expect(mocks.botCall).toHaveBeenCalledWith('sendInvoice', expect.objectContaining({ chat_id: 123, currency: 'XTR' }))
    expect(mocks.updatePayment).toHaveBeenCalledWith({ where: { id: 'ck12345678901234567890' },
      data: { botInvoiceMessageId: 777 } })
    delete process.env.TELEGRAM_RICH_MESSAGES_ENABLED
  })
})
