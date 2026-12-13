import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ requireAdmin: vi.fn(), findMany: vi.fn() }))
vi.mock('@/lib/auth/guard', () => ({ withAuth: (handler: unknown) => handler, requireAdmin: mocks.requireAdmin }))
vi.mock('@/lib/prisma', () => ({ prisma: { payment: { findMany: mocks.findMany } } }))

import { GET } from './route'

describe('GET /api/admin/payments', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAdmin.mockResolvedValue({ uid: 'admin-1' })
  })

  it('returns payments with whitelist reward balances and future nested BigInt fields', async () => {
    mocks.findMany.mockResolvedValue([{
      id: 'payment-1', checkoutKey: 'private-checkout-key', createdAt: new Date('2026-10-27T20:00:00Z'),
      amountKopecks: 19900, status: 'SUCCEEDED',
      plan: { id: 'plan-1', futureCounter: 9007199254740993n },
      subscription: {
        id: 'subscription-1', trafficLimitBytes: null, trafficUsedBytes: 0n, lifetimeUsedBytes: 0n,
        whitelistAddonRemainingSeconds: null, whitelistAddonRewardSeconds: 259200n,
        whitelistAddonInternalSquads: ['internal-squad'], planManagedByCabinet: true,
      },
    }])
    const response = await GET(new Request('http://localhost/api/admin/payments'))
    const body = await response.json()

    expect(mocks.requireAdmin).toHaveBeenCalledOnce()
    expect(response.status).toBe(200)
    expect(body.payments[0].subscription.whitelistAddonRewardSeconds).toBe('259200')
    expect(body.payments[0].plan.futureCounter).toBe('9007199254740993')
    expect(body.payments[0].amountKopecks).toBe(19900)
    expect(body.payments[0].createdAt).toBe('2026-10-27T20:00:00.000Z')
    expect(body.payments[0]).not.toHaveProperty('checkoutKey')
    expect(body.payments[0].subscription).not.toHaveProperty('whitelistAddonInternalSquads')
    expect(body.payments[0].subscription).not.toHaveProperty('planManagedByCabinet')
    expect(body.pagination).toEqual({ pageSize: 100, nextCursor: null })
  })

  it('does not query payments before administrator authorization succeeds', async () => {
    mocks.requireAdmin.mockRejectedValue(new Error('Forbidden'))
    await expect(GET(new Request('http://localhost/api/admin/payments'))).rejects.toThrow('Forbidden')
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('exports CSV respecting TELEGRAM_STARS, purchaseType, and channel filters', async () => {
    mocks.findMany.mockResolvedValue([
      {
        id: 'pay-csv-1',
        createdAt: new Date('2026-12-10T10:00:00Z'),
        paidAt: new Date('2026-12-10T10:01:00Z'),
        amountKopecks: 29900,
        originalAmountKopecks: 29900,
        discountKopecks: 0,
        promoCodeSnapshot: { code: 'WINTER' },
        starsAmount: 150,
        purchaseType: 'SUBSCRIPTION',
        origin: 'MANUAL',
        purchaseChannel: 'MINIAPP',
        status: 'SUCCEEDED',
        provider: 'TELEGRAM_STARS',
        providerStatus: 'paid',
        externalPaymentId: 'tg-1',
        yookassaId: null,
        subscriptionProvisionedAt: new Date('2026-12-10T10:01:05Z'),
        remnashopSyncedAt: null,
        user: {
          email: 'tg_42@pending.invalid',
          name: 'Иван',
          telegramUsername: 'ivan_tg',
          telegramId: 42n,
        },
        plan: { name: 'Месяц' },
      },
    ])

    const res = await GET(
      new Request('http://localhost/api/admin/payments?format=csv&provider=TELEGRAM_STARS&purchaseType=SUBSCRIPTION&channel=MINIAPP')
    )
    expect(res.status).toBe(200)
    expect(mocks.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        provider: 'TELEGRAM_STARS',
        purchaseType: 'SUBSCRIPTION',
        purchaseChannel: 'MINIAPP',
      }),
    }))
    const csv = await res.text()
    expect(csv).toContain('userTelegram')
    expect(csv).toContain('@ivan_tg')
    expect(csv).toContain('WINTER')
    expect(csv).toContain('Mini App')
  })
})
