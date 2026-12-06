import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  class TestRemnawaveError extends Error {
    constructor(public status: number, public body: unknown, message = 'Remnawave error') {
      super(message)
    }
  }
  return {
    TestRemnawaveError,
    requireAdmin: vi.fn(),
    userFindUnique: vi.fn(),
    planFindUnique: vi.fn(),
    ensureRemnawaveSubscription: vi.fn(),
    refreshAutoRenewalSchedule: vi.fn(),
    terminateUserSubscription: vi.fn(),
    writeAuditLog: vi.fn(),
    subscriptionUpdate: vi.fn(),
    subscriptionFindUnique: vi.fn(),
    createManualPaymentRecord: vi.fn(),
    notifyPaymentSucceeded: vi.fn(),
    alignManualPaymentDeviceLimit: vi.fn(),
    cancelManualPayment: vi.fn(),
    syncRemnashop: vi.fn(),
  }
})

vi.mock('@/lib/auth/guard', () => ({
  requireAdmin: mocks.requireAdmin,
  withAuth: (handler: (...args: any[]) => Promise<Response>) => handler,
}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    plan: { findUnique: mocks.planFindUnique },
    subscription: { update: mocks.subscriptionUpdate, findUnique: mocks.subscriptionFindUnique },
  },
}))
vi.mock('@/lib/manual-payment', async () => ({
  ...(await vi.importActual<typeof import('@/lib/manual-payment')>('@/lib/manual-payment')),
  createManualPaymentRecord: mocks.createManualPaymentRecord,
  alignManualPaymentDeviceLimit: mocks.alignManualPaymentDeviceLimit,
  cancelManualPayment: mocks.cancelManualPayment,
}))
vi.mock('@/lib/remnashop-reverse-sync', () => ({ syncCabinetPaymentToRemnashopBestEffort: mocks.syncRemnashop }))
vi.mock('@/lib/notifications', () => ({ notifyPaymentSucceeded: mocks.notifyPaymentSucceeded }))
vi.mock('@/lib/subscription', () => ({ ensureRemnawaveSubscription: mocks.ensureRemnawaveSubscription }))
vi.mock('@/lib/auto-renewal', () => ({ refreshAutoRenewalSchedule: mocks.refreshAutoRenewalSchedule }))
vi.mock('@/lib/distributed-lock', () => ({
  withDistributedLock: async (_key: string, task: () => Promise<unknown>) => ({ acquired: true, value: await task() }),
}))
vi.mock('@/lib/subscription-termination', () => ({
  terminateUserSubscription: mocks.terminateUserSubscription,
}))
vi.mock('@/lib/audit-log', () => ({ writeAuditLog: mocks.writeAuditLog }))
vi.mock('@/lib/remnawave', () => ({ RemnawaveError: mocks.TestRemnawaveError }))

import { DELETE, POST } from './route'

function request() {
  return new Request('https://cabinet.example/api/admin/users/user-1/plan', { method: 'DELETE' })
}

const context = { params: Promise.resolve({ id: 'user-1' }) }

describe('admin plan assignment', () => {
  const plan = { id: 'plan-1', name: 'Стандарт', deviceLimit: 5, unlimitedDevices: false, externalSquadUuid: 'squad-1' }

  function assign(body: Record<string, unknown>) {
    return POST(new Request('https://cabinet.example/api/admin/users/user-1/plan', {
      method: 'POST',
      body: JSON.stringify({ planId: plan.id, mode: 'EXTEND', ...body }),
    }), context)
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAdmin.mockResolvedValue({ uid: 'admin-1', role: 'ADMIN' })
    mocks.userFindUnique.mockImplementation(async ({ where }) => where.id === 'admin-1'
      ? { role: 'ADMIN' }
      : { id: 'user-1', email: 'user@example.com', role: 'USER' })
    mocks.planFindUnique.mockResolvedValue(plan)
    mocks.ensureRemnawaveSubscription.mockResolvedValue({
      subscription: { id: 'sub-1', planId: plan.id, deviceLimit: 8, status: 'ACTIVE', expireAt: new Date('2026-12-31') },
      remnawaveUser: { externalSquadUuid: plan.externalSquadUuid },
    })
    mocks.refreshAutoRenewalSchedule.mockResolvedValue('PAUSED')
    mocks.createManualPaymentRecord.mockResolvedValue({ paymentId: 'pay-1' })
    mocks.notifyPaymentSucceeded.mockResolvedValue(undefined)
    mocks.cancelManualPayment.mockResolvedValue(undefined)
    mocks.alignManualPaymentDeviceLimit.mockResolvedValue(undefined)
    mocks.syncRemnashop.mockResolvedValue(undefined)
    mocks.subscriptionFindUnique.mockResolvedValue({ accessType: 'PAID', accessReason: null })
    mocks.subscriptionUpdate.mockImplementation(async ({ data }) => ({
      accessType: data.accessType, accessReason: data.accessReason,
    }))
  })

  const payment = { amountKopecks: 40000, method: 'TRANSFER', paidAt: '2026-11-20T00:00:00Z' }

  it('records the manual payment inside the lock before provisioning and audits both actions', async () => {
    const response = await assign({ payment })

    expect(response.status).toBe(200)
    expect(mocks.createManualPaymentRecord).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user-1', plan, amountKopecks: 40000, method: 'TRANSFER', paidAt: new Date('2026-11-20T00:00:00Z'),
    }))
    expect(mocks.ensureRemnawaveSubscription).toHaveBeenCalledWith(expect.objectContaining({
      paymentId: 'pay-1', periodMode: 'EXTEND',
    }))
    expect(mocks.createManualPaymentRecord.mock.invocationCallOrder[0]!)
      .toBeLessThan(mocks.ensureRemnawaveSubscription.mock.invocationCallOrder[0]!)
    const actions = mocks.writeAuditLog.mock.calls.map(([entry]) => entry.action)
    expect(actions).toEqual(['ADMIN_PLAN_ASSIGNED', 'ADMIN_MANUAL_PAYMENT_RECORDED'])
    expect(mocks.writeAuditLog.mock.calls[1]?.[0].metadata).toMatchObject({
      paymentId: 'pay-1', amountKopecks: 40000, method: 'TRANSFER',
    })
    expect(mocks.subscriptionUpdate).not.toHaveBeenCalled()
    expect(mocks.notifyPaymentSucceeded).not.toHaveBeenCalled()
    expect(mocks.syncRemnashop).toHaveBeenCalledWith('pay-1')
    expect(mocks.cancelManualPayment).not.toHaveBeenCalled()
  })

  it('cancels the manual payment and skips its audit when provisioning fails', async () => {
    const failure = new Error('remnawave down')
    mocks.ensureRemnawaveSubscription.mockRejectedValue(failure)

    await expect(assign({ payment })).rejects.toThrow('remnawave down')

    expect(mocks.cancelManualPayment).toHaveBeenCalledWith('pay-1', failure)
    expect(mocks.writeAuditLog).not.toHaveBeenCalled()
    expect(mocks.syncRemnashop).not.toHaveBeenCalled()
  })

  it('aligns the payment with the granted limit on EXTEND without override', async () => {
    mocks.ensureRemnawaveSubscription.mockResolvedValue({
      subscription: { id: 'sub-1', planId: plan.id, deviceLimit: 8, status: 'ACTIVE', expireAt: new Date('2026-12-31') },
      remnawaveUser: null,
    })

    await assign({ payment })

    expect(mocks.alignManualPaymentDeviceLimit).toHaveBeenCalledWith('pay-1', plan, 8)
  })

  it('notifies the customer only when asked', async () => {
    await assign({ payment: { ...payment, notifyUser: true } })
    expect(mocks.notifyPaymentSucceeded).toHaveBeenCalledWith('pay-1')
  })

  it('rejects a free subscription with a payment', async () => {
    const response = await assign({ payment, accessType: 'FREE' })
    expect(response.status).toBe(422)
    expect((await response.json()).error).toBe('Оплаченная подписка не может быть бесплатной')
    expect(mocks.createManualPaymentRecord).not.toHaveBeenCalled()
  })

  it('rejects an amount below 1 ruble', async () => {
    const response = await assign({ payment: { ...payment, amountKopecks: 50 } })
    expect(response.status).toBe(400)
    expect((await response.json()).error).toBe('Сумма должна быть не меньше 1 ₽')
    expect(mocks.createManualPaymentRecord).not.toHaveBeenCalled()
  })

  it('rejects an amount above the 32-bit limit', async () => {
    const response = await assign({ payment: { ...payment, amountKopecks: 2_147_483_648 } })
    expect(response.status).toBe(400)
    expect(mocks.createManualPaymentRecord).not.toHaveBeenCalled()
  })

  it('marks a grant without payment as free', async () => {
    const response = await assign({ accessType: 'FREE', accessReason: 'Свои' })
    expect(response.status).toBe(200)
    expect(mocks.createManualPaymentRecord).not.toHaveBeenCalled()
    expect(mocks.subscriptionUpdate).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: { accessType: 'FREE', accessReason: 'Свои', accessUntil: null },
      select: { accessType: true, accessReason: true },
    })
    expect(mocks.writeAuditLog.mock.calls[0]?.[0].metadata).toMatchObject({
      accessType: 'FREE', accessReason: 'Свои',
    })
  })

  it('keeps the free access type of an extended subscription when the type is not sent', async () => {
    mocks.subscriptionFindUnique.mockResolvedValue({ accessType: 'FREE', accessReason: 'Друзья' })

    const response = await assign({})

    expect(response.status).toBe(200)
    expect(mocks.subscriptionUpdate).not.toHaveBeenCalled()
    expect(mocks.subscriptionFindUnique).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      select: { accessType: true, accessReason: true },
    })
    expect(mocks.writeAuditLog.mock.calls[0]?.[0]).toMatchObject({
      action: 'ADMIN_PLAN_ASSIGNED',
      metadata: { accessType: 'FREE', accessReason: 'Друзья' },
    })
  })

  it('does not record a payment for a super admin target when the actor is not one', async () => {
    mocks.userFindUnique.mockImplementation(async ({ where }) => where.id === 'admin-1'
      ? { role: 'ADMIN' }
      : { id: 'user-1', email: 'user@example.com', role: 'SUPER_ADMIN' })
    const response = await assign({ payment })
    expect(response.status).toBe(403)
    expect(mocks.createManualPaymentRecord).not.toHaveBeenCalled()
    expect(mocks.ensureRemnawaveSubscription).not.toHaveBeenCalled()
  })

  it('passes the admin limit and plan squad to provisioning, reports the paused renewal and audits the grant', async () => {
    const response = await assign({ deviceLimit: 8 })

    expect(response.status).toBe(200)
    expect(mocks.ensureRemnawaveSubscription).toHaveBeenCalledWith(expect.objectContaining({
      periodMode: 'EXTEND', deviceLimitOverride: 8, plan,
    }))
    expect(await response.json()).toMatchObject({ subscription: { deviceLimit: 8 }, autoRenewalStatus: 'PAUSED' })
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      metadata: expect.objectContaining({ deviceLimit: 8, externalSquadUuid: plan.externalSquadUuid }),
    }))
  })

  it.each([0, 1.5, 101])('rejects an invalid limit of %s', async (deviceLimit) => {
    expect((await assign({ deviceLimit })).status).toBe(400)
    expect(mocks.ensureRemnawaveSubscription).not.toHaveBeenCalled()
  })

  it('rejects a finite override on an unlimited plan', async () => {
    mocks.planFindUnique.mockResolvedValue({ ...plan, unlimitedDevices: true })
    expect((await assign({ deviceLimit: 8 })).status).toBe(422)
    expect(mocks.ensureRemnawaveSubscription).not.toHaveBeenCalled()
  })
})

describe('admin subscription deletion', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAdmin.mockResolvedValue({ uid: 'admin-1', role: 'ADMIN' })
    mocks.userFindUnique
      .mockResolvedValueOnce({ role: 'ADMIN' })
      .mockResolvedValueOnce({
        id: 'user-1',
        email: 'user@example.com',
        role: 'USER',
        remnawaveUuid: 'uuid-1',
      })
    mocks.terminateUserSubscription.mockResolvedValue({ hadSubscription: true })
  })

  it('disables access and records the administrator action', async () => {
    const response = await DELETE(request(), context)

    expect(response.status).toBe(200)
    expect(mocks.terminateUserSubscription).toHaveBeenCalledWith({
      userId: 'user-1',
      source: 'ADMIN_REQUEST',
    })
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      actorId: 'admin-1',
      targetId: 'user-1',
      action: 'ADMIN_SUBSCRIPTION_DISABLED',
    }))
  })

  it('returns 502 when Remnawave does not disable the subscription', async () => {
    mocks.terminateUserSubscription.mockRejectedValue(
      new mocks.TestRemnawaveError(503, null)
    )

    const response = await DELETE(request(), context)
    const body = await response.json()

    expect(response.status).toBe(502)
    expect(body.error).toContain('Remnawave')
    expect(mocks.writeAuditLog).not.toHaveBeenCalled()
  })
})
