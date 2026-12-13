import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  findUnique: vi.fn(),
}))

vi.mock('@/lib/auth/guard', () => ({
  withAuth: (handler: unknown) => handler,
  requireAdmin: mocks.requireAdmin,
}))
vi.mock('@/lib/prisma', () => ({
  prisma: { payment: { findUnique: mocks.findUnique } },
}))

import { GET } from './route'

describe('GET /api/admin/payments/[id]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAdmin.mockResolvedValue({ uid: 'admin-1' })
  })

  it('returns 404 when payment does not exist', async () => {
    mocks.findUnique.mockResolvedValue(null)
    const res = await GET(new Request('http://localhost/api/admin/payments/p-missing'), {
      params: Promise.resolve({ id: 'p-missing' }),
    })
    expect(res.status).toBe(404)
  })

  it('serializes payment details safely without checkoutKey and hides confirmationUrl after payment', async () => {
    const createdAt = new Date('2026-12-01T10:00:00Z')
    mocks.findUnique.mockResolvedValue({
      id: 'pay-1',
      userId: 'user-1',
      subscriptionId: 'sub-1',
      planId: 'plan-1',
      autoRenewalId: null,
      amountKopecks: 19900,
      originalAmountKopecks: 24900,
      discountPercent: 20,
      discountKopecks: 5000,
      userDiscountType: 'PERSONAL',
      promoCodeSnapshot: { code: 'SAVE20', discountPercent: 20 },
      deviceLimit: 3,
      planSnapshot: null,
      addonSnapshot: null,
      provider: 'YOOKASSA',
      origin: 'MANUAL',
      purchaseType: 'SUBSCRIPTION',
      purchaseChannel: 'WEB',
      externalPaymentId: null,
      providerStatus: 'succeeded',
      starsAmount: null,
      starsRateKopecks: null,
      yookassaId: 'yk-123',
      yookassaStatus: 'succeeded',
      yookassaPaymentMethodType: 'bank_card',
      providerPaymentMethodType: 'sbp',
      providerPaymentMethodSaved: false,
      confirmationUrl: 'https://yookassa.example/pay',
      autoRenewalConsentAcceptedAt: null,
      autoRenewalConsentVersion: null,
      abandonedAt: null,
      abandonReason: null,
      abandonReasonAt: null,
      abandonReminderSentAt: null,
      status: 'SUCCEEDED',
      paidAt: createdAt,
      subscriptionProvisionedAt: createdAt,
      provisioningError: null,
      remnashopSyncedAt: null,
      remnashopSyncError: 'timeout',
      createdAt,
      updatedAt: createdAt,
      user: {
        id: 'user-1',
        email: 'tg_42@pending.invalid',
        name: 'Иван',
        telegramId: 420001n,
        telegramUsername: 'ivan_tg',
      },
      plan: {
        id: 'plan-1',
        name: 'Стандарт',
        durationDays: 30,
        deviceLimit: 3,
        unlimitedDevices: false,
      },
      subscription: {
        id: 'sub-1',
        status: 'ACTIVE',
        startAt: createdAt,
        expireAt: new Date('2026-12-31T10:00:00Z'),
        deviceLimit: 3,
        accessType: 'PAID',
      },
      provisioningJob: null,
      refunds: [{ id: 'ref-1', providerRefundId: 'yref-1', amountKopecks: 5000, createdAt }],
      events: [
        {
          id: 'ev-1',
          stage: 'PAYMENT',
          status: 'SUCCESS',
          source: 'yookassa-webhook',
          message: 'Оплачено',
          details: { ok: true },
          attempts: 1,
          createdAt,
          updatedAt: createdAt,
        },
      ],
    })

    const res = await GET(new Request('http://localhost/api/admin/payments/pay-1'), {
      params: Promise.resolve({ id: 'pay-1' }),
    })
    expect(res.status).toBe(200)
    const body = await res.json()

    expect(body.payment.id).toBe('pay-1')
    expect(body.payment).not.toHaveProperty('checkoutKey')
    expect(body.payment.confirmationUrl).toBeNull()
    expect(body.payment.user.telegramId).toBe('420001')
    expect(body.payment.user.label).toBe('@ivan_tg')
    expect(body.payment.refundedAmountKopecks).toBe(5000)
    expect(body.payment.promo).toEqual({ code: 'SAVE20', discountPercent: 20 })
    expect(body.payment.capabilities).toEqual({
      canCheck: false,
      canCancelPending: false,
      canRetryProvisioning: false,
      canRetryRemnashop: true,
      isEditableManual: false,
      manualMethod: null,
    })
  })
})
