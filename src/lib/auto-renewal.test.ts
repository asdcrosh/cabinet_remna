import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: { payment: { findUnique: vi.fn() }, autoRenewal: { findUnique: vi.fn() } },
  notifyUser: vi.fn(),
}))

vi.mock('./prisma', () => ({ prisma: mocks.prisma }))
vi.mock('./app-url', () => ({ getAppUrl: () => 'https://cabinet.example' }))
vi.mock('./branding', () => ({ getBrandName: () => 'Brand' }))
vi.mock('./notifications', () => ({ notifyUser: mocks.notifyUser }))

import { notifyAutoRenewalNotSavedBestEffort } from './auto-renewal'
import type { YooPayment } from './yookassa'
import { AUTO_RENEWAL_CONSENT_VERSION } from './auto-renewal-consent'

function occurrences(text: string, part: string) {
  return text.split(part).length - 1
}

function providerPayment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'yoo-1',
    status: 'succeeded',
    paid: true,
    payment_method: { id: 'pm-1', saved: false },
    ...overrides,
  } as unknown as YooPayment
}

describe('notifyAutoRenewalNotSavedBestEffort', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prisma.payment.findUnique.mockResolvedValue({
      autoRenewalConsentAcceptedAt: new Date(),
      purchaseType: 'SUBSCRIPTION',
      userId: 'user-1',
      planId: 'plan-1',
    })
    mocks.prisma.autoRenewal.findUnique.mockResolvedValue(null)
    mocks.notifyUser.mockResolvedValue(undefined)
  })

  it('does not repeat the same sentence in the email lead and body', async () => {
    await notifyAutoRenewalNotSavedBestEffort('pay-1', providerPayment())
    const html: string = mocks.notifyUser.mock.calls[0]?.[0].emailHtml
    expect(occurrences(html, 'Оплата прошла. Автопродление не подключилось')).toBe(0)
    expect(occurrences(html, 'Включить автопродление можно в разделе')).toBe(1)
    expect(html).toContain('Способ оплаты не сохранился для следующих списаний.')
  })

  describe('card saved on the earlier consent (no checkout consent)', () => {
    const fallbackPayment = (overrides: Record<string, unknown> = {}) =>
      providerPayment({ metadata: { autoRenewalSave: 'earlier_consent' }, ...overrides })
    const awaiting = {
      planId: 'plan-1',
      status: 'AWAITING_PAYMENT_METHOD',
      paymentMethodIdEncrypted: null,
      consentAcceptedAt: new Date('2026-11-01T00:00:00.000Z'),
      consentVersion: AUTO_RENEWAL_CONSENT_VERSION,
    }

    beforeEach(() => {
      mocks.prisma.payment.findUnique.mockResolvedValue({
        autoRenewalConsentAcceptedAt: null, purchaseType: 'SUBSCRIPTION', userId: 'user-1', planId: 'plan-1',
      })
    })

    it('notifies once with the same text when the awaiting setting still has no card', async () => {
      mocks.prisma.autoRenewal.findUnique.mockResolvedValue(awaiting)
      await notifyAutoRenewalNotSavedBestEffort('pay-1', fallbackPayment())
      expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
      expect(mocks.notifyUser).toHaveBeenCalledWith(expect.objectContaining({
        dedupeKey: 'auto-renewal-not-saved:pay-1',
        title: 'Автопродление не подключилось',
        body: 'Оплата прошла. Автопродление не подключилось — включить его можно в разделе «Платежи».',
      }))
    })

    it('stays silent for a one-time payment, another plan, a saved card or a settled setting', async () => {
      for (const [setting, payment] of [
        [awaiting, providerPayment()],
        [awaiting, fallbackPayment({ payment_method: { id: 'pm-1', saved: true } })],
        [{ ...awaiting, planId: 'plan-2' }, fallbackPayment()],
        [{ ...awaiting, paymentMethodIdEncrypted: 'enc' }, fallbackPayment()],
        [{ ...awaiting, status: 'ACTIVE' }, fallbackPayment()],
        [{ ...awaiting, status: 'DISABLED' }, fallbackPayment()],
        [null, fallbackPayment()],
      ] as const) {
        mocks.prisma.autoRenewal.findUnique.mockResolvedValue(setting)
        await notifyAutoRenewalNotSavedBestEffort('pay-1', payment)
      }
      expect(mocks.notifyUser).not.toHaveBeenCalled()
    })
  })

  it('notifies once when a paid-with-consent payment did not save the method', async () => {
    await notifyAutoRenewalNotSavedBestEffort('pay-1', providerPayment())

    expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
    expect(mocks.notifyUser).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1',
      type: 'PAYMENT_SUCCESS',
      dedupeKey: 'auto-renewal-not-saved:pay-1',
      title: 'Автопродление не подключилось',
      body: 'Оплата прошла. Автопродление не подключилось — включить его можно в разделе «Платежи».',
      actionHref: '/dashboard/billing',
      actionLabel: 'Открыть платежи',
      telegramText: expect.stringContaining('Автопродление не подключилось'),
      telegramActionUrl: 'https://cabinet.example/dashboard/billing',
      telegramActionLabel: 'Открыть платежи',
      emailSubject: 'Автопродление не подключилось в Brand',
      emailText: expect.stringContaining('Автопродление не подключилось'),
      emailHtml: expect.stringContaining('https://cabinet.example/dashboard/billing'),
    }))
  })

  it('notifies when the provider returned no payment method at all', async () => {
    await notifyAutoRenewalNotSavedBestEffort('pay-1', providerPayment({ payment_method: undefined }))
    expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
  })

  it('stays silent without consent, for saved methods or non-succeeded payments', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValueOnce({
      autoRenewalConsentAcceptedAt: null, purchaseType: 'SUBSCRIPTION', userId: 'user-1',
    })
    await notifyAutoRenewalNotSavedBestEffort('pay-1', providerPayment())
    await notifyAutoRenewalNotSavedBestEffort('pay-1', providerPayment({ payment_method: { id: 'pm-1', saved: true } }))
    await notifyAutoRenewalNotSavedBestEffort('pay-1', providerPayment({ status: 'pending' }))
    mocks.prisma.payment.findUnique.mockResolvedValueOnce({
      autoRenewalConsentAcceptedAt: new Date(), purchaseType: 'WHITELIST_ADDON', userId: 'user-1',
    })
    await notifyAutoRenewalNotSavedBestEffort('pay-1', providerPayment())
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('never throws when notifying fails', async () => {
    mocks.notifyUser.mockRejectedValue(new Error('boom'))
    await expect(notifyAutoRenewalNotSavedBestEffort('pay-1', providerPayment())).resolves.toBeUndefined()
  })
})
