import { jsonResponse } from '@/lib/json-response'
import { Prisma, WelcomeBonusType, type PromoCode, type WelcomeBonusSetting } from '@prisma/client'
import { requireAuth, withAuth } from '@/lib/auth/guard'
import { prisma } from '@/lib/prisma'
import { rateLimit } from '@/lib/rate-limit'
import { getBonusBoxConfig } from '@/lib/bonus-box'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { logWarn } from '@/lib/logger'
import {
  getAvailableWelcomeBonusTypes,
  grantWelcomeTrial,
  notifyWelcomeTrialReady,
  type WelcomeTrialResult,
} from '@/lib/welcome-trial'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const POST = withAuth(async (req: Request) => {
  const session = await requireAuth()
  const body = await req.json().catch(() => null)
  const requestedType = normalizeWelcomeBonusType(body?.type)
  const limited = await rateLimit(req, `welcome-offer:${session.uid}`, 5, 60_000)
  if (!limited.ok) {
    return jsonResponse(
      { error: 'Слишком много попыток. Попробуйте позже.' },
      { status: 429, headers: { 'Retry-After': String(limited.retryAfter) } }
    )
  }

  const setting = await prisma.welcomeBonusSetting.findUnique({
    where: { id: 'default' },
    include: { promoCode: true },
  })
  if (!setting?.enabled) {
    return jsonResponse({ error: 'Приветственный бонус сейчас недоступен' }, { status: 404 })
  }

  const user = await prisma.user.findUnique({
    where: { id: session.uid },
    select: {
      id: true,
      email: true,
      emailVerifiedAt: true,
      telegramId: true,
      remnawaveId: true,
      remnawaveUuid: true,
      remnawaveUsername: true,
      subscriptions: { select: { id: true }, take: 1 },
      payments: { where: { status: 'SUCCEEDED' }, select: { id: true }, take: 1 },
      trialPlanRedemptions: { select: { id: true }, take: 1 },
      welcomeBonusRedemptions: { select: { id: true }, take: 1 },
    },
  })
  if (!user) return jsonResponse({ error: 'Пользователь не найден' }, { status: 404 })
  const hasTrustedIdentity = Boolean(user.telegramId || (user.emailVerifiedAt && !user.email.endsWith('@pending.invalid')))
  if (!hasTrustedIdentity) {
    return jsonResponse({ error: 'Подтвердите email или войдите через Telegram, чтобы получить приветственный бонус' }, { status: 403 })
  }
  if (
    user.remnawaveId ||
    user.remnawaveUuid ||
    user.remnawaveUsername ||
    user.subscriptions.length > 0 ||
    user.payments.length > 0 ||
    user.trialPlanRedemptions.length > 0 ||
    user.welcomeBonusRedemptions.length > 0
  ) {
    return jsonResponse({ error: 'Приветственный бонус доступен только новым пользователям' }, { status: 409 })
  }

  const availableTypes = getAvailableWelcomeBonusTypes(setting, {
    trialUsed: user.trialPlanRedemptions.length > 0,
  })
  const selectedType = requestedType && availableTypes.includes(requestedType)
    ? requestedType
    : availableTypes.length === 1
      ? availableTypes[0]
      : null

  if (!selectedType) {
    return jsonResponse({ error: 'Выберите доступный приветственный бонус' }, { status: 422 })
  }

  if (selectedType === 'TRIAL_PLAN') {
    return claimTrialPlan(user.id)
  }

  if (selectedType === 'PROMO_CODE') {
    return claimPromoCode({ userId: user.id, setting })
  }

  return claimBonusAttempts({ userId: user.id, setting })
})

function normalizeWelcomeBonusType(value: unknown): WelcomeBonusType | null {
  return typeof value === 'string' && Object.values(WelcomeBonusType).includes(value as WelcomeBonusType)
    ? value as WelcomeBonusType
    : null
}

const TRIAL_REFUSALS: Record<
  Extract<WelcomeTrialResult, { status: 'ineligible' }>['reason'],
  { error: string; status: number }
> = {
  disabled: { error: 'Приветственный бонус сейчас недоступен', status: 404 },
  not_configured: { error: 'Пробный тариф для бонуса не настроен', status: 409 },
  untrusted: { error: 'Подтвердите email или войдите через Telegram, чтобы получить приветственный бонус', status: 403 },
  existing_customer: { error: 'Приветственный бонус доступен только новым пользователям', status: 409 },
  already_used: { error: 'Вы уже получили пробный период', status: 409 },
  check_failed: { error: 'Не удалось проверить подписку в Telegram. Попробуйте позже.', status: 503 },
  not_found: { error: 'Пользователь не найден', status: 404 },
  too_old: { error: 'Приветственный бонус доступен только новым пользователям', status: 409 },
}

async function claimTrialPlan(userId: string) {
  const result = await grantWelcomeTrial({ userId, channel: 'WEB' })
  if (result.status === 'ineligible') {
    const refusal = TRIAL_REFUSALS[result.reason]
    return jsonResponse({ error: refusal.error }, { status: refusal.status })
  }
  // Общее «Пробный тариф активирован» для этой выдачи не шлётся — сообщаем «VPN готов».
  await notifyWelcomeTrialReady(userId, result).catch((error) => {
    logWarn('offers.welcome_claim.trial_notice_failed', {
      userId,
      message: error instanceof Error ? error.message : 'unknown error',
    })
  })
  if (result.status === 'provisioning') {
    return jsonResponse(
      {
        type: 'TRIAL_PLAN',
        redirectUrl: `/dashboard/billing?paid=1&payment=${result.paymentId}`,
        message: 'Пробный период принят, подписка выдаётся',
      },
      { status: 202 }
    )
  }
  return jsonResponse({
    type: 'TRIAL_PLAN',
    redirectUrl: '/dashboard/subscription?activated=1',
    message: 'Пробный период активирован',
  })
}

async function claimBonusAttempts({
  userId,
  setting,
}: {
  userId: string
  setting: { id: string; bonusAttempts: number }
}) {
  const config = getBonusBoxConfig()
  if (!await isFeatureEnabled('bonusBox')) {
    return jsonResponse({ error: 'Подарочный бокс сейчас недоступен' }, { status: 403 })
  }

  const attemptsCount = Math.max(1, Math.min(50, setting.bonusAttempts))
  const expiresAt =
    config.attemptTtlDays > 0
      ? new Date(Date.now() + config.attemptTtlDays * 24 * 60 * 60 * 1000)
      : null
  let count = 0
  try {
    const result = await prisma.$transaction(async (tx) => {
      await tx.welcomeBonusRedemption.create({
        data: {
          userId,
          type: 'BONUS_BOX_ATTEMPTS',
          settingId: setting.id,
          metadata: { attemptsCount },
        },
      })
      return tx.bonusBoxAttempt.createMany({
        data: Array.from({ length: attemptsCount }, (_, index) => ({
          userId,
          source: 'MANUAL',
          sourceKey: `welcome:${setting.id}:${index + 1}`,
          expiresAt,
        })),
        skipDuplicates: true,
      })
    })
    count = result.count
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return jsonResponse({ error: 'Вы уже получили приветственный бонус' }, { status: 409 })
    }
    throw error
  }

  if (count === 0) {
    return jsonResponse({ error: 'Вы уже получили приветственный бонус' }, { status: 409 })
  }

  return jsonResponse({
    type: 'BONUS_BOX_ATTEMPTS',
    redirectUrl: '/dashboard/bonus-box',
    message: `Начислено открытий: ${count}`,
  })
}

async function claimPromoCode({
  userId,
  setting,
}: {
  userId: string
  setting: WelcomeBonusSetting & { promoCode: PromoCode | null }
}) {
  const promoCode = setting.promoCode
  if (!promoCode || !promoCode.isActive) {
    return jsonResponse({ error: 'Промокод для бонуса не настроен' }, { status: 409 })
  }

  try {
    await prisma.welcomeBonusRedemption.create({
      data: {
        userId,
        type: 'PROMO_CODE',
        settingId: setting.id,
        promoCodeId: promoCode.id,
        metadata: { code: promoCode.code, discountPercent: promoCode.discountPercent },
      },
    })
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      return jsonResponse({ error: 'Вы уже получили приветственный бонус' }, { status: 409 })
    }
    throw error
  }

  return jsonResponse({
    type: 'PROMO_CODE',
    redirectUrl: `/dashboard/plans?promo=${encodeURIComponent(promoCode.code)}`,
    message: `Промокод ${promoCode.code} готов`,
  })
}
