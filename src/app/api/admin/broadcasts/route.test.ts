import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  isFeatureEnabled: vi.fn(),
  rateLimit: vi.fn(),
  findBroadcastUsers: vi.fn(),
  prisma: {
    broadcastDelivery: { findMany: vi.fn() },
  },
}))

vi.mock('@/lib/auth/guard', () => ({
  requireAdmin: mocks.requireAdmin,
  withAuth: (handler: (req: Request) => Promise<Response>) => handler,
}))
vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/feature-flags', () => ({ isFeatureEnabled: mocks.isFeatureEnabled }))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rateLimit }))
vi.mock('@/lib/notifications', () => ({ notifyUser: vi.fn() }))
vi.mock('@/lib/admin-notifications', () => ({ createAdminNotification: vi.fn() }))
vi.mock('@/lib/audit-log', () => ({ writeAuditLog: vi.fn() }))
vi.mock('@/lib/broadcast-campaign', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/broadcast-campaign')>(),
  findBroadcastUsers: mocks.findBroadcastUsers,
}))

import { POST } from './route'

function broadcastUser(id: string) {
  return {
    id,
    email: `${id}@example.com`,
    emailVerifiedAt: null,
    name: null,
    telegramId: null,
    telegramBlockedAt: null,
    referralCode: null,
    notificationPreference: null,
    subscriptions: [],
  }
}

function previewRequest(extra: Record<string, unknown> = {}) {
  return new Request('https://cabinet.example/api/admin/broadcasts', {
    method: 'POST',
    body: JSON.stringify({
      title: 'Акция',
      body: 'Скидка на продление',
      segment: 'ALL',
      channels: ['IN_APP'],
      previewMode: true,
      ...extra,
    }),
  })
}

describe('admin broadcasts route preview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAdmin.mockResolvedValue({ uid: 'admin-1', email: 'admin@example.com', role: 'ADMIN' })
    mocks.isFeatureEnabled.mockResolvedValue(true)
    mocks.rateLimit.mockResolvedValue({ ok: true, retryAfter: 0 })
    mocks.findBroadcastUsers.mockResolvedValue([broadcastUser('u1'), broadcastUser('u2')])
    // Вчера писали пользователю u1.
    mocks.prisma.broadcastDelivery.findMany.mockResolvedValue([{ userId: 'u1' }])
  })

  it('excludes users who got a promo in the last 7 days from the preview', async () => {
    const response = await POST(previewRequest())
    const data = await response.json()
    expect(response.status).toBe(200)
    expect(data.preview.recipients).toBe(1)
    expect(data.preview.frequencySkipped).toBe(1)
    expect(data.preview.channels).toEqual({ inApp: 1, telegram: 0, email: 0 })
    expect(data.preview.telegramBlocked).toBe(0)
    expect(data.limited).toBe(false)
  })

  it('does not apply the limit to service broadcasts', async () => {
    const response = await POST(previewRequest({ service: true }))
    const data = await response.json()
    expect(data.preview.recipients).toBe(2)
    expect(data.preview.frequencySkipped).toBe(0)
    expect(mocks.prisma.broadcastDelivery.findMany).not.toHaveBeenCalled()
  })
})
