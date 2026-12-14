import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ findUser: vi.fn(), findRenewal: vi.fn(), getOverview: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique: mocks.findUser }, autoRenewal: { findUnique: mocks.findRenewal } } }))
vi.mock('./overview', () => ({ getMiniAppOverview: mocks.getOverview }))
vi.mock('./config', () => ({ miniAppUrl: () => 'https://cabinet.example.test/miniapp', miniAppBannerUrl: () => undefined }))
vi.mock('@/lib/yookassa', () => ({ isYookassaConfigured: async () => true }))
vi.mock('./ruble-payments', () => ({ telegramRubleMethods: () => ['bank_card'], createBotCheckoutGrant: () => 'grant',
  botPaymentReturnUrl: () => 'https://t.me/example_bot?start=subscription' }))
vi.mock('@/lib/feature-flags', () => ({ getFeatureFlags: vi.fn() }))
vi.mock('@/lib/referrals', () => ({ ensureUserReferralCode: vi.fn() }))
vi.mock('@/lib/remnawave-device-sync', () => ({ syncLocalDevicesFromRemnawave: vi.fn() }))
vi.mock('@/lib/remnawave', () => ({ hasRemnawaveUserReference: () => false, remnawave: {}, remnawaveUserReference: vi.fn() }))

import { getBotPaymentScreen } from './bot-screens'
import { miniAppDemo } from './model'

function overviewWith(autoRenewalOn: boolean) {
  return { ...miniAppDemo, plans: [{ ...miniAppDemo.plans[0]!, autoRenewalOn }] }
}

describe('bot payment screen auto-renewal buttons', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findUser.mockResolvedValue({ id: 'user-1', role: 'USER', personalDiscountPercent: 0 })
  })

  it('offers both buttons when auto-renewal is off', async () => {
    mocks.getOverview.mockResolvedValue(overviewWith(false))
    mocks.findRenewal.mockResolvedValue({ status: 'DISABLED', planId: 'demo' })
    const html = await getBotPaymentScreen(1, 'demo')
    expect(html).toContain('🔁 Оплатить с автопродлением')
    expect(html).toContain('Условия автоплатежа')
  })

  it.each(['PAUSED', 'AWAITING_PAYMENT_METHOD', 'ACTIVE'])(
    'offers both buttons when the consent for this plan is out of date, even with a %s setting', async status => {
      mocks.getOverview.mockResolvedValue(overviewWith(false))
      mocks.findRenewal.mockResolvedValue({ status, planId: 'demo' })
      const html = await getBotPaymentScreen(1, 'demo')
      expect(html).toContain('🔁 Оплатить с автопродлением')
      expect(html).toContain('💳 Оплатить один раз')
    })

  it('keeps the single button when auto-renewal is already on for this plan', async () => {
    mocks.getOverview.mockResolvedValue(overviewWith(true))
    mocks.findRenewal.mockResolvedValue(null)
    const html = await getBotPaymentScreen(1, 'demo')
    expect(html).not.toContain('автопродлением')
    expect(html).toContain('💳 Выбрать способ оплаты')
  })
})
