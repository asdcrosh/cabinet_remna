import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  paymentFindUnique: vi.fn(),
  userFindUnique: vi.fn(),
  referralSettingFindUnique: vi.fn(),
  referralRewardFindUnique: vi.fn(),
  referralRewardFindMany: vi.fn(),
  referralRewardUpsert: vi.fn(),
  referralRewardCount: vi.fn(),
  referralRewardUpdateMany: vi.fn(),
  referralRewardUpdate: vi.fn(),
  subscriptionUpdate: vi.fn(),
  transaction: vi.fn(),
  remnawaveUpdateUser: vi.fn(),
  grantReferralAttempts: vi.fn(),
  notifyUser: vi.fn(),
  logError: vi.fn(),
}))

vi.mock('./prisma', () => ({
  prisma: {
    payment: { findUnique: mocks.paymentFindUnique },
    user: { findUnique: mocks.userFindUnique },
    referralSetting: { findUnique: mocks.referralSettingFindUnique },
    referralReward: {
      findUnique: mocks.referralRewardFindUnique,
      findMany: mocks.referralRewardFindMany,
      upsert: mocks.referralRewardUpsert,
      count: mocks.referralRewardCount,
      updateMany: mocks.referralRewardUpdateMany,
      update: mocks.referralRewardUpdate,
    },
    subscription: { update: mocks.subscriptionUpdate },
    $transaction: mocks.transaction,
  },
}))

vi.mock('./remnawave', () => ({
  remnawave: { updateUser: mocks.remnawaveUpdateUser },
  hasRemnawaveUserReference: () => true,
  remnawaveUserReference: () => 'ref',
}))
vi.mock('./notifications', () => ({ notifyUser: mocks.notifyUser }))
vi.mock('./app-url', () => ({ getAppUrl: () => 'https://app.test' }))
vi.mock('./logger', () => ({ logError: mocks.logError, logWarn: vi.fn() }))
vi.mock('./feature-flags', () => ({ isFeatureEnabled: vi.fn(async () => true) }))
vi.mock('./bonus-box', () => ({
  grantReferralBonusBoxAttemptsForReward: mocks.grantReferralAttempts,
}))

import {
  getReferralBonusDays,
  grantReferralRewardForPayment,
  grantReferralRewardForRegistration,
  applyPendingReferralRewardsForUser,
  referralQualifyingPaymentWhere,
} from './referral-rewards'

const defaultSettings = {
  id: 'default',
  trigger: 'FIRST_PAYMENT',
  minimumPaymentKopecks: 0,
  maxRewardsPerReferrer: 0,
  referrerBonusDays: 7,
  referredBonusDays: 3,
  referrerAttempts: 2,
  referredAttempts: 1,
  promotionEndsAt: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
}

describe('referral rewards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.REFERRAL_BONUS_DAYS
    mocks.referralSettingFindUnique.mockResolvedValue(defaultSettings)
    mocks.referralRewardFindUnique.mockResolvedValue(null)
    mocks.referralRewardFindMany.mockResolvedValue([])
    mocks.referralRewardCount.mockResolvedValue(0)
    mocks.transaction.mockImplementation(async (operations) => Promise.all(operations))
    mocks.grantReferralAttempts.mockResolvedValue({ granted: 3 })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the legacy environment fallback inside the allowed range', () => {
    process.env.REFERRAL_BONUS_DAYS = '14'
    expect(getReferralBonusDays()).toBe(14)

    process.env.REFERRAL_BONUS_DAYS = '999'
    expect(getReferralBonusDays()).toBe(7)
  })

  it('does not grant rewards before a paid payment is provisioned', async () => {
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'payment-1',
      purchaseType: 'SUBSCRIPTION',
      userId: 'user-1',
      amountKopecks: 30000,
      status: 'SUCCEEDED',
      subscriptionProvisionedAt: null,
      user: { referredById: 'referrer-1' },
    })

    await expect(grantReferralRewardForPayment('payment-1')).resolves.toEqual({
      granted: false,
      reason: 'payment_not_provisioned',
    })
    expect(mocks.referralRewardUpsert).not.toHaveBeenCalled()
  })

  it('checks the configured minimum first payment amount', async () => {
    mocks.referralSettingFindUnique.mockResolvedValue({
      ...defaultSettings,
      minimumPaymentKopecks: 50_000,
    })
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'payment-1',
      purchaseType: 'SUBSCRIPTION',
      userId: 'user-1',
      amountKopecks: 30_000,
      status: 'SUCCEEDED',
      subscriptionProvisionedAt: new Date('2026-01-02T00:00:00.000Z'),
      user: { referredById: 'referrer-1' },
    })

    await expect(grantReferralRewardForPayment('payment-1')).resolves.toEqual({
      granted: false,
      reason: 'minimum_payment_not_reached',
    })
  })

  it('snapshots rewards for both users on the first paid payment', async () => {
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'payment-1',
      purchaseType: 'SUBSCRIPTION',
      userId: 'user-1',
      amountKopecks: 30_000,
      status: 'SUCCEEDED',
      subscriptionProvisionedAt: new Date('2026-01-02T00:00:00.000Z'),
      user: { referredById: 'referrer-1' },
    })
    mocks.referralRewardUpsert.mockResolvedValue({
      id: 'reward-1',
      referrerId: 'referrer-1',
      referredUserId: 'user-1',
      status: 'PENDING',
    })

    await expect(grantReferralRewardForPayment('payment-1')).resolves.toEqual({
      granted: true,
      rewardId: 'reward-1',
      status: 'PENDING',
    })
    expect(mocks.referralRewardUpsert).toHaveBeenCalledWith({
      where: { referredUserId: 'user-1' },
      create: expect.objectContaining({
        referrerId: 'referrer-1',
        referredUserId: 'user-1',
        triggeringPaymentId: 'payment-1',
        trigger: 'FIRST_PAYMENT',
        bonusDays: 7,
        referredBonusDays: 3,
        referrerAttempts: 2,
        referredAttempts: 1,
      }),
      update: {},
      select: expect.any(Object),
    })
    expect(mocks.grantReferralAttempts).toHaveBeenCalledWith('reward-1')
  })

  it('can create the reward immediately after invited registration', async () => {
    mocks.referralSettingFindUnique.mockResolvedValue({
      ...defaultSettings,
      trigger: 'REGISTRATION',
    })
    mocks.userFindUnique.mockResolvedValue({
      id: 'user-1',
      referredById: 'referrer-1',
    })
    mocks.referralRewardUpsert.mockResolvedValue({
      id: 'reward-1',
      referrerId: 'referrer-1',
      referredUserId: 'user-1',
      status: 'PENDING',
    })

    await expect(grantReferralRewardForRegistration('user-1')).resolves.toEqual({
      granted: true,
      rewardId: 'reward-1',
      status: 'PENDING',
    })
    expect(mocks.referralRewardUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          trigger: 'REGISTRATION',
          triggeringPaymentId: null,
        }),
      })
    )
  })

  it('stops creating rewards after the configured inviter limit', async () => {
    mocks.referralSettingFindUnique.mockResolvedValue({
      ...defaultSettings,
      maxRewardsPerReferrer: 2,
    })
    mocks.referralRewardCount.mockResolvedValue(2)
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'payment-1',
      purchaseType: 'SUBSCRIPTION',
      userId: 'user-1',
      amountKopecks: 30_000,
      status: 'SUCCEEDED',
      subscriptionProvisionedAt: new Date('2026-01-02T00:00:00.000Z'),
      user: { referredById: 'referrer-1' },
    })

    await expect(grantReferralRewardForPayment('payment-1')).resolves.toEqual({
      granted: false,
      reason: 'referrer_limit_reached',
    })
    expect(mocks.referralRewardUpsert).not.toHaveBeenCalled()
  })

  it('returns to the standard 30 days for the inviter after the promotion ends', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-08-01T00:00:00.000Z'))
    mocks.referralSettingFindUnique.mockResolvedValue({
      ...defaultSettings,
      trigger: 'REGISTRATION',
      referrerBonusDays: 30,
      referredBonusDays: 14,
      referrerAttempts: 10,
      referredAttempts: 5,
      promotionEndsAt: new Date('2026-07-31T20:59:59.999Z'),
    })
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'payment-1',
      purchaseType: 'SUBSCRIPTION',
      userId: 'user-1',
      amountKopecks: 40_000,
      status: 'SUCCEEDED',
      subscriptionProvisionedAt: new Date('2026-08-01T00:00:00.000Z'),
      user: { referredById: 'referrer-1' },
    })
    mocks.referralRewardUpsert.mockResolvedValue({
      id: 'reward-1',
      referrerId: 'referrer-1',
      referredUserId: 'user-1',
      status: 'PENDING',
    })

    await grantReferralRewardForPayment('payment-1')

    expect(mocks.referralRewardUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          trigger: 'FIRST_PAYMENT',
          bonusDays: 30,
          referredBonusDays: 0,
          referrerAttempts: 0,
          referredAttempts: 0,
        }),
      })
    )
  })

  it('grants when the price before discounts reaches the minimum', async () => {
    mocks.referralSettingFindUnique.mockResolvedValue({ ...defaultSettings, minimumPaymentKopecks: 40_000 })
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'payment-1',
      purchaseType: 'SUBSCRIPTION',
      userId: 'user-1',
      amountKopecks: 32_000,
      originalAmountKopecks: 40_000,
      status: 'SUCCEEDED',
      subscriptionProvisionedAt: new Date('2026-01-02T00:00:00.000Z'),
      user: { referredById: 'referrer-1' },
    })
    mocks.referralRewardUpsert.mockResolvedValue({
      id: 'reward-1', referrerId: 'referrer-1', referredUserId: 'user-1', status: 'PENDING',
    })

    await expect(grantReferralRewardForPayment('payment-1')).resolves.toMatchObject({ granted: true })
  })

  it('rejects when the price before discounts is below the minimum', async () => {
    mocks.referralSettingFindUnique.mockResolvedValue({ ...defaultSettings, minimumPaymentKopecks: 40_000 })
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'payment-1',
      purchaseType: 'SUBSCRIPTION',
      userId: 'user-1',
      amountKopecks: 15_000,
      originalAmountKopecks: 15_000,
      status: 'SUCCEEDED',
      subscriptionProvisionedAt: new Date('2026-01-02T00:00:00.000Z'),
      user: { referredById: 'referrer-1' },
    })

    await expect(grantReferralRewardForPayment('payment-1')).resolves.toEqual({
      granted: false,
      reason: 'minimum_payment_not_reached',
    })
  })

  it('compares by amountKopecks when originalAmountKopecks is missing', async () => {
    mocks.referralSettingFindUnique.mockResolvedValue({ ...defaultSettings, minimumPaymentKopecks: 40_000 })
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'payment-1',
      purchaseType: 'SUBSCRIPTION',
      userId: 'user-1',
      amountKopecks: 30_000,
      originalAmountKopecks: null,
      status: 'SUCCEEDED',
      subscriptionProvisionedAt: new Date('2026-01-02T00:00:00.000Z'),
      user: { referredById: 'referrer-1' },
    })

    await expect(grantReferralRewardForPayment('payment-1')).resolves.toEqual({
      granted: false,
      reason: 'minimum_payment_not_reached',
    })
  })

  it('still rejects free payments even if the original price is high', async () => {
    mocks.referralSettingFindUnique.mockResolvedValue({ ...defaultSettings, minimumPaymentKopecks: 40_000 })
    mocks.paymentFindUnique.mockResolvedValue({
      id: 'payment-1',
      purchaseType: 'SUBSCRIPTION',
      userId: 'user-1',
      amountKopecks: 0,
      originalAmountKopecks: 40_000,
      status: 'SUCCEEDED',
      subscriptionProvisionedAt: new Date('2026-01-02T00:00:00.000Z'),
      user: { referredById: 'referrer-1' },
    })

    await expect(grantReferralRewardForPayment('payment-1')).resolves.toEqual({
      granted: false,
      reason: 'free_payment',
    })
  })

  it('does not reward add-on payments (devices, whitelist)', async () => {
    mocks.referralSettingFindUnique.mockResolvedValue({ ...defaultSettings, minimumPaymentKopecks: 40_000 })
    for (const purchaseType of ['DEVICE_LIMIT_ADDON', 'WHITELIST_ADDON']) {
      mocks.paymentFindUnique.mockResolvedValue({
        id: 'payment-1',
        purchaseType,
        userId: 'user-1',
        amountKopecks: 50_000,
        originalAmountKopecks: null,
        status: 'SUCCEEDED',
        subscriptionProvisionedAt: new Date('2026-01-02T00:00:00.000Z'),
        user: { referredById: 'referrer-1' },
      })

      await expect(grantReferralRewardForPayment('payment-1')).resolves.toEqual({
        granted: false,
        reason: 'not_subscription_payment',
      })
    }
  })

  it('builds one shared definition of a qualifying payment', () => {
    expect(referralQualifyingPaymentWhere(40_000)).toEqual({
      status: 'SUCCEEDED',
      purchaseType: 'SUBSCRIPTION',
      subscriptionProvisionedAt: { not: null },
      amountKopecks: { gt: 0 },
      OR: [
        { originalAmountKopecks: { gte: 40_000 } },
        { originalAmountKopecks: null, amountKopecks: { gte: 40_000 } },
      ],
    })
  })

  describe('referrer message', () => {
    const rewardRow = {
      id: 'reward-1',
      trigger: 'FIRST_PAYMENT',
      bonusDays: 30,
      referredBonusDays: 0,
      appliedAt: null,
      referredAppliedAt: null,
      referrerId: 'referrer-1',
      referredUserId: 'user-1',
      referrer: {
        remnawaveId: 1, remnawaveUuid: 'u', remnawaveUsername: 'n',
        subscriptions: [{ id: 'sub-1', expireAt: new Date(Date.now() + 86_400_000) }],
      },
      referredUser: { remnawaveId: 2, remnawaveUuid: 'u2', remnawaveUsername: 'n2', subscriptions: [] },
    }

    beforeEach(() => {
      mocks.referralRewardFindMany.mockResolvedValue([{ id: 'reward-1' }])
      mocks.referralRewardUpdateMany.mockResolvedValue({ count: 1 })
      mocks.referralRewardFindUnique.mockResolvedValue(rewardRow)
      mocks.remnawaveUpdateUser.mockResolvedValue({ response: { expireAt: '2027-01-01T00:00:00.000Z' } })
      mocks.notifyUser.mockResolvedValue({})
    })

    it('notifies the referrer once the days are applied', async () => {
      await applyPendingReferralRewardsForUser('referrer-1')

      expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
      expect(mocks.notifyUser).toHaveBeenCalledWith(expect.objectContaining({
        userId: 'referrer-1',
        type: 'BONUS_GRANTED',
        dedupeKey: 'referral-reward:reward-1',
        title: 'Друг оплатил подписку — вам +30 дней',
        actionHref: '/dashboard/subscription',
        actionLabel: 'Подписка',
        telegramText: expect.stringContaining('Друг оплатил подписку — вам +30 дней'),
        telegramActionUrl: 'https://app.test/dashboard/subscription',
        telegramActionLabel: 'Подписка',
      }))
    })

    it('titles the message for the registration trigger accordingly', async () => {
      mocks.referralRewardFindUnique.mockResolvedValue({ ...rewardRow, trigger: 'REGISTRATION' })

      await applyPendingReferralRewardsForUser('referrer-1')

      expect(mocks.notifyUser).toHaveBeenCalledWith(expect.objectContaining({
        title: 'Друг зарегистрировался — вам +30 дней',
      }))
    })

    it('uses the same dedupeKey on repeated application', async () => {
      await applyPendingReferralRewardsForUser('referrer-1')
      await applyPendingReferralRewardsForUser('referrer-1')

      const keys = mocks.notifyUser.mock.calls.map((call) => call[0].dedupeKey)
      expect(new Set(keys)).toEqual(new Set(['referral-reward:reward-1']))
    })

    it('does not notify when the referrer side was already applied', async () => {
      mocks.referralRewardFindUnique.mockResolvedValue({ ...rewardRow, appliedAt: new Date() })

      await applyPendingReferralRewardsForUser('referrer-1')

      expect(mocks.notifyUser).not.toHaveBeenCalled()
    })

    it('does not notify when the days could not be applied', async () => {
      mocks.remnawaveUpdateUser.mockRejectedValue(new Error('boom'))

      await applyPendingReferralRewardsForUser('referrer-1')

      expect(mocks.notifyUser).not.toHaveBeenCalled()
    })

    it('keeps the reward applied when sending fails', async () => {
      mocks.notifyUser.mockRejectedValue(new Error('smtp down'))

      const results = await applyPendingReferralRewardsForUser('referrer-1')

      expect(results[0]).toMatchObject({ applied: true })
      expect(mocks.logError).toHaveBeenCalled()
    })
  })
})
