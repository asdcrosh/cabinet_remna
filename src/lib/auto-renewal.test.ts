import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: { payment: { findUnique: vi.fn() } },
  notifyUser: vi.fn(),
}))

vi.mock('./prisma', () => ({ prisma: mocks.prisma }))
vi.mock('./app-url', () => ({ getAppUrl: () => 'https://cabinet.example' }))
vi.mock('./branding', () => ({ getBrandName: () => 'Brand' }))
vi.mock('./notifications', () => ({ notifyUser: mocks.notifyUser }))

import { notifyAutoRenewalNotSavedBestEffort } from './auto-renewal'
import type { YooPayment } from './yookassa'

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
    })
    mocks.notifyUser.mockResolvedValue(undefined)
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
