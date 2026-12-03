import { Prisma, type PurchaseChannel, type WelcomeBonusSetting, type WelcomeBonusType } from '@prisma/client'
import { getAppUrl } from '@/lib/app-url'
import { logWarn } from '@/lib/logger'
import { renderActionEmail } from '@/lib/email-template'
import { notifyUser } from '@/lib/notifications'
import { buildPlanPurchaseSnapshot, calculatePlanPurchase } from '@/lib/plan-purchase'
import { prisma } from '@/lib/prisma'
import { provisionPaymentSubscription } from '@/lib/provisioning'
import { findRemnashopUserByTelegramId } from '@/lib/telegram-link-sync'

export const AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS = 7

const DAY_MS = 24 * 60 * 60 * 1000
const SUBSCRIPTION_PATH = '/dashboard/subscription'

export type WelcomeTrialResult =
  | { status: 'granted'; paymentId: string; planName: string; durationDays: number }
  | { status: 'provisioning'; paymentId: string }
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

export async function grantWelcomeTrial(
  input: { userId: string; channel: PurchaseChannel; maxAccountAgeDays?: number },
  now = new Date()
): Promise<WelcomeTrialResult> {
  const setting = await prisma.welcomeBonusSetting.findUnique({
    where: { id: 'default' },
    include: { trialPlan: true },
  })
  if (!setting?.enabled || !getAvailableWelcomeBonusTypes(setting, { trialUsed: false }).includes('TRIAL_PLAN')) {
    return ineligible('disabled')
  }
  const plan = setting.trialPlan
  if (!plan || !plan.isActive || !plan.isPromo) return ineligible('not_configured')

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

  let paymentId: string
  const pricing = calculatePlanPurchase(plan, plan.deviceLimit)
  const planSnapshot = buildPlanPurchaseSnapshot(plan, pricing)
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

  try {
    await provisionPaymentSubscription({
      userId: user.id,
      email: user.email,
      paymentId,
      plan: {
        id: plan.id,
        name: plan.name,
        durationDays: plan.durationDays,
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
    return { status: 'provisioning', paymentId }
  }

  return { status: 'granted', paymentId, planName: plan.name, durationDays: plan.durationDays }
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

export function welcomeTrialReadyText(durationDays: number): { title: string; body: string } {
  return {
    title: `VPN готов на ${pluralDays(durationDays)}`,
    body: 'Подключите за минуту: установите приложение, добавьте подписку и включите VPN.',
  }
}

type IssuedWelcomeTrial = Extract<WelcomeTrialResult, { status: 'granted' | 'provisioning' }>

// Срок выданного пробного; при отложенной выдаче — из тарифа платежа.
export async function welcomeTrialDurationDays(result: IssuedWelcomeTrial) {
  if (result.status === 'granted') return result.durationDays
  const payment = await prisma.payment.findUnique({
    where: { id: result.paymentId },
    select: { plan: { select: { durationDays: true } } },
  })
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
      const { title, body } = welcomeTrialReadyText(durationDays)
      issued.notice = `${title}. ${body}`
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
