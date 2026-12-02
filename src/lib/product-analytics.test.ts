import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), userFindMany: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: { payment: { findMany: mocks.findMany }, user: { findMany: mocks.userFindMany } } }))

import { conversionPercent, getAutoRenewalCheckoutShare, getOnboardingFunnel } from './product-analytics'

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
