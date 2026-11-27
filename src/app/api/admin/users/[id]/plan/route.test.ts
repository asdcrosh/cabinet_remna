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
  },
}))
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

  function assign(body: { deviceLimit?: number }) {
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
