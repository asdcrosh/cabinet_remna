import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(), findPromo: vi.fn(), getOverview: vi.fn(),
  findOwn: vi.fn(), resolveOrder: vi.fn(), reply: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: { user: { findUnique: mocks.findUser }, promoCode: { findUnique: mocks.findPromo }, autoRenewal: { findUnique: vi.fn() } },
}))
vi.mock('./overview', () => ({ getMiniAppOverview: mocks.getOverview }))
vi.mock('./config', () => ({ miniAppUrl: () => 'https://cabinet.example.test/miniapp', miniAppBannerUrl: () => undefined }))
vi.mock('@/lib/yookassa', () => ({ isYookassaConfigured: async () => true }))
vi.mock('./ruble-payments', () => ({ telegramRubleMethods: () => ['bank_card'], createBotCheckoutGrant: () => 'grant',
  botPaymentReturnUrl: () => 'https://t.me/example_bot?start=subscription' }))
vi.mock('@/lib/feature-flags', () => ({ getFeatureFlags: vi.fn() }))
vi.mock('@/lib/referrals', () => ({ ensureUserReferralCode: vi.fn() }))
vi.mock('@/lib/remnawave-device-sync', () => ({ syncLocalDevicesFromRemnawave: vi.fn() }))
vi.mock('@/lib/remnawave', () => ({ hasRemnawaveUserReference: () => false, remnawave: {}, remnawaveUserReference: vi.fn() }))
vi.mock('@/lib/app-url', () => ({ getAppUrl: () => 'https://app.test' }))
vi.mock('@/lib/abandoned-checkout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/abandoned-checkout')>()),
  findOwnAbandonedPayment: mocks.findOwn,
  resolveRetryOrder: mocks.resolveOrder,
  abandonReasonReply: mocks.reply,
}))

import { getBotAbandonReplyScreen, getBotPaymentScreen, getBotRetryScreen } from './bot-screens'
import { miniAppDemo } from './model'

const payment = { id: 'pay-1', userId: 'user-1', planId: 'demo' }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.findUser.mockResolvedValue({ id: 'user-1', role: 'USER', personalDiscountPercent: 0 })
  mocks.getOverview.mockResolvedValue({ ...miniAppDemo, plans: [{ ...miniAppDemo.plans[0]!, autoRenewalOn: false }] })
  mocks.findOwn.mockResolvedValue(payment)
})

describe('bot payment screen devices', () => {
  it('carries the device count into the mini-app link', async () => {
    const html = await getBotPaymentScreen(1, 'demo', null, 3)
    expect(html).toContain('devices=3')
  })
  it('does not add devices when not given', async () => {
    expect(await getBotPaymentScreen(1, 'demo')).not.toContain('devices=')
  })
})

describe('bot retry screen price and Stars button', () => {
  const plan = {
    ...miniAppDemo.plans[0]!, autoRenewalOn: false, devices: 3, initialDevices: 3, maxDevices: 5,
    extraDevicePriceKopecks: 10000, priceKopecks: 29900,
  }
  beforeEach(() => {
    mocks.getOverview.mockResolvedValue({ ...miniAppDemo, plans: [plan] })
  })

  it('prices the order with the chosen device count', async () => {
    mocks.resolveOrder.mockResolvedValue({ planId: 'demo', deviceLimit: 5, whitelistAddon: false, promoCode: null })
    const html = await getBotRetryScreen(1, 'pay-1')
    expect(html).toContain('<td>💰 Стоимость</td><td>499 ₽</td>')
  })

  it('hides the Stars button when devices differ from the plan default', async () => {
    mocks.resolveOrder.mockResolvedValue({ planId: 'demo', deviceLimit: 5, whitelistAddon: false, promoCode: null })
    expect(await getBotRetryScreen(1, 'pay-1')).not.toContain('Stars')
  })

  it('hides the Stars button when a promo is carried', async () => {
    mocks.resolveOrder.mockResolvedValue({ planId: 'demo', deviceLimit: 3, whitelistAddon: false, promoCode: 'SAVE10' })
    mocks.findPromo.mockResolvedValue({ code: 'SAVE10', discountPercent: 10 })
    expect(await getBotRetryScreen(1, 'pay-1')).not.toContain('Stars')
  })

  it('keeps the Stars button for a default order without a promo', async () => {
    mocks.resolveOrder.mockResolvedValue({ planId: 'demo', deviceLimit: 3, whitelistAddon: false, promoCode: null })
    const html = await getBotRetryScreen(1, 'pay-1')
    expect(html).toContain('Stars')
    expect(html).toContain('buy:demo')
  })

  it('keeps the Stars button on the regular promo screen', async () => {
    const html = await getBotPaymentScreen(1, 'demo', { code: 'SAVE10', discountPercent: 10 })
    expect(html).toContain('buyp:demo:SAVE10')
  })
})

describe('getBotRetryScreen', () => {
  it('opens the payment screen of the same order with devices and a valid promo', async () => {
    mocks.resolveOrder.mockResolvedValue({ planId: 'demo', deviceLimit: 2, whitelistAddon: false, promoCode: 'SAVE10' })
    mocks.findPromo.mockResolvedValue({ code: 'SAVE10', discountPercent: 10 })
    const html = await getBotRetryScreen(1, 'pay-1')
    expect(mocks.findOwn).toHaveBeenCalledWith('user-1', 'pay-1')
    expect(html).toContain(miniAppDemo.plans[0]!.name)
    expect(html).toContain('devices=2')
    expect(html).toContain('promo=SAVE10')
  })

  it('works without a promo', async () => {
    mocks.resolveOrder.mockResolvedValue({ planId: 'demo', deviceLimit: null, whitelistAddon: false, promoCode: null })
    const html = await getBotRetryScreen(1, 'pay-1')
    expect(html).not.toContain('promo=')
    expect(html).not.toContain('devices=')
  })

  it('sends a whitelist add-on order to the site with a URL button', async () => {
    mocks.resolveOrder.mockResolvedValue({ planId: 'demo', deviceLimit: 2, whitelistAddon: true, promoCode: null })
    const html = await getBotRetryScreen(1, 'pay-1')
    expect(html).toContain('type="url"')
    expect(html).toContain('💳 Оплатить на сайте')
    expect(html).toContain('whitelistAddon=true')
    expect(html).toContain('https://app.test/dashboard/plans?')
  })

  it('shows plans with a notice for a foreign payment or an unlinked user', async () => {
    mocks.findOwn.mockResolvedValue(null)
    expect(await getBotRetryScreen(1, 'pay-x')).toContain('Заказ не найден')
    mocks.findUser.mockResolvedValue(null)
    expect(await getBotRetryScreen(1, 'pay-1')).toContain('Заказ не найден')
    expect(mocks.resolveOrder).not.toHaveBeenCalled()
  })
})

describe('getBotAbandonReplyScreen', () => {
  it('renders the reply with the cheapest plan buttons', async () => {
    mocks.reply.mockResolvedValue({ ok: true, text: 'Выгоднее всего — «Базовый»: 199 ₽/мес.',
      cheapest: { planId: 'plan-9', name: 'Базовый', monthlyRubles: 199 } })
    const html = await getBotAbandonReplyScreen(1, 'pay-1', 'exp')
    expect(mocks.reply).toHaveBeenCalledWith({ userId: 'user-1', paymentId: 'pay-1', reason: 'EXPENSIVE' })
    expect(html).toContain('Выгоднее всего')
    expect(html).toContain('data="avp:pay:plan-9"')
    expect(html).toContain('💎 Все тарифы')
  })

  it('offers support for NO_METHOD', async () => {
    mocks.reply.mockResolvedValue({ ok: true, text: 'Через ЮKassa можно' })
    expect(await getBotAbandonReplyScreen(1, 'pay-1', 'method')).toContain('data="avp:sup:new"')
  })

  it('links the ticket for PAYMENT_ERROR', async () => {
    mocks.reply.mockResolvedValue({ ok: true, text: 'Создали обращение, поддержка ответит здесь.', ticketId: 't1' })
    const html = await getBotAbandonReplyScreen(1, 'pay-1', 'error')
    expect(html).toContain('data="avp:supt:t1"')
  })

  it('says not found for NOT_FOUND, an unknown code and an unlinked user', async () => {
    mocks.reply.mockResolvedValue({ ok: false, error: 'NOT_FOUND' })
    expect(await getBotAbandonReplyScreen(1, 'pay-1', 'exp')).toContain('Заказ не найден')
    expect(await getBotAbandonReplyScreen(1, 'pay-1', 'zzz')).toContain('Заказ не найден')
    mocks.findUser.mockResolvedValue(null)
    expect(await getBotAbandonReplyScreen(1, 'pay-1', 'exp')).toContain('Заказ не найден')
    expect(mocks.reply).toHaveBeenCalledTimes(1)
  })
})
