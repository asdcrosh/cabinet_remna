import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ findUser: vi.fn(), getOverview: vi.fn(), grant: vi.fn(), yookassa: vi.fn(), methods: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: mocks.findUser } } }))
vi.mock('./overview', () => ({ getMiniAppOverview: mocks.getOverview }))
vi.mock('./config', () => ({ miniAppUrl: () => 'https://cabinet.example.test/miniapp', miniAppBannerUrl: () => undefined }))
vi.mock('@/lib/yookassa', () => ({ isYookassaConfigured: mocks.yookassa }))
vi.mock('./ruble-payments', () => ({ telegramRubleMethods: mocks.methods, createBotCheckoutGrant: mocks.grant }))
vi.mock('@/lib/feature-flags', () => ({ getFeatureFlags: vi.fn() }))
vi.mock('@/lib/referrals', () => ({ ensureUserReferralCode: vi.fn() }))
vi.mock('@/lib/remnawave-device-sync', () => ({ syncLocalDevicesFromRemnawave: vi.fn() }))
vi.mock('@/lib/remnawave', () => ({ hasRemnawaveUserReference: () => false, remnawave: {}, remnawaveUserReference: vi.fn() }))

import { getBotDeviceAddonScreen } from './bot-screens'
import { miniAppDemo } from './model'

const deviceAddon = {
  planId: 'plan-1', subscriptionId: 'sub-1', currentLimit: 2, maxLimit: 5, expireAt: '2027-01-01T00:00:00.000Z',
  options: [{ targetLimit: 3, priceKopecks: 5000 }],
}

describe('getBotDeviceAddonScreen', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findUser.mockResolvedValue({ id: 'user-1', role: 'USER' })
    mocks.getOverview.mockResolvedValue({ ...miniAppDemo, deviceAddon })
    mocks.grant.mockReturnValue('grant-1')
    mocks.yookassa.mockResolvedValue(true)
    mocks.methods.mockReturnValue(['bank_card'])
  })

  it('signs a checkout grant for the add-on plan', async () => {
    const html = await getBotDeviceAddonScreen(1)
    expect(mocks.grant).toHaveBeenCalledWith('user-1', 'plan-1')
    expect(html).toContain('botCheckout=grant-1')
    expect(html).toContain('💳 Выбрать способ оплаты')
  })

  it('falls back to the site when YooKassa is not configured', async () => {
    mocks.yookassa.mockResolvedValue(false)
    const html = await getBotDeviceAddonScreen(1)
    expect(mocks.grant).not.toHaveBeenCalled()
    expect(html).toContain('🌐 Оплата на сайте')
  })

  it('falls back to the site when the bot has no ruble methods', async () => {
    mocks.methods.mockReturnValue([])
    const html = await getBotDeviceAddonScreen(1)
    expect(mocks.grant).not.toHaveBeenCalled()
    expect(html).toContain('🌐 Оплата на сайте')
  })

  it('explains that the purchase is unavailable and signs no grant', async () => {
    mocks.getOverview.mockResolvedValue({ ...miniAppDemo, deviceAddon: null })
    const html = await getBotDeviceAddonScreen(1)
    expect(mocks.grant).not.toHaveBeenCalled()
    expect(html).toContain('Сейчас докупить устройство нельзя')
  })
})
