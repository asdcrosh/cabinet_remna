import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  paymentFindUnique: vi.fn(),
  paymentUpdateMany: vi.fn(),
  userFindUnique: vi.fn(),
  subscriptionUpdate: vi.fn(),
  writeAuditLog: vi.fn(),
  recordPaymentEvent: vi.fn(),
  syncRemnashop: vi.fn(),
}))

vi.mock('@/lib/auth/guard', () => ({
  requireAdmin: mocks.requireAdmin,
  withAuth: (handler: (...args: any[]) => Promise<Response>) => handler,
}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    payment: { findUnique: mocks.paymentFindUnique, updateMany: mocks.paymentUpdateMany },
    user: { findUnique: mocks.userFindUnique },
    subscription: { update: mocks.subscriptionUpdate },
  },
}))
vi.mock('@/lib/audit-log', () => ({ writeAuditLog: mocks.writeAuditLog }))
vi.mock('@/lib/payment-events', () => ({ recordPaymentEvent: mocks.recordPaymentEvent }))
vi.mock('@/lib/remnashop-reverse-sync', () => ({ syncCabinetPaymentToRemnashopBestEffort: mocks.syncRemnashop }))

import { PATCH } from './route'

const context = { params: Promise.resolve({ id: 'pay-1' }) }
const manual = {
  id: 'pay-1',
  userId: 'user-1',
  provider: 'LOCAL',
  status: 'SUCCEEDED',
  providerStatus: 'manual_cash',
  amountKopecks: 40000,
  paidAt: new Date('2026-11-20T00:00:00Z'),
  user: { role: 'USER' },
}

function patch(body: unknown) {
  return PATCH(new Request('https://cabinet.example/api/admin/payments/pay-1/manual', {
    method: 'PATCH',
    body: JSON.stringify(body),
  }), context)
}

describe('admin manual payment correction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAdmin.mockResolvedValue({ uid: 'admin-1', role: 'ADMIN' })
    mocks.paymentFindUnique.mockResolvedValue(manual)
    mocks.paymentUpdateMany.mockResolvedValue({ count: 1 })
    mocks.userFindUnique.mockResolvedValue({ role: 'ADMIN' })
    mocks.recordPaymentEvent.mockResolvedValue(undefined)
    mocks.syncRemnashop.mockResolvedValue(undefined)
  })

  it('corrects a manual payment and syncs Remnashop', async () => {
    const response = await patch({ action: 'correct', amountKopecks: 50000, method: 'TRANSFER', paidAt: '2026-11-21T00:00:00.000Z' })

    expect(response.status).toBe(200)
    expect(mocks.paymentUpdateMany).toHaveBeenCalledWith({
      where: { id: 'pay-1', status: 'SUCCEEDED', provider: 'LOCAL', providerStatus: { startsWith: 'manual_' } },
      data: {
        amountKopecks: 50000,
        originalAmountKopecks: 50000,
        providerStatus: 'manual_transfer',
        paidAt: new Date('2026-11-21T00:00:00.000Z'),
      },
    })
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      actorId: 'admin-1',
      targetId: 'user-1',
      metadata: expect.objectContaining({
        previous: { amountKopecks: 40000, method: 'CASH', paidAt: '2026-11-20T00:00:00.000Z' },
        next: { amountKopecks: 50000, method: 'TRANSFER', paidAt: '2026-11-21T00:00:00.000Z' },
      }),
    }))
    expect(mocks.recordPaymentEvent).toHaveBeenCalledWith(expect.objectContaining({
      paymentId: 'pay-1',
      stage: 'PAYMENT',
      source: 'admin-manual-payment',
      message: 'Ручная оплата исправлена',
    }))
    expect(mocks.syncRemnashop).toHaveBeenCalledWith('pay-1')
  })

  it('rejects a future payment date', async () => {
    const response = await patch({ action: 'correct', amountKopecks: 50000, method: 'CASH', paidAt: '2999-01-01T00:00:00.000Z' })

    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe('Дата оплаты не может быть в будущем')
    expect(mocks.paymentUpdateMany).not.toHaveBeenCalled()
  })

  it('rejects an amount below 1 ruble', async () => {
    const response = await patch({ action: 'correct', amountKopecks: 50, method: 'CASH', paidAt: '2026-11-21T00:00:00.000Z' })

    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe('Сумма должна быть не меньше 1 ₽')
    expect(mocks.paymentUpdateMany).not.toHaveBeenCalled()
  })

  it('rejects an amount above the 32-bit limit', async () => {
    const response = await patch({ action: 'correct', amountKopecks: 2_147_483_648, method: 'CASH', paidAt: '2026-11-21T00:00:00.000Z' })

    expect(response.status).toBe(400)
    expect(mocks.paymentUpdateMany).not.toHaveBeenCalled()
  })

  it('forbids an admin from changing a super admin payment', async () => {
    mocks.paymentFindUnique.mockResolvedValue({ ...manual, user: { role: 'SUPER_ADMIN' } })
    const response = await patch({ action: 'cancel' })

    expect(response.status).toBe(403)
    expect((await response.json()).error).toBe('Изменять главного администратора нельзя')
    expect(mocks.paymentUpdateMany).not.toHaveBeenCalled()
  })

  it('rejects an invalid body', async () => {
    expect((await patch({ action: 'cancel', reason: 'x'.repeat(301) })).status).toBe(400)
    expect((await patch({ action: 'other' })).status).toBe(400)
  })

  it('cancels a manual payment without touching the subscription', async () => {
    const response = await patch({ action: 'cancel', reason: 'Ошибочно внесена' })

    expect(response.status).toBe(200)
    expect(mocks.paymentUpdateMany).toHaveBeenCalledWith({
      where: { id: 'pay-1', status: 'SUCCEEDED', provider: 'LOCAL', providerStatus: { startsWith: 'manual_' } },
      data: { status: 'CANCELED', providerStatus: 'manual_canceled' },
    })
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ reason: 'Ошибочно внесена' }),
    }))
    expect(mocks.recordPaymentEvent).toHaveBeenCalledWith(expect.objectContaining({ message: 'Ручная оплата отменена' }))
    expect(mocks.subscriptionUpdate).not.toHaveBeenCalled()
    expect(mocks.syncRemnashop).not.toHaveBeenCalled()
  })

  it('refuses a non-manual payment', async () => {
    mocks.paymentFindUnique.mockResolvedValue({ ...manual, provider: 'YOOKASSA', providerStatus: 'succeeded' })
    const response = await patch({ action: 'cancel' })

    expect(response.status).toBe(409)
    expect((await response.json()).error).toBe('Это не ручная оплата')
    expect(mocks.paymentUpdateMany).not.toHaveBeenCalled()
  })

  it('refuses an already canceled manual payment', async () => {
    mocks.paymentFindUnique.mockResolvedValue({ ...manual, status: 'CANCELED', providerStatus: 'manual_canceled' })
    expect((await patch({ action: 'cancel' })).status).toBe(409)
    expect(mocks.paymentUpdateMany).not.toHaveBeenCalled()
  })

  it('returns 409 without audit when a concurrent change wins', async () => {
    mocks.paymentUpdateMany.mockResolvedValue({ count: 0 })
    expect((await patch({ action: 'cancel' })).status).toBe(409)
    expect(mocks.writeAuditLog).not.toHaveBeenCalled()
    expect(mocks.recordPaymentEvent).not.toHaveBeenCalled()
  })

  it('returns 404 for an unknown payment', async () => {
    mocks.paymentFindUnique.mockResolvedValue(null)
    expect((await patch({ action: 'cancel' })).status).toBe(404)
  })
})
