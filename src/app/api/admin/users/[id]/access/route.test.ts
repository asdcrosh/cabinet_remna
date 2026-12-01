import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  userFindUnique: vi.fn(),
  subscriptionUpdate: vi.fn(),
  getPayingStatus: vi.fn(),
  writeAuditLog: vi.fn(),
}))

vi.mock('@/lib/auth/guard', () => ({
  requireAdmin: mocks.requireAdmin,
  withAuth: (handler: (...args: any[]) => Promise<Response>) => handler,
}))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: mocks.userFindUnique },
    subscription: { update: mocks.subscriptionUpdate },
  },
}))
vi.mock('@/lib/paying-user', () => ({ getPayingStatus: mocks.getPayingStatus }))
vi.mock('@/lib/audit-log', () => ({ writeAuditLog: mocks.writeAuditLog }))

import { PATCH } from './route'

const context = { params: Promise.resolve({ id: 'user-1' }) }

function patch(body: Record<string, unknown>) {
  return PATCH(new Request('https://cabinet.example/api/admin/users/user-1/access', {
    method: 'PATCH',
    body: JSON.stringify(body),
  }), context)
}

describe('admin access type route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAdmin.mockResolvedValue({ uid: 'admin-1' })
    mocks.userFindUnique.mockImplementation(async ({ where }) => where.id === 'admin-1'
      ? { role: 'ADMIN' }
      : { id: 'user-1', role: 'USER' })
    mocks.getPayingStatus.mockResolvedValue({ paying: false, accessType: 'PAID', subscriptionId: 'sub-1' })
  })

  it('switches the active subscription to test with a reason and audits it', async () => {
    const response = await patch({ accessType: 'TEST', accessReason: 'Проверка' })

    expect(response.status).toBe(200)
    expect(mocks.subscriptionUpdate).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: { accessType: 'TEST', accessReason: 'Проверка' },
    })
    expect(mocks.writeAuditLog).toHaveBeenCalledWith(expect.objectContaining({
      actorId: 'admin-1',
      targetId: 'user-1',
      action: 'ADMIN_ACCESS_TYPE_CHANGED',
      metadata: expect.objectContaining({ subscriptionId: 'sub-1', from: 'PAID', to: 'TEST', reason: 'Проверка' }),
    }))
  })

  it('keeps the stored until date when only the reason is sent', async () => {
    const response = await patch({ accessType: 'FREE', accessReason: 'Друзья' })

    expect(response.status).toBe(200)
    expect(mocks.subscriptionUpdate).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: { accessType: 'FREE', accessReason: 'Друзья' },
    })
  })

  it('keeps the stored reason when it is not sent', async () => {
    await patch({ accessType: 'FREE', accessUntil: '2027-01-31T20:59:59.000Z' })

    expect(mocks.subscriptionUpdate).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: { accessType: 'FREE', accessUntil: new Date('2027-01-31T20:59:59.000Z') },
    })
  })

  it('clears the reason and until date on an explicit null', async () => {
    await patch({ accessType: 'PAID', accessReason: null, accessUntil: null })

    expect(mocks.subscriptionUpdate).toHaveBeenCalledWith({
      where: { id: 'sub-1' },
      data: { accessType: 'PAID', accessReason: null, accessUntil: null },
    })
  })

  it('returns 404 without an active subscription', async () => {
    mocks.getPayingStatus.mockResolvedValue({ paying: false, accessType: null, subscriptionId: null })
    const response = await patch({ accessType: 'FREE' })
    expect(response.status).toBe(404)
    expect((await response.json()).error).toBe('Нет активной подписки')
    expect(mocks.subscriptionUpdate).not.toHaveBeenCalled()
  })

  it('rejects a non-admin', async () => {
    mocks.requireAdmin.mockRejectedValue(Object.assign(new Error('Forbidden'), { status: 403 }))
    await expect(patch({ accessType: 'FREE' })).rejects.toThrow('Forbidden')
    expect(mocks.subscriptionUpdate).not.toHaveBeenCalled()
  })

  it('does not let an admin change a super admin', async () => {
    mocks.userFindUnique.mockImplementation(async ({ where }) => where.id === 'admin-1'
      ? { role: 'ADMIN' }
      : { id: 'user-1', role: 'SUPER_ADMIN' })
    const response = await patch({ accessType: 'FREE' })
    expect(response.status).toBe(403)
    expect(mocks.subscriptionUpdate).not.toHaveBeenCalled()
  })

  it('rejects an invalid access type', async () => {
    expect((await patch({ accessType: 'VIP' })).status).toBe(400)
  })
})
