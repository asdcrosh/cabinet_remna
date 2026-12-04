import { Prisma, type Plan, type PurchaseChannel, type WelcomeBonusSetting, type WelcomeBonusType } from '@prisma/client'
import { getAppUrl } from '@/lib/app-url'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { logWarn } from '@/lib/logger'
import { renderActionEmail } from '@/lib/email-template'
import { notifyUser } from '@/lib/notifications'
import { buildPlanPurchaseSnapshot, calculatePlanPurchase } from '@/lib/plan-purchase'
import { prisma } from '@/lib/prisma'
import { provisionPaymentSubscription } from '@/lib/provisioning'
import { getEffectiveReferralSettings } from '@/lib/referral-settings'
import { findRemnashopUserByTelegramId } from '@/lib/telegram-link-sync'
import { grantNextPurchaseDiscount } from '@/lib/user-discounts'

export const AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS = 7

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const SUBSCRIPTION_PATH = '/dashboard/subscription'

// Для приглашённого по ссылке: имя пригласившего и процент скидки на первую покупку.
export type WelcomeTrialReferral = { referrerName: string; discountPercent: number }

export type WelcomeTrialResult =
  | { status: 'granted'; paymentId: string; planName: string; durationDays: number; referral?: WelcomeTrialReferral }
  | { status: 'provisioning'; paymentId: string; referral?: WelcomeTrialReferral }
  | {
      status: 'ineligible'
      reason:
        | 'disabled'
        | 'not_configured'
        | 'untrusted'
        | 'existing_customer'
        | 'already_used'
        | 'check_failed'
        | 'not_found'
        | 'too_old'
    }

type IneligibleReason = Extract<WelcomeTrialResult, { status: 'ineligible' }>['reason']

export function getAvailableWelcomeBonusTypes(
  setting: WelcomeBonusSetting,
  state: { trialUsed: boolean }
): WelcomeBonusType[] {
  const types: WelcomeBonusType[] = []
  const hasExplicitChoices = setting.trialEnabled || setting.promoCodeEnabled || setting.bonusAttemptsEnabled
  if (hasExplicitChoices) {
    if (setting.trialEnabled && setting.trialPlanId && !state.trialUsed) types.push('TRIAL_PLAN')
    if (setting.promoCodeEnabled && setting.promoCodeId) types.push('PROMO_CODE')
    if (setting.bonusAttemptsEnabled && setting.bonusAttempts > 0) types.push('BONUS_BOX_ATTEMPTS')
    return types
  }
  if (setting.type === 'TRIAL_PLAN' && setting.trialPlanId && !state.trialUsed) types.push('TRIAL_PLAN')
  if (setting.type === 'PROMO_CODE' && setting.promoCodeId) types.push('PROMO_CODE')
  if (setting.type === 'BONUS_BOX_ATTEMPTS' && setting.bonusAttempts > 0) types.push('BONUS_BOX_ATTEMPTS')
  return types
}

type WelcomeTrialSetting = (WelcomeBonusSetting & { trialPlan: Plan | null }) | null

// Дешёвая проверка настроек: выдаётся ли пробный вообще (без проверки конкретного пользователя).
function welcomeTrialSettingBlocker(setting: WelcomeTrialSetting): 'disabled' | 'not_configured' | null {
  if (!setting?.enabled || !getAvailableWelcomeBonusTypes(setting, { trialUsed: false }).includes('TRIAL_PLAN')) {
    return 'disabled'
  }
  const plan = setting.trialPlan
  if (!plan || !plan.isActive || !plan.isPromo) return 'not_configured'
  return null
}

export async function isWelcomeTrialAvailable(): Promise<boolean> {
  const setting = await prisma.welcomeBonusSetting.findUnique({
    where: { id: 'default' },
    include: { trialPlan: true },
  })
  return welcomeTrialSettingBlocker(setting) === null
}

export async function grantWelcomeTrial(
  input: { userId: string; channel: PurchaseChannel; maxAccountAgeDays?: number },
  now = new Date()
): Promise<WelcomeTrialResult> {
  const setting = await prisma.welcomeBonusSetting.findUnique({
    where: { id: 'default' },
    include: { trialPlan: true },
  })
  const blocked = welcomeTrialSettingBlocker(setting)
  if (!setting || blocked) return ineligible(blocked ?? 'disabled')
  const plan = setting.trialPlan!

  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: {
      id: true,
      email: true,
      emailVerifiedAt: true,
      telegramId: true,
      role: true,
      createdAt: true,
      remnashopUserId: true,
      remnashopSyncedAt: true,
      remnawaveId: true,
      remnawaveUuid: true,
      remnawaveUsername: true,
      subscriptions: { select: { id: true }, take: 1 },
      payments: { where: { status: 'SUCCEEDED' }, select: { id: true }, take: 1 },
      trialPlanRedemptions: { select: { id: true }, take: 1 },
      welcomeBonusRedemptions: { select: { id: true }, take: 1 },
      referredById: true,
      referredBy: { select: { name: true, telegramUsername: true } },
    },
  })
  if (!user) return ineligible('not_found')

  if (
    input.maxAccountAgeDays !== undefined &&
    now.getTime() - user.createdAt.getTime() > input.maxAccountAgeDays * DAY_MS
  ) {
    return ineligible('too_old')
  }
  if (user.trialPlanRedemptions.length > 0 || user.welcomeBonusRedemptions.length > 0) {
    return ineligible('already_used')
  }
  if (
    user.role !== 'USER' ||
    user.remnashopUserId ||
    user.remnawaveId ||
    user.remnawaveUuid ||
    user.remnawaveUsername ||
    user.subscriptions.length > 0 ||
    user.payments.length > 0
  ) {
    return ineligible('existing_customer')
  }

  const hasTrustedIdentity = Boolean(user.telegramId || (user.emailVerifiedAt && !user.email.endsWith('@pending.invalid')))
  if (!hasTrustedIdentity) return ineligible('untrusted')

  // Один пробный на Telegram-аккаунт: клиент старого бота Remnashop пробный не получает.
  // Отметку ставим только после успешной проверки, чтобы при сбое следующий вход проверил снова.
  // Без настроенного Remnashop проверять негде: выдаём, но отметку не ставим,
  // чтобы проверить этих людей, когда Remnashop подключат.
  if (user.telegramId && !user.remnashopSyncedAt && process.env.REMNASHOP_DATABASE_URL) {
    try {
      if (await findRemnashopUserByTelegramId(user.telegramId)) return ineligible('existing_customer')
    } catch {
      return ineligible('check_failed')
    }
    await prisma.user.update({
      where: { id: user.id },
      data: { remnashopSyncedAt: now },
    })
  }

  // Приглашённый по ссылке (referredById) получает пробный подольше и скидку на первую покупку.
  const referred = Boolean(user.referredById) && (await isFeatureEnabled('referrals'))
  const referralSettings = referred ? await getEffectiveReferralSettings(prisma, now) : null
  const durationDays = referralSettings ? Math.max(plan.durationDays, referralSettings.referredTrialDays) : plan.durationDays

  let paymentId: string
  const pricing = calculatePlanPurchase(plan, plan.deviceLimit)
  // Выдача берёт срок из снимка платежа, поэтому срок приглашённого кладём в него.
  const planSnapshot = buildPlanPurchaseSnapshot({ ...plan, durationDays }, pricing)
  try {
    const payment = await prisma.$transaction(
      async (tx) => {
        const createdPayment = await tx.payment.create({
          data: {
            userId: user.id,
            planId: plan.id,
            amountKopecks: 0,
            originalAmountKopecks: plan.priceKopecks,
            discountKopecks: plan.priceKopecks,
            deviceLimit: plan.deviceLimit,
            planSnapshot: planSnapshot as unknown as Prisma.InputJsonValue,
            provider: 'LOCAL',
            providerStatus: 'succeeded',
            status: 'SUCCEEDED',
            paidAt: now,
            purchaseChannel: input.channel,
            promoCodeSnapshot: {
              type: 'welcome_trial',
              offerId: setting.id,
              planId: plan.id,
              ...(referred ? { referred: true, durationDays } : {}),
            },
          },
        })

        await tx.trialPlanRedemption.create({
          data: {
            userId: user.id,
            planId: plan.id,
            paymentId: createdPayment.id,
          },
        })

        await tx.welcomeBonusRedemption.create({
          data: {
            userId: user.id,
            type: 'TRIAL_PLAN',
            settingId: setting.id,
            paymentId: createdPayment.id,
            metadata: { planId: plan.id },
          },
        })

        return createdPayment
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    )
    paymentId = payment.id
  } catch (error) {
    // P2002 — повтор по уникальному ключу, P2034 — конфликт Serializable-транзакций
    // при одновременном входе: оба означают, что пробный уже выдан другим вызовом.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      (error.code === 'P2002' || error.code === 'P2034')
    ) {
      return ineligible('already_used')
    }
    throw error
  }

  const referral: WelcomeTrialReferral | undefined = referralSettings
    ? {
        referrerName: user.referredBy?.name?.trim() || user.referredBy?.telegramUsername?.trim() || 'друг',
        discountPercent: referralSettings.referredDiscountPercent,
      }
    : undefined

  try {
    await provisionPaymentSubscription({
      userId: user.id,
      email: user.email,
      paymentId,
      plan: {
        id: plan.id,
        name: plan.name,
        durationDays,
        unlimitedDuration: plan.unlimitedDuration,
        trafficLimitGb: plan.trafficLimitGb,
        deviceLimit: plan.deviceLimit,
        unlimitedDevices: plan.unlimitedDevices,
        activeInternalSquads: plan.activeInternalSquads,
      },
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'welcome trial provisioning failed'
    await prisma.payment.update({
      where: { id: paymentId },
      data: { provisioningError: message.slice(0, 1000) },
    })
    await grantReferredDiscount(user.id, referralSettings, durationDays, now)
    return { status: 'provisioning', paymentId, ...(referral ? { referral } : {}) }
  }

  await grantReferredDiscount(user.id, referralSettings, durationDays, now)
  return { status: 'granted', paymentId, planName: plan.name, durationDays, ...(referral ? { referral } : {}) }
}

// Скидка на первую покупку: от начала пробного до referredDiscountHoursAfterTrial часов после его конца.
// Сбой не отменяет выданный пробный.
async function grantReferredDiscount(
  userId: string,
  settings: Awaited<ReturnType<typeof getEffectiveReferralSettings>> | null,
  durationDays: number,
  now: Date
) {
  if (!settings || settings.referredDiscountPercent <= 0) return
  try {
    await grantNextPurchaseDiscount(
      {
        userId,
        percent: settings.referredDiscountPercent,
        expiresAt: new Date(now.getTime() + durationDays * DAY_MS + settings.referredDiscountHoursAfterTrial * HOUR_MS),
      },
      now
    )
  } catch (error) {
    logWarn('welcome_trial.referred_discount_failed', {
      userId,
      message: error instanceof Error ? error.message : 'unknown error',
    })
  }
}

function ineligible(reason: IneligibleReason): WelcomeTrialResult {
  return { status: 'ineligible', reason }
}

export function pluralDays(n: number): string {
  const mod10 = n % 10
  const mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return `${n} день`
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} дня`
  return `${n} дней`
}

export function referralWelcomeText(input: { referrerName: string; trialDays: number; discountPercent: number }) {
  const discount = input.discountPercent > 0 ? ` и −${input.discountPercent}% на первую покупку` : ''
  return `Вас пригласил ${input.referrerName}: ${pluralDays(input.trialDays)} бесплатно${discount}`
}

export function welcomeTrialReadyText(durationDays: number): { title: string; body: string } {
  return {
    title: `VPN готов на ${pluralDays(durationDays)}`,
    body: 'Подключите за минуту: установите приложение, добавьте подписку и включите VPN.',
  }
}

type IssuedWelcomeTrial = Extract<WelcomeTrialResult, { status: 'granted' | 'provisioning' }>

// Срок выданного пробного; при отложенной выдаче — из снимка платежа (там срок приглашённого), затем из тарифа.
export async function welcomeTrialDurationDays(result: IssuedWelcomeTrial) {
  if (result.status === 'granted') return result.durationDays
  const payment = await prisma.payment.findUnique({
    where: { id: result.paymentId },
    select: { promoCodeSnapshot: true, plan: { select: { durationDays: true } } },
  })
  const snapshot = payment?.promoCodeSnapshot
  const granted =
    snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)
      ? (snapshot as { durationDays?: unknown }).durationDays
      : undefined
  if (typeof granted === 'number' && Number.isInteger(granted) && granted > 0) return granted
  return payment?.plan?.durationDays ?? null
}

// Сообщение на сайте и в письме после автоматической выдачи пробного.
// С { telegram: true } дублируется в Telegram с кнопкой «Подключить».
export async function notifyWelcomeTrialReady(
  userId: string,
  result: IssuedWelcomeTrial,
  options: { telegram?: boolean } = {}
) {
  const durationDays = await welcomeTrialDurationDays(result)
  if (!durationDays) return

  const { title, body } = welcomeTrialReadyText(durationDays)
  const ctaUrl = `${getAppUrl()}${SUBSCRIPTION_PATH}`
  await notifyUser({
    userId,
    type: 'BONUS_GRANTED',
    dedupeKey: `onboarding:trial-ready:${result.paymentId}`,
    title,
    body,
    actionHref: SUBSCRIPTION_PATH,
    actionLabel: 'Подключить',
    ...(options.telegram
      ? {
          telegramText: `${title}\n\n${body}`,
          telegramBotButtons: [{ label: '🔌 Подключить', data: 'avp:connect' }],
        }
      : {}),
    emailSubject: title,
    emailText: `${body}\n\nПодключить: ${ctaUrl}`,
    emailHtml: renderActionEmail({
      eyebrow: 'Пробный период',
      title,
      lead: body,
      body: 'Откройте кабинет, установите приложение и добавьте подписку — инструкция внутри.',
      ctaLabel: 'Подключить',
      ctaUrl,
      expiry: `Пробный период — ${pluralDays(durationDays)}.`,
      securityNote: 'Если вы не регистрировались, просто проигнорируйте это письмо.',
    }),
  })
}

// Автовыдача при входе: сайт (подтверждение email, новый пользователь Яндекса),
// /start в боте и мини-приложение. null — пробный не выдан; иначе notice —
// текст «VPN готов» для экрана, где человек окажется после входа.
// Сбой выдачи или уведомления не ломает вход.
export async function grantWelcomeTrialOnLogin(
  userId: string,
  channel: PurchaseChannel,
  logEvent: string
): Promise<{ notice?: string } | null> {
  let issued: { notice?: string } | null = null
  try {
    const trial = await grantWelcomeTrial({
      userId,
      channel,
      maxAccountAgeDays: AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS,
    })
    if (trial.status === 'ineligible') return null
    issued = {}
    const durationDays = await welcomeTrialDurationDays(trial)
    if (durationDays) {
      if (trial.referral) {
        issued.notice = referralWelcomeText({
          referrerName: trial.referral.referrerName,
          trialDays: durationDays,
          discountPercent: trial.referral.discountPercent,
        })
      } else {
        const { title, body } = welcomeTrialReadyText(durationDays)
        issued.notice = `${title}. ${body}`
      }
    }
    await notifyWelcomeTrialReady(userId, trial)
  } catch (error) {
    logWarn(logEvent, {
      userId,
      message: error instanceof Error ? error.message : 'unknown error',
    })
  }
  return issued
}
