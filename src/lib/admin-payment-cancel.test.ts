import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  paymentFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
  paymentUpdateMany: vi.fn(),
  promoRedemptionUpdateMany: vi.fn(),
  transaction: vi.fn(),
  getYooPayment: vi.fn(),
  cancelYooPayment: vi.fn(),
  getPlategaTransaction: vi.fn(),
  syncPaymentProvisioning: vi.fn(),
  restoreDiscount: vi.fn(),
  recordPaymentEvent: vi.fn(),
  writeAuditLog: vi.fn(),
  notifyAdminCanceledPayment: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    payment: { findUnique: mocks.paymentFindUnique },
    user: { findUnique: mocks.userFindUnique },
    $transaction: mocks.transaction,
  },
}))
vi.mock('@/lib/yookassa', () => ({
  getPayment: mocks.getYooPayment,
  cancelPayment: mocks.cancelYooPayment,
}))
vi.mock('@/lib/platega', () => ({
  getPlategaTransaction: mocks.getPlategaTransaction,
}))
vi.mock('@/lib/payment-sync', () => ({
  syncPaymentProvisioning: mocks.syncPaymentProvisioning,
}))
vi.mock('@/lib/user-discounts', () => ({
  restoreNextPurchaseDiscountBestEffort: mocks.restoreDiscount,
}))
vi.mock('@/lib/payment-events', () => ({
  recordPaymentEvent: mocks.recordPaymentEvent,
}))
vi.mock('@/lib/audit-log', () => ({
  writeAuditLog: mocks.writeAuditLog,
}))
vi.mock('@/lib/notifications', () => ({
  notifyAdminCanceledPayment: mocks.notifyAdminCanceledPayment,
}))
vi.mock('@/lib/logger', () => ({
  logError: vi.fn(),
}))

import { cancelPendingPaymentByAdmin } from './admin-payment-cancel'

describe('cancelPendingPaymentByAdmin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.userFindUnique.mockResolvedValue({ role: 'ADMIN' })
    mocks.paymentUpdateMany.mockResolvedValue({ count: 1 })
    mocks.promoRedemptionUpdateMany.mockResolvedValue({ count: 1 })
    mocks.transaction.mockImplementation(async (callback: (tx: any) => Promise<unknown>) =>
      callback({
        payment: { updateMany: mocks.paymentUpdateMany },
        promoCodeRedemption: { updateMany: mocks.promoRedemptionUpdateMany },
      })
    )
    mocks.restoreDiscount.mockResolvedValue(true)
    mocks.recordPaymentEvent.mockResolvedValue(undefined)
    mocks.writeAuditLog.mockResolvedValue(undefined)
    mocks.notifyAdminCanceledPayment.mockResolvedValue(undefined)
  })

  it('returns 404 when payment is missing', async () => {
    mocks.paymentFindUnique.mockResolvedValue(null)
    const res = await cancelPendingPaymentByAdmin({ paymentId: 'p1', actorId: 'a1' })
    expect(res).toEqual({ ok: false, status: 404, code: 'NOT_FOUND', error: 'Платёж не найден' })
  })

  it('blocks non-super-admin from modifying SUPER_ADMIN payment', async () => {
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'p1',
      userId: 'u1',
      provider: 'LOCAL',
      status: 'PENDING',
      externalPaymentId: null,
      yookassaId: null,
      user: { id: 'u1', role: 'SUPER_ADMIN' },
    })

    const res = await cancelPendingPaymentByAdmin({ paymentId: 'p1', actorId: 'a1' })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.status).toBe(403)
  })

  it('rejects non-PENDING payments with 409', async () => {
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'p1',
      userId: 'u1',
      provider: 'YOOKASSA',
      status: 'SUCCEEDED',
      externalPaymentId: null,
      yookassaId: 'yk-1',
      user: { id: 'u1', role: 'USER' },
    })

    const res = await cancelPendingPaymentByAdmin({ paymentId: 'p1', actorId: 'a1' })
    expect(res).toEqual({
      ok: false,
      status: 409,
      code: 'NOT_PENDING',
      error: 'Отменить можно только ожидающий платёж',
    })
  })

  it('provisions instead of canceling if YooKassa already succeeded', async () => {
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'p1',
      userId: 'u1',
      provider: 'YOOKASSA',
      status: 'PENDING',
      externalPaymentId: null,
      yookassaId: 'yk-1',
      user: { id: 'u1', role: 'USER' },
    })
    mocks.getYooPayment.mockResolvedValue({ id: 'yk-1', status: 'succeeded' })

    const res = await cancelPendingPaymentByAdmin({ paymentId: 'p1', actorId: 'a1' })
    expect(mocks.syncPaymentProvisioning).toHaveBeenCalledWith({ paymentId: 'p1' })
    expect(mocks.transaction).not.toHaveBeenCalled()
    expect(res).toMatchObject({ ok: false, status: 409, code: 'ALREADY_PAID' })
  })

  it('cancels waiting_for_capture payment in YooKassa and locally', async () => {
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'p1',
      userId: 'u1',
      provider: 'YOOKASSA',
      status: 'PENDING',
      externalPaymentId: null,
      yookassaId: 'yk-1',
      user: { id: 'u1', role: 'USER' },
    })
    mocks.getYooPayment.mockResolvedValue({ id: 'yk-1', status: 'waiting_for_capture' })
    mocks.cancelYooPayment.mockResolvedValue({ id: 'yk-1', status: 'canceled' })

    const res = await cancelPendingPaymentByAdmin({
      paymentId: 'p1',
      actorId: 'a1',
      reason: 'По просьбе клиента',
      notifyUser: true,
    })

    expect(mocks.cancelYooPayment).toHaveBeenCalledWith('yk-1', 'admin-cancel-p1')
    expect(mocks.paymentUpdateMany).toHaveBeenCalledWith({
      where: { id: 'p1', status: 'PENDING' },
      data: {
        status: 'CANCELED',
        providerStatus: 'canceled',
        yookassaStatus: 'canceled',
        provisioningError: null,
      },
    })
    expect(mocks.promoRedemptionUpdateMany).toHaveBeenCalledWith({
      where: { paymentId: 'p1', status: 'PENDING' },
      data: { status: 'CANCELED' },
    })
    expect(mocks.restoreDiscount).toHaveBeenCalledWith('p1')
    expect(mocks.notifyAdminCanceledPayment).toHaveBeenCalledWith('p1', 'По просьбе клиента')
    expect(res).toEqual({
      ok: true,
      paymentId: 'p1',
      status: 'CANCELED',
      providerCanceled: true,
      warning: null,
    })
  })

  it('cancels locally with warning when YooKassa is still pending', async () => {
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'p1',
      userId: 'u1',
      provider: 'YOOKASSA',
      status: 'PENDING',
      externalPaymentId: null,
      yookassaId: 'yk-1',
      user: { id: 'u1', role: 'USER' },
    })
    mocks.getYooPayment.mockResolvedValue({ id: 'yk-1', status: 'pending' })

    const res = await cancelPendingPaymentByAdmin({ paymentId: 'p1', actorId: 'a1' })
    expect(mocks.cancelYooPayment).not.toHaveBeenCalled()
    expect(mocks.notifyAdminCanceledPayment).not.toHaveBeenCalled()
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.providerCanceled).toBe(false)
      expect(res.warning).toContain('ЮKassa')
    }
  })

  it('returns 502 on provider error unless forceLocal is true', async () => {
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'p1',
      userId: 'u1',
      provider: 'PLATEGA',
      status: 'PENDING',
      externalPaymentId: 'pl-1',
      yookassaId: null,
      user: { id: 'u1', role: 'USER' },
    })
    mocks.getPlategaTransaction.mockRejectedValue(new Error('network error'))

    const failed = await cancelPendingPaymentByAdmin({ paymentId: 'p1', actorId: 'a1' })
    expect(failed).toMatchObject({ ok: false, status: 502, code: 'PROVIDER_CHECK_FAILED' })

    const forced = await cancelPendingPaymentByAdmin({
      paymentId: 'p1',
      actorId: 'a1',
      forceLocal: true,
    })
    expect(forced).toEqual({
      ok: true,
      paymentId: 'p1',
      status: 'CANCELED',
      providerCanceled: false,
      warning: null,
    })
  })

  it('cancels TELEGRAM_STARS pending orders directly and writes audit & event logs', async () => {
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'p-stars',
      userId: 'u1',
      provider: 'TELEGRAM_STARS',
      status: 'PENDING',
      externalPaymentId: null,
      yookassaId: null,
      user: { id: 'u1', role: 'USER' },
    })

    const res = await cancelPendingPaymentByAdmin({ paymentId: 'p-stars', actorId: 'a1' })
    expect(res).toEqual({
      ok: true,
      paymentId: 'p-stars',
      status: 'CANCELED',
      providerCanceled: false,
      warning: null,
    })
    expect(mocks.recordPaymentEvent).toHaveBeenCalledOnce()
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      actorId: 'a1',
      targetId: 'u1',
      action: 'PAYMENT_SYNCED',
    }))
  })
})
