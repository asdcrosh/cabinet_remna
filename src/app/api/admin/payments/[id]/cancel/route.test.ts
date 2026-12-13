import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  cancelPendingPaymentByAdmin: vi.fn(),
}))

vi.mock('@/lib/auth/guard', () => ({
  withAuth: (handler: unknown) => handler,
  requireAdmin: mocks.requireAdmin,
}))
vi.mock('@/lib/admin-payment-cancel', () => ({
  cancelPendingPaymentByAdmin: mocks.cancelPendingPaymentByAdmin,
}))

import { POST } from './route'

describe('POST /api/admin/payments/[id]/cancel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAdmin.mockResolvedValue({ uid: 'admin-1' })
  })

  it('requires admin auth before canceling', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Forbidden'))
    await expect(
      POST(new Request('http://localhost/api/admin/payments/p1/cancel', { method: 'POST' }), {
        params: Promise.resolve({ id: 'p1' }),
      })
    ).rejects.toThrow('Forbidden')
    expect(mocks.cancelPendingPaymentByAdmin).not.toHaveBeenCalled()
  })

  it('validates input body and returns 400 on oversized reason', async () => {
    const res = await POST(
      new Request('http://localhost/api/admin/payments/p1/cancel', {
        method: 'POST',
        body: JSON.stringify({ reason: 'x'.repeat(301) }),
      }),
      { params: Promise.resolve({ id: 'p1' }) }
    )
    expect(res.status).toBe(400)
    expect(mocks.cancelPendingPaymentByAdmin).not.toHaveBeenCalled()
  })

  it('forwards params and returns 200 on success', async () => {
    mocks.cancelPendingPaymentByAdmin.mockResolvedValue({
      ok: true,
      paymentId: 'p1',
      status: 'CANCELED',
      providerCanceled: true,
      warning: null,
    })

    const res = await POST(
      new Request('http://localhost/api/admin/payments/p1/cancel', {
        method: 'POST',
        body: JSON.stringify({ reason: 'Дубликат', notifyUser: true, forceLocal: false }),
      }),
      { params: Promise.resolve({ id: 'p1' }) }
    )
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toEqual({
      ok: true,
      paymentId: 'p1',
      status: 'CANCELED',
      providerCanceled: true,
      warning: null,
    })
    expect(mocks.cancelPendingPaymentByAdmin).toHaveBeenCalledWith(expect.objectContaining({
      paymentId: 'p1',
      actorId: 'admin-1',
      reason: 'Дубликат',
      notifyUser: true,
      forceLocal: false,
    }))
  })

  it('maps error code and status from cancel helper', async () => {
    mocks.cancelPendingPaymentByAdmin.mockResolvedValue({
      ok: false,
      status: 409,
      code: 'ALREADY_PAID',
      error: 'ЮKassa уже подтвердила оплату',
    })

    const res = await POST(
      new Request('http://localhost/api/admin/payments/p1/cancel', { method: 'POST' }),
      { params: Promise.resolve({ id: 'p1' }) }
    )
    expect(res.status).toBe(409)
    await expect(res.json()).resolves.toEqual({
      error: 'ЮKassa уже подтвердила оплату',
      code: 'ALREADY_PAID',
    })
  })
})
