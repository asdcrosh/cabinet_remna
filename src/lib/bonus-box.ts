import { randomBytes, randomInt } from 'node:crypto'
import { Prisma, type BonusBoxPrize, type BonusBoxPrizeType, type BonusBoxRarity } from '@prisma/client'
import { prisma } from './prisma'
import { logError } from './logger'
import {
  hasRemnawaveUserReference,
  remnawave,
  remnawaveUserReference,
  type RemnawaveUserReference,
} from './remnawave'
import { gbToBytes } from './format'
import { cleanupExpiredBonusBoxPromoCodes } from './promo-code-cleanup'
import { syncCabinetPromoCodeToRemnashopBestEffort } from './remnashop-promo-sync'
import { getPromoMergeOverview, type PromoMergeSettings } from './promo-code-merge'
import { isFeatureEnabled } from './feature-flags'
import {
  activeEventForPrize,
  applyActiveEventWeights,
  getBonusBoxEngagement,
  runBonusBoxLifecycleNotifications,
} from './bonus-box-engagement'
import { notifyUser } from './notifications'
import { effectiveNextPurchaseDiscountPercent, grantNextPurchaseDiscount } from './user-discounts'
import { bonusBoxAudienceFor, prizeMatchesAudience, type BonusBoxAudience } from './bonus-box-audience'
import { getEffectiveReferralSettings } from './referral-settings'
import { withDistributedLock } from './distributed-lock'
import { buildWhitelistRewardGrant } from './whitelist-addon-rewards'
import { updateWhitelistSquads } from './whitelist-addon-squads'
import { isWhitelistAddonCurrentlyActive } from './whitelist-addon-policy'
import { activeRewardDeviceSlots, remnawaveDeviceLimitFor } from './reward-device-slots'
import {
  buildOpeningStreak,
  buildPityProgress,
  clamp,
  envBool,
  envInt,
  getCanOpenReason,
  getCurrentWeeklyBonusDate,
  getWeekKey,
  maskEmail,
  prizeValueLabel,
  scoreOpening,
  buildActiveDiscountView,
  type ActiveDiscountView,
} from './bonus-box-overview'

const DEFAULT_RUB_PER_ATTEMPT = 300
const DEFAULT_ATTEMPT_TTL_DAYS = 30
const DEFAULT_WEEKLY_DAY = 5
const DEFAULT_PROMO_EXPIRES_IN_DAYS = 7
const DEFAULT_PROMO_MERGE_COEFFICIENT = 70
const DEFAULT_PROMO_MERGE_CAP_PERCENT = 30
const DEFAULT_RARE_COOLDOWN_OPENINGS = 2
const DEFAULT_EPIC_COOLDOWN_OPENINGS = 8
const DEFAULT_LEGENDARY_COOLDOWN_OPENINGS = 30
const DEFAULT_EPIC_MIN_OPENINGS = 4
const DEFAULT_LEGENDARY_MIN_OPENINGS = 12
const DEFAULT_PITY_OPENINGS = 10
const DEFAULT_ACTIVE_PROMO_REWARDS_LIMIT = 3
const BONUS_BOX_SETTINGS_ID = 'default'
const ECONOMY_HISTORY_LIMIT = 80
const REEL_ITEM_COUNT = 88
const REEL_WINNING_BASE_INDEX = 72
const REEL_WINNING_SPREAD = 4
const WELCOME_ATTEMPT_PREFIX = 'welcome:'
const OPEN_TRANSACTION_ATTEMPTS = 3
export const BONUS_BOX_DISCOUNT_DAYS = 60

const RARITY_VISUAL_WEIGHT: Record<BonusBoxPublicPrize['rarity'], number> = {
  COMMON: 1,
  RARE: 0.46,
  EPIC: 0.2,
  LEGENDARY: 0.08,
}

const RARITY_SAME_PRIZE_GAP: Record<BonusBoxPublicPrize['rarity'], number> = {
  COMMON: 1,
  RARE: 4,
  EPIC: 8,
  LEGENDARY: 14,
}

const RARITY_PREMIUM_GAP: Record<BonusBoxPublicPrize['rarity'], number> = {
  COMMON: 0,
  RARE: 2,
  EPIC: 3,
  LEGENDARY: 5,
}

type BonusBoxTx = Prisma.TransactionClient

export type BonusBoxPublicPrize = {
  id: string
  title: string
  description: string | null
  type: BonusBoxPrizeType
  value: number
  weight: number
  rarity: 'COMMON' | 'RARE' | 'EPIC' | 'LEGENDARY'
  chance: number
  // В старых снимках открытий аудитории нет.
  audience?: BonusBoxPrize['audience']
}

export type BonusBoxOpeningResult = {
  id: string
  prize: BonusBoxPublicPrize
  reel: BonusBoxPublicPrize[]
  winningIndex: number
  stopOffsetRatio: number
  promoCode: string | null
  promoCodeExpiresAt: string | null
  remainingAttempts: number
  remoteSynced: boolean
  activeDiscount: ActiveDiscountView | null
}

export type BonusBoxSettings = {
  pityEnabled: boolean
  pityOpenings: number
  showBestRecentOpening: boolean
  activePromoRewardsLimit: number
  promoMergeEnabled: boolean
  promoMergeCoefficient: number
  promoMergeCapPercent: number
  weeklyReminderEnabled: boolean
}

export class BonusBoxError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code = 'BONUS_BOX_ERROR'
  ) {
    super(message)
    this.name = 'BonusBoxError'
  }
}

const openingReplaySelect = Prisma.validator<Prisma.BonusBoxOpeningSelect>()({
  id: true,
  reelSnapshot: true,
  winningIndex: true,
  stopOffsetRatio: true,
  remoteSynced: true,
  audience: true,
  prize: { select: { type: true } },
  promoCode: {
    select: {
      code: true,
      expiresAt: true,
    },
  },
})

type BonusBoxOpeningReplay = Prisma.BonusBoxOpeningGetPayload<{
  select: typeof openingReplaySelect
}>

function parseOpeningReel(value: Prisma.JsonValue | null): BonusBoxPublicPrize[] | null {
  if (!Array.isArray(value) || value.length === 0) return null

  const validTypes = new Set([
    'WHITELIST_DAYS',
    'SUBSCRIPTION_DAYS',
    'TRAFFIC_GB',
    'PROMO_CODE_PERCENT',
    'BONUS_ATTEMPTS',
    'NO_PRIZE',
    'NEXT_PURCHASE_DISCOUNT',
    'DEVICE_SLOT_DAYS',
  ])
  const validRarities = new Set(['COMMON', 'RARE', 'EPIC', 'LEGENDARY'])
  const valid = value.every((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false
    const prize = item as Record<string, unknown>
    return typeof prize.id === 'string'
      && typeof prize.title === 'string'
      && (prize.description === null || typeof prize.description === 'string')
      && typeof prize.type === 'string'
      && validTypes.has(prize.type)
      && typeof prize.value === 'number'
      && typeof prize.weight === 'number'
      && typeof prize.rarity === 'string'
      && validRarities.has(prize.rarity)
      && typeof prize.chance === 'number'
  })

  return valid ? value as unknown as BonusBoxPublicPrize[] : null
}

async function findOpeningBySpinId(
  userId: string,
  spinId: string,
  tx: Pick<BonusBoxTx, 'bonusBoxOpening'> = prisma
): Promise<BonusBoxOpeningReplay | null> {
  return tx.bonusBoxOpening.findFirst({
    where: { userId, spinId },
    select: openingReplaySelect,
  })
}

async function replayOpeningResult(
  userId: string,
  opening: BonusBoxOpeningReplay
): Promise<BonusBoxOpeningResult> {
  const reel = parseOpeningReel(opening.reelSnapshot)
  const winningIndex = opening.winningIndex
  const stopOffsetRatio = opening.stopOffsetRatio
  if (
    !reel
    || winningIndex == null
    || winningIndex < 0
    || winningIndex >= reel.length
    || stopOffsetRatio == null
  ) {
    throw new BonusBoxError(
      'Не удалось восстановить результат открытия',
      500,
      'INVALID_OPENING_SNAPSHOT'
    )
  }

  return {
    id: opening.id,
    prize: reel[winningIndex]!,
    reel,
    winningIndex,
    stopOffsetRatio,
    promoCode: opening.promoCode?.code ?? null,
    promoCodeExpiresAt: opening.promoCode?.expiresAt?.toISOString() ?? null,
    remainingAttempts: await countAvailableAttempts(userId),
    remoteSynced: opening.remoteSynced,
    activeDiscount:
      reel[winningIndex]!.type === 'NEXT_PURCHASE_DISCOUNT'
        ? await readActiveDiscount(prisma, userId, new Date(), opening.audience)
        : null,
  }
}

// Действующая скидка из рулетки с текстом по аудитории пользователя («продление» или «покупку»).
export async function getActiveDiscountView(userId: string, now: Date = new Date()) {
  const { audience } = await loadBonusBoxPrizeContext(prisma, userId, now)
  return readActiveDiscount(prisma, userId, now, audience)
}

// Фактическая скидка пользователя: может быть больше выигранной, просроченная не показывается.
async function readActiveDiscount(
  db: Pick<BonusBoxTx, 'user'>,
  userId: string,
  now: Date,
  audience: string | null | undefined
): Promise<ActiveDiscountView | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { nextPurchaseDiscountPercent: true, nextPurchaseDiscountExpiresAt: true },
  })
  if (!user) return null
  const percent = effectiveNextPurchaseDiscountPercent(user, now)
  if (percent <= 0) return null
  return buildActiveDiscountView({ percent, expiresAt: user.nextPurchaseDiscountExpiresAt ?? null }, audience)
}

function isRetryableOpenConflict(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError
    && (error.code === 'P2002' || error.code === 'P2034')
}

export function getBonusBoxConfig() {
  return {
    enabled: envBool('BONUS_BOX_ENABLED', true),
    rubPerAttempt: envInt('BONUS_BOX_RUB_PER_ATTEMPT', DEFAULT_RUB_PER_ATTEMPT, 1, 1_000_000),
    minAttemptsPerPayment: envInt('BONUS_BOX_MIN_ATTEMPTS_PER_PAYMENT', 1, 0, 100),
    maxAttemptsPerPayment: envInt('BONUS_BOX_MAX_ATTEMPTS_PER_PAYMENT', 10, 1, 100),
    attemptTtlDays: envInt('BONUS_BOX_ATTEMPT_TTL_DAYS', DEFAULT_ATTEMPT_TTL_DAYS, 0, 3650),
    weeklyEnabled: envBool('BONUS_BOX_WEEKLY_ENABLED', true),
    weeklyDay: envInt('BONUS_BOX_WEEKLY_DAY', DEFAULT_WEEKLY_DAY, 0, 6),
    weeklyAttempts: envInt('BONUS_BOX_WEEKLY_ATTEMPTS', 1, 0, 20),
    weeklyMaxBalance: envInt('BONUS_BOX_WEEKLY_MAX_BALANCE', 3, 0, 100),
    referrerAttempts: envInt('BONUS_BOX_REFERRER_ATTEMPTS', 2, 0, 100),
    referredAttempts: envInt('BONUS_BOX_REFERRED_ATTEMPTS', 1, 0, 100),
    promoExpiresInDays: envInt('BONUS_BOX_PROMO_EXPIRES_IN_DAYS', DEFAULT_PROMO_EXPIRES_IN_DAYS, 1, 365),
    economyGuardEnabled: envBool('BONUS_BOX_ECONOMY_GUARD_ENABLED', true),
    rareCooldownOpenings: envInt('BONUS_BOX_RARE_COOLDOWN_OPENINGS', DEFAULT_RARE_COOLDOWN_OPENINGS, 0, 1000),
    epicCooldownOpenings: envInt('BONUS_BOX_EPIC_COOLDOWN_OPENINGS', DEFAULT_EPIC_COOLDOWN_OPENINGS, 0, 1000),
    legendaryCooldownOpenings: envInt('BONUS_BOX_LEGENDARY_COOLDOWN_OPENINGS', DEFAULT_LEGENDARY_COOLDOWN_OPENINGS, 0, 1000),
    epicMinOpenings: envInt('BONUS_BOX_EPIC_MIN_OPENINGS', DEFAULT_EPIC_MIN_OPENINGS, 0, 1000),
    legendaryMinOpenings: envInt('BONUS_BOX_LEGENDARY_MIN_OPENINGS', DEFAULT_LEGENDARY_MIN_OPENINGS, 0, 1000),
    pityEnabled: envBool('BONUS_BOX_PITY_ENABLED', true),
    pityOpenings: envInt('BONUS_BOX_PITY_OPENINGS', DEFAULT_PITY_OPENINGS, 2, 100),
    showBestRecentOpening: envBool('BONUS_BOX_SHOW_BEST_RECENT_OPENING', true),
    activePromoRewardsLimit: envInt('BONUS_BOX_ACTIVE_PROMO_REWARDS_LIMIT', DEFAULT_ACTIVE_PROMO_REWARDS_LIMIT, 0, 12),
    promoMergeEnabled: envBool('BONUS_BOX_PROMO_MERGE_ENABLED', true),
    promoMergeCoefficient: envInt('BONUS_BOX_PROMO_MERGE_COEFFICIENT', DEFAULT_PROMO_MERGE_COEFFICIENT, 10, 100),
    promoMergeCapPercent: envInt('BONUS_BOX_PROMO_MERGE_CAP_PERCENT', DEFAULT_PROMO_MERGE_CAP_PERCENT, 5, 99),
  }
}

export async function getBonusBoxSettings(
  tx: Pick<BonusBoxTx, 'bonusBoxSetting'> = prisma
): Promise<BonusBoxSettings> {
  const config = getBonusBoxConfig()
  const settings = await tx.bonusBoxSetting.findUnique({
    where: { id: BONUS_BOX_SETTINGS_ID },
  })

  return {
    pityEnabled: settings?.pityEnabled ?? config.pityEnabled,
    pityOpenings: clamp(settings?.pityOpenings ?? config.pityOpenings, 2, 100),
    showBestRecentOpening: settings?.showBestRecentOpening ?? config.showBestRecentOpening,
    activePromoRewardsLimit: clamp(
      settings?.activePromoRewardsLimit ?? config.activePromoRewardsLimit,
      0,
      12
    ),
    promoMergeEnabled: settings?.promoMergeEnabled ?? config.promoMergeEnabled,
    promoMergeCoefficient: clamp(settings?.promoMergeCoefficient ?? config.promoMergeCoefficient, 10, 100),
    promoMergeCapPercent: clamp(settings?.promoMergeCapPercent ?? config.promoMergeCapPercent, 5, 99),
    weeklyReminderEnabled: settings?.weeklyReminderEnabled ?? true,
  }
}

export async function updateBonusBoxSettings(input: BonusBoxSettings) {
  return prisma.bonusBoxSetting.upsert({
    where: { id: BONUS_BOX_SETTINGS_ID },
    create: {
      id: BONUS_BOX_SETTINGS_ID,
      pityEnabled: input.pityEnabled,
      pityOpenings: clamp(input.pityOpenings, 2, 100),
      showBestRecentOpening: input.showBestRecentOpening,
      activePromoRewardsLimit: clamp(input.activePromoRewardsLimit, 0, 12),
      promoMergeEnabled: input.promoMergeEnabled,
      promoMergeCoefficient: clamp(input.promoMergeCoefficient, 10, 100),
      promoMergeCapPercent: clamp(input.promoMergeCapPercent, 5, 99),
      weeklyReminderEnabled: input.weeklyReminderEnabled,
    },
    update: {
      pityEnabled: input.pityEnabled,
      pityOpenings: clamp(input.pityOpenings, 2, 100),
      showBestRecentOpening: input.showBestRecentOpening,
      activePromoRewardsLimit: clamp(input.activePromoRewardsLimit, 0, 12),
      promoMergeEnabled: input.promoMergeEnabled,
      promoMergeCoefficient: clamp(input.promoMergeCoefficient, 10, 100),
      promoMergeCapPercent: clamp(input.promoMergeCapPercent, 5, 99),
      weeklyReminderEnabled: input.weeklyReminderEnabled,
    },
  })
}

export function promoMergeSettingsFrom(
  config: Pick<BonusBoxSettings, 'promoMergeEnabled' | 'promoMergeCoefficient' | 'promoMergeCapPercent'> & {
    promoExpiresInDays: number
    enabled?: boolean
  }
): PromoMergeSettings {
  return {
    enabled: config.promoMergeEnabled && config.enabled !== false,
    coefficientPercent: config.promoMergeCoefficient,
    capPercent: config.promoMergeCapPercent,
    ttlDays: config.promoExpiresInDays,
  }
}

export async function getPromoMergeSettings() {
  return promoMergeSettingsFrom(await getBonusBoxRuntimeConfig())
}

async function getBonusBoxRuntimeConfig() {
  const config = getBonusBoxConfig()
  const [settings, referralSettings, enabled] = await Promise.all([
    getBonusBoxSettings(),
    getEffectiveReferralSettings(),
    isFeatureEnabled('bonusBox'),
  ])
  return {
    ...config,
    ...settings,
    referrerAttempts: referralSettings.referrerAttempts,
    referredAttempts: referralSettings.referredAttempts,
    enabled,
  }
}

export async function getBonusBoxOverview(userId: string) {
  const [engagement] = await Promise.all([
    getBonusBoxEngagement(userId),
    grantWeeklyBonusBoxAttempts(userId),
    cleanupExpiredBonusBoxPromoCodes(),
  ])

  const now = new Date()
  const config = await getBonusBoxRuntimeConfig()
  const [attempts, prizeRows, openings, activePromoRewards, bestRecentOpening, activeEvents, promoMerge] = await Promise.all([
    prisma.bonusBoxAttempt.findMany({
      where: {
        userId,
        usedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true, source: true, sourceKey: true, expiresAt: true, createdAt: true },
    }),
    getPrizeRows(prisma),
    prisma.bonusBoxOpening.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: ECONOMY_HISTORY_LIMIT,
      include: { prize: true, promoCode: true },
    }),
    getActivePromoRewards(userId, config.activePromoRewardsLimit, now),
    config.showBestRecentOpening ? getBestRecentOpening(now) : Promise.resolve(null),
    prisma.bonusBoxEvent.findMany({
      where: {
        isActive: true,
        startsAt: { lte: now },
        endsAt: { gt: now },
      },
      select: { id: true, prizeIds: true, weightMultiplier: true },
    }),
    getPromoMergeOverview(userId, promoMergeSettingsFrom(config), now),
  ])
  const prizeContext = await loadBonusBoxPrizeContext(prisma, userId, now)
  const hasActiveSubscription = prizeContext.hasActiveSubscription
  const activeDiscount = await readActiveDiscount(prisma, userId, now, prizeContext.audience)
  const eventPrizeIds = new Set(activeEvents.flatMap((event) => event.prizeIds))
  const eligiblePrizeRows = applyActiveEventWeights(
    prizeRows
      .filter((prize) => !prize.eventOnly || eventPrizeIds.has(prize.id))
      .filter((prize) => isPrizeApplicable(prize, prizeContext)),
    activeEvents
  )
  const prizes = publicPrizesWithChances(eligiblePrizeRows, eligiblePrizeRows)
  const welcomeAttemptsCount = attempts.filter(isWelcomeBonusAttempt).length
  await runBonusBoxLifecycleNotifications(userId)

  return {
    config,
    hasActiveSubscription,
    activeDiscount,
    attempts: attempts.map((attempt) => ({
      ...attempt,
      expiresAt: attempt.expiresAt?.toISOString() ?? null,
      createdAt: attempt.createdAt.toISOString(),
    })),
    attemptsCount: attempts.length,
    welcomeAttemptsCount,
    canOpenReason: getCanOpenReason({
      enabled: config.enabled,
      attemptsCount: attempts.length,
      configuredPrizesCount: prizeRows.length,
      eligiblePrizesCount: eligiblePrizeRows.length,
      hasActiveSubscription,
      welcomeAttemptsCount,
    }),
    pityProgress: buildPityProgress(openings, config),
    openingStreak: buildOpeningStreak(openings.length),
    bestRecentOpening,
    activePromoRewards,
    promoMerge,
    missions: engagement.missions,
    events: engagement.events,
    prizes,
    openings: openings.slice(0, 12).map((opening) => ({
      id: opening.id,
      createdAt: opening.createdAt.toISOString(),
      prize: publicPrizeFromPrize(opening.prize, 0),
      promoCode: opening.promoCode?.code ?? null,
      promoCodeExpiresAt: opening.promoCode?.expiresAt?.toISOString() ?? null,
      remoteSynced: opening.remoteSynced,
    })),
  }
}

export async function grantPaymentBonusBoxAttempts(paymentId: string) {
  const config = getBonusBoxConfig()
  if (!await isFeatureEnabled('bonusBox')) return { granted: 0 }

  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: {
      id: true,
      userId: true,
      amountKopecks: true,
      status: true,
      subscriptionProvisionedAt: true,
    },
  })

  if (!payment || payment.status !== 'SUCCEEDED' || !payment.subscriptionProvisionedAt) {
    return { granted: 0, reason: 'payment_not_provisioned' as const }
  }
  if (payment.amountKopecks <= 0) return { granted: 0, reason: 'free_payment' as const }

  const rawAttempts = Math.floor(payment.amountKopecks / 100 / config.rubPerAttempt)
  const attemptsCount = clamp(
    Math.max(config.minAttemptsPerPayment, rawAttempts),
    0,
    config.maxAttemptsPerPayment
  )
  if (attemptsCount <= 0) return { granted: 0 }

  const result = await prisma.bonusBoxAttempt.createMany({
    data: makeAttempts({
      userId: payment.userId,
      source: 'PAYMENT',
      sourceKeyPrefix: payment.id,
      attemptsCount,
    }),
    skipDuplicates: true,
  })

  return { granted: result.count }
}

export async function grantReferralBonusBoxAttemptsForPayment(paymentId: string) {
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: { userId: true },
  })
  if (!payment) return { granted: 0 }

  const reward = await prisma.referralReward.findUnique({
    where: { referredUserId: payment.userId },
    select: { id: true },
  })
  if (!reward) return { granted: 0 }

  return grantReferralBonusBoxAttemptsForReward(reward.id)
}

export async function grantReferralBonusBoxAttemptsForReward(rewardId: string) {
  const [bonusBoxEnabled, referralsEnabled, reward] = await Promise.all([
    isFeatureEnabled('bonusBox'),
    isFeatureEnabled('referrals'),
    prisma.referralReward.findUnique({
      where: { id: rewardId },
      select: {
        id: true,
        referrerId: true,
        referredUserId: true,
        referrerAttempts: true,
        referredAttempts: true,
      },
    }),
  ])
  if (!bonusBoxEnabled || !referralsEnabled || !reward) return { granted: 0 }

  const rows = [
    ...makeAttempts({
      userId: reward.referrerId,
      source: 'REFERRAL',
      sourceKeyPrefix: `referrer:${reward.id}`,
      attemptsCount: reward.referrerAttempts,
    }),
    ...makeAttempts({
      userId: reward.referredUserId,
      source: 'REFERRAL',
      sourceKeyPrefix: `referred:${reward.id}`,
      attemptsCount: reward.referredAttempts,
    }),
  ]

  if (rows.length === 0) return { granted: 0 }
  const result = await prisma.bonusBoxAttempt.createMany({ data: rows, skipDuplicates: true })
  return { granted: result.count }
}

export async function grantManualBonusBoxAttempts(input: {
  userId: string
  adminId: string
  attemptsCount: number
}) {
  if (!await isFeatureEnabled('bonusBox')) {
    throw new BonusBoxError('Подарочный бокс сейчас недоступен', 403, 'BONUS_BOX_DISABLED')
  }

  const attemptsCount = clamp(input.attemptsCount, 1, 100)
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { id: true },
  })
  if (!user) {
    throw new BonusBoxError('Пользователь не найден', 404, 'USER_NOT_FOUND')
  }

  const sourceKeyPrefix = `admin:${input.adminId}:${Date.now()}:${randomBytes(4).toString('hex')}`
  const result = await prisma.bonusBoxAttempt.createMany({
    data: makeAttempts({
      userId: input.userId,
      source: 'MANUAL',
      sourceKeyPrefix,
      attemptsCount,
    }),
    skipDuplicates: true,
  })

  return {
    granted: result.count,
    attemptsCount: await countAvailableAttempts(input.userId),
  }
}

export async function grantManualBonusBoxAttemptsBulk(input: {
  audience: 'ALL' | 'SELECTED'
  userIds?: string[]
  adminId: string
  attemptsCount: number
  operationId: string
}) {
  if (!await isFeatureEnabled('bonusBox')) {
    throw new BonusBoxError('Подарочный бокс сейчас недоступен', 403, 'BONUS_BOX_DISABLED')
  }

  const attemptsCount = clamp(input.attemptsCount, 1, 100)
  const requestedUserIds = [...new Set(input.userIds ?? [])]
  const recipients = await prisma.user.findMany({
    where: {
      role: 'USER',
      ...(input.audience === 'SELECTED' ? { id: { in: requestedUserIds } } : {}),
    },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  })

  if (recipients.length === 0) {
    throw new BonusBoxError(
      input.audience === 'ALL' ? 'Нет пользователей для начисления' : 'Не выбраны подходящие пользователи',
      400,
      'BONUS_RECIPIENTS_NOT_FOUND'
    )
  }

  const sourceKeyPrefix = `admin:${input.adminId}:batch:${input.operationId}`
  const processedRecipients = await prisma.bonusBoxAttempt.groupBy({
    by: ['userId'],
    where: {
      userId: { in: recipients.map((recipient) => recipient.id) },
      source: 'MANUAL',
      sourceKey: { startsWith: `${sourceKeyPrefix}:` },
    },
  })
  const processedUserIds = new Set(processedRecipients.map((recipient) => recipient.userId))
  const pendingRecipients = recipients.filter((recipient) => !processedUserIds.has(recipient.id))
  const grantedUserIds: string[] = []
  let attemptsGranted = 0

  for (let offset = 0; offset < pendingRecipients.length; offset += 50) {
    const chunk = pendingRecipients.slice(offset, offset + 50)
    const rows = chunk.flatMap((recipient) =>
      makeAttempts({
        userId: recipient.id,
        source: 'MANUAL',
        sourceKeyPrefix: `${sourceKeyPrefix}:${recipient.id}`,
        attemptsCount,
      })
    )
    const result = await prisma.bonusBoxAttempt.createMany({
      data: rows,
      skipDuplicates: true,
    })

    attemptsGranted += result.count
    if (result.count === rows.length) {
      grantedUserIds.push(...chunk.map((recipient) => recipient.id))
    }
  }

  return {
    recipientsCount: recipients.length,
    recipientsGranted: grantedUserIds.length,
    attemptsGranted,
    attemptsPerUser: attemptsCount,
    grantedUserIds,
    alreadyProcessed: pendingRecipients.length === 0,
  }
}

export async function grantWeeklyBonusBoxAttempts(userId: string) {
  const config = getBonusBoxConfig()
  if (!await isFeatureEnabled('bonusBox') || !config.weeklyEnabled || config.weeklyAttempts <= 0) return { granted: 0 }

  const now = new Date()
  const weeklyBonusDate = getCurrentWeeklyBonusDate(now, config.weeklyDay)

  const vpnAccess = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      remnawaveId: true,
      remnawaveUuid: true,
      remnawaveUsername: true,
      subscriptions: {
        where: {
          status: { in: ['ACTIVE', 'LIMITED'] },
          expireAt: { gt: now },
        },
        select: { id: true },
        take: 1,
      },
    },
  })
  if (!vpnAccess || !hasRemnawaveUserReference(vpnAccess) || vpnAccess.subscriptions.length === 0) {
    return { granted: 0, reason: 'no_active_subscription' as const }
  }

  let remainingWeeklySlots = Number.POSITIVE_INFINITY
  if (config.weeklyMaxBalance > 0) {
    const weeklyBalance = await prisma.bonusBoxAttempt.count({
      where: {
        userId,
        source: 'WEEKLY',
        usedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    })
    if (weeklyBalance >= config.weeklyMaxBalance) {
      return { granted: 0, reason: 'weekly_balance_limit' as const }
    }
    remainingWeeklySlots = config.weeklyMaxBalance - weeklyBalance
  }

  const weekKey = getWeekKey(weeklyBonusDate)
  const attemptsCount =
    config.weeklyMaxBalance > 0
      ? Math.min(config.weeklyAttempts, remainingWeeklySlots)
      : config.weeklyAttempts

  const result = await prisma.bonusBoxAttempt.createMany({
    data: makeAttempts({
      userId,
      source: 'WEEKLY',
      sourceKeyPrefix: weekKey,
      attemptsCount,
    }),
    skipDuplicates: true,
  })

  return { granted: result.count }
}

export async function openBonusBox(userId: string, spinId: string): Promise<BonusBoxOpeningResult> {
  const locked = await withDistributedLock(`payment-provisioning:${userId}`, () => openBonusBoxLocked(userId, spinId))
  if (!locked.acquired) throw new BonusBoxError('Подписка обновляется. Повторите открытие позже.', 409, 'SUBSCRIPTION_BUSY')
  return locked.value
}

async function openBonusBoxLocked(userId: string, spinId: string): Promise<BonusBoxOpeningResult> {
  const completedOpening = await findOpeningBySpinId(userId, spinId)
  if (completedOpening) return replayOpeningResult(userId, completedOpening)

  const config = await getBonusBoxRuntimeConfig()
  if (!config.enabled) {
    throw new BonusBoxError('Подарочный бокс сейчас недоступен', 403, 'BONUS_BOX_DISABLED')
  }

  const now = new Date()
  let txResult:
    | { kind: 'existing'; opening: BonusBoxOpeningReplay }
    | {
        kind: 'created'
        openingId: string
        prize: BonusBoxPublicPrize
        reel: BonusBoxPublicPrize[]
        winningIndex: number
        stopOffsetRatio: number
        promoCodeId: string | null
        promoCode: string | null
        promoCodeExpiresAt: string | null
        activeDiscount: ActiveDiscountView | null
        remoteUpdate:
          | ({ type: 'WHITELIST_DAYS'; subscriptionId: string; previousInternalSquads: string[] } & { reference: RemnawaveUserReference })
          | ({ type: 'SUBSCRIPTION_DAYS'; subscriptionId: string; expireAt: Date } & { reference: RemnawaveUserReference })
          | ({ type: 'TRAFFIC_GB'; subscriptionId: string; trafficLimitBytes: bigint } & { reference: RemnawaveUserReference })
          | ({ type: 'DEVICE_SLOT_DAYS'; subscriptionId: string; hwidDeviceLimit: number } & { reference: RemnawaveUserReference })
          | null
      }
    | undefined

  const openInTransaction = () => prisma.$transaction(
    async (tx) => {
      const existingOpening = await findOpeningBySpinId(userId, spinId, tx)
      if (existingOpening) {
        return { kind: 'existing' as const, opening: existingOpening }
      }

      const user = await tx.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          remnawaveId: true,
          remnawaveUuid: true,
          remnawaveUsername: true,
          subscriptions: {
            where: {
              status: { in: ['ACTIVE', 'LIMITED'] },
              expireAt: { gt: now },
            },
            orderBy: { expireAt: 'desc' },
            take: 1,
          },
        },
      })
      const subscription = user?.subscriptions[0]
      if (!user) {
        throw new BonusBoxError('Пользователь не найден', 404, 'USER_NOT_FOUND')
      }
      const prizeContext = await loadBonusBoxPrizeContext(tx, userId, now)
      const hasActiveSubscription = prizeContext.hasActiveSubscription

      const attempt = await tx.bonusBoxAttempt.findFirst({
        where: {
          userId,
          usedAt: null,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          ...(hasActiveSubscription
            ? {}
            : { source: 'MANUAL' as const, sourceKey: { startsWith: WELCOME_ATTEMPT_PREFIX } }),
        },
        orderBy: { createdAt: 'asc' },
      })
      if (!attempt) {
        throw new BonusBoxError(
          hasActiveSubscription ? 'Нет доступных открытий' : 'Нет приветственных открытий без подписки',
          409,
          'NO_ATTEMPTS'
        )
      }
      const isWelcomeAttempt = isWelcomeBonusAttempt(attempt)
      if (!hasActiveSubscription && !isWelcomeAttempt) {
        throw new BonusBoxError('Нужна активная VPN-подписка', 403, 'NO_ACTIVE_SUBSCRIPTION')
      }

      const prizes = await tx.bonusBoxPrize.findMany({
        where: {
          isActive: true,
          weight: { gt: 0 },
        },
        orderBy: { createdAt: 'asc' },
      })
      const activeEvents = await tx.bonusBoxEvent.findMany({
        where: {
          isActive: true,
          startsAt: { lte: now },
          endsAt: { gt: now },
        },
        select: { id: true, prizeIds: true, weightMultiplier: true },
      })
      const eventPrizeIds = new Set(activeEvents.flatMap((event) => event.prizeIds))
      const eligiblePrizes = applyActiveEventWeights(
        prizes
        .filter((prize) => !prize.eventOnly || eventPrizeIds.has(prize.id))
        .filter((prize) => prize.maxWins == null || prize.winsCount < prize.maxWins)
        .filter((prize) => isPrizeApplicable(prize, prizeContext)),
        activeEvents
      )
      if (eligiblePrizes.length === 0) {
        throw new BonusBoxError(
          prizes.length === 0
            ? 'Администратор ещё не настроил подарки'
            : 'Для текущего тарифа пока нет подходящих подарков',
          409,
          'NO_PRIZES'
        )
      }

      const claimedAttempt = await tx.bonusBoxAttempt.updateMany({
        where: { id: attempt.id, usedAt: null },
        data: { usedAt: now },
      })
      if (claimedAttempt.count !== 1) {
        throw new BonusBoxError('Открытие уже использовано', 409, 'ATTEMPT_ALREADY_USED')
      }

      const recentOpenings = await tx.bonusBoxOpening.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: ECONOMY_HISTORY_LIMIT,
        select: { prize: { select: { rarity: true } } },
      })
      const guardedPrizes = applyBonusBoxEconomyGuard(eligiblePrizes, recentOpenings, config)
      const pityProgress = buildPityProgress(recentOpenings, config)
      const guaranteedPrizes =
        pityProgress.guaranteedNext
          ? eligiblePrizes.filter((item) => rarityRank(item.rarity) >= 1)
          : []
      const selectionPool = guaranteedPrizes.length > 0 ? guaranteedPrizes : guardedPrizes
      const prize = pickWeightedPrize(selectionPool)
      const selectionWeight = selectionPool.reduce((sum, item) => sum + item.weight, 0)
      const expectedChance = selectionWeight > 0 ? prize.weight / selectionWeight : 0
      const expectedDistribution = selectionPool.map((item) => ({
        prizeId: item.id,
        title: item.title,
        probability: selectionWeight > 0 ? item.weight / selectionWeight : 0,
      }))
      const eligiblePublicPrizes = publicPrizesWithChances(eligiblePrizes, eligiblePrizes)
      const publicPrize = publicPrizeFromPrize(
        prize,
        chanceForPrize(prize, eligiblePublicPrizes)
      )
      const reel = buildReel(
        eligiblePublicPrizes.length > 0 ? eligiblePublicPrizes : [publicPrize],
        publicPrize
      )
      const claimedPrize = await tx.bonusBoxPrize.updateMany({
        where: {
          id: prize.id,
          isActive: true,
          weight: { gt: 0 },
          OR: [{ maxWins: null }, { winsCount: { lt: prize.maxWins ?? 0 } }],
        },
        data: { winsCount: { increment: 1 } },
      })
      if (claimedPrize.count === 0) {
        throw new BonusBoxError('Подарок уже разобрали, попробуйте ещё раз', 409, 'PRIZE_LIMIT_REACHED')
      }

      const application = await applyPrizeInTransaction(tx, {
        userId,
        subscription,
        prize,
        config,
        now,
      })
      const activeDiscount = prize.type === 'NEXT_PURCHASE_DISCOUNT'
        ? await readActiveDiscount(tx, userId, now, prizeContext.audience)
        : null

      const opening = await tx.bonusBoxOpening.create({
        data: {
          userId,
          spinId,
          attemptId: attempt.id,
          prizeId: prize.id,
          prizeSnapshot: {
            ...makePrizeSnapshot(prize),
            ...(application.remoteUpdate?.type === 'WHITELIST_DAYS'
              ? { previousInternalSquads: application.remoteUpdate.previousInternalSquads } : {}),
          },
          reelSnapshot: reel.items,
          winningIndex: reel.winningIndex,
          stopOffsetRatio: reel.stopOffsetRatio,
          awardedSubscriptionId: application.subscriptionId,
          promoCodeId: application.promoCodeId,
          remoteSynced: !application.remoteUpdate,
          expectedChance,
          expectedDistribution,
          audience: prizeContext.audience,
          seasonalEventId: activeEventForPrize(prize.id, activeEvents),
        },
        include: { promoCode: true },
      })

      return {
        kind: 'created' as const,
        openingId: opening.id,
        prize: publicPrize,
        reel: reel.items,
        winningIndex: reel.winningIndex,
        stopOffsetRatio: reel.stopOffsetRatio,
        promoCodeId: application.promoCodeId,
        promoCode: opening.promoCode?.code ?? null,
        promoCodeExpiresAt: opening.promoCode?.expiresAt?.toISOString() ?? null,
        activeDiscount,
        remoteUpdate:
          application.remoteUpdate
            ? { ...application.remoteUpdate, reference: remnawaveUserReference(user) }
            : null,
      }
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
  )

  for (let transactionAttempt = 0; transactionAttempt < OPEN_TRANSACTION_ATTEMPTS; transactionAttempt++) {
    try {
      txResult = await openInTransaction()
      break
    } catch (error) {
      if (!isRetryableOpenConflict(error)) throw error

      const existingOpening = await findOpeningBySpinId(userId, spinId)
      if (existingOpening) return replayOpeningResult(userId, existingOpening)
      if (transactionAttempt === OPEN_TRANSACTION_ATTEMPTS - 1) throw error
    }
  }

  if (!txResult) {
    throw new BonusBoxError('Не удалось завершить открытие', 500, 'OPEN_TRANSACTION_FAILED')
  }
  if (txResult.kind === 'existing') {
    return replayOpeningResult(userId, txResult.opening)
  }

  let remoteSynced = true
  if (txResult.remoteUpdate) {
    remoteSynced = await syncPrizeToRemnawave(txResult.remoteUpdate)
    await updateBonusBoxSyncState(txResult.openingId, remoteSynced, 1)
  }
  if (txResult.promoCodeId) {
    await syncCabinetPromoCodeToRemnashopBestEffort(txResult.promoCodeId)
  }

  const remainingAttempts = await countAvailableAttempts(userId)

  return {
    id: txResult.openingId,
    prize: txResult.prize,
    reel: txResult.reel,
    winningIndex: txResult.winningIndex,
    stopOffsetRatio: txResult.stopOffsetRatio,
    promoCode: txResult.promoCode,
    promoCodeExpiresAt: txResult.promoCodeExpiresAt,
    remainingAttempts,
    remoteSynced,
    activeDiscount: txResult.activeDiscount,
  }
}

function isWelcomeBonusAttempt(attempt: { source: string; sourceKey: string }) {
  return attempt.source === 'MANUAL' && attempt.sourceKey.startsWith(WELCOME_ATTEMPT_PREFIX)
}

export type BonusBoxPrizeContext = {
  audience: BonusBoxAudience
  hasActiveSubscription: boolean
  trafficLimitBytes: bigint | null
  deviceSlotAvailable: boolean
}

// Единый контекст для барабана и розыгрыша: работает и с транзакцией, и с prisma.
export async function loadBonusBoxPrizeContext(
  db: Pick<BonusBoxTx, 'user' | 'payment'>,
  userId: string,
  now: Date
): Promise<BonusBoxPrizeContext> {
  const [user, paidCount] = await Promise.all([
    db.user.findUnique({
      where: { id: userId },
      select: {
        remnawaveId: true,
        remnawaveUuid: true,
        remnawaveUsername: true,
        subscriptions: {
          where: {
            status: { in: ['ACTIVE', 'LIMITED'] },
            expireAt: { gt: now },
          },
          orderBy: { expireAt: 'desc' },
          take: 1,
          select: {
            accessType: true,
            status: true,
            expireAt: true,
            trafficLimitBytes: true,
            deviceLimit: true,
            rewardDeviceSlots: true,
            rewardDeviceExpireAt: true,
            plan: { select: { extraDevicePriceKopecks: true, unlimitedDevices: true } },
          },
        },
      },
    }),
    db.payment.count({
      where: { userId, status: 'SUCCEEDED', amountKopecks: { gt: 0 } },
    }),
  ])

  const subscription = user?.subscriptions[0] ?? null
  const hasActiveSubscription = Boolean(user && subscription && hasRemnawaveUserReference(user))
  const audience = bonusBoxAudienceFor(
    { subscription: hasActiveSubscription ? subscription : null, hasPaidPayment: paidCount > 0 },
    now
  )
  const hasActiveDeviceReward = activeRewardDeviceSlots(subscription, now) > 0
  const deviceSlotAvailable = Boolean(
    hasActiveSubscription &&
      subscription &&
      (subscription.plan?.extraDevicePriceKopecks ?? 0) > 0 &&
      !subscription.plan?.unlimitedDevices &&
      (subscription.deviceLimit ?? 0) > 0 &&
      !hasActiveDeviceReward
  )

  return {
    audience,
    hasActiveSubscription,
    trafficLimitBytes: subscription?.trafficLimitBytes ?? null,
    deviceSlotAvailable,
  }
}

export function isPrizeApplicable(
  prize: Pick<BonusBoxPrize, 'type' | 'internalSquads' | 'audience'>,
  context: BonusBoxPrizeContext
) {
  if (!prizeMatchesAudience(prize, context.audience)) return false
  if (prize.type === 'DEVICE_SLOT_DAYS' && !context.deviceSlotAvailable) return false
  if (!context.hasActiveSubscription) {
    return !['SUBSCRIPTION_DAYS', 'TRAFFIC_GB', 'WHITELIST_DAYS'].includes(prize.type)
  }
  if (prize.type === 'WHITELIST_DAYS' && !prize.internalSquads?.length) return false
  if (prize.type === 'TRAFFIC_GB' && context.trafficLimitBytes == null) {
    return false
  }
  return true
}

export async function getPublicPrizes(tx: Pick<BonusBoxTx, 'bonusBoxPrize'> = prisma) {
  const prizes = await getPrizeRows(tx)
  return publicPrizesWithChances(prizes, prizes)
}

async function getPrizeRows(tx: Pick<BonusBoxTx, 'bonusBoxPrize'>) {
  const prizes = await tx.bonusBoxPrize.findMany({
    where: {
      isActive: true,
      weight: { gt: 0 },
    },
    orderBy: [{ rarity: 'asc' }, { createdAt: 'asc' }],
  })
  return prizes.filter((prize) => prize.maxWins == null || prize.winsCount < prize.maxWins)
}

async function applyPrizeInTransaction(
  tx: BonusBoxTx,
  input: {
    userId: string
    subscription?: {
      id: string
      expireAt: Date
      trafficLimitBytes: bigint | null
      deviceLimit: number | null
      whitelistAddonActive: boolean
      whitelistAddonExpireAt: Date | null
      whitelistAddonRemainingSeconds: bigint | null
      whitelistAddonRewardSeconds: bigint
      whitelistAddonRewardSquads: string[]
      whitelistAddonInternalSquads: string[]
    }
    prize: BonusBoxPrize
    config: ReturnType<typeof getBonusBoxConfig>
    now: Date
  }
) {
  if (input.prize.type === 'NO_PRIZE') {
    return { promoCodeId: null, subscriptionId: null, remoteUpdate: null }
  }

  if (input.prize.type === 'PROMO_CODE_PERCENT') {
    const promoCode = await createPrizePromoCode(tx, input.userId, input.prize, input.config)
    return { promoCodeId: promoCode.id, subscriptionId: null, remoteUpdate: null }
  }

  if (input.prize.type === 'BONUS_ATTEMPTS') {
    await tx.bonusBoxAttempt.createMany({
      data: makeAttempts({
        userId: input.userId,
        source: 'PRIZE',
        sourceKeyPrefix: `prize:${input.prize.id}:${randomBytes(4).toString('hex')}`,
        attemptsCount: clamp(input.prize.value, 1, 100),
      }),
      skipDuplicates: true,
    })
    return { promoCodeId: null, subscriptionId: null, remoteUpdate: null }
  }

  if (input.prize.type === 'SUBSCRIPTION_DAYS') {
    if (!input.subscription) {
      return { promoCodeId: null, subscriptionId: null, remoteUpdate: null }
    }
    const base = input.subscription.expireAt.getTime() > Date.now() ? input.subscription.expireAt : new Date()
    const expireAt = new Date(base.getTime() + input.prize.value * 24 * 60 * 60 * 1000)
    await tx.subscription.update({
      where: { id: input.subscription.id },
      data: {
        expireAt,
        status: 'ACTIVE',
        pendingSync: true,
        lastSyncedAt: new Date(),
      },
    })
    return {
      promoCodeId: null,
      subscriptionId: input.subscription.id,
      remoteUpdate: { type: 'SUBSCRIPTION_DAYS' as const, subscriptionId: input.subscription.id, expireAt },
    }
  }

  if (input.prize.type === 'WHITELIST_DAYS') {
    if (!input.subscription) throw new BonusBoxError('Нужна активная VPN-подписка', 409, 'NO_ACTIVE_SUBSCRIPTION')
    const previousInternalSquads = [...input.subscription.whitelistAddonInternalSquads ?? []]
    await tx.subscription.update({
      where: { id: input.subscription.id },
      data: buildWhitelistRewardGrant(input.subscription, input.prize.value, input.prize.internalSquads, new Date()),
    })
    return {
      promoCodeId: null,
      subscriptionId: input.subscription.id,
      remoteUpdate: { type: 'WHITELIST_DAYS' as const, subscriptionId: input.subscription.id,
        previousInternalSquads },
    }
  }

  if (input.prize.type === 'NEXT_PURCHASE_DISCOUNT') {
    await grantNextPurchaseDiscount(
      {
        userId: input.userId,
        percent: input.prize.value,
        expiresAt: new Date(input.now.getTime() + BONUS_BOX_DISCOUNT_DAYS * 24 * 60 * 60 * 1000),
      },
      input.now,
      tx
    )
    return { promoCodeId: null, subscriptionId: null, remoteUpdate: null }
  }

  // Временное устройство: оплаченный deviceLimit не трогаем, +1 живёт в отдельных полях и кончается не позже подписки.
  if (input.prize.type === 'DEVICE_SLOT_DAYS') {
    const deviceLimit = input.subscription?.deviceLimit ?? 0
    if (!input.subscription || deviceLimit <= 0) {
      throw new BonusBoxError('Подарок недоступен для текущего тарифа', 409, 'PRIZE_NOT_APPLICABLE')
    }
    const prizeEnd = input.now.getTime() + input.prize.value * 24 * 60 * 60 * 1000
    const reward = {
      rewardDeviceSlots: 1,
      rewardDeviceExpireAt: new Date(Math.min(prizeEnd, input.subscription.expireAt.getTime())),
    }
    await tx.subscription.update({
      where: { id: input.subscription.id },
      data: { ...reward, pendingSync: true, lastSyncedAt: new Date() },
    })
    return {
      promoCodeId: null,
      subscriptionId: input.subscription.id,
      remoteUpdate: {
        type: 'DEVICE_SLOT_DAYS' as const,
        subscriptionId: input.subscription.id,
        hwidDeviceLimit: remnawaveDeviceLimitFor(
          deviceLimit,
          { ...reward, expireAt: input.subscription.expireAt },
          input.now
        ),
      },
    }
  }

  if (!input.subscription) {
    return { promoCodeId: null, subscriptionId: null, remoteUpdate: null }
  }
  const currentLimit = input.subscription.trafficLimitBytes
  const trafficLimitBytes = currentLimit == null ? null : currentLimit + gbToBytes(input.prize.value)
  await tx.subscription.update({
    where: { id: input.subscription.id },
    data: {
      trafficLimitBytes,
      pendingSync: trafficLimitBytes != null,
      lastSyncedAt: new Date(),
    },
  })
  return {
    promoCodeId: null,
    subscriptionId: input.subscription.id,
    remoteUpdate:
      trafficLimitBytes == null
        ? null
        : { type: 'TRAFFIC_GB' as const, subscriptionId: input.subscription.id, trafficLimitBytes },
  }
}

async function createPrizePromoCode(
  tx: BonusBoxTx,
  userId: string,
  prize: BonusBoxPrize,
  config: ReturnType<typeof getBonusBoxConfig>
) {
  const now = new Date()
  const expiresInDays = prize.promoExpiresInDays ?? config.promoExpiresInDays
  const expiresAt = new Date(now.getTime() + expiresInDays * 24 * 60 * 60 * 1000)

  for (let attempt = 0; attempt < 8; attempt++) {
    const code = `BOX-${randomBytes(4).toString('hex').toUpperCase()}`
    try {
      return await tx.promoCode.create({
        data: {
          code,
          discountPercent: prize.value,
          isActive: true,
          startsAt: now,
          expiresAt,
          maxUses: 1,
          maxUsesPerUser: 1,
        },
      })
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        continue
      }
      throw error
    }
  }

  throw new BonusBoxError(`Не удалось создать промокод для ${userId}`, 500, 'PROMO_CREATE_FAILED')
}

async function syncPrizeToRemnawave(
  input:
    | { type: 'WHITELIST_DAYS'; reference: RemnawaveUserReference; subscriptionId: string; previousInternalSquads: string[] }
    | { type: 'SUBSCRIPTION_DAYS'; reference: RemnawaveUserReference; subscriptionId: string; expireAt: Date }
    | { type: 'TRAFFIC_GB'; reference: RemnawaveUserReference; subscriptionId: string; trafficLimitBytes: bigint }
    | { type: 'DEVICE_SLOT_DAYS'; reference: RemnawaveUserReference; subscriptionId: string; hwidDeviceLimit: number }
) {
  try {
    if (input.type === 'DEVICE_SLOT_DAYS') {
      // Только лимит устройств: статус и срок подписки этот подарок не меняет.
      await remnawave.updateUser(input.reference, { hwidDeviceLimit: input.hwidDeviceLimit })
      await prisma.subscription.update({
        where: { id: input.subscriptionId },
        data: { pendingSync: false, lastSyncedAt: new Date() },
      })
      return true
    }
    if (input.type === 'WHITELIST_DAYS') {
      // Read current entitlement, never replay a historic prize's squads after a refund or expiry.
      const awardedSubscription = await prisma.subscription.findUniqueOrThrow({
        where: { id: input.subscriptionId }, include: { plan: true },
      })
      const subscription = awardedSubscription.whitelistAddonActive || awardedSubscription.whitelistAddonRemainingSeconds
        ? awardedSubscription
        : await prisma.subscription.findFirst({
          where: { userId: awardedSubscription.userId, OR: [
            { whitelistAddonActive: true }, { whitelistAddonRemainingSeconds: { gt: 0n } },
          ] },
          orderBy: { updatedAt: 'desc' }, include: { plan: true },
        }) ?? awardedSubscription
      await updateWhitelistSquads(
        { remnawaveId: input.reference.id, remnawaveUuid: input.reference.uuid, remnawaveUsername: input.reference.username },
        subscription.plan?.activeInternalSquads ?? [],
        isWhitelistAddonCurrentlyActive(subscription) ? subscription.whitelistAddonInternalSquads : [],
        [...new Set([...subscription.whitelistAddonInternalSquads, ...input.previousInternalSquads])],
      )
      return true
    }
    const updated = await remnawave.updateUser(input.reference, {
      status: 'ACTIVE',
      ...(input.type === 'SUBSCRIPTION_DAYS'
        ? { expireAt: input.expireAt.toISOString() }
        : { trafficLimitBytes: Number(input.trafficLimitBytes) }),
    })

    await prisma.subscription.update({
      where: { id: input.subscriptionId },
      data: {
        ...(input.type === 'SUBSCRIPTION_DAYS' ? { expireAt: new Date(updated.response.expireAt) } : {}),
        pendingSync: false,
        lastSyncedAt: new Date(),
      },
    })
    return true
  } catch (error) {
    logError('bonus_box.remnawave_sync_failed', error, { subscriptionId: input.subscriptionId })
    if (input.type !== 'WHITELIST_DAYS') await prisma.subscription.update({
      where: { id: input.subscriptionId },
      data: { pendingSync: true },
    }).catch(() => undefined)
    return false
  }
}

export async function retryPendingBonusBoxSyncsForUser(
  userId: string,
  options: { force?: boolean; limit?: number } = {}
) {
  const now = new Date()
  const limit = Math.min(20, Math.max(1, Math.trunc(options.limit ?? 3)))
  const [user, pendingOpenings] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        remnawaveId: true,
        remnawaveUuid: true,
        remnawaveUsername: true,
      },
    }),
    prisma.bonusBoxOpening.findMany({
      where: {
        userId,
        remoteSynced: false,
        awardedSubscriptionId: { not: null },
        ...(options.force ? {} : {
          OR: [{ nextSyncAt: null }, { nextSyncAt: { lte: now } }],
        }),
      },
      orderBy: { createdAt: 'asc' },
      take: limit,
      select: {
        id: true,
        awardedSubscriptionId: true,
        syncAttempts: true,
        prizeSnapshot: true,
        prize: { select: { type: true, title: true } },
      },
    }),
  ])
  if (!user || !hasRemnawaveUserReference(user) || pendingOpenings.length === 0) {
    return { attempted: 0, synced: 0 }
  }

  let synced = 0
  for (const opening of pendingOpenings) {
    const snapshot = opening.prizeSnapshot
    const prizeType = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) && typeof snapshot.type === 'string'
      ? snapshot.type : opening.prize.type
    if (prizeType === 'WHITELIST_DAYS' && opening.awardedSubscriptionId) {
      const attemptNumber = opening.syncAttempts + 1
      const locked = await withDistributedLock(`payment-provisioning:${userId}`, async () => {
        const ok = await syncPrizeToRemnawave({
          type: 'WHITELIST_DAYS', reference: remnawaveUserReference(user), subscriptionId: opening.awardedSubscriptionId!,
          previousInternalSquads: readPreviousWhitelistSquads(opening.prizeSnapshot),
        })
        await updateBonusBoxSyncState(opening.id, ok, attemptNumber)
        return ok
      })
      if (locked.acquired && locked.value) {
        synced += 1
        await notifyBonusSyncRestored(userId, opening.id, opening.prize.title)
      }
      continue
    }
    if (prizeType === 'DEVICE_SLOT_DAYS' && opening.awardedSubscriptionId) {
      const attemptNumber = opening.syncAttempts + 1
      const locked = await withDistributedLock(`payment-provisioning:${userId}`, async () => {
        // Лимит считаем по текущей строке: доп мог быть куплен, а награда — закончиться.
        const current = await prisma.subscription.findUnique({
          where: { id: opening.awardedSubscriptionId! },
          select: { id: true, expireAt: true, deviceLimit: true, rewardDeviceSlots: true, rewardDeviceExpireAt: true },
        })
        if (!current) {
          await updateBonusBoxSyncState(opening.id, false, attemptNumber, 'Локальная подписка не найдена')
          return false
        }
        if (current.deviceLimit == null || current.deviceLimit <= 0) {
          // Безлимит: в Remnawave писать нечего, закрываем без сообщения о восстановлении.
          await updateBonusBoxSyncState(opening.id, true, attemptNumber)
          return 'noop' as const
        }
        const ok = await syncPrizeToRemnawave({
          type: 'DEVICE_SLOT_DAYS',
          reference: remnawaveUserReference(user),
          subscriptionId: current.id,
          hwidDeviceLimit: remnawaveDeviceLimitFor(current.deviceLimit, current, new Date()),
        })
        await updateBonusBoxSyncState(opening.id, ok, attemptNumber)
        return ok
      })
      if (locked.acquired && locked.value) {
        synced += 1
        if (locked.value !== 'noop') await notifyBonusSyncRestored(userId, opening.id, opening.prize.title)
      }
      continue
    }
    const subscription = opening.awardedSubscriptionId
      ? await prisma.subscription.findUnique({
          where: { id: opening.awardedSubscriptionId },
          select: { id: true, expireAt: true, trafficLimitBytes: true },
        })
      : null
    const attemptNumber = opening.syncAttempts + 1
    if (!subscription) {
      await updateBonusBoxSyncState(opening.id, false, attemptNumber, 'Локальная подписка не найдена')
      continue
    }

    if (prizeType === 'SUBSCRIPTION_DAYS') {
      const ok = await syncPrizeToRemnawave({
        type: 'SUBSCRIPTION_DAYS',
        reference: remnawaveUserReference(user),
        subscriptionId: subscription.id,
        expireAt: subscription.expireAt,
      })
      await updateBonusBoxSyncState(opening.id, ok, attemptNumber)
      if (ok) {
        synced += 1
        await notifyBonusSyncRestored(userId, opening.id, opening.prize.title)
      }
      continue
    }

    if (prizeType === 'TRAFFIC_GB' && subscription.trafficLimitBytes != null) {
      const ok = await syncPrizeToRemnawave({
        type: 'TRAFFIC_GB',
        reference: remnawaveUserReference(user),
        subscriptionId: subscription.id,
        trafficLimitBytes: subscription.trafficLimitBytes,
      })
      await updateBonusBoxSyncState(opening.id, ok, attemptNumber)
      if (ok) {
        synced += 1
        await notifyBonusSyncRestored(userId, opening.id, opening.prize.title)
      }
      continue
    }

    await updateBonusBoxSyncState(opening.id, true, attemptNumber)
    synced += 1
  }

  return { attempted: pendingOpenings.length, synced }
}

async function notifyBonusSyncRestored(userId: string, openingId: string, prizeTitle: string) {
  await notifyUser({
    userId,
    type: 'BONUS_GRANTED',
    dedupeKey: `bonus-sync-restored:${openingId}`,
    title: 'Подарок начислен',
    body: `${prizeTitle}: синхронизация завершена.`,
    actionHref: '/dashboard/bonus-box',
    actionLabel: 'Открыть бонусы',
  }).catch(() => undefined)
}

function readPreviousWhitelistSquads(snapshot: Prisma.JsonValue) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return []
  const ids = snapshot.previousInternalSquads
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
}

async function updateBonusBoxSyncState(
  openingId: string,
  synced: boolean,
  attempts: number,
  error = 'Remnawave временно недоступен'
) {
  await prisma.bonusBoxOpening.update({
    where: { id: openingId },
    data: synced
      ? {
          remoteSynced: true,
          syncAttempts: attempts,
          lastSyncError: null,
          nextSyncAt: null,
        }
      : {
          remoteSynced: false,
          syncAttempts: attempts,
          lastSyncError: error.slice(0, 1000),
          nextSyncAt: nextBonusSyncAt(attempts),
        },
  }).catch((stateError) => {
    logError('bonus_box.sync_state_update_failed', stateError, { openingId })
  })
}

function nextBonusSyncAt(attempts: number) {
  const delayMinutes = Math.min(120, Math.max(1, 2 ** Math.min(attempts, 6)))
  return new Date(Date.now() + delayMinutes * 60 * 1000)
}

function makeAttempts(input: {
  userId: string
  source: 'PAYMENT' | 'WEEKLY' | 'REFERRAL' | 'MANUAL' | 'PRIZE'
  sourceKeyPrefix: string
  attemptsCount: number
}) {
  const config = getBonusBoxConfig()
  const expiresAt =
    config.attemptTtlDays > 0
      ? new Date(Date.now() + config.attemptTtlDays * 24 * 60 * 60 * 1000)
      : null

  return Array.from({ length: input.attemptsCount }, (_, index) => ({
    userId: input.userId,
    source: input.source,
    sourceKey: `${input.sourceKeyPrefix}:${index + 1}`,
    expiresAt,
  }))
}

async function countAvailableAttempts(userId: string) {
  const now = new Date()
  return prisma.bonusBoxAttempt.count({
    where: {
      userId,
      usedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
    },
  })
}

function publicPrizesWithChances(prizes: BonusBoxPrize[], availablePrizes: BonusBoxPrize[]) {
  const availableIds = new Set(availablePrizes.map((prize) => prize.id))
  const totalWeight = availablePrizes.reduce((sum, prize) => sum + prize.weight, 0)

  return prizes.map((prize) =>
    publicPrizeFromPrize(
      prize,
      availableIds.has(prize.id) && totalWeight > 0 ? prize.weight / totalWeight : 0
    )
  )
}

export function applyBonusBoxEconomyGuard(
  prizes: BonusBoxPrize[],
  recentOpenings: Array<{ prize: { rarity: BonusBoxRarity } }>,
  config: ReturnType<typeof getBonusBoxConfig>
) {
  if (!config.economyGuardEnabled || prizes.length <= 1) return prizes

  const guarded = prizes.filter((prize) => canWinPrizeNow(prize, recentOpenings, config))
  if (guarded.length > 0) return guarded

  const common = prizes.filter((prize) => rarityRank(prize.rarity) === 0)
  if (common.length > 0) return common

  const fallbackPrize = prizes.slice().sort((left, right) => rarityRank(left.rarity) - rarityRank(right.rarity))[0]
  return fallbackPrize ? [fallbackPrize] : []
}

function canWinPrizeNow(
  prize: BonusBoxPrize,
  recentOpenings: Array<{ prize: { rarity: BonusBoxRarity } }>,
  config: ReturnType<typeof getBonusBoxConfig>
) {
  const rank = rarityRank(prize.rarity)
  if (rank === 0) return true

  const sinceRareOrBetter = openingsSinceRarityAtLeast(recentOpenings, 1)
  if (rank === 1) {
    return sinceRareOrBetter >= config.rareCooldownOpenings
  }

  const sinceEpicOrBetter = openingsSinceRarityAtLeast(recentOpenings, 2)
  if (rank === 2) {
    return recentOpenings.length >= config.epicMinOpenings
      && sinceRareOrBetter >= config.rareCooldownOpenings
      && sinceEpicOrBetter >= config.epicCooldownOpenings
  }

  const sinceLegendary = openingsSinceRarityAtLeast(recentOpenings, 3)
  return recentOpenings.length >= config.legendaryMinOpenings
    && sinceLegendary >= config.legendaryCooldownOpenings
}

function openingsSinceRarityAtLeast(
  recentOpenings: Array<{ prize: { rarity: BonusBoxRarity } }>,
  minRank: number
) {
  const index = recentOpenings.findIndex((opening) => rarityRank(opening.prize.rarity) >= minRank)
  return index === -1 ? Number.POSITIVE_INFINITY : index
}

function pickWeightedPrize(prizes: BonusBoxPrize[]) {
  if (prizes.length === 0) {
    throw new BonusBoxError('Нет доступных подарков', 409, 'NO_PRIZES_AVAILABLE')
  }
  const totalWeight = prizes.reduce((sum, prize) => sum + prize.weight, 0)
  let cursor = randomInt(Math.max(1, totalWeight))
  for (const prize of prizes) {
    if (cursor < prize.weight) return prize
    cursor -= prize.weight
  }
  return prizes[prizes.length - 1] ?? prizes[0]!
}

function buildReel(prizes: BonusBoxPublicPrize[], winner: BonusBoxPublicPrize) {
  const items: Array<BonusBoxPublicPrize | undefined> = Array.from({ length: REEL_ITEM_COUNT })
  const winningIndex = REEL_WINNING_BASE_INDEX + randomInt(REEL_WINNING_SPREAD)
  items[winningIndex] = winner

  for (let index = 0; index < items.length; index++) {
    if (index === winningIndex) continue
    items[index] = pickDisplayPrize(prizes, items, index)
  }

  let stopOffsetRatio = 0.16 + randomInt(68) / 100
  if (stopOffsetRatio > 0.45 && stopOffsetRatio < 0.55) {
    stopOffsetRatio = stopOffsetRatio < 0.5 ? 0.38 : 0.62
  }

  return {
    items: items.map((item) => item ?? pickDisplayPrize(prizes, items, 0)).filter((item): item is BonusBoxPublicPrize => Boolean(item)),
    winningIndex,
    stopOffsetRatio,
  }
}

function pickDisplayPrize(
  prizes: BonusBoxPublicPrize[],
  items: Array<BonusBoxPublicPrize | undefined>,
  index: number
) {
  const strictCandidates = prizes.filter((prize) => canPlaceDisplayPrize(prize, items, index, true))
  if (strictCandidates.length > 0) return pickVisualWeightedPrize(strictCandidates)

  const relaxedCandidates = prizes.filter((prize) => canPlaceDisplayPrize(prize, items, index, false))
  if (relaxedCandidates.length > 0) return pickVisualWeightedPrize(relaxedCandidates)

  const previous = items[index - 1]
  const next = items[index + 1]
  const nonAdjacentCandidates = prizes.filter((prize) => prize.id !== previous?.id && prize.id !== next?.id)
  return pickVisualWeightedPrize(nonAdjacentCandidates.length > 0 ? nonAdjacentCandidates : prizes)
}

function canPlaceDisplayPrize(
  prize: BonusBoxPublicPrize,
  items: Array<BonusBoxPublicPrize | undefined>,
  index: number,
  strict: boolean
) {
  const samePrizeGap = RARITY_SAME_PRIZE_GAP[prize.rarity]
  for (let cursor = Math.max(0, index - samePrizeGap); cursor <= Math.min(items.length - 1, index + samePrizeGap); cursor++) {
    if (cursor !== index && items[cursor]?.id === prize.id) return false
  }

  if (!strict) return true

  const premiumGap = RARITY_PREMIUM_GAP[prize.rarity]
  if (premiumGap <= 0) return true

  for (let cursor = Math.max(0, index - premiumGap); cursor <= Math.min(items.length - 1, index + premiumGap); cursor++) {
    const item = items[cursor]
    if (cursor !== index && item && rarityRank(item.rarity) > 0) return false
  }

  return true
}

function pickVisualWeightedPrize(prizes: BonusBoxPublicPrize[]) {
  if (prizes.length === 0) {
    throw new BonusBoxError('Нет доступных подарков', 409, 'NO_PRIZES_AVAILABLE')
  }
  const weighted = prizes.map((prize) => ({
    prize,
    weight: Math.max(1, Math.round(prize.weight * RARITY_VISUAL_WEIGHT[prize.rarity] * 100)),
  }))
  const totalWeight = weighted.reduce((sum, item) => sum + item.weight, 0)
  let cursor = randomInt(Math.max(1, totalWeight))

  for (const item of weighted) {
    if (cursor < item.weight) return item.prize
    cursor -= item.weight
  }

  return weighted[weighted.length - 1]?.prize ?? prizes[0]!
}

function rarityRank(rarity: BonusBoxPublicPrize['rarity']) {
  if (rarity === 'LEGENDARY') return 3
  if (rarity === 'EPIC') return 2
  if (rarity === 'RARE') return 1
  return 0
}

function publicPrizeFromPrize(prize: BonusBoxPrize, chance: number): BonusBoxPublicPrize {
  return {
    id: prize.id,
    title: prize.title,
    description: prize.description,
    type: prize.type,
    value: prize.value,
    weight: prize.weight,
    rarity: prize.rarity,
    chance,
    audience: prize.audience,
  }
}

function chanceForPrize(prize: BonusBoxPrize, publicPrizes: BonusBoxPublicPrize[]) {
  return publicPrizes.find((item) => item.id === prize.id)?.chance ?? 0
}

function makePrizeSnapshot(prize: BonusBoxPrize) {
  return {
    title: prize.title,
    description: prize.description,
    type: prize.type,
    value: prize.value,
    rarity: prize.rarity,
    internalSquads: prize.internalSquads,
  }
}

async function getActivePromoRewards(userId: string, limit: number, now: Date) {
  if (limit <= 0) return []

  const openings = await prisma.bonusBoxOpening.findMany({
    where: {
      userId,
      promoCode: {
        is: {
          isActive: true,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: Math.max(limit * 2, limit),
    include: { prize: true, promoCode: true },
  })
  const merges = await prisma.promoCodeMerge.findMany({
    where: {
      userId,
      resultPromo: {
        is: {
          isActive: true,
          OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
    include: { resultPromo: true },
  })
  const seenCodes = new Set<string>()

  const fromOpenings = openings.flatMap((opening) => {
    const promoCode = opening.promoCode
    if (!promoCode || seenCodes.has(promoCode.code)) return []
    seenCodes.add(promoCode.code)

    return [{
      id: promoCode.id,
      code: promoCode.code,
      discountPercent: promoCode.discountPercent,
      expiresAt: promoCode.expiresAt?.toISOString() ?? null,
      prizeTitle: opening.prize.title,
      createdAt: opening.createdAt.toISOString(),
    }]
  })
  const fromMerges = merges.map((merge) => ({
    id: merge.resultPromo.id,
    code: merge.resultPromo.code,
    discountPercent: merge.resultPromo.discountPercent,
    expiresAt: merge.resultPromo.expiresAt?.toISOString() ?? null,
    prizeTitle: `Объединённый −${merge.resultPromo.discountPercent}%`,
    createdAt: merge.createdAt.toISOString(),
  }))

  return [...fromMerges, ...fromOpenings]
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .slice(0, limit)
}

async function getBestRecentOpening(now: Date) {
  const since = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000)
  const openings = await prisma.bonusBoxOpening.findMany({
    where: {
      createdAt: { gte: since },
      prize: { type: { not: 'NO_PRIZE' } },
    },
    orderBy: { createdAt: 'desc' },
    take: 500,
    include: {
      prize: true,
      user: { select: { email: true } },
    },
  })
  const best = openings
    .slice()
    .sort((left, right) => {
      const scoreDiff = scoreOpening(right.prize) - scoreOpening(left.prize)
      if (scoreDiff !== 0) return scoreDiff
      return right.createdAt.getTime() - left.createdAt.getTime()
    })[0]

  if (!best) return null

  return {
    id: best.id,
    title: best.prize.title,
    label: prizeValueLabel(best.prize),
    rarity: best.prize.rarity,
    userLabel: maskEmail(best.user?.email) || 'Пользователь',
    createdAt: best.createdAt.toISOString(),
  }
}
