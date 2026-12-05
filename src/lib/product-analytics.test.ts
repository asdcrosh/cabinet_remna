import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  userFindMany: vi.fn(),
  userCount: vi.fn(),
  visitCount: vi.fn(),
  rewardAggregate: vi.fn(),
  settings: vi.fn(),
  notificationFindMany: vi.fn(),
  logFindMany: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    payment: { findMany: mocks.findMany },
    user: { findMany: mocks.userFindMany, count: mocks.userCount },
    referralLinkVisit: { count: mocks.visitCount },
    referralReward: { aggregate: mocks.rewardAggregate },
    userNotification: { findMany: mocks.notificationFindMany },
    notificationLog: { findMany: mocks.logFindMany },
  },
}))
vi.mock('@/lib/referral-settings', () => ({ getEffectiveReferralSettings: mocks.settings }))

import { conversionPercent, getAbandonedCheckoutSummary, getAutoRenewalCheckoutShare, getOnboardingFunnel, getDeviceUpsellFunnel, getReferralFunnel } from './product-analytics'
import { referralQualifyingPaymentWhere } from './referral-rewards'

describe('conversionPercent', () => {
  it('считает конверсию с одним знаком после запятой', () => {
    expect(conversionPercent(7, 12)).toBe(58.3)
  })

  it('возвращает ноль для пустой базы', () => {
    expect(conversionPercent(3, 0)).toBe(0)
  })
})

describe('getAutoRenewalCheckoutShare', () => {
  it('считает долю оплат с согласием и разбивки по способу и каналу', async () => {
    const consent = new Date('2026-11-20T10:00:00Z')
    mocks.findMany.mockResolvedValueOnce([
      { providerPaymentMethodType: 'bank_card', purchaseChannel: 'WEB', autoRenewalConsentAcceptedAt: consent, providerPaymentMethodSaved: true },
      { providerPaymentMethodType: 'sberbank', purchaseChannel: 'MINIAPP', autoRenewalConsentAcceptedAt: consent, providerPaymentMethodSaved: false },
      { providerPaymentMethodType: 'sbp', purchaseChannel: 'BOT', autoRenewalConsentAcceptedAt: null, providerPaymentMethodSaved: null },
      { providerPaymentMethodType: 'bank_card', purchaseChannel: null, autoRenewalConsentAcceptedAt: null, providerPaymentMethodSaved: false },
    ])
    const since = new Date('2026-11-01T00:00:00Z')

    const result = await getAutoRenewalCheckoutShare(since)

    expect(result).toMatchObject({ total: 4, withConsent: 2, saved: 1 })
    expect(result.byMethod).toContainEqual({ key: 'bank_card', total: 2, withConsent: 1, saved: 1 })
    expect(result.byMethod).toContainEqual({ key: 'sberbank', total: 1, withConsent: 1, saved: 0 })
    expect(result.byMethod[0]?.key).toBe('bank_card')
    expect(result.byChannel).toContainEqual({ key: 'unknown', total: 1, withConsent: 0, saved: 0 })
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        status: 'SUCCEEDED',
        origin: 'MANUAL',
        purchaseType: 'SUBSCRIPTION',
        provider: 'YOOKASSA',
        amountKopecks: { gt: 0 },
        paidAt: { gte: since },
      },
    }))
  })
})

describe('getOnboardingFunnel', () => {
  it('группирует новых пользователей по дню регистрации по Москве', async () => {
    const connected = new Date('2026-12-01T12:00:00Z')
    mocks.userFindMany.mockResolvedValueOnce([
      { createdAt: new Date('2026-12-01T10:00:00Z'), vpnFirstConnectedAt: connected, trialPlanRedemptions: [{ id: 'a' }], payments: [{ id: 'p' }] },
      { createdAt: new Date('2026-12-01T20:30:00Z'), vpnFirstConnectedAt: null, trialPlanRedemptions: [{ id: 'b' }], payments: [] },
      { createdAt: new Date('2026-12-01T23:30:00Z'), vpnFirstConnectedAt: connected, trialPlanRedemptions: [], payments: [] },
      { createdAt: new Date('2026-12-02T08:00:00Z'), vpnFirstConnectedAt: null, trialPlanRedemptions: [], payments: [] },
    ])
    const since = new Date('2026-11-25T00:00:00Z')
    const now = new Date('2026-12-02T12:00:00Z')

    const result = await getOnboardingFunnel(since, now)

    expect(result).toEqual([
      { day: '2026-12-02', registered: 2, trial: 0, connected: 1, paid: 0 },
      { day: '2026-12-01', registered: 2, trial: 2, connected: 1, paid: 1 },
    ])
    expect(mocks.userFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { role: 'USER', createdAt: { gte: since, lte: now } },
    }))
  })
})

describe('getAbandonedCheckoutSummary', () => {
  it('считает брошенные, ответившие по причинам и вернувшиеся с оплатой', async () => {
    const since = new Date('2026-11-01T00:00:00Z')
    const now = new Date('2026-12-02T12:00:00Z')
    mocks.findMany.mockReset()
    mocks.findMany
      .mockResolvedValueOnce([
        { id: 'a', userId: 'u1', abandonedAt: new Date('2026-11-10T10:00:00Z'), abandonReason: 'EXPENSIVE' },
        { id: 'b', userId: 'u2', abandonedAt: new Date('2026-11-12T10:00:00Z'), abandonReason: 'CHANGED_MIND' },
        { id: 'c', userId: 'u3', abandonedAt: new Date('2026-11-15T10:00:00Z'), abandonReason: null },
        { id: 'd', userId: 'u4', abandonedAt: new Date('2026-11-20T10:00:00Z'), abandonReason: null },
        { id: 'e', userId: 'u2', abandonedAt: new Date('2026-11-25T10:00:00Z'), abandonReason: 'EXPENSIVE' },
      ])
      .mockResolvedValueOnce([
        // u1: оплата позже отмены — вернулся
        { userId: 'u1', paidAt: new Date('2026-11-11T10:00:00Z'), createdAt: new Date('2026-11-11T09:59:00Z') },
        // u2: оплата между двумя отменами — вернулся только после первой
        { userId: 'u2', paidAt: new Date('2026-11-13T10:00:00Z'), createdAt: new Date('2026-11-13T09:59:00Z') },
        // u3: оплата раньше отмены — не считается
        { userId: 'u3', paidAt: new Date('2026-11-01T10:00:00Z'), createdAt: new Date('2026-11-01T09:59:00Z') },
        // u4: paidAt пустой, берём createdAt
        { userId: 'u4', paidAt: null, createdAt: new Date('2026-11-21T10:00:00Z') },
      ])

    const result = await getAbandonedCheckoutSummary(since, now)

    expect(result).toEqual({
      abandoned: 5,
      answered: 3,
      reasons: [
        { reason: 'EXPENSIVE', count: 2 },
        { reason: 'NO_METHOD', count: 0 },
        { reason: 'PAYMENT_ERROR', count: 0 },
        { reason: 'CHANGED_MIND', count: 1 },
      ],
      recovered: 3,
    })
    // Только ручные оплаты тарифа: автосписания в выборку не попадают.
    expect(mocks.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: {
        status: 'CANCELED',
        purchaseType: 'SUBSCRIPTION',
        origin: 'MANUAL',
        amountKopecks: { gt: 0 },
        abandonedAt: { gte: since, lt: now },
      },
    }))
  })

  it('не делает второй запрос, если брошенных нет', async () => {
    mocks.findMany.mockReset()
    mocks.findMany.mockResolvedValueOnce([])

    const result = await getAbandonedCheckoutSummary(new Date('2026-11-01T00:00:00Z'))

    expect(result.abandoned).toBe(0)
    expect(result.recovered).toBe(0)
    expect(result.reasons).toHaveLength(4)
    expect(mocks.findMany).toHaveBeenCalledTimes(1)
  })
})

describe('getReferralFunnel', () => {
  it('считает воронку по когорте приглашённых и награды за период', async () => {
    const since = new Date('2026-11-01T00:00:00Z')
    const now = new Date('2026-12-01T00:00:00Z')
    mocks.settings.mockResolvedValueOnce({ minimumPaymentKopecks: 40000 })
    mocks.visitCount.mockResolvedValueOnce(12)
    mocks.userCount.mockResolvedValueOnce(5).mockResolvedValueOnce(3).mockResolvedValueOnce(2)
    mocks.rewardAggregate.mockResolvedValueOnce({ _count: { _all: 2 }, _sum: { bonusDays: 60 } })

    const result = await getReferralFunnel(since, now)

    expect(result).toEqual({ visits: 12, registered: 5, trials: 3, paid: 2, rewards: 2, rewardDays: 60 })
    const cohort = { referredById: { not: null }, createdAt: { gte: since, lte: now } }
    expect(mocks.visitCount).toHaveBeenCalledWith({ where: { createdAt: { gte: since, lte: now } } })
    expect(mocks.userCount).toHaveBeenCalledWith({ where: cohort })
    expect(mocks.userCount).toHaveBeenCalledWith({ where: { ...cohort, trialPlanRedemptions: { some: {} } } })
    expect(mocks.userCount).toHaveBeenCalledWith({
      where: { ...cohort, payments: { some: referralQualifyingPaymentWhere(40000) } },
    })
    expect(mocks.rewardAggregate).toHaveBeenCalledWith({
      where: { status: 'APPLIED', appliedAt: { gte: since, lte: now } },
      _count: { _all: true },
      _sum: { bonusDays: true },
    })
  })

  it('не падает без наград и берёт минимум не ниже одной копейки', async () => {
    mocks.settings.mockResolvedValueOnce({ minimumPaymentKopecks: 0 })
    mocks.visitCount.mockResolvedValueOnce(0)
    mocks.userCount.mockResolvedValue(0)
    mocks.rewardAggregate.mockResolvedValueOnce({ _count: { _all: 0 }, _sum: { bonusDays: null } })

    const result = await getReferralFunnel(new Date('2026-11-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z'))

    expect(result).toEqual({ visits: 0, registered: 0, trials: 0, paid: 0, rewards: 0, rewardDays: 0 })
    expect(mocks.userCount).toHaveBeenCalledWith({
      where: expect.objectContaining({ payments: { some: referralQualifyingPaymentWhere(1) } }),
    })
  })
})

describe('getDeviceUpsellFunnel', () => {
  const since = new Date('2026-11-01T00:00:00Z')
  const now = new Date('2026-12-01T00:00:00Z')
  const key = (id: string) => `DEVICE_LIMIT_REACHED:device-full:${id}:2026-12-10T00:00:00.000Z`
  const day = (d: number) => new Date(Date.UTC(2026, 10, d))

  it('считает предложения без дублей и покупки в течение 14 дней после предложения', async () => {
    mocks.notificationFindMany.mockResolvedValueOnce([
      { userId: 'u1', dedupeKey: key('s1'), createdAt: day(10) },
      { userId: 'u2', dedupeKey: key('s2'), createdAt: day(12) },
      { userId: 'u3', dedupeKey: key('s3'), createdAt: day(3) },
    ])
    mocks.logFindMany.mockResolvedValueOnce([
      { userId: 'u1', dedupeKey: key('s1'), createdAt: day(10) },
      { userId: 'u1', dedupeKey: key('s1'), createdAt: day(10) },
      { userId: 'u4', dedupeKey: key('s4'), createdAt: day(20) },
    ])
    mocks.findMany.mockResolvedValueOnce([
      { userId: 'u1', amountKopecks: 10000, createdAt: day(11) },
      { userId: 'u2', amountKopecks: 5000, createdAt: day(26) },
      { userId: 'u3', amountKopecks: 7000, createdAt: day(18) },
      { userId: 'u4', amountKopecks: 3000, createdAt: day(19) },
      { userId: 'u5', amountKopecks: 9000, createdAt: day(15) },
    ])

    const result = await getDeviceUpsellFunnel(since, now)

    expect(result).toEqual({ offersSent: 4, purchasesAfterOffer: 2, revenueKopecks: 15000, purchasesTotal: 5 })
    expect(mocks.notificationFindMany).toHaveBeenCalledWith({
      where: { dedupeKey: { startsWith: 'DEVICE_LIMIT_REACHED:device-full:' }, createdAt: { gte: since } },
      select: { userId: true, dedupeKey: true, createdAt: true },
    })
    expect(mocks.findMany).toHaveBeenCalledWith({
      where: { purchaseType: 'DEVICE_LIMIT_ADDON', status: 'SUCCEEDED', createdAt: { gte: since, lte: now } },
      select: { userId: true, amountKopecks: true, createdAt: true },
    })
  })

  it('считает покупку один раз при нескольких предложениях и берёт раннее время дубля', async () => {
    mocks.notificationFindMany.mockResolvedValueOnce([
      { userId: 'u1', dedupeKey: key('s1'), createdAt: day(2) },
      { userId: 'u1', dedupeKey: key('s2'), createdAt: day(10) },
    ])
    mocks.logFindMany.mockResolvedValueOnce([{ userId: 'u1', dedupeKey: key('s1'), createdAt: day(1) }])
    mocks.findMany.mockResolvedValueOnce([{ userId: 'u1', amountKopecks: 10000, createdAt: day(12) }])

    const result = await getDeviceUpsellFunnel(since, now)

    expect(result).toEqual({ offersSent: 2, purchasesAfterOffer: 1, revenueKopecks: 10000, purchasesTotal: 1 })
  })

  it('не засчитывает покупку раньше предложения и возвращает нули без данных', async () => {
    mocks.notificationFindMany.mockResolvedValueOnce([{ userId: 'u1', dedupeKey: key('s1'), createdAt: day(10) }])
    mocks.logFindMany.mockResolvedValueOnce([])
    mocks.findMany.mockResolvedValueOnce([{ userId: 'u1', amountKopecks: 10000, createdAt: day(9) }])
    expect(await getDeviceUpsellFunnel(since, now)).toEqual({ offersSent: 1, purchasesAfterOffer: 0, revenueKopecks: 0, purchasesTotal: 1 })

    mocks.notificationFindMany.mockResolvedValueOnce([])
    mocks.logFindMany.mockResolvedValueOnce([])
    mocks.findMany.mockResolvedValueOnce([])
    expect(await getDeviceUpsellFunnel(since, now)).toEqual({ offersSent: 0, purchasesAfterOffer: 0, revenueKopecks: 0, purchasesTotal: 0 })
  })
})
