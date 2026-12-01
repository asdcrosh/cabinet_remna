import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ findMany: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: { payment: { findMany: mocks.findMany } } }))

import { conversionPercent, getAutoRenewalCheckoutShare } from './product-analytics'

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
