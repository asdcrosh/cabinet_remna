import { Prisma } from '@prisma/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  provisionPaymentSubscription: vi.fn(),
  findRemnashopUserByTelegramId: vi.fn(),
  notifyUser: vi.fn(),
  logWarn: vi.fn(),
  grantNextPurchaseDiscount: vi.fn(),
  getEffectiveReferralSettings: vi.fn(),
  isFeatureEnabled: vi.fn(),
  tx: {
    payment: { create: vi.fn() },
    trialPlanRedemption: { create: vi.fn() },
    welcomeBonusRedemption: { create: vi.fn() },
  },
  prisma: {
    welcomeBonusSetting: { findUnique: vi.fn() },
    user: { findUnique: vi.fn(), update: vi.fn() },
    payment: { update: vi.fn(), findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
}))

vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/provisioning', () => ({ provisionPaymentSubscription: mocks.provisionPaymentSubscription }))
vi.mock('@/lib/telegram-link-sync', () => ({ findRemnashopUserByTelegramId: mocks.findRemnashopUserByTelegramId }))
vi.mock('@/lib/notifications', () => ({ notifyUser: mocks.notifyUser }))
vi.mock('@/lib/user-discounts', () => ({ grantNextPurchaseDiscount: mocks.grantNextPurchaseDiscount }))
vi.mock('@/lib/referral-settings', () => ({ getEffectiveReferralSettings: mocks.getEffectiveReferralSettings }))
vi.mock('@/lib/feature-flags', () => ({ isFeatureEnabled: mocks.isFeatureEnabled }))
vi.mock('@/lib/logger', () => ({ logWarn: mocks.logWarn }))

import { readPlanPurchaseSnapshot } from '@/lib/plan-purchase'
import {
  AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS,
  grantWelcomeTrial,
  grantWelcomeTrialOnLogin,
  isWelcomeTrialAvailable,
  notifyWelcomeTrialReady,
  pluralDays,
  referralWelcomeText,
  welcomeTrialReadyText,
} from './welcome-trial'

const now = new Date('2026-12-02T12:00:00.000Z')

const trialPlan = {
  id: 'plan-trial',
  name: 'Пробный',
  priceKopecks: 0,
  durationDays: 3,
  unlimitedDuration: false,
  trafficLimitGb: 50,
  deviceLimit: 1,
  maxDeviceLimit: 1,
  unlimitedDevices: false,
  deviceAddonEnabled: false,
  extraDevicePriceKopecks: 0,
  activeInternalSquads: ['squad-1'],
  externalSquadUuid: null,
  whitelistAddonEnabled: false,
  whitelistAddonPriceKopecks: 0,
  whitelistAddonInternalSquads: [],
  isActive: true,
  isPromo: true,
}

const setting = {
  id: 'default',
  enabled: true,
  type: 'NONE',
  trialEnabled: true,
  trialPlanId: trialPlan.id,
  bonusAttemptsEnabled: false,
  bonusAttempts: 0,
  promoCodeEnabled: false,
  promoCodeId: null,
  trialPlan,
}

const referralSettings = { referredTrialDays: 7, referredDiscountPercent: 20, referredDiscountHoursAfterTrial: 48 }

beforeEach(() => {
  mocks.getEffectiveReferralSettings.mockResolvedValue(referralSettings)
  mocks.isFeatureEnabled.mockResolvedValue(true)
  mocks.grantNextPurchaseDiscount.mockResolvedValue({ applied: true })
})

const newTelegramUser = {
  id: 'user-1',
  email: 'tg_1@pending.invalid',
  emailVerifiedAt: null,
  telegramId: BigInt(1001),
  role: 'USER',
  createdAt: new Date('2026-12-02T11:00:00.000Z'),
  remnashopUserId: null,
  remnashopSyncedAt: new Date('2026-12-02T11:00:00.000Z'),
  remnawaveId: null,
  remnawaveUuid: null,
  remnawaveUsername: null,
  subscriptions: [],
  payments: [],
  trialPlanRedemptions: [],
  welcomeBonusRedemptions: [],
}

describe('grantWelcomeTrial', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prisma.welcomeBonusSetting.findUnique.mockResolvedValue(setting)
    mocks.prisma.user.findUnique.mockResolvedValue(newTelegramUser)
    mocks.prisma.$transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx))
    mocks.tx.payment.create.mockResolvedValue({ id: 'payment-1' })
    mocks.tx.trialPlanRedemption.create.mockResolvedValue({ id: 'trial-1' })
    mocks.tx.welcomeBonusRedemption.create.mockResolvedValue({ id: 'welcome-1' })
    mocks.provisionPaymentSubscription.mockResolvedValue({})
    mocks.findRemnashopUserByTelegramId.mockResolvedValue(null)
    vi.stubEnv('REMNASHOP_DATABASE_URL', 'postgres://remnashop.test/db')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('grants a trial to a new verified Telegram user', async () => {
    const result = await grantWelcomeTrial({ userId: 'user-1', channel: 'BOT' }, now)

    expect(result).toEqual({ status: 'granted', paymentId: 'payment-1', planName: 'Пробный', durationDays: 3 })
    expect(mocks.tx.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-1',
        planId: trialPlan.id,
        amountKopecks: 0,
        provider: 'LOCAL',
        status: 'SUCCEEDED',
        purchaseChannel: 'BOT',
        paidAt: now,
        promoCodeSnapshot: { type: 'welcome_trial', offerId: 'default', planId: trialPlan.id },
      }),
    })
    expect(mocks.tx.trialPlanRedemption.create).toHaveBeenCalledWith({
      data: { userId: 'user-1', planId: trialPlan.id, paymentId: 'payment-1' },
    })
    expect(mocks.tx.welcomeBonusRedemption.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ userId: 'user-1', type: 'TRIAL_PLAN', settingId: 'default', paymentId: 'payment-1' }),
    })
    expect(mocks.prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    })
    expect(mocks.provisionPaymentSubscription).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1',
      paymentId: 'payment-1',
      plan: expect.objectContaining({ id: trialPlan.id, durationDays: 3 }),
    }))
    expect(mocks.findRemnashopUserByTelegramId).not.toHaveBeenCalled()
  })

  it('refuses when welcome bonus is off or has no trial', async () => {
    mocks.prisma.welcomeBonusSetting.findUnique.mockResolvedValueOnce({ ...setting, enabled: false })
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'WEB' }, now)).toEqual({ status: 'ineligible', reason: 'disabled' })

    mocks.prisma.welcomeBonusSetting.findUnique.mockResolvedValueOnce(null)
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'WEB' }, now)).toEqual({ status: 'ineligible', reason: 'disabled' })

    mocks.prisma.welcomeBonusSetting.findUnique.mockResolvedValueOnce({
      ...setting,
      trialEnabled: false,
      promoCodeEnabled: true,
      promoCodeId: 'promo-1',
      type: 'PROMO_CODE',
    })
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'WEB' }, now)).toEqual({ status: 'ineligible', reason: 'disabled' })

    mocks.prisma.welcomeBonusSetting.findUnique.mockResolvedValueOnce({ ...setting, trialPlan: { ...trialPlan, isPromo: false } })
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'WEB' }, now)).toEqual({ status: 'ineligible', reason: 'not_configured' })

    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('reports whether the trial can be issued at all, using the same checks', async () => {
    mocks.prisma.welcomeBonusSetting.findUnique.mockResolvedValueOnce(setting)
    expect(await isWelcomeTrialAvailable()).toBe(true)
    mocks.prisma.welcomeBonusSetting.findUnique.mockResolvedValueOnce({ ...setting, enabled: false })
    expect(await isWelcomeTrialAvailable()).toBe(false)
    mocks.prisma.welcomeBonusSetting.findUnique.mockResolvedValueOnce(null)
    expect(await isWelcomeTrialAvailable()).toBe(false)
    mocks.prisma.welcomeBonusSetting.findUnique.mockResolvedValueOnce({ ...setting, trialPlan: { ...trialPlan, isActive: false } })
    expect(await isWelcomeTrialAvailable()).toBe(false)
  })

  it('refuses users with any subscription, payment, trial, welcome bonus or panel link', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ subscriptions: [{ id: 'sub-1' }] }, 'existing_customer'],
      [{ payments: [{ id: 'pay-1' }] }, 'existing_customer'],
      [{ remnashopUserId: 7 }, 'existing_customer'],
      [{ remnawaveId: 7 }, 'existing_customer'],
      [{ remnawaveUuid: 'uuid-1' }, 'existing_customer'],
      [{ remnawaveUsername: 'user_1' }, 'existing_customer'],
      [{ role: 'ADMIN' }, 'existing_customer'],
      [{ trialPlanRedemptions: [{ id: 'trial-1' }] }, 'already_used'],
      [{ welcomeBonusRedemptions: [{ id: 'welcome-1' }] }, 'already_used'],
    ]

    for (const [patch, reason] of cases) {
      mocks.prisma.user.findUnique.mockResolvedValueOnce({ ...newTelegramUser, ...patch })
      expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'WEB' }, now)).toEqual({ status: 'ineligible', reason })
    }

    mocks.prisma.user.findUnique.mockResolvedValueOnce(null)
    expect(await grantWelcomeTrial({ userId: 'missing', channel: 'WEB' }, now)).toEqual({ status: 'ineligible', reason: 'not_found' })

    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
  })

  it('refuses unverified email and pending Telegram e-mails', async () => {
    mocks.prisma.user.findUnique.mockResolvedValueOnce({
      ...newTelegramUser,
      telegramId: null,
      email: 'person@example.com',
      emailVerifiedAt: null,
    })
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'WEB' }, now)).toEqual({ status: 'ineligible', reason: 'untrusted' })

    mocks.prisma.user.findUnique.mockResolvedValueOnce({
      ...newTelegramUser,
      telegramId: null,
      email: 'tg_1@pending.invalid',
      emailVerifiedAt: now,
    })
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'WEB' }, now)).toEqual({ status: 'ineligible', reason: 'untrusted' })

    mocks.prisma.user.findUnique.mockResolvedValueOnce({
      ...newTelegramUser,
      telegramId: null,
      email: 'person@example.com',
      emailVerifiedAt: now,
    })
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'WEB' }, now)).toMatchObject({ status: 'granted' })
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('checks Remnashop for Telegram users and retries after a failed check', async () => {
    const unchecked = { ...newTelegramUser, remnashopSyncedAt: null }

    mocks.prisma.user.findUnique.mockResolvedValueOnce(unchecked)
    mocks.findRemnashopUserByTelegramId.mockResolvedValueOnce({ id: 5, telegram_id: '1001' })
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'BOT' }, now)).toEqual({ status: 'ineligible', reason: 'existing_customer' })
    expect(mocks.findRemnashopUserByTelegramId).toHaveBeenLastCalledWith(BigInt(1001))

    mocks.prisma.user.findUnique.mockResolvedValueOnce(unchecked)
    mocks.findRemnashopUserByTelegramId.mockRejectedValueOnce(new Error('remnashop down'))
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'BOT' }, now)).toEqual({ status: 'ineligible', reason: 'check_failed' })
    expect(mocks.prisma.user.update).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()

    mocks.prisma.user.findUnique.mockResolvedValueOnce(unchecked)
    mocks.findRemnashopUserByTelegramId.mockResolvedValueOnce(null)
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'BOT' }, now)).toMatchObject({ status: 'granted' })
    expect(mocks.prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { remnashopSyncedAt: now },
    })
  })

  it('grants without Remnashop configured and keeps the user unchecked', async () => {
    vi.stubEnv('REMNASHOP_DATABASE_URL', '')
    mocks.prisma.user.findUnique.mockResolvedValueOnce({ ...newTelegramUser, remnashopSyncedAt: null })

    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'BOT' }, now)).toMatchObject({ status: 'granted' })
    expect(mocks.findRemnashopUserByTelegramId).not.toHaveBeenCalled()
    expect(mocks.prisma.user.update).not.toHaveBeenCalled()
  })

  it('treats a concurrent duplicate as already used', async () => {
    mocks.prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', { code: 'P2002', clientVersion: 'test' })
    )

    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'MINIAPP' }, now)).toEqual({ status: 'ineligible', reason: 'already_used' })
    expect(mocks.provisionPaymentSubscription).not.toHaveBeenCalled()
  })

  it('treats a serialization conflict as already used', async () => {
    mocks.prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Transaction failed due to a write conflict', { code: 'P2034', clientVersion: 'test' })
    )

    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'MINIAPP' }, now)).toEqual({ status: 'ineligible', reason: 'already_used' })
    expect(mocks.provisionPaymentSubscription).not.toHaveBeenCalled()
  })

  it('skips accounts older than maxAccountAgeDays', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      ...newTelegramUser,
      createdAt: new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000),
    })

    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'BOT', maxAccountAgeDays: AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS }, now))
      .toEqual({ status: 'ineligible', reason: 'too_old' })
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()

    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'ADMIN' }, now)).toMatchObject({ status: 'granted' })
  })

  it('marks provisioning failures and reports provisioning', async () => {
    mocks.provisionPaymentSubscription.mockRejectedValueOnce(new Error('remnawave unavailable'))

    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'WEB' }, now)).toEqual({ status: 'provisioning', paymentId: 'payment-1' })
    expect(mocks.prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'payment-1' },
      data: { provisioningError: 'remnawave unavailable' },
    })
  })
})

describe('grantWelcomeTrial for an invited user', () => {
  const invited = { ...newTelegramUser, referredById: 'friend-1', referredBy: { name: 'Иван', telegramUsername: 'ivan_tg' } }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getEffectiveReferralSettings.mockResolvedValue(referralSettings)
    mocks.isFeatureEnabled.mockResolvedValue(true)
    mocks.grantNextPurchaseDiscount.mockResolvedValue({ applied: true })
    mocks.prisma.welcomeBonusSetting.findUnique.mockResolvedValue(setting)
    mocks.prisma.user.findUnique.mockResolvedValue(invited)
    mocks.prisma.$transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx))
    mocks.tx.payment.create.mockResolvedValue({ id: 'payment-1' })
    mocks.provisionPaymentSubscription.mockResolvedValue({})
    vi.stubEnv('REMNASHOP_DATABASE_URL', '')
  })

  afterEach(() => vi.unstubAllEnvs())

  it('gives 7 days on a 3-day plan and a 20% discount until 48 h after the trial', async () => {
    const result = await grantWelcomeTrial({ userId: 'user-1', channel: 'BOT' }, now)

    expect(result).toEqual({ status: 'granted', paymentId: 'payment-1', planName: 'Пробный', durationDays: 7, referral: { referrerName: 'Иван', discountPercent: 20 } })
    expect(mocks.provisionPaymentSubscription).toHaveBeenCalledWith(expect.objectContaining({
      plan: expect.objectContaining({ durationDays: 7 }),
    }))
    expect(mocks.tx.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        promoCodeSnapshot: { type: 'welcome_trial', offerId: 'default', planId: trialPlan.id, referred: true, durationDays: 7 },
      }),
    })
    // Выдача берёт срок из planSnapshot платежа — он тоже 7 дней.
    const snapshot = mocks.tx.payment.create.mock.calls[0]?.[0].data.planSnapshot
    expect(snapshot.durationDays).toBe(7)
    expect(readPlanPurchaseSnapshot(snapshot)?.durationDays).toBe(7)
    expect(mocks.grantNextPurchaseDiscount).toHaveBeenCalledWith(
      { userId: 'user-1', percent: 20, expiresAt: new Date(now.getTime() + (7 * 24 + 48) * 3600_000) },
      now
    )
  })

  it('does not lower a plan that is longer than the invitee trial', async () => {
    mocks.getEffectiveReferralSettings.mockResolvedValue({ ...referralSettings, referredTrialDays: 2 })
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'BOT' }, now)).toMatchObject({ durationDays: 3 })
    expect(mocks.tx.payment.create.mock.calls[0]?.[0].data.planSnapshot.durationDays).toBe(3)
  })

  it('grants the discount also when provisioning is delayed', async () => {
    mocks.provisionPaymentSubscription.mockRejectedValueOnce(new Error('panel down'))
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'BOT' }, now)).toEqual({ status: 'provisioning', paymentId: 'payment-1', referral: { referrerName: 'Иван', discountPercent: 20 } })
    expect(mocks.grantNextPurchaseDiscount).toHaveBeenCalledTimes(1)
  })

  it('skips the discount at 0% and keeps the longer trial', async () => {
    mocks.getEffectiveReferralSettings.mockResolvedValue({ ...referralSettings, referredDiscountPercent: 0 })
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'BOT' }, now)).toMatchObject({ durationDays: 7 })
    expect(mocks.grantNextPurchaseDiscount).not.toHaveBeenCalled()
  })

  it('does not fail the trial when the discount cannot be granted', async () => {
    mocks.grantNextPurchaseDiscount.mockRejectedValue(new Error('db down'))
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'BOT' }, now)).toMatchObject({ status: 'granted', durationDays: 7 })
    expect(mocks.logWarn).toHaveBeenCalledWith('welcome_trial.referred_discount_failed', { userId: 'user-1', message: 'db down' })
  })

  it('treats the user as not invited when referrals are off', async () => {
    mocks.isFeatureEnabled.mockResolvedValue(false)
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'BOT' }, now)).toMatchObject({ durationDays: 3 })
    expect(mocks.grantNextPurchaseDiscount).not.toHaveBeenCalled()
  })

  it('leaves users without a referrer as before', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ ...newTelegramUser, referredById: null, referredBy: null })
    expect(await grantWelcomeTrial({ userId: 'user-1', channel: 'BOT' }, now)).toMatchObject({ durationDays: 3 })
    expect(mocks.grantNextPurchaseDiscount).not.toHaveBeenCalled()
    expect(mocks.tx.payment.create.mock.calls[0]?.[0].data.promoCodeSnapshot).toEqual({ type: 'welcome_trial', offerId: 'default', planId: trialPlan.id })
  })

  it('shows the invitation notice on login and sends the ready message with the real length', async () => {
    mocks.notifyUser.mockResolvedValue({ telegram: 'skipped', email: 'sent' })
    mocks.prisma.user.findUnique.mockResolvedValue({
      ...invited, telegramId: null, email: 'p@example.com', emailVerifiedAt: new Date(), createdAt: new Date(),
    })
    expect(await grantWelcomeTrialOnLogin('user-1', 'WEB', 'ev')).toEqual({
      notice: 'Вас пригласил Иван: 7 дней бесплатно и −20% на первую покупку',
    })
    expect(mocks.notifyUser).toHaveBeenCalledWith(expect.objectContaining({ title: 'VPN готов на 7 дней' }))
  })

  it('falls back to the Telegram username, then to «друг»', async () => {
    mocks.notifyUser.mockResolvedValue({ telegram: 'skipped', email: 'sent' })
    mocks.prisma.user.findUnique.mockResolvedValue({ ...invited, createdAt: new Date(), referredBy: { name: null, telegramUsername: 'ivan_tg' } })
    expect(await grantWelcomeTrialOnLogin('user-1', 'BOT', 'ev')).toEqual({
      notice: 'Вас пригласил ivan_tg: 7 дней бесплатно и −20% на первую покупку',
    })
    vi.clearAllMocks()
    mocks.getEffectiveReferralSettings.mockResolvedValue(referralSettings)
    mocks.isFeatureEnabled.mockResolvedValue(true)
    mocks.grantNextPurchaseDiscount.mockResolvedValue({ applied: true })
    mocks.prisma.welcomeBonusSetting.findUnique.mockResolvedValue(setting)
    mocks.prisma.$transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx))
    mocks.tx.payment.create.mockResolvedValue({ id: 'payment-1' })
    mocks.notifyUser.mockResolvedValue({ telegram: 'skipped', email: 'sent' })
    mocks.prisma.user.findUnique.mockResolvedValue({ ...invited, createdAt: new Date(), referredBy: { name: ' ', telegramUsername: null } })
    expect((await grantWelcomeTrialOnLogin('user-1', 'BOT', 'ev'))?.notice).toContain('Вас пригласил друг:')
  })
})

describe('referralWelcomeText', () => {
  it('builds the invitation line with and without a discount', () => {
    expect(referralWelcomeText({ referrerName: 'Иван', trialDays: 7, discountPercent: 20 }))
      .toBe('Вас пригласил Иван: 7 дней бесплатно и −20% на первую покупку')
    expect(referralWelcomeText({ referrerName: 'Иван', trialDays: 7, discountPercent: 0 }))
      .toBe('Вас пригласил Иван: 7 дней бесплатно')
  })
})

describe('welcome trial duration while provisioning', () => {
  it('reads the granted length from the payment snapshot before the plan', async () => {
    mocks.notifyUser.mockResolvedValue({ telegram: 'skipped', email: 'sent' })
    mocks.prisma.payment.findUnique.mockResolvedValue({ promoCodeSnapshot: { type: 'welcome_trial', durationDays: 7 }, plan: { durationDays: 3 } })
    await notifyWelcomeTrialReady('user-1', { status: 'provisioning', paymentId: 'payment-9' })
    expect(mocks.notifyUser).toHaveBeenCalledWith(expect.objectContaining({ title: 'VPN готов на 7 дней' }))
  })
})

describe('welcome trial texts', () => {
  it('pluralizes days', () => {
    expect([1, 2, 3, 5, 11, 21, 22].map(pluralDays)).toEqual(['1 день', '2 дня', '3 дня', '5 дней', '11 дней', '21 день', '22 дня'])
    expect([12, 14, 111, 112].map(pluralDays)).toEqual(['12 дней', '14 дней', '111 дней', '112 дней'])
  })

  it('builds the ready message', () => {
    expect(welcomeTrialReadyText(3)).toEqual({
      title: 'VPN готов на 3 дня',
      body: 'Подключите за минуту: установите приложение, добавьте подписку и включите VPN.',
    })
  })
})

describe('notifyWelcomeTrialReady', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.notifyUser.mockResolvedValue({ telegram: 'skipped', email: 'sent' })
  })

  it('sends an in-app and e-mail message about the granted trial', async () => {
    await notifyWelcomeTrialReady('user-1', { status: 'granted', paymentId: 'payment-1', planName: 'Пробный', durationDays: 3 })

    expect(mocks.notifyUser).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1',
      type: 'BONUS_GRANTED',
      dedupeKey: 'onboarding:trial-ready:payment-1',
      title: 'VPN готов на 3 дня',
      body: 'Подключите за минуту: установите приложение, добавьте подписку и включите VPN.',
      actionHref: '/dashboard/subscription',
      actionLabel: 'Подключить',
      emailSubject: 'VPN готов на 3 дня',
      emailText: expect.stringContaining('/dashboard/subscription'),
      emailHtml: expect.stringContaining('/dashboard/subscription'),
    }))
    expect(mocks.prisma.payment.findUnique).not.toHaveBeenCalled()
  })

  it('does not repeat the lead sentence as the e-mail body', async () => {
    await notifyWelcomeTrialReady('user-1', { status: 'granted', paymentId: 'payment-1', planName: 'Пробный', durationDays: 3 })

    const html: string = mocks.notifyUser.mock.calls[0]?.[0].emailHtml
    // Вводная — в скрытом превью и под заголовком, но не третий раз телом письма.
    expect(html.split('Подключите за минуту').length - 1).toBe(2)
    expect(html).toContain('Откройте кабинет, установите приложение и добавьте подписку — инструкция внутри.')
  })

  it('reads the trial length from the payment while provisioning is pending', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({ plan: { durationDays: 5 } })

    await notifyWelcomeTrialReady('user-1', { status: 'provisioning', paymentId: 'payment-2' })

    expect(mocks.prisma.payment.findUnique).toHaveBeenCalledWith({
      where: { id: 'payment-2' },
      select: { promoCodeSnapshot: true, plan: { select: { durationDays: true } } },
    })
    expect(mocks.notifyUser).toHaveBeenCalledWith(expect.objectContaining({
      dedupeKey: 'onboarding:trial-ready:payment-2',
      title: 'VPN готов на 5 дней',
    }))
  })
})

describe('notifyWelcomeTrialReady with Telegram', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.notifyUser.mockResolvedValue({ telegram: 'sent', email: 'sent' })
  })

  it('adds a Telegram message with a connect button on request', async () => {
    await notifyWelcomeTrialReady(
      'user-1',
      { status: 'granted', paymentId: 'payment-1', planName: 'Пробный', durationDays: 3 },
      { telegram: true }
    )

    expect(mocks.notifyUser).toHaveBeenCalledWith(expect.objectContaining({
      dedupeKey: 'onboarding:trial-ready:payment-1',
      telegramText: 'VPN готов на 3 дня\n\nПодключите за минуту: установите приложение, добавьте подписку и включите VPN.',
      telegramBotButtons: [{ label: '🔌 Подключить', data: 'avp:connect' }],
    }))
  })

  it('stays without Telegram by default', async () => {
    await notifyWelcomeTrialReady('user-1', { status: 'granted', paymentId: 'payment-1', planName: 'Пробный', durationDays: 3 })

    const input = mocks.notifyUser.mock.calls.at(-1)![0]
    expect(input.telegramText).toBeUndefined()
    expect(input.telegramBotButtons).toBeUndefined()
  })
})

describe('grantWelcomeTrialOnLogin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prisma.welcomeBonusSetting.findUnique.mockResolvedValue(setting)
    mocks.prisma.user.findUnique.mockResolvedValue({
      ...newTelegramUser,
      telegramId: null,
      email: 'person@example.com',
      emailVerifiedAt: new Date(),
      createdAt: new Date(),
    })
    mocks.prisma.$transaction.mockImplementation(async (callback: (tx: typeof mocks.tx) => unknown) => callback(mocks.tx))
    mocks.tx.payment.create.mockResolvedValue({ id: 'payment-1' })
    mocks.provisionPaymentSubscription.mockResolvedValue({})
    mocks.notifyUser.mockResolvedValue({ telegram: 'skipped', email: 'sent' })
  })

  it('grants on the web channel for new accounts and sends the ready notice', async () => {
    expect(await grantWelcomeTrialOnLogin('user-1', 'WEB', 'auth.test.welcome_trial_failed')).toEqual({
      notice: 'VPN готов на 3 дня. Подключите за минуту: установите приложение, добавьте подписку и включите VPN.',
    })

    expect(mocks.tx.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ purchaseChannel: 'WEB' }),
    })
    expect(mocks.notifyUser).toHaveBeenCalledWith(expect.objectContaining({
      dedupeKey: 'onboarding:trial-ready:payment-1',
      title: 'VPN готов на 3 дня',
    }))
  })

  it('does not grant to accounts older than the auto-trial window', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({
      ...newTelegramUser,
      createdAt: new Date(Date.now() - (AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS + 1) * 24 * 60 * 60 * 1000),
    })

    expect(await grantWelcomeTrialOnLogin('user-1', 'WEB', 'auth.test.welcome_trial_failed')).toBeNull()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('logs a failed grant under the given event and does not throw', async () => {
    mocks.prisma.welcomeBonusSetting.findUnique.mockRejectedValue(new Error('database unavailable'))

    expect(await grantWelcomeTrialOnLogin('user-1', 'WEB', 'auth.test.welcome_trial_failed')).toBeNull()
    expect(mocks.logWarn).toHaveBeenCalledWith('auth.test.welcome_trial_failed', {
      userId: 'user-1',
      message: 'database unavailable',
    })
  })

  it('still reports the trial as granted when the notice fails', async () => {
    mocks.notifyUser.mockRejectedValue(new Error('mail down'))

    expect(await grantWelcomeTrialOnLogin('user-1', 'WEB', 'auth.test.welcome_trial_failed')).toEqual({
      notice: expect.stringContaining('VPN готов на 3 дня'),
    })
    expect(mocks.logWarn).toHaveBeenCalledWith('auth.test.welcome_trial_failed', {
      userId: 'user-1',
      message: 'mail down',
    })
  })

  it('records the Telegram channel and returns the notice for a delayed provisioning', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ ...newTelegramUser, createdAt: new Date() })
    mocks.provisionPaymentSubscription.mockRejectedValue(new Error('panel down'))
    mocks.prisma.payment.findUnique.mockResolvedValue({ plan: { durationDays: 3 } })

    expect(await grantWelcomeTrialOnLogin('user-1', 'BOT', 'bot.start.welcome_trial_failed')).toEqual({
      notice: expect.stringContaining('VPN готов на 3 дня'),
    })
    expect(mocks.tx.payment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ purchaseChannel: 'BOT' }),
    })
  })
})
