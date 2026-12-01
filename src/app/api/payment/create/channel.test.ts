import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  createPaymentForUser: vi.fn(async () => Response.json({ ok: true })),
  isMobileSession: vi.fn(),
}))

vi.mock('@/lib/auth/guard', () => ({
  withAuth: (handler: (req: Request) => Promise<Response>) => handler,
  requireAuth: mocks.requireAuth,
}))
vi.mock('@/lib/auth/jwt', () => ({ isMobileSession: mocks.isMobileSession }))
vi.mock('@/lib/payment-checkout', () => ({ createPaymentForUser: mocks.createPaymentForUser }))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => ({ ok: true }) }))
vi.mock('@/lib/distributed-lock', () => ({
  withDistributedLock: async (_key: string, handler: () => Promise<Response>) =>
    ({ acquired: true, value: await handler() }),
}))

import { POST } from './route'

const call = () => POST(new Request('https://cabinet.example.test/api/payment/create', { method: 'POST', body: '{}' }))

describe('payment create purchase channel', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAuth.mockResolvedValue({ uid: 'user-one' })
  })

  it('marks browser sessions as WEB', async () => {
    mocks.isMobileSession.mockReturnValue(false)
    await call()
    expect(mocks.createPaymentForUser).toHaveBeenCalledWith(expect.any(Request), 'user-one', { mobileApp: false, channel: 'WEB' })
  })

  it('marks mobile app sessions as MOBILE_APP', async () => {
    mocks.isMobileSession.mockReturnValue(true)
    await call()
    expect(mocks.createPaymentForUser).toHaveBeenCalledWith(expect.any(Request), 'user-one', { mobileApp: true, channel: 'MOBILE_APP' })
  })
})
