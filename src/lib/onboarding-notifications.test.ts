import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  redemptions: vi.fn(),
  subscriptions: vi.fn(),
  notifyUser: vi.fn(),
  paymentCount: vi.fn(),
  userFindUnique: vi.fn(),
  welcomeBonusSetting: vi.fn(),
  userNotificationFindFirst: vi.fn(),
  notificationLogFindFirst: vi.fn(),
  buildPlanCatalog: vi.fn(),
  grantNextPurchaseDiscount: vi.fn(),
  logWarn: vi.fn(),
  getEffectiveReferralSettings: vi.fn(),
  refreshUserVpnConnection: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    trialPlanRedemption: { findMany: mocks.redemptions },
    subscription: { findMany: mocks.subscriptions },
    payment: { count: mocks.paymentCount },
    user: { findUnique: mocks.userFindUnique },
    welcomeBonusSetting: { findUnique: mocks.welcomeBonusSetting },
    userNotification: { findFirst: mocks.userNotificationFindFirst },
    notificationLog: { findFirst: mocks.notificationLogFindFirst },
  },
}))
vi.mock('@/lib/referral-settings', () => ({ getEffectiveReferralSettings: mocks.getEffectiveReferralSettings }))
vi.mock('@/lib/notifications', () => ({ notifyUser: mocks.notifyUser }))
vi.mock('@/lib/app-url', () => ({ getAppUrl: () => 'https://app.test' }))
vi.mock('@/lib/plan-catalog', () => ({ buildPlanCatalog: mocks.buildPlanCatalog }))
vi.mock('@/lib/logger', () => ({ logWarn: mocks.logWarn, logInfo: vi.fn(), logError: vi.fn() }))
vi.mock('@/lib/vpn-connection-sync', () => ({ refreshUserVpnConnection: mocks.refreshUserVpnConnection }))
vi.mock('@/lib/user-discounts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/user-discounts')>()),
  grantNextPurchaseDiscount: mocks.grantNextPurchaseDiscount,
}))

import { reconcileOnboardingNotifications } from './onboarding-notifications'

const now = new Date('2026-12-02T12:00:00.000Z')
const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3600_000)

function redemption(
  ageHours: number,
  overrides: { connected?: Date | null; id?: string; userId?: string; at?: Date } = {}
) {
  const at = overrides.at ?? hoursAgo(ageHours)
  return {
    id: overrides.id ?? 'red-1',
    userId: overrides.userId ?? 'user-1',
    planId: 'plan-1',
    createdAt: at,
    payment: { subscriptionProvisionedAt: at },
    user: { vpnFirstConnectedAt: overrides.connected ?? null },
  }
}

let trialExpireAt: Date

function resetMocks() {
  vi.clearAllMocks()
  trialExpireAt = new Date(now.getTime() + 2 * 86400_000)
  mocks.notifyUser.mockResolvedValue({ telegram: 'sent', email: 'sent' })
  mocks.subscriptions.mockImplementation(async ({ where }: { where: { userId: { in: string[] } } }) =>
    where.userId.in.map((userId) => ({ userId, planId: 'plan-1', expireAt: trialExpireAt })))
  mocks.paymentCount.mockResolvedValue(0)
  mocks.getEffectiveReferralSettings.mockResolvedValue({ referredTrialDays: 3 })
  mocks.welcomeBonusSetting.mockResolvedValue({ trialEndDiscountPercent: 20, trialEndDiscountHours: 48 })
  mocks.userNotificationFindFirst.mockResolvedValue(null)
  mocks.notificationLogFindFirst.mockResolvedValue(null)
  mocks.grantNextPurchaseDiscount.mockResolvedValue({ applied: true })
  mocks.userFindUnique.mockResolvedValue({ nextPurchaseDiscountPercent: 0, nextPurchaseDiscountExpiresAt: null })
  mocks.buildPlanCatalog.mockResolvedValue({ plans: [] })
  mocks.refreshUserVpnConnection.mockResolvedValue({ updated: false })
}

describe('onboarding connect reminders', () => {
  beforeEach(() => {
    resetMocks()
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
    trialExpireAt = hoursAgo(1)
    mocks.welcomeBonusSetting.mockResolvedValue({ trialEndDiscountPercent: 0, trialEndDiscountHours: 48 })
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


describe('onboarding candidate loading and accounting', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('pages through all candidates instead of truncating to the batch size', async () => {
    mocks.redemptions
      .mockResolvedValueOnce([
        redemption(2, { id: 'red-1', userId: 'user-1' }),
        redemption(2, { id: 'red-2', userId: 'user-2' }),
      ])
      .mockResolvedValueOnce([redemption(2, { id: 'red-3', userId: 'user-3' })])

    const result = await reconcileOnboardingNotifications({ now, batchSize: 2 })

    expect(mocks.redemptions).toHaveBeenCalledTimes(2)
    expect(mocks.redemptions.mock.calls[0]?.[0].where.id).toBeUndefined()
    expect(mocks.redemptions.mock.calls[1]?.[0].where.id).toEqual({ gt: 'red-2' })
    expect(mocks.redemptions.mock.calls[1]?.[0].take).toBe(2)
    expect(mocks.notifyUser.mock.calls.map((call) => call[0].dedupeKey)).toEqual([
      'onboarding:connect-1h:red-1',
      'onboarding:connect-1h:red-2',
      'onboarding:connect-1h:red-3',
    ])
    expect(result.connectReminders).toBe(3)
  })

  it('stops paging when asked to stop', async () => {
    mocks.redemptions.mockResolvedValueOnce([
      redemption(2, { id: 'red-1', userId: 'user-1' }),
      redemption(2, { id: 'red-2', userId: 'user-2' }),
    ])
    let checks = 0
    await reconcileOnboardingNotifications({ now, batchSize: 2, shouldStop: () => ++checks > 1 })
    expect(mocks.redemptions).toHaveBeenCalledTimes(1)
  })

  it('keeps going when one candidate fails', async () => {
    mocks.redemptions.mockResolvedValue([
      redemption(2, { id: 'red-1', userId: 'user-1' }),
      redemption(2, { id: 'red-2', userId: 'user-2' }),
    ])
    mocks.notifyUser
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ telegram: 'sent', email: 'skipped' })

    const result = await reconcileOnboardingNotifications({ now })

    expect(mocks.notifyUser).toHaveBeenCalledTimes(2)
    expect(mocks.logWarn).toHaveBeenCalledWith('onboarding.candidate_failed', { redemptionId: 'red-1', message: 'boom' })
    expect(result.connectReminders).toBe(1)
  })

  it('counts only messages that were actually delivered', async () => {
    mocks.redemptions.mockResolvedValue([redemption(2)])
    mocks.notifyUser.mockResolvedValue({ telegram: 'duplicate', email: 'skipped' })

    const result = await reconcileOnboardingNotifications({ now })

    expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
    expect(result).toEqual({ connectReminders: 0, trialEnding: 0, trialDiscounts: 0 })
  })
})

const catalogPlan = (overrides: Record<string, unknown>) => ({
  isPromo: false,
  unlimitedDuration: false,
  priceKopecks: 29900,
  durationDays: 30,
  ...overrides,
})

describe('onboarding trial end', () => {
  beforeEach(() => {
    resetMocks()
    trialExpireAt = new Date(now.getTime() + 20 * 3600_000)
    mocks.buildPlanCatalog.mockResolvedValue({
      plans: [
        catalogPlan({ id: 'trial', name: 'Пробный', isPromo: true, priceKopecks: 0, durationDays: 3 }),
        catalogPlan({ id: 'month', name: 'Месяц', priceKopecks: 29900, durationDays: 30 }),
        catalogPlan({ id: 'year', name: 'Год <VIP>', priceKopecks: 299000, durationDays: 365 }),
        catalogPlan({ id: 'day', name: 'Сутки', priceKopecks: 1000, durationDays: 1 }),
        catalogPlan({ id: 'forever', name: 'Навсегда', unlimitedDuration: true, priceKopecks: 999000, durationDays: 36500 }),
      ],
    })
  })

  it('offers plans to a connected trial user a day before the end', async () => {
    mocks.redemptions.mockResolvedValue([redemption(52, { connected: hoursAgo(40) })])

    const result = await reconcileOnboardingNotifications({ now })

    expect(result).toEqual({ connectReminders: 0, trialEnding: 1, trialDiscounts: 0 })
    expect(mocks.paymentCount).toHaveBeenCalledWith({
      where: { userId: 'user-1', status: 'SUCCEEDED', amountKopecks: { gt: 0 } },
    })
    expect(mocks.buildPlanCatalog).toHaveBeenCalledWith({ userId: 'user-1' })
    expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
    const input = mocks.notifyUser.mock.calls[0]?.[0]
    expect(input).toMatchObject({
      userId: 'user-1',
      dedupeKey: 'onboarding:trial-ending:red-1',
      title: 'Пробный период заканчивается завтра',
      body: 'Месяц — 299 ₽/мес\nГод <VIP> — 249 ₽/мес — выгоднее всего',
      actionHref: '/dashboard/plans',
      telegramBotButtons: [
        { label: '💳 Оплатить «Год <VIP>»', data: 'avp:pay:year' },
        { label: '💎 Все тарифы', data: 'avp:plans' },
      ],
    })
    expect(input?.telegramText).toBe(
      '<b>Пробный период заканчивается завтра</b>\n\nМесяц — 299 ₽/мес\nГод &lt;VIP&gt; — 249 ₽/мес — выгоднее всего'
    )
    expect(input?.emailHtml).toContain('https://app.test/dashboard/plans')
    // «Закончится в течение суток» — один раз, в блоке срока, а не ещё и во вводной.
    expect(input?.emailHtml.split('закончится в течение суток').length - 1).toBe(1)
    expect(mocks.grantNextPurchaseDiscount).not.toHaveBeenCalled()
  })

  it('offers help instead of plans to a user who never connected', async () => {
    mocks.redemptions.mockResolvedValue([redemption(52)])

    const result = await reconcileOnboardingNotifications({ now })

    expect(result.trialEnding).toBe(1)
    expect(mocks.buildPlanCatalog).not.toHaveBeenCalled()
    expect(mocks.notifyUser.mock.calls[0]?.[0]).toMatchObject({
      dedupeKey: 'onboarding:trial-ending:red-1',
      title: 'Пробный период заканчивается завтра',
      body: 'Вы ещё не подключились. Напишите нам — поможем настроить.',
      telegramBotButtons: [
        { label: '🔌 Подключить', data: 'avp:connect' },
        { label: '🛟 Написать в поддержку', data: 'avp:sup:new' },
      ],
    })
  })

  it('does not rebuild the offer once it was sent', async () => {
    mocks.redemptions.mockResolvedValue([redemption(52, { connected: hoursAgo(40) })])
    mocks.userNotificationFindFirst.mockResolvedValue({ id: 'n-1' })

    const result = await reconcileOnboardingNotifications({ now })

    expect(mocks.userNotificationFindFirst).toHaveBeenCalledWith({
      where: { userId: 'user-1', dedupeKey: 'SUBSCRIPTION_EXPIRING:onboarding:trial-ending:red-1' },
      select: { id: true },
    })
    expect(mocks.buildPlanCatalog).not.toHaveBeenCalled()
    expect(mocks.notifyUser).not.toHaveBeenCalled()
    expect(result.trialEnding).toBe(0)
  })

  it('sends nothing to a user who already paid', async () => {
    mocks.paymentCount.mockResolvedValue(1)
    mocks.redemptions.mockResolvedValue([redemption(52, { connected: hoursAgo(40) })])
    await reconcileOnboardingNotifications({ now })

    trialExpireAt = hoursAgo(1)
    mocks.redemptions.mockResolvedValue([redemption(73, { connected: hoursAgo(60) })])
    const result = await reconcileOnboardingNotifications({ now })

    expect(result).toEqual({ connectReminders: 0, trialEnding: 0, trialDiscounts: 0 })
    expect(mocks.notifyUser).not.toHaveBeenCalled()
    expect(mocks.grantNextPurchaseDiscount).not.toHaveBeenCalled()
    expect(mocks.buildPlanCatalog).not.toHaveBeenCalled()
  })

  it('grants the trial-end discount with the configured size and expiry', async () => {
    const discountNow = new Date('2026-12-02T16:00:00.000Z')
    trialExpireAt = new Date('2026-12-02T15:00:00.000Z')
    const discountExpiresAt = new Date('2026-12-04T15:00:00.000Z')
    mocks.redemptions.mockResolvedValue([redemption(0, { at: new Date('2026-11-29T15:00:00.000Z') })])
    mocks.userFindUnique
      .mockResolvedValueOnce({ nextPurchaseDiscountPercent: 0, nextPurchaseDiscountExpiresAt: null })
      .mockResolvedValueOnce({ nextPurchaseDiscountPercent: 20, nextPurchaseDiscountExpiresAt: discountExpiresAt })

    const result = await reconcileOnboardingNotifications({ now: discountNow })

    expect(result).toEqual({ connectReminders: 0, trialEnding: 0, trialDiscounts: 1 })
    expect(mocks.grantNextPurchaseDiscount).toHaveBeenCalledWith(
      { userId: 'user-1', percent: 20, expiresAt: discountExpiresAt },
      discountNow
    )
    const input = mocks.notifyUser.mock.calls[0]?.[0]
    expect(input).toMatchObject({
      userId: 'user-1',
      type: 'BONUS_GRANTED',
      dedupeKey: 'onboarding:trial-discount:red-1',
      title: 'Скидка −20% на первую покупку',
      body: 'Действует до 4 декабря, 18:00 (МСК). Применится сама при оплате любого тарифа.',
      actionHref: '/dashboard/plans',
      telegramBotButtons: [{ label: '💎 Выбрать тариф', data: 'avp:plans' }],
    })
    // Срок скидки в письме — один раз, в блоке срока.
    expect(input?.emailHtml.split('4 декабря, 18:00').length - 1).toBe(1)
  })

  it('keeps a larger active discount and reports it', async () => {
    trialExpireAt = hoursAgo(1)
    mocks.redemptions.mockResolvedValue([redemption(73)])
    mocks.grantNextPurchaseDiscount.mockResolvedValue({ applied: false })
    mocks.userFindUnique.mockResolvedValue({
      nextPurchaseDiscountPercent: 30,
      nextPurchaseDiscountExpiresAt: new Date('2026-12-10T09:00:00.000Z'),
    })

    const result = await reconcileOnboardingNotifications({ now })

    expect(result.trialDiscounts).toBe(1)
    const input = mocks.notifyUser.mock.calls[0]?.[0]
    expect(input?.title).toBe('Скидка −30% на первую покупку')
    expect(input?.body).toBe('Действует до 10 декабря, 12:00 (МСК). Применится сама при оплате любого тарифа.')
  })

  it('skips the discount when the setting is zero or the window has passed', async () => {
    trialExpireAt = hoursAgo(1)
    mocks.redemptions.mockResolvedValue([redemption(73)])
    mocks.welcomeBonusSetting.mockResolvedValue({ trialEndDiscountPercent: 0, trialEndDiscountHours: 48 })
    await reconcileOnboardingNotifications({ now })
    expect(mocks.grantNextPurchaseDiscount).not.toHaveBeenCalled()
    expect(mocks.notifyUser).not.toHaveBeenCalled()

    mocks.welcomeBonusSetting.mockResolvedValue({ trialEndDiscountPercent: 20, trialEndDiscountHours: 48 })
    trialExpireAt = hoursAgo(7)
    mocks.redemptions.mockResolvedValue([redemption(79)])
    const result = await reconcileOnboardingNotifications({ now })
    expect(result.trialDiscounts).toBe(0)
    expect(mocks.grantNextPurchaseDiscount).not.toHaveBeenCalled()
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('does not re-grant a discount the checkout already used (percent 0, same expiry)', async () => {
    const discountNow = new Date('2026-12-02T16:00:00.000Z')
    trialExpireAt = new Date('2026-12-02T15:00:00.000Z')
    mocks.redemptions.mockResolvedValue([redemption(0, { at: new Date('2026-11-29T15:00:00.000Z') })])
    mocks.userFindUnique.mockResolvedValue({
      nextPurchaseDiscountPercent: 0,
      nextPurchaseDiscountExpiresAt: new Date('2026-12-04T15:00:00.000Z'),
    })

    const result = await reconcileOnboardingNotifications({ now: discountNow })

    expect(mocks.grantNextPurchaseDiscount).not.toHaveBeenCalled()
    expect(mocks.notifyUser).not.toHaveBeenCalled()
    expect(result.trialDiscounts).toBe(0)
  })

  it('does not grant the discount when a payment was started after the trial ended', async () => {
    trialExpireAt = hoursAgo(1)
    mocks.redemptions.mockResolvedValue([redemption(73)])
    mocks.paymentCount.mockImplementation(async ({ where }: { where: { status: unknown } }) =>
      typeof where.status === 'object' ? 1 : 0)

    const result = await reconcileOnboardingNotifications({ now })

    expect(mocks.paymentCount).toHaveBeenCalledWith({
      where: { userId: 'user-1', createdAt: { gt: trialExpireAt }, status: { in: ['PENDING', 'SUCCEEDED'] } },
    })
    expect(mocks.grantNextPurchaseDiscount).not.toHaveBeenCalled()
    expect(mocks.notifyUser).not.toHaveBeenCalled()
    expect(result.trialDiscounts).toBe(0)
  })
})

describe('onboarding candidate lookback', () => {
  beforeEach(() => {
    resetMocks()
    mocks.redemptions.mockResolvedValue([])
  })

  it('keeps the 7-day minimum for short trials', async () => {
    mocks.welcomeBonusSetting.mockResolvedValue({
      trialEndDiscountPercent: 20, trialEndDiscountHours: 48, trialPlan: { durationDays: 3 },
    })
    await reconcileOnboardingNotifications({ now })
    expect(mocks.redemptions.mock.calls[0]?.[0].where.createdAt).toEqual({ gte: new Date(now.getTime() - 7 * 86400_000) })
  })

  it('covers the longer trial of invited users', async () => {
    mocks.getEffectiveReferralSettings.mockResolvedValue({ referredTrialDays: 14 })
    mocks.welcomeBonusSetting.mockResolvedValue({
      trialEndDiscountPercent: 20, trialEndDiscountHours: 48, trialPlan: { durationDays: 3 },
    })
    await reconcileOnboardingNotifications({ now })
    expect(mocks.redemptions.mock.calls[0]?.[0].where.createdAt).toEqual({ gte: new Date(now.getTime() - 16 * 86400_000) })
  })

  it('does not remind about the end of a 7-day trial on day 3', async () => {
    trialExpireAt = new Date(now.getTime() + 4 * 86400_000)
    mocks.redemptions.mockResolvedValue([redemption(72, { connected: hoursAgo(60) })])
    const result = await reconcileOnboardingNotifications({ now })
    expect(result.trialEnding).toBe(0)
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('looks back the trial length plus two days for long trials, reading the setting once', async () => {
    mocks.welcomeBonusSetting.mockResolvedValue({
      trialEndDiscountPercent: 20, trialEndDiscountHours: 48, trialPlan: { durationDays: 10 },
    })
    await reconcileOnboardingNotifications({ now })
    expect(mocks.redemptions.mock.calls[0]?.[0].where.createdAt).toEqual({ gte: new Date(now.getTime() - 12 * 86400_000) })
    expect(mocks.welcomeBonusSetting).toHaveBeenCalledTimes(1)
  })
})

describe('onboarding fresh connection check', () => {
  beforeEach(() => {
    resetMocks()
  })

  it('refreshes the connection before a reminder and skips it when the user has connected', async () => {
    mocks.redemptions.mockResolvedValue([redemption(1.5)])
    mocks.refreshUserVpnConnection.mockResolvedValue({ updated: true })
    mocks.userFindUnique.mockResolvedValue({ vpnFirstConnectedAt: hoursAgo(0.5) })

    const result = await reconcileOnboardingNotifications({ now })

    expect(mocks.refreshUserVpnConnection).toHaveBeenCalledWith('user-1')
    expect(mocks.notifyUser).not.toHaveBeenCalled()
    expect(result.connectReminders).toBe(0)
  })

  it('does not refresh when the reminder was already sent', async () => {
    mocks.redemptions.mockResolvedValue([redemption(1.5)])
    mocks.userNotificationFindFirst.mockResolvedValue({ id: 'n-1' })

    await reconcileOnboardingNotifications({ now })

    expect(mocks.refreshUserVpnConnection).not.toHaveBeenCalled()
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('switches the trial-ending message to the offer when the refresh finds a connection', async () => {
    trialExpireAt = new Date(now.getTime() + 20 * 3600_000)
    mocks.redemptions.mockResolvedValue([redemption(52)])
    mocks.refreshUserVpnConnection.mockResolvedValue({ updated: true })
    mocks.userFindUnique.mockResolvedValue({ vpnFirstConnectedAt: hoursAgo(2) })
    mocks.buildPlanCatalog.mockResolvedValue({
      plans: [catalogPlan({ id: 'month', name: 'Месяц', priceKopecks: 29900, durationDays: 30 })],
    })

    const result = await reconcileOnboardingNotifications({ now })

    expect(mocks.refreshUserVpnConnection).toHaveBeenCalledTimes(1)
    expect(result.trialEnding).toBe(1)
    expect(mocks.notifyUser.mock.calls[0]?.[0]).toMatchObject({ actionHref: '/dashboard/plans' })
  })
})
