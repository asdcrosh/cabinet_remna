import { getAppUrl } from '@/lib/app-url'
import { renderActionEmail } from '@/lib/email-template'
import { notifyUser } from '@/lib/notifications'
import { prisma } from '@/lib/prisma'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const CANDIDATE_MAX_AGE_MS = 7 * DAY_MS
const SUBSCRIPTION_PATH = '/dashboard/subscription'

// Окна напоминаний от выдачи пробного: при простое воркера просроченное не досылаем.
const CONNECT_REMINDERS = [
  { key: 'connect-1h', fromMs: HOUR_MS, toMs: 6 * HOUR_MS },
  { key: 'connect-24h', fromMs: 24 * HOUR_MS, toMs: 30 * HOUR_MS },
] as const

export type OnboardingCandidate = {
  redemptionId: string
  userId: string
  planId: string
  issuedAt: Date
  vpnFirstConnectedAt: Date | null
  // Последняя по expireAt подписка пользователя на пробный тариф.
  subscriptionExpireAt: Date | null
}

async function loadOnboardingCandidates(now: Date, batchSize: number): Promise<OnboardingCandidate[]> {
  const redemptions = await prisma.trialPlanRedemption.findMany({
    where: {
      createdAt: { gte: new Date(now.getTime() - CANDIDATE_MAX_AGE_MS) },
      payment: { subscriptionProvisionedAt: { not: null } },
    },
    orderBy: { createdAt: 'desc' },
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
  if (redemptions.length === 0) return []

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

  return redemptions.map((item) => ({
    redemptionId: item.id,
    userId: item.userId,
    planId: item.planId,
    issuedAt: item.payment.subscriptionProvisionedAt ?? item.createdAt,
    vpnFirstConnectedAt: item.user.vpnFirstConnectedAt,
    subscriptionExpireAt: latestExpiry.get(`${item.userId}:${item.planId}`) ?? null,
  }))
}

async function sendConnectReminder(candidate: OnboardingCandidate, key: string) {
  const title = 'Вы ещё не подключили VPN'
  const body = 'Это займёт минуту: установите приложение, добавьте подписку и включите VPN.'
  const ctaUrl = `${getAppUrl()}${SUBSCRIPTION_PATH}`
  await notifyUser({
    userId: candidate.userId,
    type: 'BONUS_GRANTED',
    dedupeKey: `onboarding:${key}:${candidate.redemptionId}`,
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

export async function reconcileOnboardingNotifications(options?: {
  now?: Date
  batchSize?: number
  shouldStop?: () => boolean
}) {
  const now = options?.now ?? new Date()
  const batchSize = options?.batchSize ?? 100
  const shouldStop = options?.shouldStop ?? (() => false)

  const candidates = await loadOnboardingCandidates(now, batchSize)

  // Считаем каждый вызов notifyUser; повторы отсекает dedupeKey внутри уведомления.
  let connectReminders = 0
  for (const candidate of candidates) {
    if (shouldStop()) break
    if (candidate.vpnFirstConnectedAt) continue
    if (!candidate.subscriptionExpireAt || candidate.subscriptionExpireAt <= now) continue
    const ageMs = now.getTime() - candidate.issuedAt.getTime()
    const reminder = CONNECT_REMINDERS.find((item) => ageMs >= item.fromMs && ageMs < item.toMs)
    if (!reminder) continue
    await sendConnectReminder(candidate, reminder.key)
    connectReminders += 1
  }

  return { connectReminders, trialEnding: 0, trialDiscounts: 0 }
}
