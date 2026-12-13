import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { miniAppDemo } from '@/lib/miniapp/model'

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn<() => Promise<{ uid: string; telegramMiniApp?: true }>>(),
  getMiniAppOverview: vi.fn(),
  getAvailablePaymentProviders: vi.fn(),
  refreshUserVpnConnection: vi.fn(),
}))

vi.mock('@/lib/auth/guard', () => ({
  withAuth: (handler: (req: Request) => Promise<Response>) => handler,
  requireAuth: mocks.requireAuth,
}))
vi.mock('@/lib/miniapp/config', () => ({
  requireMiniApp: vi.fn(),
}))
vi.mock('@/lib/miniapp/overview', () => ({
  getMiniAppOverview: mocks.getMiniAppOverview,
}))
vi.mock('@/lib/payment-providers', () => ({
  getAvailablePaymentProviders: mocks.getAvailablePaymentProviders,
}))
vi.mock('@/lib/vpn-connection-sync', () => ({
  refreshUserVpnConnection: mocks.refreshUserVpnConnection,
}))
vi.mock('@/lib/rate-limit', () => ({
  rateLimit: async () => ({ ok: true }),
}))

import { GET } from './route'

describe('GET /api/miniapp/overview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAuth.mockResolvedValue({ uid: 'user-one', telegramMiniApp: true })
    mocks.getMiniAppOverview.mockResolvedValue(miniAppDemo)
    mocks.refreshUserVpnConnection.mockResolvedValue(undefined)
    vi.stubEnv('TELEGRAM_MINIAPP_CARD_ENABLED', '')
    vi.stubEnv('TELEGRAM_MINIAPP_SBP_ENABLED', '')
    vi.stubEnv('TELEGRAM_BOT_CARD_ENABLED', '')
    vi.stubEnv('TELEGRAM_BOT_SBP_ENABLED', '')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('reports sitePaymentAvailable true when Platega/PayAnyWay is configured even if Mini App ruble flags are off', async () => {
    mocks.getAvailablePaymentProviders.mockResolvedValue([{ id: 'PLATEGA', label: 'Platega' }])

    const res = await GET(new Request('https://cabinet.example.test/api/miniapp/overview'))
    expect(res.status).toBe(200)
    const body = await res.json()

    expect(body.sitePaymentAvailable).toBe(true)
    expect(body.rublePaymentMethods).toEqual([])
  })

  it('reports sitePaymentAvailable false when no payment providers are configured', async () => {
    mocks.getAvailablePaymentProviders.mockResolvedValue([])

    const res = await GET(new Request('https://cabinet.example.test/api/miniapp/overview'))
    expect(res.status).toBe(200)
    const body = await res.json()

    expect(body.sitePaymentAvailable).toBe(false)
    expect(body.rublePaymentMethods).toEqual([])
  })

  it('returns rublePaymentMethods when YooKassa is configured and Mini App card is enabled', async () => {
    vi.stubEnv('TELEGRAM_MINIAPP_CARD_ENABLED', 'true')
    mocks.getAvailablePaymentProviders.mockResolvedValue([{ id: 'YOOKASSA', label: 'ЮKassa' }])

    const res = await GET(new Request('https://cabinet.example.test/api/miniapp/overview'))
    expect(res.status).toBe(200)
    const body = await res.json()

    expect(body.sitePaymentAvailable).toBe(true)
    expect(body.rublePaymentMethods).toEqual(['bank_card'])
  })
})
