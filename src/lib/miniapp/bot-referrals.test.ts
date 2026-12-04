import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(), invite: vi.fn(), logError: vi.fn(), campaign: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: mocks.findUser },
    telegramChannelReferral: { count: vi.fn(async () => 2), findUnique: vi.fn(async () => null) },
  },
}))
vi.mock('./overview', () => ({ getMiniAppOverview: vi.fn(async () => ({ referrals: true })) }))
vi.mock('./config', () => ({ miniAppUrl: () => 'https://cabinet.example.test/miniapp', miniAppBannerUrl: () => undefined }))
vi.mock('./channel-referrals', () => ({ channelCampaign: mocks.campaign }))
vi.mock('@/lib/referrals', () => ({ ensureUserReferralCode: vi.fn(async () => 'ABC123') }))
vi.mock('@/lib/referral-invite', () => ({ getReferralInvite: mocks.invite }))
vi.mock('@/lib/logger', () => ({ logError: mocks.logError }))
vi.mock('@/lib/remnawave-device-sync', () => ({ syncLocalDevicesFromRemnawave: vi.fn() }))
vi.mock('@/lib/remnawave', () => ({ hasRemnawaveUserReference: () => false, remnawave: {}, remnawaveUserReference: vi.fn() }))
vi.mock('@/lib/feature-flags', () => ({ getFeatureFlags: vi.fn() }))
vi.mock('@/lib/yookassa', () => ({ isYookassaConfigured: async () => true }))
vi.mock('./ruble-payments', () => ({ telegramRubleMethods: () => [], createBotCheckoutGrant: () => 'grant' }))

import { getBotScreenInput } from './bot-screens'

describe('bot referrals screen input', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.findUser.mockResolvedValue({ id: 'u1', role: 'USER' })
    mocks.campaign.mockReturnValue({ referrerDays: 3, referredDays: 3, referrerPromoPercent: 10, cap: 5, channelUrl: 'https://t.me/chan' })
  })

  it('keeps the channel block when the invite fails (bad bot name)', async () => {
    mocks.invite.mockRejectedValue(new Error('Invalid bot username'))
    const input = await getBotScreenInput(1, 'referrals')
    expect(input.screen).toBe('referrals')
    expect(input.invite).toBeNull()
    expect(input.referral?.channelUrl).toBe('https://t.me/chan')
    expect(mocks.logError).toHaveBeenCalledWith('bot.referral_invite_failed', expect.any(Error))
  })

  it('passes the invite through when it works', async () => {
    const invite = { url: 'u', shareUrl: 's', condition: 'c', invited: 1, paid: 0, bonusDays: 0 }
    mocks.invite.mockResolvedValue(invite)
    expect((await getBotScreenInput(1, 'referrals')).invite).toEqual(invite)
  })
})
