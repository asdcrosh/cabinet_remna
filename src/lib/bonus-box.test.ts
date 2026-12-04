import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Prisma, type BonusBoxPrize, type BonusBoxRarity } from '@prisma/client'

const mocks = vi.hoisted(() => {
  const prisma = {
    user: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    bonusBoxAttempt: {
      count: vi.fn(),
      createMany: vi.fn(),
      findMany: vi.fn(),
      findFirst: vi.fn(),
      groupBy: vi.fn(),
      updateMany: vi.fn(),
    },
    bonusBoxPrize: {
      findMany: vi.fn(),
      updateMany: vi.fn(),
    },
    bonusBoxSetting: {
      findUnique: vi.fn(),
      upsert: vi.fn(),
    },
    referralSetting: {
      findUnique: vi.fn(),
    },
    referralReward: {
      findUnique: vi.fn(),
    },
    bonusBoxOpening: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    bonusBoxEvent: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    payment: {
      count: vi.fn().mockResolvedValue(0),
    },
    subscription: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
    },
    promoCode: {
      create: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
    },
    promoCodeMerge: {
      findMany: vi.fn().mockResolvedValue([]),
    },
    $transaction: vi.fn(async (fn) => fn(prisma)),
  }

  const remnawave = {
    updateUser: vi.fn(),
    getUser: vi.fn(),
  }

  const notifyUser = vi.fn(async () => undefined)

  return { prisma, remnawave, notifyUser }
})

vi.mock('./prisma', () => ({ prisma: mocks.prisma }))
vi.mock('./notifications', () => ({ notifyUser: mocks.notifyUser }))
const heldLocks = vi.hoisted(() => [] as string[])
vi.mock('./distributed-lock', () => ({
  withDistributedLock: async (key: string, task: () => Promise<unknown>) => {
    heldLocks.push(key)
    try {
      return { acquired: true, value: await task() }
    } finally {
      heldLocks.splice(heldLocks.lastIndexOf(key), 1)
    }
  },
}))
vi.mock('./remnawave', () => ({
  remnawave: mocks.remnawave,
  hasRemnawaveUserReference: (user: any) => Boolean(
    user.remnawaveId || user.remnawaveUuid || user.remnawaveUsername
  ),
  remnawaveUserReference: (user: any) => ({
    id: user.remnawaveId,
    uuid: user.remnawaveUuid,
    username: user.remnawaveUsername,
  }),
}))
vi.mock('./feature-flags', () => ({ isFeatureEnabled: vi.fn(async () => true) }))
vi.mock('./bonus-box-engagement', () => ({
  activeEventForPrize: vi.fn(() => null),
  applyActiveEventWeights: vi.fn((prizes) => prizes),
  getBonusBoxEngagement: vi.fn(async () => ({ missions: [], events: [] })),
  runBonusBoxLifecycleNotifications: vi.fn(async () => undefined),
}))

import {
  applyBonusBoxEconomyGuard,
  getBonusBoxConfig,
  getActiveDiscountView,
  getBonusBoxOverview,
  grantReferralBonusBoxAttemptsForReward,
  grantManualBonusBoxAttemptsBulk,
  grantWeeklyBonusBoxAttempts,
  openBonusBox,
  retryPendingBonusBoxSyncsForUser,
} from './bonus-box'

type Config = ReturnType<typeof getBonusBoxConfig>

const config: Config = {
  enabled: true,
  rubPerAttempt: 300,
  minAttemptsPerPayment: 1,
  maxAttemptsPerPayment: 10,
  attemptTtlDays: 30,
  weeklyEnabled: true,
  weeklyDay: 5,
  weeklyAttempts: 1,
  weeklyMaxBalance: 3,
  referrerAttempts: 2,
  referredAttempts: 1,
  promoExpiresInDays: 7,
  economyGuardEnabled: true,
  rareCooldownOpenings: 2,
  epicCooldownOpenings: 8,
  legendaryCooldownOpenings: 30,
  epicMinOpenings: 4,
  legendaryMinOpenings: 12,
  pityEnabled: true,
  pityOpenings: 10,
  showBestRecentOpening: true,
  activePromoRewardsLimit: 3,
  promoMergeEnabled: true,
  promoMergeCoefficient: 70,
  promoMergeCapPercent: 30,
}

describe('grantReferralBonusBoxAttemptsForReward', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prisma.bonusBoxAttempt.createMany.mockImplementation(({ data }) =>
      Promise.resolve({ count: data.length })
    )
  })

  it('grants the configured attempts to both referral participants once', async () => {
    mocks.prisma.referralReward.findUnique.mockResolvedValue({
      id: 'reward-1',
      referrerId: 'referrer-1',
      referredUserId: 'referred-1',
      referrerAttempts: 4,
      referredAttempts: 3,
    })

    const result = await grantReferralBonusBoxAttemptsForReward('reward-1')

    expect(result).toEqual({ granted: 7 })
    expect(mocks.prisma.bonusBoxAttempt.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          userId: 'referrer-1',
          source: 'REFERRAL',
          sourceKey: 'referrer:reward-1:1',
        }),
        expect.objectContaining({
          userId: 'referred-1',
          source: 'REFERRAL',
          sourceKey: 'referred:reward-1:3',
        }),
      ]),
      skipDuplicates: true,
    })
  })
})

describe('grantManualBonusBoxAttemptsBulk', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prisma.bonusBoxAttempt.groupBy.mockResolvedValue([])
    mocks.prisma.bonusBoxAttempt.createMany.mockImplementation(({ data }) =>
      Promise.resolve({ count: data.length })
    )
  })

  it('grants the selected users a deterministic, retry-safe batch', async () => {
    mocks.prisma.user.findMany.mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }])

    const result = await grantManualBonusBoxAttemptsBulk({
      audience: 'SELECTED',
      userIds: ['user-1', 'user-2', 'user-1'],
      adminId: 'admin-1',
      attemptsCount: 3,
      operationId: 'operation-1',
    })

    expect(mocks.prisma.user.findMany).toHaveBeenCalledWith({
      where: {
        role: 'USER',
        id: { in: ['user-1', 'user-2'] },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    })
    expect(mocks.prisma.bonusBoxAttempt.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({
          userId: 'user-1',
          source: 'MANUAL',
          sourceKey: 'admin:admin-1:batch:operation-1:user-1:1',
        }),
        expect.objectContaining({
          userId: 'user-2',
          source: 'MANUAL',
          sourceKey: 'admin:admin-1:batch:operation-1:user-2:3',
        }),
      ]),
      skipDuplicates: true,
    })
    expect(result).toMatchObject({
      recipientsCount: 2,
      recipientsGranted: 2,
      attemptsGranted: 6,
      attemptsPerUser: 3,
      alreadyProcessed: false,
    })
  })

  it('does not grant the same operation twice', async () => {
    mocks.prisma.user.findMany.mockResolvedValue([{ id: 'user-1' }, { id: 'user-2' }])
    mocks.prisma.bonusBoxAttempt.groupBy.mockResolvedValue([
      { userId: 'user-1' },
      { userId: 'user-2' },
    ])

    const result = await grantManualBonusBoxAttemptsBulk({
      audience: 'ALL',
      adminId: 'admin-1',
      attemptsCount: 5,
      operationId: 'operation-1',
    })

    expect(mocks.prisma.user.findMany).toHaveBeenCalledWith({
      where: { role: 'USER' },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    })
    expect(mocks.prisma.bonusBoxAttempt.createMany).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      recipientsCount: 2,
      recipientsGranted: 0,
      attemptsGranted: 0,
      alreadyProcessed: true,
    })
  })
})

describe('grantWeeklyBonusBoxAttempts', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    process.env.BONUS_BOX_WEEKLY_DAY = '5'
    process.env.BONUS_BOX_WEEKLY_ATTEMPTS = '1'
    process.env.BONUS_BOX_WEEKLY_MAX_BALANCE = '3'
  })

  afterEach(() => {
    vi.useRealTimers()
    delete process.env.BONUS_BOX_WEEKLY_DAY
    delete process.env.BONUS_BOX_WEEKLY_ATTEMPTS
    delete process.env.BONUS_BOX_WEEKLY_MAX_BALANCE
  })

  it('grants the Friday weekly attempt when the user visits on Saturday', async () => {
    vi.setSystemTime(new Date('2026-06-27T12:00:00.000Z'))
    mocks.prisma.user.findUnique.mockResolvedValue({
      remnawaveUuid: 'rw-1',
      subscriptions: [{ id: 'sub-1' }],
    })
    mocks.prisma.bonusBoxAttempt.count.mockResolvedValue(0)
    mocks.prisma.bonusBoxAttempt.createMany.mockImplementation(({ data }) => Promise.resolve({ count: data.length }))

    const result = await grantWeeklyBonusBoxAttempts('user-1')

    expect(result.granted).toBe(1)
    expect(mocks.prisma.bonusBoxAttempt.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({
          userId: 'user-1',
          source: 'WEEKLY',
          sourceKey: '2026-W26:1',
        }),
      ],
      skipDuplicates: true,
    })
  })
})

describe('openBonusBox', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-24T12:00:00.000Z'))
    mocks.prisma.$transaction.mockImplementation(async (fn) => fn(mocks.prisma))
    mocks.prisma.bonusBoxSetting.findUnique.mockResolvedValue(null)
    mocks.prisma.bonusBoxOpening.findFirst.mockResolvedValue(null)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('grants extra box attempts when the prize type is BONUS_ATTEMPTS', async () => {
    const attemptPrize = prize('attempts-prize', 'COMMON', 'BONUS_ATTEMPTS', 2)
    mocks.prisma.bonusBoxAttempt.findFirst.mockResolvedValue({ id: 'attempt-1', source: 'PAYMENT', sourceKey: 'payment-1:1' })
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      remnawaveUuid: 'rw-1',
      subscriptions: [
        {
          id: 'sub-1',
          expireAt: new Date('2026-07-24T00:00:00.000Z'),
          trafficLimitBytes: null,
        },
      ],
    })
    mocks.prisma.bonusBoxPrize.findMany.mockResolvedValue([attemptPrize])
    mocks.prisma.bonusBoxPrize.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxAttempt.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxAttempt.createMany.mockImplementation(({ data }) => Promise.resolve({ count: data.length }))
    mocks.prisma.bonusBoxOpening.create.mockResolvedValue({ id: 'opening-1', promoCode: null })
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([])
    mocks.prisma.bonusBoxAttempt.count.mockResolvedValue(2)

    const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000001')

    expect(result.remainingAttempts).toBe(2)
    expect(mocks.prisma.bonusBoxAttempt.createMany).toHaveBeenCalledWith({
      data: expect.arrayContaining([
        expect.objectContaining({ userId: 'user-1', source: 'PRIZE' }),
        expect.objectContaining({ userId: 'user-1', source: 'PRIZE' }),
      ]),
      skipDuplicates: true,
    })
    expect(mocks.prisma.bonusBoxOpening.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        spinId: '00000000-0000-4000-8000-000000000001',
        expectedChance: 1,
        expectedDistribution: [{
          prizeId: attemptPrize.id,
          title: attemptPrize.title,
          probability: 1,
        }],
      }),
      include: { promoCode: true },
    })
  })

  it('records a no-prize opening without granting any reward', async () => {
    const emptyPrize = prize('empty-prize', 'COMMON', 'NO_PRIZE', 0)
    mocks.prisma.bonusBoxAttempt.findFirst.mockResolvedValue({ id: 'attempt-1', source: 'PAYMENT', sourceKey: 'payment-1:1' })
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      remnawaveUuid: 'rw-1',
      subscriptions: [
        {
          id: 'sub-1',
          expireAt: new Date('2026-07-24T00:00:00.000Z'),
          trafficLimitBytes: 10n,
        },
      ],
    })
    mocks.prisma.bonusBoxPrize.findMany.mockResolvedValue([emptyPrize])
    mocks.prisma.bonusBoxPrize.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxAttempt.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxOpening.create.mockResolvedValue({ id: 'opening-1', promoCode: null })
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([])
    mocks.prisma.bonusBoxAttempt.count.mockResolvedValue(0)

    const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000002')

    expect(result.prize.type).toBe('NO_PRIZE')
    expect(result.remainingAttempts).toBe(0)
    expect(result.remoteSynced).toBe(true)
    expect(mocks.prisma.subscription.update).not.toHaveBeenCalled()
    expect(mocks.prisma.promoCode.create).not.toHaveBeenCalled()
    expect(mocks.prisma.bonusBoxAttempt.createMany).not.toHaveBeenCalled()
  })

  it('allows a welcome attempt before the first subscription', async () => {
    const promoPrize = prize('promo-prize', 'COMMON', 'PROMO_CODE_PERCENT', 20)
    mocks.prisma.bonusBoxAttempt.findFirst.mockResolvedValue({
      id: 'attempt-1',
      source: 'MANUAL',
      sourceKey: 'welcome:setting-1:1',
    })
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      remnawaveUuid: null,
      subscriptions: [],
    })
    mocks.prisma.bonusBoxPrize.findMany.mockResolvedValue([promoPrize])
    mocks.prisma.bonusBoxPrize.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxAttempt.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.promoCode.create.mockResolvedValue({
      id: 'promo-1',
      code: 'BOX-WELCOME',
      expiresAt: new Date('2026-07-01T00:00:00.000Z'),
    })
    mocks.prisma.bonusBoxOpening.create.mockResolvedValue({
      id: 'opening-1',
      promoCode: { code: 'BOX-WELCOME', expiresAt: new Date('2026-07-01T00:00:00.000Z') },
    })
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([])
    mocks.prisma.bonusBoxAttempt.count.mockResolvedValue(0)

    const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000003')

    expect(result.prize.type).toBe('PROMO_CODE_PERCENT')
    expect(result.promoCode).toBe('BOX-WELCOME')
    expect(mocks.prisma.subscription.update).not.toHaveBeenCalled()
    expect(mocks.prisma.bonusBoxPrize.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'promo-prize' }) })
    )
  })

  it('does not consume a welcome attempt when only subscription prizes are configured', async () => {
    const daysPrize = prize('days-prize', 'RARE', 'SUBSCRIPTION_DAYS', 7)
    mocks.prisma.bonusBoxAttempt.findFirst.mockResolvedValue({
      id: 'attempt-1',
      source: 'MANUAL',
      sourceKey: 'welcome:setting-1:1',
    })
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      remnawaveUuid: null,
      subscriptions: [],
    })
    mocks.prisma.bonusBoxPrize.findMany.mockResolvedValue([daysPrize])
    mocks.prisma.bonusBoxAttempt.updateMany.mockResolvedValue({ count: 1 })

    await expect(openBonusBox('user-1', '00000000-0000-4000-8000-000000000004')).rejects.toMatchObject({
      code: 'NO_PRIZES',
    })

    expect(mocks.prisma.bonusBoxAttempt.updateMany).not.toHaveBeenCalled()
    expect(mocks.prisma.subscription.update).not.toHaveBeenCalled()
    expect(mocks.prisma.bonusBoxOpening.create).not.toHaveBeenCalled()
  })

  it('excludes traffic prizes for an unlimited subscription', async () => {
    const trafficPrize = prize('traffic-prize', 'RARE', 'TRAFFIC_GB', 25, 10_000)
    const attemptsPrize = prize('attempts-prize', 'COMMON', 'BONUS_ATTEMPTS', 1, 1)
    mocks.prisma.bonusBoxAttempt.findFirst.mockResolvedValue({ id: 'attempt-1', source: 'PAYMENT', sourceKey: 'payment-1:1' })
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      remnawaveUuid: 'rw-1',
      subscriptions: [
        {
          id: 'sub-1',
          expireAt: new Date('2026-07-24T00:00:00.000Z'),
          trafficLimitBytes: null,
        },
      ],
    })
    mocks.prisma.bonusBoxPrize.findMany.mockResolvedValue([trafficPrize, attemptsPrize])
    mocks.prisma.bonusBoxPrize.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxAttempt.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxAttempt.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxOpening.create.mockResolvedValue({ id: 'opening-1', promoCode: null })
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([])
    mocks.prisma.bonusBoxAttempt.count.mockResolvedValue(1)

    const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000005')

    expect(result.prize.id).toBe('attempts-prize')
    expect(result.reel.every((item) => item.id === 'attempts-prize')).toBe(true)
    expect(mocks.prisma.subscription.update).not.toHaveBeenCalled()
  })

  it('guarantees a rare prize when pity progress reaches the threshold', async () => {
    const commonPrize = prize('common-prize', 'COMMON', 'BONUS_ATTEMPTS', 1, 10_000)
    const rarePrize = prize('rare-prize', 'RARE', 'BONUS_ATTEMPTS', 2, 1)
    mocks.prisma.bonusBoxSetting.findUnique.mockResolvedValue({
      pityEnabled: true,
      pityOpenings: 2,
      showBestRecentOpening: true,
      activePromoRewardsLimit: 3,
    })
    mocks.prisma.bonusBoxAttempt.findFirst.mockResolvedValue({ id: 'attempt-1', source: 'PAYMENT', sourceKey: 'payment-1:1' })
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      remnawaveUuid: 'rw-1',
      subscriptions: [
        {
          id: 'sub-1',
          expireAt: new Date('2026-07-24T00:00:00.000Z'),
          trafficLimitBytes: null,
        },
      ],
    })
    mocks.prisma.bonusBoxPrize.findMany.mockResolvedValue([commonPrize, rarePrize])
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue(history(['COMMON', 'COMMON']))
    mocks.prisma.bonusBoxPrize.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxAttempt.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxAttempt.createMany.mockResolvedValue({ count: 2 })
    mocks.prisma.bonusBoxOpening.create.mockResolvedValue({ id: 'opening-1', promoCode: null })
    mocks.prisma.bonusBoxAttempt.count.mockResolvedValue(0)

    const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000006')

    expect(result.prize.id).toBe('rare-prize')
    expect(mocks.prisma.bonusBoxPrize.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: 'rare-prize' }) })
    )
  })

  it('rejects a box attempt that was already claimed concurrently', async () => {
    const emptyPrize = prize('empty-prize', 'COMMON', 'NO_PRIZE', 0)
    mocks.prisma.bonusBoxAttempt.findFirst.mockResolvedValue({ id: 'attempt-1', source: 'PAYMENT', sourceKey: 'payment-1:1' })
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      remnawaveUuid: 'rw-1',
      subscriptions: [
        {
          id: 'sub-1',
          expireAt: new Date('2026-07-24T00:00:00.000Z'),
          trafficLimitBytes: null,
        },
      ],
    })
    mocks.prisma.bonusBoxAttempt.updateMany.mockResolvedValue({ count: 0 })
    mocks.prisma.bonusBoxPrize.findMany.mockResolvedValue([emptyPrize])

    await expect(openBonusBox('user-1', '00000000-0000-4000-8000-000000000007')).rejects.toMatchObject({ code: 'ATTEMPT_ALREADY_USED' })
    expect(mocks.prisma.bonusBoxPrize.updateMany).not.toHaveBeenCalled()
    expect(mocks.prisma.bonusBoxOpening.create).not.toHaveBeenCalled()
  })

  it('returns the stored opening for the same spin without consuming another attempt', async () => {
    const reelPrize = {
      id: 'prize-1',
      title: 'Подарок',
      description: null,
      type: 'NO_PRIZE' as const,
      value: 0,
      weight: 10,
      rarity: 'COMMON' as const,
      chance: 1,
    }
    mocks.prisma.bonusBoxOpening.findFirst.mockResolvedValue({
      id: 'opening-1',
      reelSnapshot: [reelPrize],
      winningIndex: 0,
      stopOffsetRatio: 0.62,
      remoteSynced: true,
      promoCode: null,
    })
    mocks.prisma.bonusBoxAttempt.count.mockResolvedValue(3)

    const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000008')

    expect(result).toMatchObject({
      id: 'opening-1',
      prize: reelPrize,
      remainingAttempts: 3,
    })
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.prisma.bonusBoxAttempt.updateMany).not.toHaveBeenCalled()
    expect(mocks.prisma.bonusBoxPrize.updateMany).not.toHaveBeenCalled()
  })

  it.each(['NEXT_PURCHASE_DISCOUNT', 'DEVICE_SLOT_DAYS'] as const)(
    'replays a stored opening whose reel contains a %s prize',
    async (type) => {
      const reelPrize = {
        id: 'prize-new',
        title: 'Новый приз',
        description: null,
        type,
        value: 10,
        weight: 10,
        rarity: 'COMMON' as const,
        chance: 1,
      }
      mocks.prisma.bonusBoxOpening.findFirst.mockResolvedValue({
        id: 'opening-2',
        reelSnapshot: [reelPrize],
        winningIndex: 0,
        stopOffsetRatio: 0.5,
        remoteSynced: true,
        promoCode: null,
      })
      mocks.prisma.bonusBoxAttempt.count.mockResolvedValue(1)

      const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000010')

      expect(result).toMatchObject({ id: 'opening-2', prize: reelPrize })
      expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    }
  )

  it('recovers the committed opening after a serializable transaction conflict', async () => {
    const reelPrize = {
      id: 'prize-1',
      title: 'Подарок',
      description: null,
      type: 'NO_PRIZE' as const,
      value: 0,
      weight: 10,
      rarity: 'COMMON' as const,
      chance: 1,
    }
    const persistedOpening = {
      id: 'opening-1',
      reelSnapshot: [reelPrize],
      winningIndex: 0,
      stopOffsetRatio: 0.38,
      remoteSynced: true,
      promoCode: null,
    }
    mocks.prisma.bonusBoxOpening.findFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(persistedOpening)
    mocks.prisma.bonusBoxAttempt.count.mockResolvedValue(0)
    mocks.prisma.$transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError('Transaction write conflict', {
        code: 'P2034',
        clientVersion: '5.22.0',
      })
    )

    const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000009')

    expect(result).toMatchObject({ id: 'opening-1', prize: reelPrize })
    expect(mocks.prisma.$transaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    )
    expect(mocks.prisma.bonusBoxAttempt.updateMany).not.toHaveBeenCalled()
  })
})

describe('getBonusBoxOverview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-24T12:00:00.000Z'))
    process.env.BONUS_BOX_WEEKLY_ENABLED = 'false'
    mocks.prisma.bonusBoxSetting.findUnique.mockResolvedValue({
      pityEnabled: true,
      pityOpenings: 3,
      showBestRecentOpening: false,
      activePromoRewardsLimit: 0,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    delete process.env.BONUS_BOX_WEEKLY_ENABLED
  })

  it('shows base chances to the user even when the economy guard closes a prize', async () => {
    mocks.prisma.bonusBoxAttempt.findMany.mockResolvedValue([])
    mocks.prisma.bonusBoxPrize.findMany.mockResolvedValue([
      prize('common', 'COMMON', 'SUBSCRIPTION_DAYS', 1, 40),
      prize('rare', 'RARE', 'BONUS_ATTEMPTS', 2, 60),
    ])
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([
      {
        id: 'opening-1',
        createdAt: new Date('2026-06-24T11:00:00.000Z'),
        prize: prize('recent-rare', 'RARE'),
        promoCode: null,
      },
    ])
    mocks.prisma.user.findUnique.mockResolvedValue({
      remnawaveUuid: 'rw-1',
      subscriptions: [{ id: 'sub-1' }],
    })

    const overview = await getBonusBoxOverview('user-1')

    expect(overview.prizes.find((item) => item.id === 'common')?.chance).toBe(0.4)
    expect(overview.prizes.find((item) => item.id === 'rare')?.chance).toBe(0.6)
    expect(overview.pityProgress).toMatchObject({
      enabled: true,
      threshold: 3,
      current: 0,
      remaining: 3,
      guaranteedNext: false,
    })
  })

  it('shows only prizes that can be granted before the first subscription', async () => {
    mocks.prisma.bonusBoxAttempt.findMany.mockResolvedValue([
      {
        id: 'welcome-1',
        source: 'MANUAL',
        sourceKey: 'welcome:setting-1:1',
        expiresAt: null,
        createdAt: new Date('2026-06-24T10:00:00.000Z'),
      },
    ])
    mocks.prisma.bonusBoxPrize.findMany.mockResolvedValue([
      prize('days', 'RARE', 'SUBSCRIPTION_DAYS', 7, 100),
      prize('traffic', 'RARE', 'TRAFFIC_GB', 25, 100),
      prize('promo', 'COMMON', 'PROMO_CODE_PERCENT', 15, 30),
      prize('attempts', 'COMMON', 'BONUS_ATTEMPTS', 1, 70),
    ])
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([])
    mocks.prisma.user.findUnique.mockResolvedValue({
      remnawaveUuid: null,
      subscriptions: [],
    })

    const overview = await getBonusBoxOverview('user-1')

    expect(overview.prizes.map((item) => item.id)).toEqual(['promo', 'attempts'])
    expect(overview.prizes.find((item) => item.id === 'promo')?.chance).toBe(0.3)
    expect(overview.prizes.find((item) => item.id === 'attempts')?.chance).toBe(0.7)
    expect(overview.canOpenReason).toBeNull()
  })

  it('shows the best recent opening instead of the latest opening', async () => {
    mocks.prisma.bonusBoxSetting.findUnique.mockResolvedValue({
      pityEnabled: true,
      pityOpenings: 3,
      showBestRecentOpening: true,
      activePromoRewardsLimit: 0,
    })
    mocks.prisma.bonusBoxAttempt.findMany.mockResolvedValue([])
    mocks.prisma.bonusBoxPrize.findMany.mockResolvedValue([
      prize('common', 'COMMON', 'SUBSCRIPTION_DAYS', 1, 40),
      prize('legendary', 'LEGENDARY', 'SUBSCRIPTION_DAYS', 30, 1),
    ])
    mocks.prisma.bonusBoxOpening.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 'latest-common',
          createdAt: new Date('2026-06-24T11:00:00.000Z'),
          prize: prize('latest-common', 'COMMON', 'SUBSCRIPTION_DAYS', 1),
          user: { name: 'Анна', email: 'anna@example.com' },
        },
        {
          id: 'older-legendary',
          createdAt: new Date('2026-06-23T11:00:00.000Z'),
          prize: prize('older-legendary', 'LEGENDARY', 'SUBSCRIPTION_DAYS', 30),
          user: { name: 'Ольга', email: 'olga@example.com' },
        },
      ])
    mocks.prisma.user.findUnique.mockResolvedValue({
      remnawaveUuid: 'rw-1',
      subscriptions: [{ id: 'sub-1' }],
    })

    const overview = await getBonusBoxOverview('user-1')

    expect(overview.bestRecentOpening).toMatchObject({
      id: 'older-legendary',
      title: 'older-legendary',
      label: '+30 дн.',
      rarity: 'LEGENDARY',
      userLabel: 'ol***@example.com',
    })
  })
})

describe('roulette audience', () => {
  const future = new Date('2026-07-24T00:00:00.000Z')

  function subscription(overrides: Record<string, unknown> = {}) {
    return {
      id: 'sub-1',
      accessType: 'PAID',
      status: 'ACTIVE',
      expireAt: future,
      trafficLimitBytes: null,
      deviceLimit: 3,
      rewardDeviceSlots: 0,
      rewardDeviceExpireAt: null,
      plan: { extraDevicePriceKopecks: 5000, unlimitedDevices: false },
      ...overrides,
    }
  }

  function setupUser(subs: unknown[], paid: boolean) {
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      remnawaveUuid: subs.length > 0 ? 'rw-1' : null,
      subscriptions: subs,
    })
    mocks.prisma.payment.count.mockResolvedValue(paid ? 1 : 0)
  }

  function setupOpen(prizeRows: BonusBoxPrize[], attempt = { id: 'attempt-1', source: 'PAYMENT', sourceKey: 'payment-1:1' }) {
    mocks.prisma.bonusBoxAttempt.findFirst.mockResolvedValue(attempt)
    mocks.prisma.bonusBoxPrize.findMany.mockResolvedValue(prizeRows)
    mocks.prisma.bonusBoxPrize.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxAttempt.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxAttempt.createMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxOpening.create.mockResolvedValue({ id: 'opening-1', promoCode: null })
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([])
    mocks.prisma.bonusBoxAttempt.count.mockResolvedValue(1)
    mocks.prisma.user.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.subscription.update.mockResolvedValue({})
    mocks.prisma.bonusBoxOpening.update.mockResolvedValue({})
  }

  async function drawnPool(spin: string) {
    await openBonusBox('user-1', spin)
    const data = mocks.prisma.bonusBoxOpening.create.mock.calls[0]![0].data
    return {
      ids: (data.expectedDistribution as Array<{ prizeId: string }>).map((item) => item.prizeId).sort(),
      audience: data.audience,
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-24T12:00:00.000Z'))
    process.env.BONUS_BOX_WEEKLY_ENABLED = 'false'
    mocks.prisma.$transaction.mockImplementation(async (fn) => fn(mocks.prisma))
    mocks.prisma.bonusBoxSetting.findUnique.mockResolvedValue(null)
    mocks.prisma.bonusBoxOpening.findFirst.mockResolvedValue(null)
  })

  afterEach(() => {
    vi.useRealTimers()
    delete process.env.BONUS_BOX_WEEKLY_ENABLED
  })

  it('does not draw non-paying prizes for a paying user', async () => {
    setupUser([subscription()], true)
    setupOpen([
      { ...prize('days', 'COMMON', 'SUBSCRIPTION_DAYS', 3), audience: 'NON_PAYING' },
      { ...prize('discount', 'COMMON', 'NEXT_PURCHASE_DISCOUNT', 10), audience: 'PAYING' },
      prize('attempts', 'COMMON', 'BONUS_ATTEMPTS', 1),
    ])

    const pool = await drawnPool('00000000-0000-4000-8000-000000000101')

    expect(pool.ids).toEqual(['attempts', 'discount'])
    expect(pool.audience).toBe('PAYING')
  })

  it('does not draw paying prizes for a trial user and stores the audience', async () => {
    setupUser([subscription()], false)
    setupOpen([
      { ...prize('days', 'COMMON', 'SUBSCRIPTION_DAYS', 3), audience: 'NON_PAYING' },
      { ...prize('discount', 'COMMON', 'NEXT_PURCHASE_DISCOUNT', 10), audience: 'PAYING' },
      prize('attempts', 'COMMON', 'BONUS_ATTEMPTS', 1),
    ])

    const pool = await drawnPool('00000000-0000-4000-8000-000000000102')

    expect(pool.ids).toEqual(['attempts', 'days'])
    expect(pool.audience).toBe('NON_PAYING')
  })

  it('gives FREE and TEST subscriptions the paying set', async () => {
    for (const accessType of ['FREE', 'TEST']) {
      vi.clearAllMocks()
      mocks.prisma.bonusBoxSetting.findUnique.mockResolvedValue(null)
      mocks.prisma.bonusBoxOpening.findFirst.mockResolvedValue(null)
      setupUser([subscription({ accessType })], false)
      setupOpen([
        { ...prize('days', 'COMMON', 'SUBSCRIPTION_DAYS', 3), audience: 'NON_PAYING' },
        { ...prize('discount', 'COMMON', 'NEXT_PURCHASE_DISCOUNT', 10), audience: 'PAYING' },
      ])

      const pool = await drawnPool('00000000-0000-4000-8000-000000000103')

      expect(pool.ids).toEqual(['discount'])
      expect(pool.audience).toBe('PAYING')
    }
  })

  it('gives a welcome spin without a subscription the non-paying set', async () => {
    setupUser([], false)
    setupOpen(
      [
        { ...prize('promo', 'COMMON', 'PROMO_CODE_PERCENT', 10), audience: 'NON_PAYING' },
        { ...prize('discount', 'COMMON', 'NEXT_PURCHASE_DISCOUNT', 10), audience: 'PAYING' },
      ],
      { id: 'attempt-1', source: 'MANUAL', sourceKey: 'welcome:setting-1:1' }
    )
    mocks.prisma.promoCode.create.mockResolvedValue({ id: 'promo-1', code: 'BOX-W', expiresAt: future })

    const pool = await drawnPool('00000000-0000-4000-8000-000000000104')

    expect(pool.ids).toEqual(['promo'])
    expect(pool.audience).toBe('NON_PAYING')
  })

  it('shows the same reel as the draw pool', async () => {
    const rows = [
      { ...prize('days', 'COMMON', 'SUBSCRIPTION_DAYS', 3), audience: 'NON_PAYING' as const },
      { ...prize('discount', 'COMMON', 'NEXT_PURCHASE_DISCOUNT', 10), audience: 'PAYING' as const },
      prize('attempts', 'COMMON', 'BONUS_ATTEMPTS', 1),
    ]
    setupUser([subscription()], true)
    setupOpen(rows)
    const pool = await drawnPool('00000000-0000-4000-8000-000000000105')

    mocks.prisma.bonusBoxAttempt.findMany.mockResolvedValue([])
    const overview = await getBonusBoxOverview('user-1')

    expect(overview.prizes.map((item) => item.id).sort()).toEqual(pool.ids)
    expect(overview.prizes.find((item) => item.id === 'discount')?.audience).toBe('PAYING')
    expect(overview.prizes.find((item) => item.id === 'attempts')?.audience).toBe('ALL')
  })

  describe('active discount view for billing', () => {
    function setupDiscountUser(subs: unknown[], paid: boolean, expiresAt = new Date('2026-08-01T00:00:00.000Z')) {
      mocks.prisma.user.findUnique.mockResolvedValue({
        id: 'user-1',
        remnawaveUuid: subs.length > 0 ? 'rw-1' : null,
        subscriptions: subs,
        nextPurchaseDiscountPercent: 15,
        nextPurchaseDiscountExpiresAt: expiresAt,
      })
      mocks.prisma.payment.count.mockResolvedValue(paid ? 1 : 0)
    }

    it('says renewal for a paying user', async () => {
      setupDiscountUser([subscription()], true)
      const view = await getActiveDiscountView('user-1')
      expect(view?.text).toBe('Скидка 15% на следующее продление до 01.08.2026')
    })

    it('says purchase for a trial user', async () => {
      setupDiscountUser([subscription()], false)
      const view = await getActiveDiscountView('user-1')
      expect(view?.text).toBe('Скидка 15% на покупку до 01.08.2026')
    })

    it('ignores an expired discount', async () => {
      setupDiscountUser([subscription()], true, new Date('2026-06-01T00:00:00.000Z'))
      expect(await getActiveDiscountView('user-1')).toBeNull()
    })
  })

  describe('temporary device prize', () => {
    const devicePrize = () => prize('device', 'COMMON', 'DEVICE_SLOT_DAYS', 7)

    async function poolFor(sub: Record<string, unknown>, spin: string) {
      vi.clearAllMocks()
      mocks.prisma.bonusBoxSetting.findUnique.mockResolvedValue(null)
      mocks.prisma.bonusBoxOpening.findFirst.mockResolvedValue(null)
      setupUser([subscription(sub)], true)
      setupOpen([devicePrize(), prize('attempts', 'COMMON', 'BONUS_ATTEMPTS', 1)])
      return (await drawnPool(spin)).ids
    }

    it('is drawn when the plan allows an extra device', async () => {
      expect(await poolFor({}, '00000000-0000-4000-8000-000000000111')).toEqual(['attempts', 'device'])
    })

    it('is drawn when an earlier temporary device has expired', async () => {
      expect(
        await poolFor(
          { rewardDeviceSlots: 1, rewardDeviceExpireAt: new Date('2026-06-20T00:00:00.000Z') },
          '00000000-0000-4000-8000-000000000112'
        )
      ).toEqual(['attempts', 'device'])
    })

    it('is not drawn when extra devices are disabled on the plan', async () => {
      expect(
        await poolFor(
          { plan: { extraDevicePriceKopecks: 0, unlimitedDevices: false } },
          '00000000-0000-4000-8000-000000000113'
        )
      ).toEqual(['attempts'])
    })

    it('is not drawn for unlimited devices', async () => {
      expect(
        await poolFor(
          { plan: { extraDevicePriceKopecks: 5000, unlimitedDevices: true } },
          '00000000-0000-4000-8000-000000000114'
        )
      ).toEqual(['attempts'])
      expect(await poolFor({ deviceLimit: null }, '00000000-0000-4000-8000-000000000115')).toEqual(['attempts'])
    })

    it('is not drawn while a temporary device is active', async () => {
      expect(
        await poolFor(
          { rewardDeviceSlots: 1, rewardDeviceExpireAt: new Date('2026-06-30T00:00:00.000Z') },
          '00000000-0000-4000-8000-000000000116'
        )
      ).toEqual(['attempts'])
    })

    async function winDevice(sub: Record<string, unknown>, spin: string) {
      setupUser([subscription(sub)], true)
      setupOpen([devicePrize()])
      mocks.remnawave.updateUser.mockResolvedValue({ response: { hwidDeviceLimit: 4 } })
      return openBonusBox('user-1', spin)
    }

    it('writes the first device limit to Remnawave under the provisioning lock', async () => {
      setupUser([subscription({})], true)
      setupOpen([devicePrize()])
      const locksDuringWrite: string[][] = []
      mocks.remnawave.updateUser.mockImplementation(async () => {
        locksDuringWrite.push([...heldLocks])
        return { response: { hwidDeviceLimit: 4 } }
      })

      await openBonusBox('user-1', '00000000-0000-4000-8000-000000000127')

      expect(locksDuringWrite).toEqual([['payment-provisioning:user-1']])
    })

    it('grants one slot for the prize days and raises the Remnawave limit by one', async () => {
      const result = await winDevice({}, '00000000-0000-4000-8000-000000000117')

      expect(mocks.prisma.subscription.update).toHaveBeenCalledWith({
        where: { id: 'sub-1' },
        data: expect.objectContaining({
          rewardDeviceSlots: 1,
          rewardDeviceExpireAt: new Date('2026-07-01T12:00:00.000Z'),
          pendingSync: true,
        }),
      })
      expect(mocks.prisma.subscription.update.mock.calls[0]![0].data).not.toHaveProperty('deviceLimit')
      expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
        expect.objectContaining({ uuid: 'rw-1' }),
        { hwidDeviceLimit: 4 }
      )
      expect(mocks.prisma.bonusBoxOpening.create).toHaveBeenCalledWith(expect.objectContaining({
        data: expect.objectContaining({ awardedSubscriptionId: 'sub-1', remoteSynced: false }),
      }))
      expect(result.remoteSynced).toBe(true)
    })

    it('ends the slot together with a subscription that ends sooner', async () => {
      const subscriptionEnd = new Date('2026-06-27T12:00:00.000Z')
      await winDevice({ expireAt: subscriptionEnd }, '00000000-0000-4000-8000-000000000118')

      expect(mocks.prisma.subscription.update).toHaveBeenCalledWith({
        where: { id: 'sub-1' },
        data: expect.objectContaining({ rewardDeviceSlots: 1, rewardDeviceExpireAt: subscriptionEnd }),
      })
    })

    it('keeps the slot pending when Remnawave fails', async () => {
      setupUser([subscription()], true)
      setupOpen([devicePrize()])
      mocks.remnawave.updateUser.mockRejectedValue(new Error('down'))

      const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000119')

      expect(result.remoteSynced).toBe(false)
      expect(mocks.prisma.subscription.update).toHaveBeenLastCalledWith({
        where: { id: 'sub-1' },
        data: { pendingSync: true },
      })
    })
  })
})

describe('retryPendingBonusBoxSyncsForUser', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-24T12:00:00.000Z'))
    mocks.prisma.user.findUnique.mockResolvedValue({ remnawaveUuid: 'rw-1' })
    mocks.prisma.bonusBoxOpening.update.mockResolvedValue({})
    mocks.prisma.subscription.update.mockResolvedValue({})
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('retries a pending subscription-days reward from the local subscription state', async () => {
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([
      {
        id: 'opening-1',
        awardedSubscriptionId: 'sub-1',
        syncAttempts: 1,
        prize: { type: 'SUBSCRIPTION_DAYS' },
      },
    ])
    mocks.prisma.subscription.findUnique.mockResolvedValue({
      id: 'sub-1',
      expireAt: new Date('2026-07-10T00:00:00.000Z'),
      trafficLimitBytes: null,
    })
    mocks.remnawave.updateUser.mockResolvedValue({
      response: { expireAt: '2026-07-10T00:00:00.000Z' },
    })

    const result = await retryPendingBonusBoxSyncsForUser('user-1')

    expect(result).toEqual({ attempted: 1, synced: 1 })
    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      {
        status: 'ACTIVE',
        expireAt: '2026-07-10T00:00:00.000Z',
      }
    )
    expect(mocks.prisma.bonusBoxOpening.update).toHaveBeenLastCalledWith({
      where: { id: 'opening-1' },
      data: {
        remoteSynced: true,
        syncAttempts: 2,
        lastSyncError: null,
        nextSyncAt: null,
      },
    })
  })

  it('keeps a failed reward pending with exponential retry time', async () => {
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([
      {
        id: 'opening-1',
        awardedSubscriptionId: 'sub-1',
        syncAttempts: 1,
        prize: { type: 'TRAFFIC_GB' },
      },
    ])
    mocks.prisma.subscription.findUnique.mockResolvedValue({
      id: 'sub-1',
      expireAt: new Date('2026-07-10T00:00:00.000Z'),
      trafficLimitBytes: 25n,
    })
    mocks.remnawave.updateUser.mockRejectedValue(new Error('temporarily unavailable'))

    const result = await retryPendingBonusBoxSyncsForUser('user-1')

    expect(result).toEqual({ attempted: 1, synced: 0 })
    expect(mocks.prisma.bonusBoxOpening.update).toHaveBeenLastCalledWith({
      where: { id: 'opening-1' },
      data: {
        remoteSynced: false,
        syncAttempts: 2,
        lastSyncError: 'Remnawave временно недоступен',
        nextSyncAt: new Date('2026-06-24T12:04:00.000Z'),
      },
    })
  })

  it('retries a temporary device from the current paid limit and reward', async () => {
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([
      { id: 'opening-1', awardedSubscriptionId: 'sub-1', syncAttempts: 1, prize: { type: 'DEVICE_SLOT_DAYS', title: 'device' } },
    ])
    mocks.prisma.subscription.findUnique.mockResolvedValue({
      id: 'sub-1',
      expireAt: new Date('2026-07-10T00:00:00.000Z'),
      deviceLimit: 4,
      rewardDeviceSlots: 1,
      rewardDeviceExpireAt: new Date('2026-06-30T00:00:00.000Z'),
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: { hwidDeviceLimit: 5 } })

    const result = await retryPendingBonusBoxSyncsForUser('user-1')

    expect(result).toEqual({ attempted: 1, synced: 1 })
    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      { hwidDeviceLimit: 5 }
    )
  })

  it('does not apply a stale extra device when the reward ended before the retry', async () => {
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([
      { id: 'opening-1', awardedSubscriptionId: 'sub-1', syncAttempts: 1, prize: { type: 'DEVICE_SLOT_DAYS', title: 'device' } },
    ])
    mocks.prisma.subscription.findUnique.mockResolvedValue({
      id: 'sub-1',
      expireAt: new Date('2026-07-10T00:00:00.000Z'),
      deviceLimit: 3,
      rewardDeviceSlots: 1,
      rewardDeviceExpireAt: new Date('2026-06-24T00:00:00.000Z'),
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: { hwidDeviceLimit: 3 } })

    await retryPendingBonusBoxSyncsForUser('user-1')

    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      { hwidDeviceLimit: 3 }
    )
  })

  it('closes a temporary device retry for unlimited devices without a restored message', async () => {
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([
      { id: 'opening-1', awardedSubscriptionId: 'sub-1', syncAttempts: 1, prize: { type: 'DEVICE_SLOT_DAYS', title: 'device' } },
    ])
    mocks.prisma.subscription.findUnique.mockResolvedValue({
      id: 'sub-1',
      expireAt: new Date('2026-07-10T00:00:00.000Z'),
      deviceLimit: null,
      rewardDeviceSlots: 1,
      rewardDeviceExpireAt: new Date('2026-06-30T00:00:00.000Z'),
    })

    const result = await retryPendingBonusBoxSyncsForUser('user-1')

    expect(result).toEqual({ attempted: 1, synced: 1 })
    expect(mocks.remnawave.updateUser).not.toHaveBeenCalled()
    expect(mocks.notifyUser).not.toHaveBeenCalled()
    expect(mocks.prisma.bonusBoxOpening.update).toHaveBeenLastCalledWith({
      where: { id: 'opening-1' },
      data: { remoteSynced: true, syncAttempts: 2, lastSyncError: null, nextSyncAt: null },
    })
  })

  it('ignores the retry delay when an administrator forces recovery', async () => {
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([])

    await retryPendingBonusBoxSyncsForUser('user-1', { force: true, limit: 8 })

    expect(mocks.prisma.bonusBoxOpening.findMany).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        remoteSynced: false,
        awardedSubscriptionId: { not: null },
      },
      orderBy: { createdAt: 'asc' },
      take: 8,
      select: {
        id: true,
        awardedSubscriptionId: true,
        syncAttempts: true,
        prizeSnapshot: true,
        prize: { select: { type: true, title: true } },
      },
    })
  })
})

describe('applyBonusBoxEconomyGuard', () => {
  it('does not let frequent rare prizes reset the legendary path', () => {
    const available = applyBonusBoxEconomyGuard(
      prizes(),
      history([
        'RARE',
        'COMMON',
        'COMMON',
        'RARE',
        'COMMON',
        'COMMON',
        'RARE',
        'COMMON',
        'COMMON',
        'RARE',
        'COMMON',
        'COMMON',
      ]),
      config
    )

    expect(ids(available)).toContain('legendary')
  })

  it('allows epic after the short rare pause instead of the full epic cooldown', () => {
    const available = applyBonusBoxEconomyGuard(
      prizes(),
      history(['COMMON', 'COMMON', 'RARE', 'COMMON', 'COMMON', 'COMMON']),
      config
    )

    expect(ids(available)).toContain('epic')
  })

  it('does not let epic prizes reset the legendary path', () => {
    const available = applyBonusBoxEconomyGuard(
      prizes(),
      history([
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'EPIC',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
      ]),
      config
    )

    expect(ids(available)).toContain('legendary')
  })

  it('keeps legendary closed for the long cooldown after a legendary prize', () => {
    const available = applyBonusBoxEconomyGuard(
      prizes(),
      history([
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'COMMON',
        'LEGENDARY',
      ]),
      config
    )

    expect(ids(available)).not.toContain('legendary')
  })
})

describe('whitelist roulette rewards', () => {
  const now = new Date('2026-10-23T12:00:00Z')
  const day = 86400_000
  const spin = '00000000-0000-4000-8000-000000000099'
  let subscription: Record<string, any>
  let storedOpening: any
  let reward: BonusBoxPrize

  beforeEach(() => {
    vi.resetAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(now)
    subscription = {
      id: 'sub-1', userId: 'user-1', status: 'ACTIVE', expireAt: new Date(+now + 60 * day), trafficLimitBytes: null,
      whitelistAddonActive: true, whitelistAddonExpireAt: new Date(+now + 10 * day),
      whitelistAddonPaymentId: 'paid-1', whitelistAddonInternalSquads: ['paid-squad'],
      whitelistAddonRewardSeconds: 0n, whitelistAddonRewardSquads: [], plan: { activeInternalSquads: ['base'] },
    }
    storedOpening = null
    reward = { ...prize('whitelist', 'COMMON', 'WHITELIST_DAYS', 7), internalSquads: ['reward-squad'] }
    mocks.prisma.$transaction.mockImplementation(async (fn) => fn(mocks.prisma))
    mocks.prisma.user.findUnique.mockResolvedValue({ id: 'user-1', remnawaveUuid: 'rw-1', subscriptions: [subscription] })
    mocks.prisma.bonusBoxSetting.findUnique.mockResolvedValue(null)
    mocks.prisma.bonusBoxOpening.findFirst.mockImplementation(async ({ where }) => storedOpening?.spinId === where.spinId ? storedOpening : null)
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([])
    mocks.prisma.bonusBoxOpening.create.mockImplementation(async ({ data }) => {
      storedOpening = { ...data, id: 'opening-1', promoCode: null }
      return storedOpening
    })
    mocks.prisma.bonusBoxOpening.update.mockImplementation(async ({ data }) => Object.assign(storedOpening, data))
    mocks.prisma.bonusBoxPrize.findMany.mockResolvedValue([reward])
    mocks.prisma.bonusBoxEvent.findMany.mockResolvedValue([])
    mocks.prisma.bonusBoxPrize.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxAttempt.findFirst.mockResolvedValue({ id: 'attempt-1', source: 'PAYMENT', sourceKey: 'paid:1' })
    mocks.prisma.bonusBoxAttempt.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxAttempt.count.mockResolvedValue(0)
    mocks.prisma.subscription.update.mockImplementation(async ({ data }) => Object.assign(subscription, data))
    mocks.prisma.subscription.findUniqueOrThrow.mockImplementation(async () => subscription)
    mocks.remnawave.getUser.mockResolvedValue({ response: { activeInternalSquads: [{ uuid: 'base' }, { uuid: 'paid-squad' }, { uuid: 'manual' }] } })
    mocks.remnawave.updateUser.mockResolvedValue({ response: {} })
  })

  afterEach(() => vi.useRealTimers())

  it('extends paid access and assigns chosen squads exactly once for the same spin', async () => {
    const result = await openBonusBox('user-1', spin)
    expect(result).toMatchObject({ remoteSynced: true, prize: { type: 'WHITELIST_DAYS', value: 7 } })
    expect(subscription).toMatchObject({
      whitelistAddonExpireAt: new Date(+now + 17 * day), whitelistAddonPaymentId: 'paid-1',
      whitelistAddonRewardSeconds: 7n * 86400n, expireAt: new Date(+now + 60 * day),
    })
    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(expect.objectContaining({ uuid: 'rw-1' }), {
      activeInternalSquads: ['base', 'manual', 'paid-squad', 'reward-squad'],
    })
    expect(storedOpening.prizeSnapshot).toMatchObject({ internalSquads: ['reward-squad'], previousInternalSquads: ['paid-squad'] })
    await openBonusBox('user-1', spin)
    expect(mocks.prisma.subscription.update).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.bonusBoxAttempt.updateMany).toHaveBeenCalledTimes(1)
  })

  it('keeps an awarded reward pending on remote failure, and retries without adding time again', async () => {
    mocks.remnawave.updateUser.mockRejectedValueOnce(new Error('remote unavailable'))
    expect(await openBonusBox('user-1', spin)).toMatchObject({ remoteSynced: false })
    // Editing the prize type later must not change what is retried.
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([{ ...storedOpening, syncAttempts: 1, prize: { type: 'TRAFFIC_GB', title: 'edited' } }])
    expect(await retryPendingBonusBoxSyncsForUser('user-1', { force: true })).toEqual({ attempted: 1, synced: 1 })
    expect(subscription.whitelistAddonExpireAt).toEqual(new Date(+now + 17 * day))
    expect(mocks.prisma.subscription.update).toHaveBeenCalledTimes(1)
    expect(mocks.remnawave.updateUser).toHaveBeenLastCalledWith(expect.anything(), {
      activeInternalSquads: ['base', 'manual', 'paid-squad', 'reward-squad'],
    })
  })

  it('does not restore refunded paid squads while retrying a reward', async () => {
    await openBonusBox('user-1', spin)
    Object.assign(subscription, { whitelistAddonInternalSquads: ['reward-squad'], whitelistAddonPaymentId: null })
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([{ ...storedOpening, syncAttempts: 1, prize: { type: 'WHITELIST_DAYS', title: 'Белые списки' } }])
    await retryPendingBonusBoxSyncsForUser('user-1', { force: true })
    expect(mocks.remnawave.updateUser).toHaveBeenLastCalledWith(expect.anything(), {
      activeInternalSquads: ['base', 'manual', 'reward-squad'],
    })
  })

  it('removes old expired squads when granting a fresh reward', async () => {
    subscription.whitelistAddonExpireAt = new Date(+now - day)
    await openBonusBox('user-1', spin)
    expect(subscription.whitelistAddonExpireAt).toEqual(new Date(+now + 7 * day))
    expect(mocks.remnawave.updateUser).toHaveBeenLastCalledWith(expect.anything(), {
      activeInternalSquads: ['base', 'manual', 'reward-squad'],
    })
  })

  it('does not consume an attempt for a whitelist prize without a subscription', async () => {
    mocks.prisma.user.findUnique.mockResolvedValue({ id: 'user-1', subscriptions: [] })
    mocks.prisma.bonusBoxAttempt.findFirst.mockResolvedValue({ id: 'welcome', source: 'MANUAL', sourceKey: 'welcome:test' })
    await expect(openBonusBox('user-1', spin)).rejects.toMatchObject({ code: 'NO_PRIZES' })
    expect(mocks.prisma.bonusBoxAttempt.updateMany).not.toHaveBeenCalled()
  })
})

function prizes() {
  return [
    prize('common', 'COMMON'),
    prize('rare', 'RARE'),
    prize('epic', 'EPIC'),
    prize('legendary', 'LEGENDARY'),
  ]
}

function prize(
  id: string,
  rarity: BonusBoxRarity,
  type: BonusBoxPrize['type'] = 'SUBSCRIPTION_DAYS',
  value = 1,
  weight = 10
): BonusBoxPrize {
  return {
    id,
    title: id,
    audience: 'ALL' as const,
    description: null,
    type,
    internalSquads: [],
    value,
    weight,
    rarity,
    isActive: true,
    maxWins: null,
    winsCount: 0,
    promoExpiresInDays: null,
    estimatedCostKopecks: 0,
    eventOnly: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  }
}

function history(rarities: BonusBoxRarity[]) {
  return rarities.map((rarity) => ({ prize: { rarity } }))
}

function ids(prizes: BonusBoxPrize[]) {
  return prizes.map((prize) => prize.id)
}

describe('next-purchase discount prize', () => {
  const future = new Date('2026-07-24T00:00:00.000Z')

  function setup(userExtra: Record<string, unknown>, audienceSub = true) {
    mocks.prisma.bonusBoxAttempt.findFirst.mockResolvedValue(
      audienceSub
        ? { id: 'attempt-1', source: 'PAYMENT', sourceKey: 'payment-1:1' }
        : { id: 'attempt-1', source: 'MANUAL', sourceKey: 'welcome:setting-1:1' }
    )
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      remnawaveUuid: audienceSub ? 'rw-1' : null,
      subscriptions: audienceSub
        ? [{
            id: 'sub-1',
            accessType: 'PAID',
            status: 'ACTIVE',
            expireAt: future,
            trafficLimitBytes: null,
            deviceLimit: 3,
            rewardDeviceSlots: 0,
            rewardDeviceExpireAt: null,
            plan: { extraDevicePriceKopecks: 0, unlimitedDevices: false },
          }]
        : [],
      ...userExtra,
    })
    mocks.prisma.payment.count.mockResolvedValue(audienceSub ? 1 : 0)
    mocks.prisma.bonusBoxPrize.findMany.mockResolvedValue([prize('discount', 'COMMON', 'NEXT_PURCHASE_DISCOUNT', 15)])
    mocks.prisma.bonusBoxPrize.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxAttempt.updateMany.mockResolvedValue({ count: 1 })
    mocks.prisma.bonusBoxOpening.create.mockResolvedValue({ id: 'opening-1', promoCode: null })
    mocks.prisma.bonusBoxOpening.findMany.mockResolvedValue([])
    mocks.prisma.bonusBoxAttempt.count.mockResolvedValue(1)
    mocks.prisma.user.updateMany.mockResolvedValue({ count: 1 })
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-24T12:00:00.000Z'))
    mocks.prisma.$transaction.mockImplementation(async (fn) => fn(mocks.prisma))
    mocks.prisma.bonusBoxSetting.findUnique.mockResolvedValue(null)
    mocks.prisma.bonusBoxOpening.findFirst.mockResolvedValue(null)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('grants the discount for 60 days inside the transaction', async () => {
    setup({ nextPurchaseDiscountPercent: 15, nextPurchaseDiscountExpiresAt: new Date('2026-08-23T12:00:00.000Z') })

    const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000021')

    expect(mocks.prisma.user.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'user-1' }),
      data: {
        nextPurchaseDiscountPercent: 15,
        nextPurchaseDiscountExpiresAt: new Date('2026-08-23T12:00:00.000Z'),
      },
    }))
    expect(result.activeDiscount).toEqual({
      percent: 15,
      expiresAt: '2026-08-23T12:00:00.000Z',
      text: 'Скидка 15% на следующее продление до 23.08.2026',
    })
  })

  it('shows the larger existing discount and its expiry instead of the won one', async () => {
    setup({ nextPurchaseDiscountPercent: 20, nextPurchaseDiscountExpiresAt: new Date('2026-07-10T09:00:00.000Z') })
    mocks.prisma.user.updateMany.mockResolvedValue({ count: 0 })

    const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000022')

    expect(result.activeDiscount).toMatchObject({ percent: 20, expiresAt: '2026-07-10T09:00:00.000Z' })
    expect(result.activeDiscount?.text).toBe('Скидка 20% на следующее продление до 10.07.2026')
  })

  it('uses purchase wording for a non-paying user', async () => {
    setup({ nextPurchaseDiscountPercent: 15, nextPurchaseDiscountExpiresAt: new Date('2026-08-23T12:00:00.000Z') }, false)

    const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000023')

    expect(result.activeDiscount?.text).toBe('Скидка 15% на покупку до 23.08.2026')
  })

  it('treats an expired stored discount as absent', async () => {
    setup({ nextPurchaseDiscountPercent: 20, nextPurchaseDiscountExpiresAt: new Date('2026-06-01T00:00:00.000Z') })

    const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000024')

    expect(result.activeDiscount).toBeNull()
  })

  it('renders a discount without expiry without a date', async () => {
    setup({ nextPurchaseDiscountPercent: 25, nextPurchaseDiscountExpiresAt: null })

    const result = await openBonusBox('user-1', '00000000-0000-4000-8000-000000000025')

    expect(result.activeDiscount).toEqual({ percent: 25, expiresAt: null, text: 'Скидка 25% на следующее продление' })
  })

  it('exposes the active discount in the overview', async () => {
    process.env.BONUS_BOX_WEEKLY_ENABLED = 'false'
    setup({ nextPurchaseDiscountPercent: 20, nextPurchaseDiscountExpiresAt: new Date('2026-07-10T09:00:00.000Z') })
    mocks.prisma.bonusBoxAttempt.findMany.mockResolvedValue([])
    mocks.prisma.bonusBoxEvent.findMany.mockResolvedValue([])
    mocks.prisma.promoCode.findMany.mockResolvedValue([])
    mocks.prisma.promoCodeMerge.findMany.mockResolvedValue([])
    mocks.prisma.bonusBoxSetting.findUnique.mockResolvedValue({
      pityEnabled: true,
      pityOpenings: 3,
      showBestRecentOpening: false,
      activePromoRewardsLimit: 0,
    })

    const overview = await getBonusBoxOverview('user-1')
    delete process.env.BONUS_BOX_WEEKLY_ENABLED

    expect(overview.activeDiscount?.text).toBe('Скидка 20% на следующее продление до 10.07.2026')
  })
})
