import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  enabled: vi.fn(),
  settings: vi.fn(),
  code: vi.fn(),
  userCount: vi.fn(),
  reward: vi.fn(),
}))

vi.mock('@/lib/feature-flags', () => ({ isFeatureEnabled: mocks.enabled }))
vi.mock('@/lib/referral-settings', () => ({ getEffectiveReferralSettings: mocks.settings }))
vi.mock('@/lib/referrals', () => ({ ensureUserReferralCode: mocks.code }))
vi.mock('@/lib/referral-rewards', () => ({
  referralQualifyingPaymentWhere: (min: number) => ({ qualifying: min }),
}))
vi.mock('@/lib/prisma', () => ({
  prisma: { user: { count: mocks.userCount }, referralReward: { aggregate: mocks.reward } },
}))

import { getReferralInvite } from './referral-invite'

const settings = (over = {}) => ({
  referredTrialDays: 7, referredDiscountPercent: 20, referrerBonusDays: 30, minimumPaymentKopecks: 100, ...over,
})

describe('getReferralInvite', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.TELEGRAM_MINIAPP_BOT_USERNAME = 'avpn_bot'
    mocks.enabled.mockResolvedValue(true)
    mocks.settings.mockResolvedValue(settings())
    mocks.code.mockResolvedValue('ABC123')
    mocks.userCount.mockResolvedValueOnce(5).mockResolvedValueOnce(2)
    mocks.reward.mockResolvedValue({ _sum: { bonusDays: 60 } })
  })

  it('returns null when referrals are off', async () => {
    mocks.enabled.mockResolvedValue(false)
    expect(await getReferralInvite('u1')).toBeNull()
  })

  it('builds exact url, shareUrl and condition for 7/20/30', async () => {
    const invite = await getReferralInvite('u1')
    expect(invite?.url).toBe('https://t.me/avpn_bot?start=ref_ABC123')
    const text = 'Попробуйте VPN: 7 дней бесплатно и −20% на первую покупку'
    expect(invite?.shareUrl).toBe(`https://t.me/share/url?url=${encodeURIComponent('https://t.me/avpn_bot?start=ref_ABC123')}&text=${encodeURIComponent(text)}`)
    expect(invite?.condition).toBe('Друг получает 7 дней бесплатно и −20% на первую покупку, вы — 30 дней после его первой оплаты.')
  })

  it('counts invited, paid with the shared qualifying filter, and applied bonus days', async () => {
    const invite = await getReferralInvite('u1')
    expect(invite).toMatchObject({ invited: 5, paid: 2, bonusDays: 60 })
    expect(mocks.userCount).toHaveBeenNthCalledWith(1, { where: { referredById: 'u1' } })
    expect(mocks.userCount).toHaveBeenNthCalledWith(2, {
      where: { referredById: 'u1', payments: { some: { qualifying: 100 } } },
    })
    expect(mocks.reward).toHaveBeenCalledWith({
      where: { referrerId: 'u1', status: 'APPLIED' }, _sum: { bonusDays: true },
    })
  })

  it('uses settings numbers, not constants, and zero when nothing applied', async () => {
    mocks.settings.mockResolvedValue(settings({ referredTrialDays: 1, referredDiscountPercent: 15, referrerBonusDays: 21 }))
    mocks.reward.mockResolvedValue({ _sum: { bonusDays: null } })
    const invite = await getReferralInvite('u1')
    expect(invite?.condition).toBe('Друг получает 1 день бесплатно и −15% на первую покупку, вы — 21 день после его первой оплаты.')
    expect(invite?.bonusDays).toBe(0)
  })
})
