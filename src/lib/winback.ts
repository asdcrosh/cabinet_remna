import { prisma } from '@/lib/prisma'
import { getAppUrl } from '@/lib/app-url'
import { renderActionEmail } from '@/lib/email-template'
import { notifyUser } from '@/lib/notifications'
import { grantNextPurchaseDiscount } from '@/lib/user-discounts'

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
const DAY7_MIN_MS = 7 * DAY_MS
const DAY7_MAX_MS = 14 * DAY_MS
const DAY25_MIN_MS = 25 * DAY_MS
const DAY25_MAX_MS = 35 * DAY_MS
const WINBACK_DISCOUNT_PERCENT = 20
const WINBACK_DISCOUNT_HOURS = 72
const PLANS_PATH = '/dashboard/plans'

export type WinbackBatchResult = {
  checked: number
  day7Sent: number
  day25Sent: number
}

async function alreadyNotified(userId: string, dedupeKey: string) {
  const [inApp, logged] = await Promise.all([
    prisma.userNotification.findFirst({ where: { userId, dedupeKey }, select: { id: true } }),
    prisma.notificationLog.findFirst({ where: { userId, dedupeKey }, select: { id: true } }),
  ])
  return Boolean(inApp || logged)
}

function formatMoscowDateTime(value: Date) {
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Moscow',
  }).format(value)
}

/**
 * Автоматический win-back для истёкших платящих пользователей:
 * - через 7 дней после окончания подписки — мягкое напоминание «вернуть доступ в 1 клик»;
 * - через 25 дней — разовая скидка −20% на 72 часа.
 */
export async function reconcileWinbackNotifications(options?: {
  batchSize?: number
  now?: Date
  shouldStop?: () => boolean
}): Promise<WinbackBatchResult> {
  const now = options?.now ?? new Date()
  const batchSize = options?.batchSize ?? 50
  const shouldStop = options?.shouldStop ?? (() => false)

  const minExpire = new Date(now.getTime() - DAY25_MAX_MS)
  const maxExpire = new Date(now.getTime() - DAY7_MIN_MS)

  const candidates = await prisma.subscription.findMany({
    where: {
      accessType: 'PAID',
      expireAt: { gte: minExpire, lte: maxExpire },
      user: {
        role: 'USER',
        payments: { some: { status: 'SUCCEEDED', amountKopecks: { gt: 0 } } },
        subscriptions: {
          none: {
            OR: [
              { status: 'ACTIVE', expireAt: { gt: now } },
              { accessType: { in: ['FREE', 'TEST'] } },
            ],
          },
        },
      },
    },
    orderBy: { expireAt: 'desc' },
    take: batchSize * 2,
    select: {
      id: true,
      userId: true,
      expireAt: true,
    },
  })

  // Берём только самую свежую истёкшую подписку на каждого пользователя.
  const latestByUser = new Map<string, { id: string; userId: string; expireAt: Date }>()
  for (const sub of candidates) {
    if (!latestByUser.has(sub.userId)) latestByUser.set(sub.userId, sub)
  }

  const result: WinbackBatchResult = { checked: 0, day7Sent: 0, day25Sent: 0 }
  const ctaUrl = `${getAppUrl()}${PLANS_PATH}`

  for (const sub of latestByUser.values()) {
    if (shouldStop() || result.checked >= batchSize) break
    result.checked += 1

    const recentPayment = await prisma.payment.count({
      where: {
        userId: sub.userId,
        createdAt: { gt: sub.expireAt },
        status: { in: ['PENDING', 'SUCCEEDED'] },
      },
    })
    if (recentPayment > 0) continue

    const elapsedMs = now.getTime() - sub.expireAt.getTime()

    if (elapsedMs >= DAY25_MIN_MS && elapsedMs <= DAY25_MAX_MS) {
      const dedupeKey = `winback:day25:${sub.id}`
      if (await alreadyNotified(sub.userId, dedupeKey)) continue

      const expiresAt = new Date(now.getTime() + WINBACK_DISCOUNT_HOURS * HOUR_MS)
      await grantNextPurchaseDiscount({
        userId: sub.userId,
        percent: WINBACK_DISCOUNT_PERCENT,
        expiresAt,
      }, now)

      const title = `Скидка −${WINBACK_DISCOUNT_PERCENT}% на возвращение`
      const body = `Подписка закончилась, но доступ можно вернуть со скидкой ${WINBACK_DISCOUNT_PERCENT}% до ${formatMoscowDateTime(expiresAt)} (МСК). Применится сама при оплате.`
      await notifyUser({
        userId: sub.userId,
        type: 'BONUS_GRANTED',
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
          eyebrow: 'Возвращение в сервис',
          title,
          lead: 'Дарим скидку на продление подписки.',
          body: 'Скидка применится автоматически при оплате любого тарифа.',
          ctaLabel: 'Выбрать тариф',
          ctaUrl,
          expiry: `Действует до ${formatMoscowDateTime(expiresAt)} (МСК).`,
          securityNote: 'Если подписка вам сейчас не нужна, просто проигнорируйте это письмо.',
        }),
      })
      result.day25Sent += 1
      continue
    }

    if (elapsedMs >= DAY7_MIN_MS && elapsedMs <= DAY7_MAX_MS) {
      const dedupeKey = `winback:day7:${sub.id}`
      if (await alreadyNotified(sub.userId, dedupeKey)) continue

      const title = 'Вернуть доступ к VPN в 1 клик'
      const body = 'Подписка закончилась неделю назад. Ваши настройки сохранены — продлите доступ, и VPN снова заработает.'
      await notifyUser({
        userId: sub.userId,
        type: 'SUBSCRIPTION_EXPIRING',
        dedupeKey,
        title,
        body,
        actionHref: PLANS_PATH,
        actionLabel: 'Продлить доступ',
        telegramText: `<b>${title}</b>\n\n${body}`,
        telegramBotButtons: [{ label: '💎 Выбрать тариф', data: 'avp:plans' }],
        emailSubject: title,
        emailText: `${body}\n\nВыбрать тариф: ${ctaUrl}`,
        emailHtml: renderActionEmail({
          eyebrow: 'Напоминание о подписке',
          title,
          lead: 'Ваши настройки сохранены.',
          body: 'Выберите удобный период — доступ восстановится автоматически.',
          ctaLabel: 'Продлить доступ',
          ctaUrl,
          expiry: 'Настройки и устройства сохранены — достаточно продлить тариф.',
          securityNote: 'Если подписка вам сейчас не нужна, просто проигнорируйте это письмо.',
        }),
      })
      result.day7Sent += 1
    }
  }

  return result
}
