import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    user: { findMany: vi.fn() },
    broadcastCampaign: { create: vi.fn() },
    broadcastDelivery: { findMany: vi.fn(), createMany: vi.fn() },
  },
}))

vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/app-url', () => ({ getAppUrl: () => 'https://app.test' }))
vi.mock('@/lib/branding', () => ({ getBrandName: () => 'Brand' }))
vi.mock('@/lib/remnashop-db', () => ({ remnashopQuery: vi.fn() }))

import { createBroadcastCampaign } from './broadcast-campaign'

function makeUser(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    email: `${id}@example.com`,
    emailVerifiedAt: null,
    name: id,
    telegramId: `tg-${id}`,
    telegramBlockedAt: null,
    referralCode: `ref-${id}`,
    notificationPreference: null,
    subscriptions: [],
    ...overrides,
  }
}

const baseInput = {
  title: 'Тема',
  body: 'Текст рассылки',
  segment: 'ALL' as const,
  channels: ['TELEGRAM' as const],
  createdById: 'admin-1',
}

describe('createBroadcastCampaign', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prisma.broadcastCampaign.create.mockResolvedValue({ id: 'camp-1' })
    mocks.prisma.broadcastDelivery.findMany.mockResolvedValue([])
    mocks.prisma.broadcastDelivery.createMany.mockResolvedValue({ count: 0 })
  })

  it('does not queue users who blocked the bot and saves matching recipients', async () => {
    mocks.prisma.user.findMany.mockResolvedValue([makeUser('u1'), makeUser('u2', { telegramBlockedAt: new Date() })])

    const result = await createBroadcastCampaign(baseInput)

    const deliveries = mocks.prisma.broadcastDelivery.createMany.mock.calls.flatMap((call) => call[0].data)
    expect(deliveries.map((delivery: { userId: string }) => delivery.userId)).toEqual(['u1'])
    expect(mocks.prisma.broadcastCampaign.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ recipients: deliveries.length }),
    }))
    expect(result.recipients).toBe(1)
  })

  it('skips users with a recent promo delivery and records the count', async () => {
    mocks.prisma.user.findMany.mockResolvedValue([makeUser('u1'), makeUser('u2')])
    mocks.prisma.broadcastDelivery.findMany.mockResolvedValue([{ userId: 'u1' }])

    const result = await createBroadcastCampaign(baseInput)

    const deliveries = mocks.prisma.broadcastDelivery.createMany.mock.calls.flatMap((call) => call[0].data)
    expect(deliveries.map((delivery: { userId: string }) => delivery.userId)).toEqual(['u2'])
    expect(mocks.prisma.broadcastCampaign.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ service: false, frequencySkipped: 1, recipients: 1 }),
    }))
    expect(result.frequencySkipped).toBe(1)
  })

  it('queues everyone for a service campaign without querying frequency', async () => {
    mocks.prisma.user.findMany.mockResolvedValue([makeUser('u1'), makeUser('u2')])
    mocks.prisma.broadcastDelivery.findMany.mockResolvedValue([{ userId: 'u1' }])

    const result = await createBroadcastCampaign({ ...baseInput, service: true })

    const deliveries = mocks.prisma.broadcastDelivery.createMany.mock.calls.flatMap((call) => call[0].data)
    expect(deliveries.map((delivery: { userId: string }) => delivery.userId)).toEqual(['u1', 'u2'])
    expect(mocks.prisma.broadcastDelivery.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.broadcastCampaign.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ service: true, frequencySkipped: 0, recipients: 2 }),
    }))
    expect(result.frequencySkipped).toBe(0)
  })
})
