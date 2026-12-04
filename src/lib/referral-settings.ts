import type { Prisma, ReferralRewardTrigger } from '@prisma/client'
import { prisma } from './prisma'

const SETTINGS_ID = 'default'
const DEFAULT_REFERRAL_BONUS_DAYS = 30
const DEFAULT_MINIMUM_PAYMENT_KOPECKS = 40_000
const DEFAULT_REFERRED_TRIAL_DAYS = 7
const DEFAULT_REFERRED_DISCOUNT_PERCENT = 20
const DEFAULT_REFERRED_DISCOUNT_HOURS = 48

export type ReferralSettings = {
  trigger: ReferralRewardTrigger
  minimumPaymentKopecks: number
  maxRewardsPerReferrer: number
  referrerBonusDays: number
  referredBonusDays: number
  referrerAttempts: number
  referredAttempts: number
  referredTrialDays: number
  referredDiscountPercent: number
  referredDiscountHoursAfterTrial: number
  promotionEndsAt: string | null
}

type ReferralSettingsClient = Pick<Prisma.TransactionClient, 'referralSetting'>

export const STANDARD_REFERRAL_SETTINGS: ReferralSettings = {
  trigger: 'FIRST_PAYMENT',
  minimumPaymentKopecks: DEFAULT_MINIMUM_PAYMENT_KOPECKS,
  maxRewardsPerReferrer: 0,
  referrerBonusDays: DEFAULT_REFERRAL_BONUS_DAYS,
  referredBonusDays: 0,
  referrerAttempts: 0,
  referredAttempts: 0,
  referredTrialDays: DEFAULT_REFERRED_TRIAL_DAYS,
  referredDiscountPercent: DEFAULT_REFERRED_DISCOUNT_PERCENT,
  referredDiscountHoursAfterTrial: DEFAULT_REFERRED_DISCOUNT_HOURS,
  promotionEndsAt: null,
}

export async function getReferralSettings(
  tx: ReferralSettingsClient = prisma
): Promise<ReferralSettings> {
  const setting = await tx.referralSetting.findUnique({ where: { id: SETTINGS_ID } })
  if (setting) return normalizeReferralSettings(setting)

  return {
    trigger: 'FIRST_PAYMENT',
    minimumPaymentKopecks: DEFAULT_MINIMUM_PAYMENT_KOPECKS,
    maxRewardsPerReferrer: 0,
    referrerBonusDays: referralDaysFromEnv(),
    referredBonusDays: 0,
    referrerAttempts: envInt('BONUS_BOX_REFERRER_ATTEMPTS', 2, 0, 100),
    referredAttempts: envInt('BONUS_BOX_REFERRED_ATTEMPTS', 1, 0, 100),
    referredTrialDays: DEFAULT_REFERRED_TRIAL_DAYS,
    referredDiscountPercent: DEFAULT_REFERRED_DISCOUNT_PERCENT,
    referredDiscountHoursAfterTrial: DEFAULT_REFERRED_DISCOUNT_HOURS,
    promotionEndsAt: null,
  }
}

export async function getEffectiveReferralSettings(
  tx: ReferralSettingsClient = prisma,
  now = new Date()
) {
  return resolveReferralSettings(await getReferralSettings(tx), now)
}

export function resolveReferralSettings(settings: ReferralSettings, now = new Date()) {
  if (!settings.promotionEndsAt) return settings

  const promotionEndsAt = new Date(settings.promotionEndsAt)
  if (Number.isNaN(promotionEndsAt.getTime()) || now.getTime() <= promotionEndsAt.getTime()) {
    return settings
  }

  return STANDARD_REFERRAL_SETTINGS
}

export async function updateReferralSettings(input: ReferralSettings) {
  const data = normalizeReferralSettings(input)
  return prisma.referralSetting.upsert({
    where: { id: SETTINGS_ID },
    create: { id: SETTINGS_ID, ...data },
    update: data,
  })
}

function normalizeReferralSettings(
  input: Omit<ReferralSettings, 'promotionEndsAt'> & {
    promotionEndsAt?: string | Date | null
  }
): ReferralSettings {
  return {
    trigger: input.trigger === 'REGISTRATION' ? 'REGISTRATION' : 'FIRST_PAYMENT',
    minimumPaymentKopecks: clamp(input.minimumPaymentKopecks, 0, 100_000_000),
    maxRewardsPerReferrer: clamp(input.maxRewardsPerReferrer, 0, 100_000),
    referrerBonusDays: clamp(input.referrerBonusDays, 0, 365),
    referredBonusDays: clamp(input.referredBonusDays, 0, 365),
    referrerAttempts: clamp(input.referrerAttempts, 0, 100),
    referredAttempts: clamp(input.referredAttempts, 0, 100),
    referredTrialDays: intInRangeOr(input.referredTrialDays, 1, 30, DEFAULT_REFERRED_TRIAL_DAYS),
    referredDiscountPercent: intInRangeOr(
      input.referredDiscountPercent, 0, 99, DEFAULT_REFERRED_DISCOUNT_PERCENT
    ),
    referredDiscountHoursAfterTrial: intInRangeOr(
      input.referredDiscountHoursAfterTrial, 1, 720, DEFAULT_REFERRED_DISCOUNT_HOURS
    ),
    promotionEndsAt: normalizeDate(input.promotionEndsAt),
  }
}

function intInRangeOr(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback
}

function normalizeDate(value: string | Date | null | undefined) {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

function referralDaysFromEnv() {
  return envInt('REFERRAL_BONUS_DAYS', DEFAULT_REFERRAL_BONUS_DAYS, 1, 365)
}

function envInt(name: string, fallback: number, min: number, max: number) {
  const raw = process.env[name]
  if (!raw) return fallback
  const value = Number.parseInt(raw, 10)
  return Number.isFinite(value) ? clamp(value, min, max) : fallback
}

function clamp(value: number, min: number, max: number) {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, Math.floor(value)))
}
