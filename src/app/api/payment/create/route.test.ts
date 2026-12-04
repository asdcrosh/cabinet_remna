import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  rateLimit: vi.fn(),
  withDistributedLock: vi.fn(),
  reconcileStalePendingPaymentsForUser: vi.fn(),
  getPlanAudienceContext: vi.fn(),
  isPlanAvailableForUser: vi.fn(),
  createPayment: vi.fn(),
  createPlategaPayment: vi.fn(),
  miniAppBotCall: vi.fn(),
  getRemnawaveUser: vi.fn(),
  upsertLocalSubscriptionFromRemnawave: vi.fn(),
  isPaymentProviderAvailable: vi.fn(),
  validatePromoCodeForPlan: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
  txPaymentCreate: vi.fn(),
  txPromoCreate: vi.fn(),
  txUserFindUnique: vi.fn(),
  txUserUpdateMany: vi.fn(),
  prisma: {
    plan: { findUnique: vi.fn() },
    autoRenewal: { findUnique: vi.fn() },
    user: { findUnique: vi.fn(), updateMany: vi.fn() },
    payment: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    promoCodeRedemption: { updateMany: vi.fn() },
    subscription: { count: vi.fn(), findFirst: vi.fn() },
    trialPlanRedemption: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('@/lib/auth/guard', () => ({
  requireAuth: mocks.requireAuth,
  withAuth: (handler: (req: Request) => Promise<Response>) => handler,
}))
const findBotUser = vi.hoisted(() => vi.fn())
vi.mock('@/lib/telegram-link-sync', () => ({ findRemnashopUserByTelegramId: findBotUser }))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rateLimit }))
vi.mock('@/lib/distributed-lock', () => ({ withDistributedLock: mocks.withDistributedLock }))
vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/payment-sync', () => ({
  getFreshPendingPaymentCutoff: () => new Date('2026-08-22T00:00:00.000Z'),
  reconcileStalePendingPaymentsForUser: mocks.reconcileStalePendingPaymentsForUser,
}))
vi.mock('@/lib/plan-access', () => ({
  getPlanAudienceContext: mocks.getPlanAudienceContext,
  isPlanAvailableForUser: mocks.isPlanAvailableForUser,
}))
vi.mock('@/lib/yookassa', () => ({ createPayment: mocks.createPayment }))
vi.mock('@/lib/platega', () => ({ createPlategaPayment: mocks.createPlategaPayment }))
vi.mock('@/lib/miniapp/bot-api', () => ({ miniAppBotCall: mocks.miniAppBotCall }))
vi.mock('@/lib/remnawave', () => ({
  hasRemnawaveUserReference: (value: { remnawaveId?: number | null }) => Boolean(value.remnawaveId),
  remnawaveUserReference: (value: { remnawaveId: number }) => ({ id: value.remnawaveId }),
  remnawave: { getUser: mocks.getRemnawaveUser },
}))
vi.mock('@/lib/remnawave-local-sync', () => ({
  upsertLocalSubscriptionFromRemnawave: mocks.upsertLocalSubscriptionFromRemnawave,
}))
vi.mock('@/lib/payment-providers', () => ({ isPaymentProviderAvailable: mocks.isPaymentProviderAvailable }))
vi.mock('@/lib/promo-codes', () => ({
  PromoCodeError: class PromoCodeError extends Error {
    constructor(
      message: string,
      public status = 400,
      public code = 'PROMO_CODE_ERROR'
    ) {
      super(message)
    }
  },
  validatePromoCodeForPlan: mocks.validatePromoCodeForPlan,
}))
vi.mock('@/lib/logger', () => ({ logError: mocks.logError, logWarn: mocks.logWarn }))

import { POST } from './route'
import { createPaymentForUser, isTransientProviderError } from '@/lib/payment-checkout'
import { AUTO_RENEWAL_CONSENT_VERSION } from '@/lib/auto-renewal-consent'

const plan = {
  id: 'plan-1',
  name: 'Стандарт',
  priceKopecks: 30000,
  durationDays: 30,
  unlimitedDuration: false,
  trafficLimitGb: null,
  deviceLimit: 5,
  unlimitedDevices: false,
  maxDeviceLimit: 20,
  deviceAddonEnabled: true,
  extraDevicePriceKopecks: 10000,
  activeInternalSquads: [],
  whitelistAddonEnabled: true,
  whitelistAddonPriceKopecks: 20000,
  whitelistAddonInternalSquads: ['07eb7d61-533d-4ef5-9fa0-977f0db4c227'],
  availability: 'ALL',
  isActive: true,
  isPromo: false,
}

const user = {
  id: 'user-1',
  email: 'user@example.com',
  emailVerifiedAt: new Date('2026-01-01T00:00:00.000Z'),
  telegramId: null,
  remnashopSyncedAt: null,
  remnashopUserId: null,
  remnawaveUuid: null,
  remnawaveId: 42,
  personalDiscountPercent: 0,
  nextPurchaseDiscountPercent: 0,
}

const localPayment = {
  id: 'payment-1',
  userId: user.id,
  planId: plan.id,
  amountKopecks: plan.priceKopecks,
  deviceLimit: plan.deviceLimit,
}

const idempotencyKey = '6dad4f34-1b9e-4863-9ce1-5db7a29e12f7'
const futureDate = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000)

function paymentRequest(body: Record<string, unknown> = {}) {
  return new Request('http://localhost:3000/api/payment/create', {
    method: 'POST',
    body: JSON.stringify({
      planId: plan.id,
      deviceLimit: plan.deviceLimit,
      idempotencyKey,
      ...body,
    }),
  })
}

describe('payment create route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.APP_URL = 'https://cabinet.example'
    process.env.TELEGRAM_MINIAPP_ENABLED = 'true'
    process.env.TELEGRAM_STARS_ENABLED = 'true'
    process.env.TELEGRAM_STARS_KOPECKS_PER_STAR = '300'
    mocks.requireAuth.mockResolvedValue({ uid: user.id, email: user.email, role: 'USER' })
    mocks.rateLimit.mockResolvedValue({ ok: true })
    mocks.withDistributedLock.mockImplementation(async (_key: string, task: () => Promise<unknown>) => ({
      acquired: true,
      value: await task(),
    }))
    mocks.prisma.plan.findUnique.mockResolvedValue(plan)
    mocks.prisma.user.findUnique.mockResolvedValue(user)
    mocks.prisma.autoRenewal.findUnique.mockResolvedValue(null)
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.payment.findFirst.mockResolvedValue(null)
    mocks.prisma.subscription.findFirst.mockResolvedValue(null)
    mocks.reconcileStalePendingPaymentsForUser.mockResolvedValue(undefined)
    mocks.getPlanAudienceContext.mockResolvedValue({})
    mocks.isPlanAvailableForUser.mockReturnValue(true)
    mocks.isPaymentProviderAvailable.mockReturnValue(true)
    mocks.txPaymentCreate.mockResolvedValue(localPayment)
    mocks.txPromoCreate.mockResolvedValue({})
    mocks.txUserFindUnique.mockResolvedValue({
      personalDiscountPercent: 0,
      nextPurchaseDiscountPercent: 0,
    })
    mocks.txUserUpdateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.$transaction.mockImplementation(async (input) => {
      if (Array.isArray(input)) return Promise.all(input)
      return input({
        payment: { create: mocks.txPaymentCreate },
        promoCodeRedemption: { create: mocks.txPromoCreate },
        user: {
          findUnique: mocks.txUserFindUnique,
          updateMany: mocks.txUserUpdateMany,
        },
      })
    })
    mocks.createPayment.mockResolvedValue({
      id: 'yoo-1',
      status: 'pending',
      confirmation: { confirmation_url: 'https://pay.example/confirm' },
    })
    mocks.createPlategaPayment.mockResolvedValue({
      transactionId: 'platega-1',
      status: 'PENDING',
      url: 'https://pay.platega.io/?id=platega-1',
      expiresIn: '00:15:00',
    })
    mocks.miniAppBotCall.mockResolvedValue('https://t.me/$star-invoice')
    mocks.getRemnawaveUser.mockResolvedValue({
      response: { expireAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() },
    })
    mocks.upsertLocalSubscriptionFromRemnawave.mockResolvedValue({ id: 'subscription-1' })
    mocks.prisma.payment.update.mockResolvedValue({})
    mocks.prisma.promoCodeRedemption.updateMany.mockResolvedValue({ count: 0 })
    mocks.prisma.user.updateMany.mockResolvedValue({ count: 1 })
  })

  it('allows the authenticated bot add-on without email and retains the public email gate', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ ...user, email: 'telegram-123@pending.invalid', emailVerifiedAt: null, telegramId: 123n })
    mocks.prisma.subscription.findFirst.mockResolvedValue({ id: 'subscription-1', userId: user.id, planId: plan.id, status: 'ACTIVE', expireAt: futureDate(5), deviceLimit: 5 })
    mocks.txPaymentCreate.mockResolvedValue({ ...localPayment, subscriptionId: 'subscription-1', purchaseType: 'WHITELIST_ADDON', amountKopecks: plan.whitelistAddonPriceKopecks })
    const body = { purchaseType: 'WHITELIST_ADDON', telegramBot: true }
    const publicResponse = await POST(paymentRequest(body))
    expect(publicResponse.status).toBe(403)
    expect(mocks.createPayment).not.toHaveBeenCalled()
    const response = await createPaymentForUser(paymentRequest(body), user.id, { telegramBot: true, returnUrl: 'https://t.me/test_bot?start=whitelist' })
    expect(response.status).toBe(200)
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 200, returnUrl: 'https://t.me/test_bot?start=whitelist', savePaymentMethod: false }))
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ addonSnapshot: expect.objectContaining({ channel: 'TELEGRAM_BOT' }), purchaseType: 'WHITELIST_ADDON' }) }))
  })

  it('records the purchase channel on the created payment and leaves it empty by default', async () => {
    await createPaymentForUser(paymentRequest(), user.id, { channel: 'BOT' })
    expect(mocks.txPaymentCreate).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ purchaseChannel: 'BOT' }) }))
    await createPaymentForUser(paymentRequest({ idempotencyKey: '7dad4f34-1b9e-4863-9ce1-5db7a29e12f7' }), user.id)
    const data = mocks.txPaymentCreate.mock.calls.at(-1)?.[0].data
    expect(data.purchaseChannel ?? null).toBeNull()
  })

  it('allows Mini App card subscriptions and still rejects other bot purchases', async () => {
    for (const body of [
      { purchaseType: 'WHITELIST_ADDON', provider: 'PAYANYWAY' },
      { purchaseType: 'SUBSCRIPTION', autoRenewalConsent: true, autoRenewalConsentVersion: AUTO_RENEWAL_CONSENT_VERSION },
    ]) {
      expect((await createPaymentForUser(paymentRequest(body), user.id, { telegramBot: true })).status).toBe(400)
    }
    expect(mocks.createPayment).not.toHaveBeenCalled()
    mocks.prisma.user.findUnique.mockResolvedValue({ ...user, telegramId: 123n })
    const response = await createPaymentForUser(paymentRequest(), user.id, { telegramBot: true })
    expect(response.status).toBe(200)
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      returnUrl: `https://cabinet.example/miniapp?tab=plans&paid=1&payment=${localPayment.id}`,
    }))
  })

  it('lets Telegram pay a device add-on through YooKassa without promo or auto-renewal', async () => {
    const expireAt = new Date(Date.now() + 15 * 24 * 60 * 60 * 1000)
    mocks.prisma.user.findUnique.mockResolvedValue({ ...user, telegramId: 123n })
    mocks.getRemnawaveUser.mockResolvedValue({ response: { expireAt: expireAt.toISOString() } })
    mocks.prisma.subscription.findFirst.mockResolvedValue({
      id: 'subscription-1', userId: user.id, planId: plan.id, status: 'ACTIVE', expireAt, deviceLimit: 5,
      plan: { id: plan.id, name: plan.name },
    })
    mocks.txPaymentCreate.mockResolvedValue({
      ...localPayment, subscriptionId: 'subscription-1', purchaseType: 'DEVICE_LIMIT_ADDON', deviceLimit: 6, amountKopecks: 5000,
    })
    const addon = { purchaseType: 'DEVICE_LIMIT_ADDON', deviceLimit: 6 }
    const response = await createPaymentForUser(paymentRequest(addon), user.id, { telegramBot: true, paymentMethodType: 'bank_card', channel: 'MINIAPP' })
    expect(response.status).toBe(200)
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ purchaseType: 'DEVICE_LIMIT_ADDON', deviceLimit: '6' }),
      returnUrl: `https://cabinet.example/miniapp?tab=devices&paid=1&payment=${localPayment.id}`,
    }))
    mocks.createPayment.mockClear()
    for (const extra of [{ promoCode: 'SALE' }, { autoRenewalConsent: true }, { whitelistAddon: true }]) {
      expect((await createPaymentForUser(paymentRequest({ ...addon, ...extra }), user.id, { telegramBot: true })).status).toBe(400)
    }
    expect((await createPaymentForUser(paymentRequest({ ...addon, provider: 'PLATEGA' }), user.id, { telegramBot: true })).status).toBe(400)
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('creates a Stars invoice only for the authenticated Telegram account', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ ...user, email: 'telegram-123@pending.invalid', emailVerifiedAt: null, telegramId: 123n })
    const request = paymentRequest({ provider: 'TELEGRAM_STARS' })
    expect((await POST(request)).status).toBe(403)
    const response = await createPaymentForUser(paymentRequest({ provider: 'TELEGRAM_STARS' }), user.id, { telegramBot: true })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(expect.objectContaining({ provider: 'TELEGRAM_STARS', starsAmount: 100 }))
    expect(mocks.miniAppBotCall).toHaveBeenCalledWith('createInvoiceLink', expect.objectContaining({
      currency: 'XTR', provider_token: '', payload: 'avp:payment-1', prices: [{ label: 'Стандарт', amount: 100 }],
    }))
    expect(mocks.prisma.payment.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      starsAmount: 100, starsRateKopecks: 300,
    }) }))
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('does not start a checkout while another billing operation holds the user lock', async () => {
    mocks.withDistributedLock.mockResolvedValue({ acquired: false })

    const response = await POST(paymentRequest())

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: 'Другая операция оплаты уже выполняется. Дождитесь её завершения и повторите.',
    })
    expect(mocks.prisma.plan.findUnique).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('does not start a manual subscription payment while auto-renewal is processing', async () => {
    mocks.prisma.autoRenewal.findUnique.mockResolvedValue({ status: 'PROCESSING' })

    const response = await POST(paymentRequest())

    expect(response.status).toBe(409)
    expect(await response.json()).toEqual({
      error: 'Автопродление уже обрабатывается. Проверьте результат перед ручной оплатой.',
      code: 'AUTO_RENEWAL_IN_PROGRESS',
    })
    expect(mocks.txPaymentCreate).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('creates a separate payment for the whitelist add-on', async () => {
    mocks.prisma.subscription.findFirst.mockResolvedValue({
      id: 'subscription-1',
      userId: user.id,
      planId: plan.id,
      status: 'ACTIVE',
      expireAt: futureDate(30),
      deviceLimit: 5,
      whitelistAddonActive: false,
    })
    mocks.txPaymentCreate.mockResolvedValue({
      ...localPayment,
      subscriptionId: 'subscription-1',
      purchaseType: 'WHITELIST_ADDON',
      amountKopecks: 20000,
    })

    const response = await POST(paymentRequest({
      purchaseType: 'WHITELIST_ADDON',
      deviceLimit: undefined,
    }))

    expect(response.status).toBe(200)
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        planId: plan.id,
        subscriptionId: 'subscription-1',
        purchaseType: 'WHITELIST_ADDON',
        amountKopecks: 20000,
        addonSnapshot: expect.objectContaining({
          type: 'WHITELIST_ADDON',
          subscriptionId: 'subscription-1',
          internalSquads: plan.whitelistAddonInternalSquads,
        }),
      }),
    })
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      amount: 200,
      description: 'Расширенный доступ',
      metadata: expect.objectContaining({ purchaseType: 'WHITELIST_ADDON' }),
    }))
  })

  it('refreshes a stale local subscription from Remnawave before buying the whitelist add-on', async () => {
    const refreshedSubscription = {
      id: 'subscription-1',
      userId: user.id,
      planId: plan.id,
      status: 'ACTIVE',
      expireAt: futureDate(30),
      deviceLimit: 5,
      whitelistAddonActive: false,
    }
    mocks.prisma.subscription.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(refreshedSubscription)
    mocks.txPaymentCreate.mockResolvedValue({
      ...localPayment,
      subscriptionId: 'subscription-1',
      purchaseType: 'WHITELIST_ADDON',
      amountKopecks: 20000,
    })

    const response = await POST(paymentRequest({
      purchaseType: 'WHITELIST_ADDON',
      deviceLimit: undefined,
    }))

    expect(response.status).toBe(200)
    expect(mocks.getRemnawaveUser).toHaveBeenCalledWith({ id: user.remnawaveId })
    expect(mocks.upsertLocalSubscriptionFromRemnawave).toHaveBeenCalledWith({
      localUserId: user.id,
      remnawaveUser: expect.objectContaining({ expireAt: expect.any(String) }),
    })
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subscriptionId: 'subscription-1',
        purchaseType: 'WHITELIST_ADDON',
      }),
    })
  })

  it('allows renewing an active whitelist add-on', async () => {
    mocks.prisma.subscription.findFirst.mockResolvedValue({
      id: 'subscription-1',
      userId: user.id,
      planId: plan.id,
      status: 'ACTIVE',
      expireAt: futureDate(30),
      deviceLimit: 5,
      whitelistAddonActive: true,
      whitelistAddonExpireAt: futureDate(7),
    })
    mocks.txPaymentCreate.mockResolvedValue({
      ...localPayment,
      subscriptionId: 'subscription-1',
      purchaseType: 'WHITELIST_ADDON',
      amountKopecks: 20000,
    })

    const response = await POST(paymentRequest({
      purchaseType: 'WHITELIST_ADDON',
      deviceLimit: undefined,
    }))

    expect(response.status).toBe(200)
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subscriptionId: 'subscription-1',
        purchaseType: 'WHITELIST_ADDON',
      }),
    })
  })

  it('creates a prorated device limit add-on without extending the subscription', async () => {
    const expireAt = new Date(Date.now() + 15 * 24 * 60 * 60 * 1000)
    mocks.getRemnawaveUser.mockResolvedValue({ response: { expireAt: expireAt.toISOString() } })
    mocks.prisma.subscription.findFirst.mockResolvedValue({
      id: 'subscription-1',
      userId: user.id,
      planId: plan.id,
      status: 'ACTIVE',
      expireAt,
      deviceLimit: 5,
      plan: { id: plan.id, name: plan.name },
    })
    mocks.txPaymentCreate.mockResolvedValue({
      ...localPayment,
      subscriptionId: 'subscription-1',
      purchaseType: 'DEVICE_LIMIT_ADDON',
      deviceLimit: 7,
      amountKopecks: 10000,
    })

    const response = await POST(paymentRequest({
      purchaseType: 'DEVICE_LIMIT_ADDON',
      deviceLimit: 7,
    }))

    expect(response.status).toBe(200)
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        subscriptionId: 'subscription-1',
        purchaseType: 'DEVICE_LIMIT_ADDON',
        deviceLimit: 7,
        amountKopecks: 10000,
        addonSnapshot: expect.objectContaining({
          type: 'DEVICE_LIMIT_ADDON',
          subscriptionId: 'subscription-1',
          fromLimit: 5,
          toLimit: 7,
          additionalDevices: 2,
        }),
      }),
    })
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      amount: 100,
      description: 'Дополнительные устройства',
      metadata: expect.objectContaining({ purchaseType: 'DEVICE_LIMIT_ADDON', deviceLimit: '7' }),
    }))
  })

  it('rejects a device limit add-on disabled for the tariff', async () => {
    mocks.prisma.plan.findUnique.mockResolvedValue({ ...plan, deviceAddonEnabled: false })

    const response = await POST(paymentRequest({
      purchaseType: 'DEVICE_LIMIT_ADDON',
      deviceLimit: 7,
    }))
    const body = await response.json()

    expect(response.status).toBe(404)
    expect(body.error).toContain('недоступны')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('возвращает в приложение StealthNet после оплаты, если платёж создан из приложения', async () => {
    mocks.requireAuth.mockResolvedValue({ uid: user.id, email: user.email, role: 'USER', aud: 'mobile', sid: 'ms-1' })
    const response = await POST(paymentRequest())
    expect(response.status).toBe(200)
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      returnUrl: 'https://cabinet.example/app/payment-return?payment=payment-1',
    }))
  })

  describe('пробный тариф из приложения StealthNet', () => {
    const promoPlan = { ...plan, isPromo: true, priceKopecks: 0, deviceAddonEnabled: false }
    const mobileSession = { uid: user.id, email: user.email, role: 'USER', aud: 'mobile', sid: 'ms-1' }
    const newUser = { ...user, remnawaveId: null, remnawaveUsername: null }
    const deviceKey = 'b'.repeat(64)

    beforeEach(() => {
      mocks.prisma.plan.findUnique.mockResolvedValue(promoPlan)
      mocks.prisma.user.findUnique.mockResolvedValue(newUser)
      mocks.prisma.subscription.count.mockResolvedValue(0)
    })

    it('без ключа телефона просит обновить приложение', async () => {
      mocks.requireAuth.mockResolvedValue(mobileSession)
      const response = await POST(paymentRequest({ planId: promoPlan.id, deviceLimit: undefined }))
      expect(response.status).toBe(400)
      expect((await response.json()).error).toContain('Обновите приложение')
      expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    })

    it('пускает Telegram без почты к пробному только в пределах трёх дней', async () => {
      mocks.requireAuth.mockResolvedValue(mobileSession)
      const pending = { ...newUser, emailVerifiedAt: null, telegramId: 123n }
      mocks.prisma.user.findUnique.mockResolvedValue({ ...pending, mobileTelegramEmailDueAt: new Date(Date.now() + 60_000) })
      const inGrace = await POST(paymentRequest({ planId: promoPlan.id, deviceLimit: undefined }))
      expect((await inGrace.json()).error).toContain('Обновите приложение')

      mocks.prisma.user.findUnique.mockResolvedValue({ ...pending, mobileTelegramEmailDueAt: new Date(Date.now() - 60_000) })
      const expired = await POST(paymentRequest({ planId: promoPlan.id, deviceLimit: undefined, deviceKey }))
      expect(expired.status).toBe(403)
      expect((await expired.json()).code).toBe('EMAIL_VERIFICATION_REQUIRED')
      expect(mocks.createPayment).not.toHaveBeenCalled()
    })

    it.each([409, 503])('отклоняет пробный при найденной записи или ошибке бота (%i)', async (status) => {
      mocks.requireAuth.mockResolvedValue(mobileSession)
      mocks.prisma.user.findUnique.mockResolvedValue({ ...newUser, telegramId: 123n })
      mocks.prisma.trialPlanRedemption.findUnique.mockResolvedValue(null)
      if (status === 409) findBotUser.mockResolvedValueOnce({ id: 12 })
      else findBotUser.mockRejectedValueOnce(new Error('Bot DB unavailable'))

      const response = await POST(paymentRequest({ planId: promoPlan.id, deviceLimit: undefined, deviceKey }))

      expect(response.status).toBe(status)
      expect(findBotUser).toHaveBeenCalledWith(123n)
      expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    })

    it('второй пробный на том же телефоне не выдаёт, даже другому аккаунту', async () => {
      mocks.requireAuth.mockResolvedValue(mobileSession)
      mocks.prisma.trialPlanRedemption.findUnique.mockImplementation(async ({ where }: { where: { deviceKey?: string } }) =>
        where.deviceKey === deviceKey ? { id: 'other-user-trial' } : null
      )
      const response = await POST(paymentRequest({ planId: promoPlan.id, deviceLimit: undefined, deviceKey }))
      expect(response.status).toBe(409)
      expect((await response.json()).error).toContain('На этом телефоне')
      expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    })

    it('в приложении Telegram не нужен; на сайте — по-прежнему нужен', async () => {
      mocks.requireAuth.mockResolvedValue(mobileSession)
      mocks.prisma.trialPlanRedemption.findUnique.mockImplementation(async ({ where }: { where: { deviceKey?: string } }) =>
        where.deviceKey ? null : { payment: { subscriptionProvisionedAt: new Date(), status: 'SUCCEEDED' } }
      )
      const mobile = await POST(paymentRequest({ planId: promoPlan.id, deviceLimit: undefined, deviceKey }))
      // Дошли до проверки «уже использовали на этом аккаунте» — значит, Telegram не потребовался.
      expect(mobile.status).toBe(409)
      expect((await mobile.json()).error).toContain('уже использовали')

      mocks.requireAuth.mockResolvedValue({ uid: user.id, email: user.email, role: 'USER' })
      const web = await POST(paymentRequest({ planId: promoPlan.id, deviceLimit: undefined, deviceKey }))
      expect(web.status).toBe(403)
      expect((await web.json()).error).toContain('Telegram')
    })
  })

  it('creates a local payment, sends it to YooKassa and stores confirmation data', async () => {
    const response = await POST(paymentRequest())
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: user.id,
        planId: plan.id,
        amountKopecks: plan.priceKopecks,
        provider: 'YOOKASSA',
        providerStatus: 'pending',
        checkoutKey: idempotencyKey,
        status: 'PENDING',
      }),
    })
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      amount: 300,
      returnUrl: 'https://cabinet.example/dashboard/billing?paid=1&payment=payment-1',
      idempotenceKey: 'payment-1',
      metadata: expect.objectContaining({
        userId: user.id,
        planId: plan.id,
        localPaymentId: 'payment-1',
      }),
    }))
    expect(mocks.prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'payment-1' },
      data: {
        yookassaId: 'yoo-1',
        yookassaStatus: 'pending',
        externalPaymentId: 'yoo-1',
        providerStatus: 'pending',
        confirmationUrl: 'https://pay.example/confirm',
      },
    })
    expect(body).toEqual({
      confirmationUrl: 'https://pay.example/confirm',
      paymentId: 'yoo-1',
      localPaymentId: 'payment-1',
      provider: 'YOOKASSA',
    })
  })

  it('applies a personal discount only to the base tariff price', async () => {
    mocks.txUserFindUnique.mockResolvedValue({
      personalDiscountPercent: 20,
      nextPurchaseDiscountPercent: 0,
    })
    mocks.txPaymentCreate.mockResolvedValue({
      ...localPayment,
      amountKopecks: 54000,
      originalAmountKopecks: 60000,
      discountPercent: 20,
      discountKopecks: 6000,
      userDiscountType: 'PERSONAL',
      deviceLimit: 8,
    })

    const response = await POST(paymentRequest({ deviceLimit: 8 }))

    expect(response.status).toBe(200)
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amountKopecks: 54000,
        originalAmountKopecks: 60000,
        discountPercent: 20,
        discountKopecks: 6000,
        userDiscountType: 'PERSONAL',
      }),
    })
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 540 }))
  })

  it('consumes a discount assigned to the next tariff purchase', async () => {
    mocks.txUserFindUnique.mockResolvedValue({
      personalDiscountPercent: 10,
      nextPurchaseDiscountPercent: 25,
    })
    mocks.txPaymentCreate.mockResolvedValue({
      ...localPayment,
      amountKopecks: 22500,
      originalAmountKopecks: 30000,
      discountPercent: 25,
      discountKopecks: 7500,
      userDiscountType: 'NEXT_PURCHASE',
    })

    const response = await POST(paymentRequest())

    expect(response.status).toBe(200)
    expect(mocks.txUserUpdateMany).toHaveBeenCalledWith({
      where: { id: user.id, nextPurchaseDiscountPercent: 25 },
      data: { nextPurchaseDiscountPercent: 0 },
    })
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amountKopecks: 22500,
        userDiscountType: 'NEXT_PURCHASE',
      }),
    })
  })

  it('ignores and does not consume an expired next-purchase discount', async () => {
    mocks.txUserFindUnique.mockResolvedValue({
      personalDiscountPercent: 0,
      nextPurchaseDiscountPercent: 20,
      nextPurchaseDiscountExpiresAt: new Date(Date.now() - 60_000),
    })

    const response = await POST(paymentRequest())

    expect(response.status).toBe(200)
    expect(mocks.txUserUpdateMany).not.toHaveBeenCalled()
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amountKopecks: 30000,
        discountKopecks: 0,
        userDiscountType: undefined,
      }),
    })
  })

  it('records the previous tariff when creating a switch payment', async () => {
    mocks.prisma.subscription.findFirst.mockResolvedValue({
      id: 'subscription-1',
      planId: 'old-plan',
      status: 'ACTIVE',
      expireAt: futureDate(30),
      whitelistAddonActive: false,
      plan: { id: 'old-plan', name: 'Старый' },
    })

    const response = await POST(paymentRequest())

    expect(response.status).toBe(200)
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        planSnapshot: expect.objectContaining({
          name: plan.name,
          switchFromPlan: { id: 'old-plan', name: 'Старый' },
        }),
      }),
    })
  })

  it('does not sell bundled whitelist access again during a tariff switch', async () => {
    mocks.prisma.subscription.findFirst.mockResolvedValue({
      id: 'subscription-1',
      planId: 'old-plan',
      status: 'ACTIVE',
      expireAt: futureDate(30),
      whitelistAddonActive: true,
      whitelistAddonExpireAt: futureDate(7),
      plan: { id: 'old-plan', name: 'Старый' },
    })

    const response = await POST(paymentRequest({ whitelistAddon: true }))
    const body = await response.json()

    expect(response.status).toBe(409)
    expect(body.code).toBe('WHITELIST_ADDON_ALREADY_ACTIVE')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('does not sell bundled whitelist access while an existing balance is paused', async () => {
    mocks.prisma.subscription.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: 'subscription-1',
        planId: 'old-plan',
        status: 'EXPIRED',
        expireAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
        whitelistAddonActive: false,
        whitelistAddonRemainingSeconds: 20n * 24n * 60n * 60n,
      })

    const response = await POST(paymentRequest({ whitelistAddon: true }))
    const body = await response.json()

    expect(response.status).toBe(409)
    expect(body.code).toBe('WHITELIST_ADDON_ALREADY_ACTIVE')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('adds the whitelist add-on to a subscription checkout', async () => {
    mocks.txPaymentCreate.mockResolvedValue({
      ...localPayment,
      amountKopecks: 50000,
    })

    const response = await POST(paymentRequest({ whitelistAddon: true }))

    expect(response.status).toBe(200)
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        purchaseType: 'SUBSCRIPTION',
        amountKopecks: 50000,
        originalAmountKopecks: 50000,
        addonSnapshot: expect.objectContaining({
          type: 'WHITELIST_ADDON_BUNDLE',
          priceKopecks: 20000,
          internalSquads: plan.whitelistAddonInternalSquads,
        }),
      }),
    })
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      amount: 500,
      description: expect.stringContaining('Расширенный доступ'),
      metadata: expect.objectContaining({ whitelistAddon: 'true' }),
    }))
  })

  it('records explicit auto-renewal consent and asks YooKassa to save the card', async () => {
    const response = await POST(paymentRequest({
      autoRenewalConsent: true,
      autoRenewalConsentVersion: AUTO_RENEWAL_CONSENT_VERSION,
    }))

    expect(response.status).toBe(200)
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        autoRenewalConsentAcceptedAt: expect.any(Date),
        autoRenewalConsentVersion: AUTO_RENEWAL_CONSENT_VERSION,
      }),
    })
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      savePaymentMethod: true,
      metadata: expect.objectContaining({
        autoRenewalConsentVersion: AUTO_RENEWAL_CONSENT_VERSION,
      }),
    }))
    expect(mocks.createPayment.mock.calls[0]?.[0]).not.toHaveProperty('paymentMethodType')
  })

  it('accepts auto-renewal consent from Telegram only for a bank card subscription', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ ...user, telegramId: 123n })
    const consent = { autoRenewalConsent: true, autoRenewalConsentVersion: AUTO_RENEWAL_CONSENT_VERSION }
    const response = await createPaymentForUser(
      paymentRequest(consent), user.id,
      { telegramBot: true, paymentMethodType: 'bank_card', channel: 'MINIAPP' }
    )

    expect(response.status).toBe(200)
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        autoRenewalConsentAcceptedAt: expect.any(Date),
        autoRenewalConsentVersion: AUTO_RENEWAL_CONSENT_VERSION,
      }),
    })
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      savePaymentMethod: true,
      paymentMethodType: 'bank_card',
    }))

    mocks.createPayment.mockClear()
    const addon = await createPaymentForUser(
      paymentRequest({ ...consent, whitelistAddon: true, idempotencyKey: '7dad4f34-1b9e-4863-9ce1-5db7a29e12f7' }),
      user.id, { telegramBot: true, paymentMethodType: 'bank_card' }
    )
    expect(addon.status).toBe(400)
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('rejects auto-renewal consent with SBP in every channel before any payment is created', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ ...user, telegramId: 123n })
    const consent = { autoRenewalConsent: true, autoRenewalConsentVersion: AUTO_RENEWAL_CONSENT_VERSION }
    for (const options of [
      { telegramBot: true, paymentMethodType: 'sbp' as const },
      { paymentMethodType: 'sbp' as const },
    ]) {
      const response = await createPaymentForUser(paymentRequest(consent), user.id, options)
      expect(response.status).toBe(422)
      expect((await response.json()).error).toBe('Автопродление доступно при оплате картой или SberPay')
    }
    expect(mocks.prisma.plan.findUnique).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('does not accept auto-renewal consent for providers without recurring payments', async () => {
    const response = await POST(paymentRequest({
      provider: 'PLATEGA',
      autoRenewalConsent: true,
      autoRenewalConsentVersion: AUTO_RENEWAL_CONSENT_VERSION,
    }))
    const body = await response.json()

    expect(response.status).toBe(422)
    expect(body.error).toContain('ЮKassa')
    expect(mocks.prisma.plan.findUnique).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  describe('выбор «Оплатить один раз» и старое согласие', () => {
    const awaitingSetting = {
      planId: plan.id,
      status: 'AWAITING_PAYMENT_METHOD',
      paymentMethodIdEncrypted: null,
      consentAcceptedAt: new Date('2026-11-01T00:00:00.000Z'),
      consentVersion: AUTO_RENEWAL_CONSENT_VERSION,
    }

    beforeEach(() => {
      mocks.prisma.autoRenewal.findUnique.mockResolvedValue(awaitingSetting)
    })

    it('never asks YooKassa to save the card after an explicit one-time choice', async () => {
      const web = await POST(paymentRequest({ oneTimeChoice: true }))
      expect(web.status).toBe(200)
      expect(mocks.createPayment).toHaveBeenLastCalledWith(expect.objectContaining({ savePaymentMethod: false }))

      mocks.prisma.user.findUnique.mockResolvedValue({ ...user, telegramId: 123n })
      const telegram = await createPaymentForUser(
        paymentRequest({ oneTimeChoice: true, idempotencyKey: '8dad4f34-1b9e-4863-9ce1-5db7a29e12f7' }), user.id,
        { telegramBot: true, paymentMethodType: 'bank_card', channel: 'MINIAPP' }
      )
      expect(telegram.status).toBe(200)
      expect(mocks.createPayment).toHaveBeenLastCalledWith(expect.objectContaining({
        savePaymentMethod: false,
        paymentMethodType: 'bank_card',
      }))
      expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({ autoRenewalConsentAcceptedAt: null }),
      })
    })

    it('does not resume a pending checkout that may save the card after a one-time choice', async () => {
      mocks.prisma.payment.findFirst.mockResolvedValue({
        id: 'payment-pending',
        userId: user.id,
        planId: plan.id,
        purchaseType: 'SUBSCRIPTION',
        provider: 'YOOKASSA',
        status: 'PENDING',
        deviceLimit: plan.deviceLimit,
        confirmationUrl: 'https://pay.example/continue',
        externalPaymentId: 'yoo-pending',
        yookassaId: 'yoo-pending',
        addonSnapshot: null,
        autoRenewalConsentAcceptedAt: null,
      })

      const response = await POST(paymentRequest({ oneTimeChoice: true }))
      const body = await response.json()

      expect(response.status).toBe(200)
      expect(body.resumed).toBeUndefined()
      expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({ savePaymentMethod: false }))
    })

    it('keeps saving the card on the earlier consent when the single «Оплатить» button is used', async () => {
      const response = await POST(paymentRequest())
      expect(response.status).toBe(200)
      expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({
        savePaymentMethod: true,
        metadata: expect.objectContaining({ autoRenewalSave: 'earlier_consent' }),
      }))
    })

    it('marks only the save on the earlier consent, not a one-time choice or a checkout consent', async () => {
      await POST(paymentRequest({ oneTimeChoice: true }))
      await POST(paymentRequest({
        autoRenewalConsent: true,
        autoRenewalConsentVersion: AUTO_RENEWAL_CONSENT_VERSION,
        idempotencyKey: 'adad4f34-1b9e-4863-9ce1-5db7a29e12f7',
      }))
      expect(mocks.createPayment).toHaveBeenCalledTimes(2)
      for (const [input] of mocks.createPayment.mock.calls) {
        expect(input.metadata).not.toHaveProperty('autoRenewalSave')
      }
    })

    it('rejects a request that is both a one-time choice and an auto-renewal consent', async () => {
      const response = await POST(paymentRequest({
        oneTimeChoice: true,
        autoRenewalConsent: true,
        autoRenewalConsentVersion: AUTO_RENEWAL_CONSENT_VERSION,
      }))

      expect(response.status).toBe(400)
      expect((await response.json()).error).toBe('Неверный выбор оплаты')
      expect(mocks.prisma.plan.findUnique).not.toHaveBeenCalled()
      expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
      expect(mocks.createPayment).not.toHaveBeenCalled()
    })
  })

  it('creates a one-time payment after a consented attempt failed at YooKassa', async () => {
    type StoredPayment = Record<string, unknown> & { id: string; checkoutKey?: string; status: string }
    const stored: StoredPayment[] = []
    mocks.txPaymentCreate.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
      const payment = { ...data, id: `payment-${stored.length + 1}` } as StoredPayment
      stored.push(payment)
      return payment
    })
    mocks.prisma.payment.update.mockImplementation(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
      const payment = stored.find(item => item.id === where.id)
      if (payment) Object.assign(payment, data)
      return payment ?? {}
    })
    mocks.prisma.payment.findUnique.mockImplementation(async ({ where }: {
      where: { id?: string; userId_checkoutKey?: { checkoutKey: string } }
    }) => stored.find(item => (where.userId_checkoutKey
      ? item.checkoutKey === where.userId_checkoutKey.checkoutKey
      : item.id === where.id)) ?? null)
    mocks.prisma.payment.findFirst.mockImplementation(async () => stored.find(item => item.status === 'PENDING') ?? null)
    mocks.createPayment
      .mockRejectedValueOnce(Object.assign(new Error('provider rejected request'), {
        status: 403,
        providerCode: 'forbidden',
        providerDescription: 'Insufficient permission',
      }))
      .mockResolvedValueOnce({
        id: 'yoo-2',
        status: 'pending',
        confirmation: { confirmation_url: 'https://pay.example/one-time' },
      })

    const consented = await POST(paymentRequest({
      autoRenewalConsent: true,
      autoRenewalConsentVersion: AUTO_RENEWAL_CONSENT_VERSION,
    }))
    expect(consented.status).toBe(502)
    expect((await consented.json()).code).toBe('YOOKASSA_AUTOPAYMENTS_UNAVAILABLE')
    expect(stored[0]?.status).toBe('CANCELED')

    // Сайт сбрасывает ключ после этой ошибки, а у «один раз» свой отпечаток — новый ключ.
    const oneTime = await POST(paymentRequest({
      oneTimeChoice: true,
      idempotencyKey: '9dad4f34-1b9e-4863-9ce1-5db7a29e12f7',
    }))
    const body = await oneTime.json()

    expect(oneTime.status).toBe(200)
    expect(body.code).not.toBe('PAYMENT_IDEMPOTENCY_CONFLICT')
    expect(body.confirmationUrl).toBe('https://pay.example/one-time')
    expect(stored).toHaveLength(2)
    expect(stored[1]).toMatchObject({ autoRenewalConsentAcceptedAt: null, status: 'PENDING' })
    expect(mocks.createPayment).toHaveBeenLastCalledWith(expect.objectContaining({ savePaymentMethod: false }))
  })

  it('does not create payments before email verification', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      ...user,
      emailVerifiedAt: null,
      telegramId: 123n,
    })

    const response = await POST(paymentRequest())
    const body = await response.json()

    expect(response.status).toBe(403)
    expect(body).toEqual({
      error: 'Подтвердите email перед оплатой',
      code: 'EMAIL_VERIFICATION_REQUIRED',
      actionHref: '/telegram-email',
    })
    expect(mocks.reconcileStalePendingPaymentsForUser).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('returns the existing checkout when the same request is retried', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'payment-existing',
      userId: user.id,
      planId: plan.id,
      amountKopecks: plan.priceKopecks,
      provider: 'YOOKASSA',
      externalPaymentId: 'yoo-existing',
      yookassaId: 'yoo-existing',
      confirmationUrl: 'https://pay.example/existing',
      promoCodeSnapshot: null,
      deviceLimit: plan.deviceLimit,
      status: 'PENDING',
      purchaseType: 'SUBSCRIPTION',
    })

    const response = await POST(paymentRequest())
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toEqual({
      confirmationUrl: 'https://pay.example/existing',
      paymentId: 'yoo-existing',
      localPaymentId: 'payment-existing',
      provider: 'YOOKASSA',
      idempotent: true,
    })
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('returns a fresh matching checkout instead of creating a duplicate payment', async () => {
    mocks.prisma.payment.findFirst.mockResolvedValue({
      id: 'payment-pending',
      userId: user.id,
      planId: plan.id,
      purchaseType: 'SUBSCRIPTION',
      provider: 'YOOKASSA',
      status: 'PENDING',
      deviceLimit: plan.deviceLimit,
      confirmationUrl: 'https://pay.example/continue',
      externalPaymentId: 'yoo-pending',
      yookassaId: 'yoo-pending',
      addonSnapshot: null,
      autoRenewalConsentAcceptedAt: null,
    })

    const response = await POST(paymentRequest({
      idempotencyKey: '527e89d3-9708-4ca5-9cb5-d3c08e1bcc35',
    }))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(body).toEqual({
      confirmationUrl: 'https://pay.example/continue',
      paymentId: 'yoo-pending',
      localPaymentId: 'payment-pending',
      provider: 'YOOKASSA',
      resumed: true,
    })
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('rejects reuse of a checkout key with different parameters', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'payment-existing',
      userId: user.id,
      planId: 'another-plan',
      provider: 'YOOKASSA',
      promoCodeSnapshot: null,
      deviceLimit: plan.deviceLimit,
      status: 'PENDING',
      confirmationUrl: 'https://pay.example/existing',
    })

    const response = await POST(paymentRequest())
    const body = await response.json()

    expect(response.status).toBe(409)
    expect(body.code).toBe('PAYMENT_IDEMPOTENCY_CONFLICT')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects a free non-promo plan before creating payment records', async () => {
    mocks.prisma.plan.findUnique.mockResolvedValue({ ...plan, priceKopecks: 0, isPromo: false })

    const response = await POST(paymentRequest())
    const body = await response.json()

    expect(response.status).toBe(400)
    expect(body.error).toContain('Бесплатный тариф')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('requires an idempotency key before creating payment records', async () => {
    const response = await POST(new Request('http://localhost:3000/api/payment/create', {
      method: 'POST',
      body: JSON.stringify({ planId: plan.id }),
    }))

    expect(response.status).toBe(400)
    expect(mocks.prisma.plan.findUnique).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('cancels the local payment and promo redemption when YooKassa rejects creation', async () => {
    mocks.createPayment.mockRejectedValue(new Error('bad credentials'))

    const response = await POST(paymentRequest())
    const body = await response.json()

    expect(response.status).toBe(502)
    expect(body.error).toContain('ЮKassa')
    expect(body.code).toBe('PAYMENT_PROVIDER_CREATE_FAILED')
    expect(mocks.prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'payment-1' },
      data: {
        status: 'CANCELED',
        providerStatus: 'failed',
        provisioningError: 'bad credentials',
      },
    })
    expect(mocks.prisma.promoCodeRedemption.updateMany).toHaveBeenCalledWith({
      where: { paymentId: 'payment-1' },
      data: { status: 'CANCELED' },
    })
  })

  it('retries YooKassa creation once after a network failure with the same idempotence key', async () => {
    vi.useFakeTimers()
    try {
      mocks.createPayment.mockRejectedValueOnce(new TypeError('fetch failed'))

      const promise = POST(paymentRequest())
      await vi.advanceTimersByTimeAsync(500)
      const response = await promise

      expect(response.status).toBe(200)
      expect(mocks.createPayment).toHaveBeenCalledTimes(2)
      const calls = mocks.createPayment.mock.calls as Array<[{ idempotenceKey: string }]>
      expect(calls[0]![0].idempotenceKey).toBe('payment-1')
      expect(calls[1]![0].idempotenceKey).toBe('payment-1')
      expect(mocks.prisma.payment.update).not.toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: 'CANCELED' }),
      }))
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels the local payment once when both YooKassa attempts fail on the network', async () => {
    vi.useFakeTimers()
    try {
      mocks.createPayment.mockRejectedValue(new TypeError('fetch failed'))

      const promise = POST(paymentRequest())
      await vi.advanceTimersByTimeAsync(500)
      const response = await promise
      const body = await response.json()

      expect(response.status).toBe(502)
      expect(body.code).toBe('PAYMENT_PROVIDER_CREATE_FAILED')
      expect(mocks.createPayment).toHaveBeenCalledTimes(2)
      expect(mocks.prisma.payment.update).toHaveBeenCalledTimes(1)
      expect(mocks.prisma.payment.update).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ status: 'CANCELED' }),
      }))
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not retry when YooKassa answered with an HTTP error', async () => {
    mocks.createPayment.mockRejectedValue(Object.assign(new Error('rejected'), {
      status: 400,
      providerCode: 'invalid_request',
    }))

    const response = await POST(paymentRequest())

    expect(response.status).toBe(502)
    expect(mocks.createPayment).toHaveBeenCalledTimes(1)
  })

  it('classifies transient provider errors', () => {
    expect(isTransientProviderError(new TypeError('fetch failed'))).toBe(true)
    expect(isTransientProviderError(Object.assign(new Error('x'), { code: 'ECONNRESET' }))).toBe(true)
    expect(isTransientProviderError(Object.assign(new Error('x'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } }))).toBe(true)
    expect(isTransientProviderError(new DOMException('timeout', 'TimeoutError'))).toBe(true)
    expect(isTransientProviderError(new DOMException('aborted', 'AbortError'))).toBe(true)
    expect(isTransientProviderError(Object.assign(new Error('x'), { status: 500 }))).toBe(false)
    expect(isTransientProviderError(new Error('bad credentials'))).toBe(false)
    expect(isTransientProviderError(null)).toBe(false)
  })

  it('reports unavailable YooKassa autopayments without blaming credentials', async () => {
    mocks.createPayment.mockRejectedValue(Object.assign(new Error('provider rejected request'), {
      status: 403,
      providerCode: 'forbidden',
      providerDescription: 'Insufficient permission',
    }))

    const response = await POST(paymentRequest({
      autoRenewalConsent: true,
      autoRenewalConsentVersion: AUTO_RENEWAL_CONSENT_VERSION,
    }))
    const body = await response.json()

    expect(response.status).toBe(502)
    expect(body.code).toBe('YOOKASSA_AUTOPAYMENTS_UNAVAILABLE')
    expect(body.error).toContain('автоплатежи')
    expect(body.error).not.toContain('Shop ID')
  })

  it('reports YooKassa authorization failures separately', async () => {
    mocks.createPayment.mockRejectedValue(Object.assign(new Error('unauthorized'), {
      status: 401,
      providerCode: 'invalid_credentials',
    }))

    const response = await POST(paymentRequest())
    const body = await response.json()

    expect(response.status).toBe(502)
    expect(body.code).toBe('YOOKASSA_AUTH_FAILED')
    expect(body.error).toContain('Shop ID')
  })

  it('creates an internal PayAnyWay form redirect without calling YooKassa', async () => {
    const response = await POST(paymentRequest({ planId: plan.id, provider: 'PAYANYWAY' }))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ provider: 'PAYANYWAY', providerStatus: 'pending' }),
    })
    expect(mocks.createPayment).not.toHaveBeenCalled()
    expect(mocks.prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'payment-1' },
      data: {
        confirmationUrl: 'https://cabinet.example/api/payment/payanyway/redirect?payment=payment-1',
      },
    })
    expect(body).toEqual({
      confirmationUrl: 'https://cabinet.example/api/payment/payanyway/redirect?payment=payment-1',
      paymentId: 'payment-1',
      localPaymentId: 'payment-1',
      provider: 'PAYANYWAY',
    })
  })

  it('calculates extra devices on the server and freezes the selected limit', async () => {
    mocks.txPaymentCreate.mockResolvedValue({
      ...localPayment,
      amountKopecks: 60000,
      originalAmountKopecks: 60000,
      deviceLimit: 8,
    })

    const response = await POST(paymentRequest({ deviceLimit: 8 }))

    expect(response.status).toBe(200)
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        deviceLimit: 8,
        originalAmountKopecks: 60000,
        amountKopecks: 60000,
        planSnapshot: expect.objectContaining({
          baseDeviceLimit: 5,
          selectedDeviceLimit: 8,
          extraDeviceCount: 3,
          extraDeviceAmountKopecks: 30000,
        }),
      }),
    })
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      amount: 600,
      metadata: expect.objectContaining({ deviceLimit: '8' }),
    }))
  })

  it('rejects extra devices in a new subscription when the option is disabled', async () => {
    mocks.prisma.plan.findUnique.mockResolvedValue({ ...plan, deviceAddonEnabled: false })

    const response = await POST(paymentRequest({ deviceLimit: 8 }))
    const body = await response.json()

    expect(response.status).toBe(422)
    expect(body.error).toContain('недоступны')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('accepts an unlimited tariff without auto-renewal and rejects a custom device limit', async () => {
    mocks.prisma.plan.findUnique.mockResolvedValue({
      ...plan,
      unlimitedDuration: true,
      unlimitedDevices: true,
      deviceAddonEnabled: false,
    })

    const response = await POST(paymentRequest({ deviceLimit: 8 }))
    const body = await response.json()

    expect(response.status).toBe(422)
    expect(body.error).toContain('безлимит устройств')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects auto-renewal for an unlimited duration tariff', async () => {
    mocks.prisma.plan.findUnique.mockResolvedValue({ ...plan, unlimitedDuration: true })

    const response = await POST(paymentRequest({
      autoRenewalConsent: true,
      autoRenewalConsentVersion: AUTO_RENEWAL_CONSENT_VERSION,
    }))
    const body = await response.json()

    expect(response.status).toBe(422)
    expect(body.error).toContain('не требует автопродления')
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it.each(['PLATEGA', 'YOOKASSA'] as const)('resumes whitelist invoices only from the selected %s provider', async (provider) => {
    mocks.prisma.user.findUnique.mockResolvedValue({ ...user, telegramId: 123n })
    mocks.prisma.subscription.findFirst.mockResolvedValue({ id: 'subscription-1', planId: plan.id, status: 'ACTIVE', expireAt: futureDate(30) })
    const oldProvider = provider === 'PLATEGA' ? 'YOOKASSA' : 'PLATEGA'
    const oldInvoice = { id: 'old-invoice', provider: oldProvider, status: 'PENDING', checkoutKey: 'old-key', confirmationUrl: 'https://wrong-provider.test' }
    mocks.prisma.payment.findFirst.mockImplementation(async ({ where }) => where.purchaseType === 'WHITELIST_ADDON' && (!where.provider || where.provider === oldProvider) ? oldInvoice : null)
    mocks.txPaymentCreate.mockResolvedValue({ ...localPayment, amountKopecks: 20000, provider, purchaseType: 'WHITELIST_ADDON', subscriptionId: 'subscription-1' })
    const response = await createPaymentForUser(paymentRequest({ purchaseType: 'WHITELIST_ADDON', provider }), user.id, { telegramBot: true })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ provider, localPaymentId: 'payment-1' })
    expect(mocks.prisma.payment.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ purchaseType: 'WHITELIST_ADDON', provider }) }))
    expect(provider === 'PLATEGA' ? mocks.createPlategaPayment : mocks.createPayment).toHaveBeenCalledOnce()
    expect(provider === 'PLATEGA' ? mocks.createPayment : mocks.createPlategaPayment).not.toHaveBeenCalled()
  })

  it('reuses a pending whitelist invoice from the same provider without creating another', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ ...user, telegramId: 123n })
    mocks.prisma.subscription.findFirst.mockResolvedValue({ id: 'subscription-1', planId: plan.id, status: 'ACTIVE', expireAt: futureDate(30) })
    mocks.prisma.payment.findFirst.mockResolvedValue({ id: 'existing', provider: 'PLATEGA', status: 'PENDING', checkoutKey: 'previous-key', confirmationUrl: 'https://pay.platega.io/existing' })
    const response = await createPaymentForUser(paymentRequest({ purchaseType: 'WHITELIST_ADDON', provider: 'PLATEGA' }), user.id, { telegramBot: true })
    expect(await response.json()).toMatchObject({ localPaymentId: 'existing', provider: 'PLATEGA', resumed: true })
    expect(mocks.createPlategaPayment).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('creates a Platega checkout and stores the external transaction', async () => {
    const response = await POST(paymentRequest({ planId: plan.id, provider: 'PLATEGA' }))
    const body = await response.json()

    expect(response.status).toBe(200)
    expect(mocks.txPaymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ provider: 'PLATEGA', providerStatus: 'pending' }),
    })
    expect(mocks.createPayment).not.toHaveBeenCalled()
    expect(mocks.createPlategaPayment).toHaveBeenCalledWith({
      amountKopecks: 30000,
      description: expect.any(String),
      returnUrl: 'https://cabinet.example/dashboard/billing?paid=1&payment=payment-1',
      failedUrl: 'https://cabinet.example/dashboard/billing?paid=1&payment=payment-1',
      payload: 'payment-1',
      metadata: { userId: 'user-1', userName: 'user@example.com' },
    })
    expect(mocks.prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'payment-1' },
      data: {
        externalPaymentId: 'platega-1',
        providerStatus: 'PENDING',
        confirmationUrl: 'https://pay.platega.io/?id=platega-1',
      },
    })
    expect(body).toEqual({
      confirmationUrl: 'https://pay.platega.io/?id=platega-1',
      paymentId: 'platega-1',
      localPaymentId: 'payment-1',
      provider: 'PLATEGA',
    })
  })
})
