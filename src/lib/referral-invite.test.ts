import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  enabled: vi.fn(),
  settings: vi.fn(),
  code: vi.fn(),
  userCount: vi.fn(),
  reward: vi.fn(),
  paymentCount: vi.fn(),
  subCount: vi.fn(),
  notifyUser: vi.fn(),
  trial: vi.fn(),
}))

vi.mock('@/lib/feature-flags', () => ({ isFeatureEnabled: mocks.enabled }))
vi.mock('@/lib/referral-settings', () => ({ getEffectiveReferralSettings: mocks.settings }))
vi.mock('@/lib/referrals', () => ({ ensureUserReferralCode: mocks.code }))
vi.mock('@/lib/referral-rewards', () => ({
  referralQualifyingPaymentWhere: (min: number) => ({ qualifying: min }),
}))
vi.mock('@/lib/welcome-trial', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/welcome-trial')>()),
  isWelcomeTrialAvailable: mocks.trial,
}))
vi.mock('@/lib/notifications', () => ({ notifyUser: mocks.notifyUser }))
vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { count: mocks.userCount },
    referralReward: { aggregate: mocks.reward },
    payment: { count: mocks.paymentCount },
    subscription: { count: mocks.subCount },
  },
}))

import { getReferralInvite, notifyReferralInviteAfterConnection, referralHeadline } from './referral-invite'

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
    mocks.trial.mockResolvedValue(true)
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

  it('drops the invitee promise when the welcome trial cannot be issued', async () => {
    mocks.trial.mockResolvedValue(false)
    const invite = await getReferralInvite('u1')
    expect(invite?.condition).toBe('Вы получите 30 дней после первой оплаты друга.')
    expect(invite?.shareUrl).toBe(`https://t.me/share/url?url=${encodeURIComponent('https://t.me/avpn_bot?start=ref_ABC123')}&text=${encodeURIComponent('Попробуйте VPN')}`)
  })

  it('omits the referrer clause when the reward is 0 days', async () => {
    mocks.settings.mockResolvedValue(settings({ referrerBonusDays: 0 }))
    expect((await getReferralInvite('u1'))?.condition).toBe('Друг получает 7 дней бесплатно и −20% на первую покупку.')
    mocks.trial.mockResolvedValue(false)
    expect((await getReferralInvite('u1'))?.condition).not.toContain('0 дн')
  })

  it('returns a headline derived from the settings', async () => {
    expect((await getReferralInvite('u1'))?.headline).toBe('Пригласите друга — получите месяц')
    mocks.settings.mockResolvedValue(settings({ referrerBonusDays: 14 }))
    expect((await getReferralInvite('u1'))?.headline).toBe('Пригласите друга — получите 14 дней')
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

describe('notifyReferralInviteAfterConnection', () => {
  const now = new Date('2026-12-04T12:00:00.000Z')
  const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000)

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.TELEGRAM_MINIAPP_BOT_USERNAME = 'avpn_bot'
    mocks.enabled.mockResolvedValue(true)
    mocks.settings.mockResolvedValue(settings())
    mocks.code.mockResolvedValue('ABC123')
    mocks.userCount.mockResolvedValue(0)
    mocks.reward.mockResolvedValue({ _sum: { bonusDays: null } })
    mocks.paymentCount.mockResolvedValue(1)
    mocks.subCount.mockResolvedValue(0)
  })

  it('sends one message with condition, share and referrals buttons for a connection 2 h ago', async () => {
    await notifyReferralInviteAfterConnection('u1', hoursAgo(2), now)
    expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
    const input = mocks.notifyUser.mock.calls[0]![0]
    expect(input).toMatchObject({
      userId: 'u1',
      dedupeKey: 'referral-invite:connected:u1',
      title: 'VPN работает — пригласите друга',
      body: 'Друг получает 7 дней бесплатно и −20% на первую покупку, вы — 30 дней после его первой оплаты.',
    })
    expect(input.telegramText).toContain('VPN работает — пригласите друга')
    expect(input.telegramBotButtons).toEqual([
      { label: '📤 Поделиться', url: expect.stringContaining('https://t.me/share/url?url=') },
      { label: '🤝 Пригласить друга', data: 'avp:referrals' },
    ])
  })

  it('still sends at exactly 48 h and uses the same dedupe key on repeat', async () => {
    await notifyReferralInviteAfterConnection('u1', hoursAgo(48), now)
    await notifyReferralInviteAfterConnection('u1', hoursAgo(1), now)
    expect(mocks.notifyUser.mock.calls.map(c => c[0].dedupeKey)).toEqual([
      'referral-invite:connected:u1', 'referral-invite:connected:u1',
    ])
  })

  it('does not send for a first connection 10 days ago', async () => {
    await notifyReferralInviteAfterConnection('u1', hoursAgo(240), now)
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('does not send when referrals are off', async () => {
    mocks.enabled.mockResolvedValue(false)
    await notifyReferralInviteAfterConnection('u1', hoursAgo(2), now)
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('does not send without a paid payment or active subscription', async () => {
    mocks.paymentCount.mockResolvedValue(0)
    mocks.subCount.mockResolvedValue(0)
    await notifyReferralInviteAfterConnection('u1', hoursAgo(2), now)
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('sends with an active subscription but no payment', async () => {
    mocks.paymentCount.mockResolvedValue(0)
    mocks.subCount.mockResolvedValue(1)
    await notifyReferralInviteAfterConnection('u1', hoursAgo(2), now)
    expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
  })
})

describe('referralHeadline', () => {
  it('says a month only for exactly 30 days', () => {
    expect(referralHeadline(30)).toBe('Пригласите друга — получите месяц')
    expect(referralHeadline(7)).toBe('Пригласите друга — получите 7 дней')
    expect(referralHeadline(1)).toBe('Пригласите друга — получите 1 день')
  })
})
