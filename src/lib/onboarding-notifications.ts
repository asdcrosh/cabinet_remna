import type { NotificationType } from '@prisma/client'
import { getAppUrl } from '@/lib/app-url'
import { renderActionEmail } from '@/lib/email-template'
import { logWarn } from '@/lib/logger'
import { notifyUser } from '@/lib/notifications'
import { buildPlanCatalog } from '@/lib/plan-catalog'
import { prisma } from '@/lib/prisma'
import { escapeTelegramHtml } from '@/lib/telegram-format'
import { effectiveNextPurchaseDiscountPercent, grantNextPurchaseDiscount } from '@/lib/user-discounts'
import { refreshUserVpnConnection } from '@/lib/vpn-connection-sync'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
// Кандидатов ищем за срок пробного + 2 дня (окно скидки после конца), но не меньше 7 дней.
const MIN_CANDIDATE_LOOKBACK_DAYS = 7
const CANDIDATE_LOOKBACK_MARGIN_DAYS = 2
const SUBSCRIPTION_PATH = '/dashboard/subscription'
const PLANS_PATH = '/dashboard/plans'

// Окна напоминаний от выдачи пробного: при простое воркера просроченное не досылаем.
const CONNECT_REMINDERS = [
  { key: 'connect-1h', fromMs: HOUR_MS, toMs: 6 * HOUR_MS },
  { key: 'connect-24h', fromMs: 24 * HOUR_MS, toMs: 30 * HOUR_MS },
] as const
// «Заканчивается завтра» — за сутки до конца; скидка — в первые 6 часов после конца.
const TRIAL_ENDING_WINDOW_MS = DAY_MS
const TRIAL_DISCOUNT_WINDOW_MS = 6 * HOUR_MS
const DEFAULT_DISCOUNT_SETTINGS = { percent: 20, hours: 48 }

type OnboardingSettings = { percent: number; hours: number; lookbackMs: number }

// Настройки приветственного бонуса читаем один раз за проход.
async function loadOnboardingSettings(): Promise<OnboardingSettings> {
  const row = await prisma.welcomeBonusSetting.findUnique({
    where: { id: 'default' },
    select: {
      trialEndDiscountPercent: true,
      trialEndDiscountHours: true,
      trialPlan: { select: { durationDays: true } },
    },
  })
  const trialDays = row?.trialPlan?.durationDays ?? 0
  const lookbackDays = Math.max(MIN_CANDIDATE_LOOKBACK_DAYS, trialDays + CANDIDATE_LOOKBACK_MARGIN_DAYS)
  return {
    ...(row ? { percent: row.trialEndDiscountPercent, hours: row.trialEndDiscountHours } : DEFAULT_DISCOUNT_SETTINGS),
    lookbackMs: lookbackDays * DAY_MS,
  }
}

const TRIAL_ENDING_TITLE = 'Пробный период заканчивается завтра'
const TRIAL_ENDING_TYPE: NotificationType = 'SUBSCRIPTION_EXPIRING'
const TRIAL_DISCOUNT_TYPE: NotificationType = 'BONUS_GRANTED'

const moscowDay = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'Europe/Moscow' })
const moscowTime = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Moscow',
})

// «4 декабря, 18:00» по Москве.
function formatMoscowDateTime(value: Date) {
  return `${moscowDay.format(value)}, ${moscowTime.format(value)}`
}

export type OnboardingCandidate = {
  redemptionId: string
  userId: string
  planId: string
  issuedAt: Date
  vpnFirstConnectedAt: Date | null
  // Последняя по expireAt подписка пользователя на пробный тариф.
  subscriptionExpireAt: Date | null
}

type NotifyOutcome = Awaited<ReturnType<typeof notifyUser>>

// Считаем только новую доставку: повтор по dedupeKey приходит как 'duplicate',
// отсутствие канала — как 'skipped'. Уведомление только «в приложении» не считается.
function delivered(result: NotifyOutcome | undefined) {
  return result?.telegram === 'sent' || result?.email === 'sent'
}

async function loadOnboardingCandidates(
  since: Date,
  batchSize: number,
  shouldStop: () => boolean
): Promise<OnboardingCandidate[]> {
  const candidates: OnboardingCandidate[] = []
  let cursor: string | undefined
  while (!shouldStop()) {
    const page = await loadCandidatePage(since, batchSize, cursor)
    candidates.push(...page.candidates)
    if (page.size < batchSize || !page.lastId) break
    cursor = page.lastId
  }
  return candidates
}

async function loadCandidatePage(since: Date, batchSize: number, cursor: string | undefined) {
  const redemptions = await prisma.trialPlanRedemption.findMany({
    where: {
      createdAt: { gte: since },
      payment: { subscriptionProvisionedAt: { not: null } },
      ...(cursor ? { id: { gt: cursor } } : {}),
    },
    orderBy: { id: 'asc' },
    take: batchSize,
    select: {
      id: true,
      userId: true,
      planId: true,
      createdAt: true,
      payment: { select: { subscriptionProvisionedAt: true } },
      user: { select: { vpnFirstConnectedAt: true } },
    },
  })
  if (redemptions.length === 0) return { candidates: [], size: 0, lastId: undefined }

  const subscriptions = await prisma.subscription.findMany({
    where: {
      userId: { in: redemptions.map((item) => item.userId) },
      planId: { in: redemptions.map((item) => item.planId) },
    },
    orderBy: { expireAt: 'desc' },
    select: { userId: true, planId: true, expireAt: true },
  })
  const latestExpiry = new Map<string, Date>()
  for (const subscription of subscriptions) {
    const key = `${subscription.userId}:${subscription.planId}`
    if (!latestExpiry.has(key)) latestExpiry.set(key, subscription.expireAt)
  }

  return {
    size: redemptions.length,
    lastId: redemptions[redemptions.length - 1]?.id,
    candidates: redemptions.map((item) => ({
      redemptionId: item.id,
      userId: item.userId,
      planId: item.planId,
      issuedAt: item.payment.subscriptionProvisionedAt ?? item.createdAt,
      vpnFirstConnectedAt: item.user.vpnFirstConnectedAt,
      subscriptionExpireAt: latestExpiry.get(`${item.userId}:${item.planId}`) ?? null,
    })),
  }
}

// Уже отправляли (запись в приложении или в журнале доставки): не собираем витрину
// и не выдаём скидку на каждом тике. Ключи — как в notifyUser: `${type}:${dedupeKey}`.
async function alreadyNotified(userId: string, type: NotificationType, dedupeKey: string) {
  const key = `${type}:${dedupeKey}`
  const [inApp, delivery] = await Promise.all([
    prisma.userNotification.findFirst({ where: { userId, dedupeKey: key }, select: { id: true } }),
    prisma.notificationLog.findFirst({ where: { userId, dedupeKey: key }, select: { id: true } }),
  ])
  return Boolean(inApp || delivery)
}

// Синхронизатор подключений ходит в панель раз в несколько часов: перед первой
// отправкой в окне спрашиваем панель об этом пользователе, чтобы не напоминать подключившемуся.
type FreshConnection = () => Promise<Date | null>

function freshConnection(candidate: OnboardingCandidate): FreshConnection {
  let result: Promise<Date | null> | null = null
  return () => {
    result ??= (async () => {
      if (candidate.vpnFirstConnectedAt) return candidate.vpnFirstConnectedAt
      const { updated } = await refreshUserVpnConnection(candidate.userId)
      if (!updated) return null
      const user = await prisma.user.findUnique({
        where: { id: candidate.userId },
        select: { vpnFirstConnectedAt: true },
      })
      return user?.vpnFirstConnectedAt ?? null
    })()
    return result
  }
}

async function hasPaidPurchase(userId: string) {
  const paid = await prisma.payment.count({
    where: { userId, status: 'SUCCEEDED', amountKopecks: { gt: 0 } },
  })
  return paid > 0
}

async function sendConnectReminder(candidate: OnboardingCandidate, key: string) {
  const title = 'Вы ещё не подключили VPN'
  const body = 'Это займёт минуту: установите приложение, добавьте подписку и включите VPN.'
  const ctaUrl = `${getAppUrl()}${SUBSCRIPTION_PATH}`
  return notifyUser({
    userId: candidate.userId,
    type: CONNECT_REMINDER_TYPE,
    dedupeKey: connectReminderKey(candidate, key),
    title,
    body,
    actionHref: SUBSCRIPTION_PATH,
    actionLabel: 'Подключить',
    telegramText: `<b>${title}</b>\n\n${body}`,
    telegramBotButtons: [
      { label: '🔌 Подключить', data: 'avp:connect' },
      { label: '🛟 Не получается — написать в поддержку', data: 'avp:sup:new' },
    ],
    emailSubject: title,
    emailText: `${body}\n\nПодключить: ${ctaUrl}`,
    emailHtml: renderActionEmail({
      eyebrow: 'Пробный период',
      title,
      lead: 'Пробный период уже идёт, но VPN ещё не включён.',
      body,
      ctaLabel: 'Подключить',
      ctaUrl,
      expiry: 'Пробный период действует, пока не закончится срок подписки.',
      securityNote: 'Если вы не регистрировались, просто проигнорируйте это письмо.',
    }),
  })
}

const CONNECT_REMINDER_TYPE: NotificationType = 'BONUS_GRANTED'

function connectReminderKey(candidate: OnboardingCandidate, key: string) {
  return `onboarding:${key}:${candidate.redemptionId}`
}

async function processConnectReminder(candidate: OnboardingCandidate, now: Date, connection: FreshConnection) {
  if (candidate.vpnFirstConnectedAt) return false
  if (!candidate.subscriptionExpireAt || candidate.subscriptionExpireAt <= now) return false
  const ageMs = now.getTime() - candidate.issuedAt.getTime()
  const reminder = CONNECT_REMINDERS.find((item) => ageMs >= item.fromMs && ageMs < item.toMs)
  if (!reminder) return false
  if (await alreadyNotified(candidate.userId, CONNECT_REMINDER_TYPE, connectReminderKey(candidate, reminder.key))) return false
  if (await connection()) return false
  return delivered(await sendConnectReminder(candidate, reminder.key))
}

// Цены за месяц по платным срочным тарифам; первая самая низкая — «выгоднее всего».
async function monthlyOffers(userId: string) {
  const catalog = await buildPlanCatalog({ userId })
  const offers = catalog.plans
    .filter((plan) => !plan.isPromo && !plan.unlimitedDuration && plan.priceKopecks > 0 && plan.durationDays > 0)
    .map((plan) => ({
      id: plan.id,
      name: plan.name,
      monthlyRubles: Math.round(plan.priceKopecks * 30 / plan.durationDays / 100),
    }))
  const best = offers.reduce<(typeof offers)[number] | null>(
    (min, offer) => (!min || offer.monthlyRubles < min.monthlyRubles ? offer : min),
    null
  )
  return { offers, best }
}

async function sendTrialEnding(candidate: OnboardingCandidate, dedupeKey: string) {
  const title = TRIAL_ENDING_TITLE
  if (!candidate.vpnFirstConnectedAt) {
    const body = 'Вы ещё не подключились. Напишите нам — поможем настроить.'
    const ctaUrl = `${getAppUrl()}${SUBSCRIPTION_PATH}`
    return notifyUser({
      userId: candidate.userId,
      type: TRIAL_ENDING_TYPE,
      dedupeKey,
      title,
      body,
      actionHref: SUBSCRIPTION_PATH,
      actionLabel: 'Подключить',
      telegramText: `<b>${title}</b>\n\n${body}`,
      telegramBotButtons: [
        { label: '🔌 Подключить', data: 'avp:connect' },
        { label: '🛟 Написать в поддержку', data: 'avp:sup:new' },
      ],
      emailSubject: title,
      emailText: `${body}\n\nПодключить: ${ctaUrl}`,
      emailHtml: renderActionEmail({
        eyebrow: 'Пробный период',
        title,
        lead: 'Пробный период скоро закончится, а VPN ещё не включён.',
        body,
        ctaLabel: 'Подключить',
        ctaUrl,
        expiry: 'Пробный период закончится в течение суток.',
        securityNote: 'Если вы не регистрировались, просто проигнорируйте это письмо.',
      }),
    })
  }

  const { offers, best } = await monthlyOffers(candidate.userId)
  const line = (offer: (typeof offers)[number], name: string) =>
    `${name} — ${offer.monthlyRubles} ₽/мес${offer === best ? ' — выгоднее всего' : ''}`
  const body = offers.length
    ? offers.map((offer) => line(offer, offer.name)).join('\n')
    : 'Выберите тариф, чтобы VPN продолжил работать.'
  const telegramBody = offers.length
    ? offers.map((offer) => line(offer, escapeTelegramHtml(offer.name))).join('\n')
    : body
  const ctaUrl = `${getAppUrl()}${PLANS_PATH}`
  return notifyUser({
    userId: candidate.userId,
    type: TRIAL_ENDING_TYPE,
    dedupeKey,
    title,
    body,
    actionHref: PLANS_PATH,
    actionLabel: 'Выбрать тариф',
    telegramText: `<b>${title}</b>\n\n${telegramBody}`,
    telegramBotButtons: [
      ...(best ? [{ label: `💳 Оплатить «${best.name}»`, data: `avp:pay:${best.id}` }] : []),
      { label: '💎 Все тарифы', data: 'avp:plans' },
    ],
    emailSubject: title,
    emailText: `${body}\n\nВыбрать тариф: ${ctaUrl}`,
    emailHtml: renderActionEmail({
      eyebrow: 'Пробный период',
      title,
      lead: 'Продолжить можно на любом тарифе — VPN будет работать без перерыва.',
      body,
      ctaLabel: 'Выбрать тариф',
      ctaUrl,
      expiry: 'Пробный период закончится в течение суток.',
      securityNote: 'Если вы не регистрировались, просто проигнорируйте это письмо.',
    }),
  })
}

async function processTrialEnding(candidate: OnboardingCandidate, now: Date, connection: FreshConnection) {
  if (!candidate.subscriptionExpireAt) return false
  const leftMs = candidate.subscriptionExpireAt.getTime() - now.getTime()
  if (leftMs <= 0 || leftMs > TRIAL_ENDING_WINDOW_MS) return false
  const dedupeKey = `onboarding:trial-ending:${candidate.redemptionId}`
  if (await alreadyNotified(candidate.userId, TRIAL_ENDING_TYPE, dedupeKey)) return false
  if (await hasPaidPurchase(candidate.userId)) return false
  const vpnFirstConnectedAt = await connection()
  return delivered(await sendTrialEnding({ ...candidate, vpnFirstConnectedAt }, dedupeKey))
}

// Платёж после конца пробного (ожидает или прошёл): человек уже покупает.
async function hasPaymentSince(userId: string, since: Date) {
  const payments = await prisma.payment.count({
    where: { userId, createdAt: { gt: since }, status: { in: ['PENDING', 'SUCCEEDED'] } },
  })
  return payments > 0
}

async function sendTrialDiscount(userId: string, dedupeKey: string, percent: number, expiresAt: Date | null) {
  const title = `Скидка −${percent}% на первую покупку`
  const body = `${expiresAt ? `Действует до ${formatMoscowDateTime(expiresAt)} (МСК). ` : ''}`
    + 'Применится сама при оплате любого тарифа.'
  const ctaUrl = `${getAppUrl()}${PLANS_PATH}`
  return notifyUser({
    userId,
    type: TRIAL_DISCOUNT_TYPE,
    dedupeKey,
    title,
    body,
    actionHref: PLANS_PATH,
    actionLabel: 'Выбрать тариф',
    telegramText: `<b>${title}</b>\n\n${body}`,
    telegramBotButtons: [{ label: '💎 Выбрать тариф', data: 'avp:plans' }],
    emailSubject: title,
    emailText: `${body}\n\nВыбрать тариф: ${ctaUrl}`,
    emailHtml: renderActionEmail({
      eyebrow: 'Пробный период закончился',
      title,
      lead: 'Пробный период закончился. Продолжить можно со скидкой.',
      // Срок скидки — в блоке срока ниже, телом его не повторяем.
      body: 'Применится сама при оплате любого тарифа.',
      ctaLabel: 'Выбрать тариф',
      ctaUrl,
      expiry: expiresAt ? `Скидка действует до ${formatMoscowDateTime(expiresAt)} (МСК).` : 'Скидка применится к следующей оплате.',
      securityNote: 'Если вы не регистрировались, просто проигнорируйте это письмо.',
    }),
  })
}

async function loadUserDiscount(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: { nextPurchaseDiscountPercent: true, nextPurchaseDiscountExpiresAt: true },
  })
}

async function processTrialDiscount(candidate: OnboardingCandidate, now: Date, settings: OnboardingSettings) {
  if (!candidate.subscriptionExpireAt) return false
  const sinceEndMs = now.getTime() - candidate.subscriptionExpireAt.getTime()
  if (sinceEndMs < 0 || sinceEndMs >= TRIAL_DISCOUNT_WINDOW_MS) return false
  if (settings.percent <= 0) return false
  const dedupeKey = `onboarding:trial-discount:${candidate.redemptionId}`
  if (await alreadyNotified(candidate.userId, TRIAL_DISCOUNT_TYPE, dedupeKey)) return false
  if (await hasPaidPurchase(candidate.userId)) return false
  if (await hasPaymentSince(candidate.userId, candidate.subscriptionExpireAt)) return false

  // Выдача идемпотентна по сроку скидки: оплата обнуляет процент, но срок оставляет,
  // поэтому совпавший срок значит «эту скидку уже выдавали» — повторно не выдаём.
  const expiresAt = new Date(candidate.subscriptionExpireAt.getTime() + settings.hours * HOUR_MS)
  const current = await loadUserDiscount(candidate.userId)
  const alreadyGranted = current?.nextPurchaseDiscountExpiresAt?.getTime() === expiresAt.getTime()
  if (!alreadyGranted) {
    await grantNextPurchaseDiscount({ userId: candidate.userId, percent: settings.percent, expiresAt }, now)
  }
  // Бо́льшая действующая скидка остаётся — в сообщении её настоящие процент и срок.
  const user = alreadyGranted ? current : await loadUserDiscount(candidate.userId)
  const percent = user ? effectiveNextPurchaseDiscountPercent(user, now) : 0
  if (percent <= 0) return false
  return delivered(await sendTrialDiscount(candidate.userId, dedupeKey, percent, user?.nextPurchaseDiscountExpiresAt ?? null))
}

export async function reconcileOnboardingNotifications(options?: {
  now?: Date
  batchSize?: number
  shouldStop?: () => boolean
}) {
  const now = options?.now ?? new Date()
  const batchSize = options?.batchSize ?? 100
  const shouldStop = options?.shouldStop ?? (() => false)

  const settings = await loadOnboardingSettings()
  const candidates = await loadOnboardingCandidates(new Date(now.getTime() - settings.lookbackMs), batchSize, shouldStop)

  // Счётчики — только реальные доставки (см. delivered), не каждый тик.
  let connectReminders = 0
  let trialEnding = 0
  let trialDiscounts = 0
  for (const candidate of candidates) {
    if (shouldStop()) break
    try {
      const connection = freshConnection(candidate)
      if (await processConnectReminder(candidate, now, connection)) connectReminders += 1
      if (await processTrialEnding(candidate, now, connection)) trialEnding += 1
      if (await processTrialDiscount(candidate, now, settings)) trialDiscounts += 1
    } catch (error) {
      logWarn('onboarding.candidate_failed', {
        redemptionId: candidate.redemptionId,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return { connectReminders, trialEnding, trialDiscounts }
}
