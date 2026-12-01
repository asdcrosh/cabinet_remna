import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: { subscription: { findMany: mocks.findMany } },
}))

import { listFreeAccess } from './free-access-overview'

describe('listFreeAccess', () => {
  beforeEach(() => vi.clearAllMocks())

  it('отмечает просроченный срок и считает устройства', async () => {
    const now = new Date('2026-12-01T00:00:00Z')
    const expireAt = new Date('2027-01-01T00:00:00Z')
    mocks.findMany.mockResolvedValue([
      {
        accessType: 'FREE',
        accessReason: 'партнёр',
        accessUntil: new Date('2026-11-01T00:00:00Z'),
        expireAt,
        user: { id: 'u1', name: 'A', telegramUsername: 'a', _count: { devices: 2 } },
      },
      {
        accessType: 'TEST',
        accessReason: null,
        accessUntil: null,
        expireAt,
        user: { id: 'u2', name: null, telegramUsername: null, _count: { devices: 0 } },
      },
    ])

    const result = await listFreeAccess(now)

    expect(result.map((row) => [row.userId, row.accessType, row.overdue, row.deviceCount])).toEqual([
      ['u1', 'FREE', true, 2],
      ['u2', 'TEST', false, 0],
    ])
    const where = mocks.findMany.mock.calls[0]![0].where
    expect(where.accessType).toEqual({ in: ['FREE', 'TEST'] })
    expect(where.status).toEqual({ in: ['ACTIVE', 'LIMITED'] })
    expect(where.expireAt).toEqual({ gt: now })
  })
})
