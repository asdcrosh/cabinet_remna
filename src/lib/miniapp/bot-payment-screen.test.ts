import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ findUser: vi.fn(), findRenewal: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: mocks.findUser }, autoRenewal: { findUnique: mocks.findRenewal } } }))
vi.mock('./overview', async () => {
  const { miniAppDemo } = await import('./model')
  return { getMiniAppOverview: vi.fn(async () => miniAppDemo) }
})
vi.mock('./config', () => ({ miniAppUrl: () => 'https://cabinet.example.test/miniapp', miniAppBannerUrl: () => undefined }))
vi.mock('@/lib/yookassa', () => ({ isYookassaConfigured: async () => true }))
vi.mock('./ruble-payments', () => ({ telegramRubleMethods: () => ['bank_card'], createBotCheckoutGrant: () => 'grant' }))
vi.mock('@/lib/feature-flags', () => ({ getFeatureFlags: vi.fn() }))
vi.mock('@/lib/referrals', () => ({ ensureUserReferralCode: vi.fn() }))
vi.mock('@/lib/remnawave-device-sync', () => ({ syncLocalDevicesFromRemnawave: vi.fn() }))
vi.mock('@/lib/remnawave', () => ({ hasRemnawaveUserReference: () => false, remnawave: {}, remnawaveUserReference: vi.fn() }))

import { getBotPaymentScreen } from './bot-screens'

describe('bot payment screen auto-renewal buttons', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findUser.mockResolvedValue({ id: 'user-1', role: 'USER', personalDiscountPercent: 0 })
  })

  it('offers both buttons when auto-renewal is off', async () => {
    mocks.findRenewal.mockResolvedValue({ status: 'DISABLED', planId: 'demo' })
    const html = await getBotPaymentScreen(1, 'demo')
    expect(html).toContain('🔁 Оплатить с автопродлением')
    expect(html).toContain('Условия автоплатежа')
  })

  it('keeps the single button when auto-renewal is already on for this plan', async () => {
    mocks.findRenewal.mockResolvedValue({ status: 'ACTIVE', planId: 'demo' })
    const html = await getBotPaymentScreen(1, 'demo')
    expect(html).not.toContain('автопродлением')
    expect(html).toContain('💳 Выбрать способ оплаты')
  })

  it('still offers auto-renewal when it is on for another plan', async () => {
    mocks.findRenewal.mockResolvedValue({ status: 'ACTIVE', planId: 'other' })
    expect(await getBotPaymentScreen(1, 'demo')).toContain('🔁 Оплатить с автопродлением')
  })
})
