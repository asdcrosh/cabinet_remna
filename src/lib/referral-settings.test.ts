import { beforeEach, describe, expect, it, vi } from 'vitest'

const prismaMock = vi.hoisted(() => ({
  referralSetting: { findUnique: vi.fn(), upsert: vi.fn() },
}))
vi.mock('./prisma', () => ({ prisma: prismaMock }))

import {
  getReferralSettings,
  updateReferralSettings,
  resolveReferralSettings,
  STANDARD_REFERRAL_SETTINGS,
  type ReferralSettings,
} from './referral-settings'

const promotion: ReferralSettings = {
  trigger: 'REGISTRATION',
  minimumPaymentKopecks: 0,
  maxRewardsPerReferrer: 50,
  referrerBonusDays: 30,
  referredBonusDays: 14,
  referrerAttempts: 10,
  referredAttempts: 5,
  referredTrialDays: 7,
  referredDiscountPercent: 20,
  referredDiscountHoursAfterTrial: 48,
  promotionEndsAt: '2026-07-31T20:59:59.999Z',
}

describe('resolveReferralSettings', () => {
  it('keeps promotional conditions through the configured end date', () => {
    expect(resolveReferralSettings(
      promotion,
      new Date('2026-07-31T20:59:59.999Z')
    )).toEqual(promotion)
  })

  it('returns the standard inviter-only reward after expiration', () => {
    expect(resolveReferralSettings(
      promotion,
      new Date('2026-07-31T21:00:00.000Z')
    )).toEqual(STANDARD_REFERRAL_SETTINGS)
  })
})

describe('invitee settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prismaMock.referralSetting.upsert.mockImplementation(async ({ update }) => update)
  })

  it('defaults to 7 days / 20% / 48 hours without a row', () => {
    expect(STANDARD_REFERRAL_SETTINGS).toMatchObject({
      referredTrialDays: 7,
      referredDiscountPercent: 20,
      referredDiscountHoursAfterTrial: 48,
    })
    prismaMock.referralSetting.findUnique.mockResolvedValue(null)
    return expect(getReferralSettings()).resolves.toMatchObject({
      referredTrialDays: 7,
      referredDiscountPercent: 20,
      referredDiscountHoursAfterTrial: 48,
    })
  })

  it('falls back to defaults for out-of-range values', async () => {
    for (const bad of [
      { referredTrialDays: 0 },
      { referredTrialDays: 31 },
      { referredDiscountPercent: 100 },
      { referredDiscountHoursAfterTrial: 0 },
      { referredDiscountHoursAfterTrial: 721 },
    ]) {
      prismaMock.referralSetting.findUnique.mockResolvedValue({ ...promotion, ...bad })
      await expect(getReferralSettings()).resolves.toMatchObject({
        referredTrialDays: 7,
        referredDiscountPercent: 20,
        referredDiscountHoursAfterTrial: 48,
      })
    }
  })

  it('keeps valid values, including zero discount', async () => {
    prismaMock.referralSetting.findUnique.mockResolvedValue({
      ...promotion,
      referredTrialDays: 30,
      referredDiscountPercent: 0,
      referredDiscountHoursAfterTrial: 720,
    })
    await expect(getReferralSettings()).resolves.toMatchObject({
      referredTrialDays: 30,
      referredDiscountPercent: 0,
      referredDiscountHoursAfterTrial: 720,
    })
  })

  it('writes the three fields on save', async () => {
    await updateReferralSettings({
      ...promotion,
      referredTrialDays: 10,
      referredDiscountPercent: 15,
      referredDiscountHoursAfterTrial: 24,
    })
    expect(prismaMock.referralSetting.upsert).toHaveBeenCalledWith(expect.objectContaining({
      update: expect.objectContaining({
        referredTrialDays: 10,
        referredDiscountPercent: 15,
        referredDiscountHoursAfterTrial: 24,
      }),
      create: expect.objectContaining({
        referredTrialDays: 10,
        referredDiscountPercent: 15,
        referredDiscountHoursAfterTrial: 24,
      }),
    }))
  })
})
