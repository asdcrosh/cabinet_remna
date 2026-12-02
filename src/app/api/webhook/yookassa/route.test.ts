import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const plan = {
    id: 'plan-1',
    name: 'Базовый',
    durationDays: 30,
    trafficLimitGb: 200,
    deviceLimit: 5,
  }
  const user = { id: 'user-1', email: 'user@example.com' }
  const payment = {
    id: 'pay-1',
    userId: 'user-1',
    planId: 'plan-1',
    amountKopecks: 59900,
    yookassaId: 'yoo-1',
    status: 'PENDING',
    paidAt: null,
    subscriptionProvisionedAt: null,
    user,
    plan,
  }

  return {
    payment,
    prisma: {
      payment: {
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      promoCodeRedemption: {
        updateMany: vi.fn(),
      },
    },
    getPayment: vi.fn(),
    provisionPaymentSubscription: vi.fn(),
    assertYookassaWebhookSource: vi.fn(),
    notifyPaymentCanceled: vi.fn(),
    notifyPaymentStuck: vi.fn(),
    recordSucceededRefund: vi.fn(),
    terminateUserSubscription: vi.fn(),
    restoreNextPurchaseDiscountBestEffort: vi.fn(),
    revokeDeviceLimitAddonForPayment: vi.fn(),
    captureSavedPaymentMethodBestEffort: vi.fn(),
    notifyAutoRenewalNotSavedBestEffort: vi.fn(),
  }
})

vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/yookassa', () => ({ getPayment: mocks.getPayment }))
vi.mock('@/lib/provisioning', () => ({
  provisionPaymentSubscription: mocks.provisionPaymentSubscription,
}))
vi.mock('@/lib/yookassa-webhook', () => ({
  assertYookassaWebhookSource: mocks.assertYookassaWebhookSource,
}))
vi.mock('@/lib/notifications', () => ({
  notifyPaymentCanceled: mocks.notifyPaymentCanceled,
  notifyPaymentStuck: mocks.notifyPaymentStuck,
}))
vi.mock('@/lib/payment-settings', () => ({
  getResolvedPaymentProviderSettings: vi.fn(async () => ({
    yookassa: { webhookAllowedIps: '185.71.76.0/27' },
  })),
}))
vi.mock('@/lib/payment-refunds', () => ({ recordSucceededRefund: mocks.recordSucceededRefund }))
vi.mock('@/lib/subscription-termination', () => ({
  terminateUserSubscription: mocks.terminateUserSubscription,
}))
vi.mock('@/lib/user-discounts', () => ({
  restoreNextPurchaseDiscountBestEffort: mocks.restoreNextPurchaseDiscountBestEffort,
}))
vi.mock('@/lib/auto-renewal', () => ({
  captureSavedPaymentMethodBestEffort: mocks.captureSavedPaymentMethodBestEffort,
  notifyAutoRenewalNotSavedBestEffort: mocks.notifyAutoRenewalNotSavedBestEffort,
  registerAutoRenewalFailureBestEffort: vi.fn(),
}))
vi.mock('@/lib/device-limit-addon', () => ({
  revokeDeviceLimitAddonForPayment: mocks.revokeDeviceLimitAddonForPayment,
}))

import { POST } from './route'

function webhookRequest(status: 'succeeded' | 'canceled' | 'waiting_for_capture' = 'succeeded') {
  return new Request('http://localhost:3000/api/webhook/yookassa', {
    method: 'POST',
    body: JSON.stringify({
      type: 'notification',
      event: `payment.${status}`,
      object: {
        id: 'yoo-1',
        status,
      },
    }),
  })
}

function refundWebhookRequest(value = '300.00', refundId = 'refund-1') {
  return new Request('http://localhost:3000/api/webhook/yookassa', {
    method: 'POST',
    body: JSON.stringify({
      type: 'notification',
      event: 'refund.succeeded',
      object: {
        id: refundId,
        status: 'succeeded',
        payment_id: 'yoo-1',
        amount: { value, currency: 'RUB' },
      },
    }),
  })
}

function providerPayment(status: 'pending' | 'waiting_for_capture' | 'succeeded' | 'canceled') {
  return {
    id: 'yoo-1',
    status,
    paid: status === 'succeeded',
    amount: { value: '599.00', currency: 'RUB' },
    metadata: { localPaymentId: 'pay-1', userId: 'user-1', planId: 'plan-1' },
    created_at: '2026-09-18T00:00:00.000Z',
  }
}

describe('YooKassa webhook route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getPayment.mockReset()
    mocks.captureSavedPaymentMethodBestEffort.mockResolvedValue(true)
    mocks.assertYookassaWebhookSource.mockReturnValue({ ok: true })
    mocks.prisma.payment.update.mockResolvedValue({})
    mocks.prisma.promoCodeRedemption.updateMany.mockResolvedValue({ count: 0 })
    mocks.recordSucceededRefund.mockResolvedValue({
      fullyRefunded: true,
      refundedAmountKopecks: 30000,
    })
    mocks.terminateUserSubscription.mockResolvedValue({ hadSubscription: true })
    mocks.revokeDeviceLimitAddonForPayment.mockResolvedValue({ revoked: true })
  })

  it('marks payment succeeded and provisions subscription', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(mocks.payment)
    mocks.getPayment.mockResolvedValue(providerPayment('succeeded'))
    mocks.provisionPaymentSubscription.mockResolvedValue({ subscription: { id: 'sub-1' } })

    const res = await POST(webhookRequest('succeeded'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({ ok: true })
    expect(mocks.prisma.payment.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'pay-1' },
        data: expect.objectContaining({ status: 'SUCCEEDED', yookassaStatus: 'succeeded' }),
      })
    )
    expect(mocks.provisionPaymentSubscription).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        email: 'user@example.com',
        paymentId: 'pay-1',
        plan: expect.objectContaining({ id: 'plan-1' }),
      })
    )
  })

  it('fails closed when YooKassa status cannot be verified', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(mocks.payment)
    mocks.getPayment.mockRejectedValue(new Error('provider unavailable'))

    const res = await POST(webhookRequest('succeeded'))
    const body = await res.json()

    expect(res.status).toBe(503)
    expect(res.headers.get('Retry-After')).toBe('30')
    expect(body).toEqual({ error: 'provider-status-unavailable' })
    expect(mocks.prisma.payment.update).not.toHaveBeenCalled()
    expect(mocks.provisionPaymentSubscription).not.toHaveBeenCalled()
  })

  it('rejects a provider payment with a different amount', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(mocks.payment)
    mocks.getPayment.mockResolvedValue({
      ...providerPayment('succeeded'),
      amount: { value: '598.00', currency: 'RUB' },
    })

    const res = await POST(webhookRequest('succeeded'))

    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toEqual({ error: 'payment-mismatch' })
    expect(mocks.prisma.payment.update).not.toHaveBeenCalled()
    expect(mocks.provisionPaymentSubscription).not.toHaveBeenCalled()
  })

  it('does not bind a payment found through untrusted webhook metadata before verification', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.payment.findFirst.mockResolvedValue(mocks.payment)
    mocks.getPayment.mockResolvedValue({
      ...providerPayment('succeeded'),
      metadata: { localPaymentId: 'pay-other', userId: 'user-1', planId: 'plan-1' },
    })
    const request = new Request('http://localhost:3000/api/webhook/yookassa', {
      method: 'POST',
      body: JSON.stringify({
        type: 'notification',
        event: 'payment.succeeded',
        object: {
          id: 'yoo-1',
          status: 'succeeded',
          metadata: { localPaymentId: 'pay-1' },
        },
      }),
    })

    const res = await POST(request)

    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toEqual({ error: 'payment-mismatch' })
    expect(mocks.prisma.payment.update).not.toHaveBeenCalled()
    expect(mocks.provisionPaymentSubscription).not.toHaveBeenCalled()
  })

  it('uses the current provider status when webhook events arrive out of order', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(mocks.payment)
    mocks.getPayment.mockResolvedValue(providerPayment('canceled'))

    const res = await POST(webhookRequest('succeeded'))

    expect(res.status).toBe(200)
    expect(mocks.prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: { status: 'CANCELED', yookassaStatus: 'canceled', providerStatus: 'canceled' },
    })
    expect(mocks.provisionPaymentSubscription).not.toHaveBeenCalled()
  })

  it('does not provision again when payment is already provisioned', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      ...mocks.payment,
      status: 'SUCCEEDED',
      subscriptionProvisionedAt: new Date(),
    })
    mocks.getPayment.mockResolvedValue(providerPayment('succeeded'))

    const res = await POST(webhookRequest('succeeded'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({ ok: true, idempotent: true })
    expect(mocks.provisionPaymentSubscription).not.toHaveBeenCalled()
    expect(mocks.prisma.promoCodeRedemption.updateMany).toHaveBeenCalledWith({
      where: { paymentId: 'pay-1', status: 'PENDING' },
      data: { status: 'SUCCEEDED' },
    })
  })

  it('notifies the user when the paid card was not saved for auto-renewal', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(mocks.payment)
    mocks.getPayment.mockResolvedValue(providerPayment('succeeded'))
    mocks.captureSavedPaymentMethodBestEffort.mockResolvedValue(false)

    await POST(webhookRequest('succeeded'))

    expect(mocks.notifyAutoRenewalNotSavedBestEffort).toHaveBeenCalledWith('pay-1', expect.objectContaining({ id: 'yoo-1' }))
  })

  it('does not notify when the payment method was saved', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(mocks.payment)
    mocks.getPayment.mockResolvedValue(providerPayment('succeeded'))

    await POST(webhookRequest('succeeded'))

    expect(mocks.notifyAutoRenewalNotSavedBestEffort).not.toHaveBeenCalled()
  })

  it('marks payment canceled and cancels pending promo redemption', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(mocks.payment)
    mocks.getPayment.mockResolvedValue(providerPayment('canceled'))

    const res = await POST(webhookRequest('canceled'))
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({ ok: true })
    expect(mocks.prisma.payment.update).toHaveBeenCalledWith({
      where: { id: 'pay-1' },
      data: { status: 'CANCELED', yookassaStatus: 'canceled', providerStatus: 'canceled' },
    })
    expect(mocks.prisma.promoCodeRedemption.updateMany).toHaveBeenCalledWith({
      where: { paymentId: 'pay-1', status: 'PENDING' },
      data: { status: 'CANCELED' },
    })
    expect(mocks.restoreNextPurchaseDiscountBestEffort).toHaveBeenCalledWith('pay-1')
  })

  it('records a full refund and disables the subscription', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      userId: 'user-1',
      amountKopecks: 30000,
    })

    const res = await POST(refundWebhookRequest())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toEqual({ ok: true, refunded: true })
    expect(mocks.recordSucceededRefund).toHaveBeenCalledWith({
      paymentId: 'pay-1',
      providerRefundId: 'yookassa-refund:refund-1',
      amountKopecks: 30000,
      paymentAmountKopecks: 30000,
      providerStatus: 'refund.succeeded',
    })
    expect(mocks.terminateUserSubscription).toHaveBeenCalledWith({
      userId: 'user-1',
      source: 'YOOKASSA_REFUND',
      paymentId: 'pay-1',
    })
  })

  it('keeps access after a partial refund', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      userId: 'user-1',
      amountKopecks: 30000,
    })
    mocks.recordSucceededRefund.mockResolvedValue({
      fullyRefunded: false,
      refundedAmountKopecks: 10000,
    })

    const res = await POST(refundWebhookRequest('100.00'))
    const body = await res.json()

    expect(body).toEqual({
      ok: true,
      partialRefund: true,
      refundedAmountKopecks: 10000,
    })
    expect(mocks.terminateUserSubscription).not.toHaveBeenCalled()
  })

  it('rolls back only the purchased device limit after a full add-on refund', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      userId: 'user-1',
      amountKopecks: 30000,
      purchaseType: 'DEVICE_LIMIT_ADDON',
    })

    const res = await POST(refundWebhookRequest())

    expect(res.status).toBe(200)
    expect(mocks.revokeDeviceLimitAddonForPayment).toHaveBeenCalledWith('pay-1')
    expect(mocks.terminateUserSubscription).not.toHaveBeenCalled()
  })
})
