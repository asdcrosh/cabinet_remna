import { getAppUrl } from './app-url'
import { getBonusBoxConfig, getBonusBoxSettings, grantWeeklyBonusBoxAttempts } from './bonus-box'
import { getCurrentWeeklyBonusDate } from './bonus-box-overview'
import { isFeatureEnabled } from './feature-flags'
import { logWarn } from './logger'
import { notifyUser } from './notifications'
import { prisma } from './prisma'

// Москва без перехода на летнее время: всегда UTC+3.
const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const REMINDER_FROM_HOUR_MSK = 18

const TITLE = 'Есть вращение рулетки'
const BODY = 'Крутите — может выпасть скидка или дополнительное устройство.'
const ACTION_HREF = '/dashboard/bonus-box'
const ACTION_LABEL = 'Крутить'

export function isWeeklyReminderWindow(now: Date, weeklyDay: number) {
  const moscow = new Date(now.getTime() + MOSCOW_OFFSET_MS)
  return moscow.getUTCDay() === weeklyDay && moscow.getUTCHours() >= REMINDER_FROM_HOUR_MSK
}

export function weeklyReminderDedupeKey(userId: string, now: Date, weeklyDay: number) {
  // Дата считается так же, как при начислении (полночь по часовому поясу сервера).
  const date = getCurrentWeeklyBonusDate(now, weeklyDay)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  // NotificationLog уникален по (канал, ключ) без привязки к пользователю — поэтому userId в ключе.
  return `bonus-weekly:${userId}:${date.getFullYear()}-${month}-${day}`
}

function startOfMoscowDay(now: Date) {
  const shifted = now.getTime() + MOSCOW_OFFSET_MS
  return new Date(shifted - (shifted % DAY_MS) - MOSCOW_OFFSET_MS)
}

export async function sendWeeklyBonusBoxReminders(options: {
  now?: Date
  batchSize?: number
  shouldStop?: () => boolean
} = {}) {
  const now = options.now ?? new Date()
  const batchSize = options.batchSize ?? 50
  const shouldStop = options.shouldStop ?? (() => false)
  const result = { checked: 0, sent: 0, skipped: 0 }

  const config = getBonusBoxConfig()
  if (!isWeeklyReminderWindow(now, config.weeklyDay)) return result
  if (!await isFeatureEnabled('bonusBox') || !config.enabled || !config.weeklyEnabled) return result
  const settings = await getBonusBoxSettings()
  if (!settings.weeklyReminderEnabled) return result

  const dayStart = startOfMoscowDay(now)
  const appUrl = getAppUrl()

  let afterId: string | undefined
  while (!shouldStop()) {
    const users = await prisma.user.findMany({
      where: {
        id: afterId ? { gt: afterId } : undefined,
        subscriptions: {
          some: { status: { in: ['ACTIVE', 'LIMITED'] }, expireAt: { gt: now } },
        },
        // notifyUser применяет этот флаг только к рассылкам, поэтому отсекаем здесь.
        NOT: { notificationPreference: { is: { broadcastsEnabled: false } } },
      },
      select: { id: true },
      orderBy: { id: 'asc' },
      take: batchSize,
    })
    if (users.length === 0) break
    afterId = users.at(-1)?.id

    for (const user of users) {
      if (shouldStop()) break
      result.checked++
      try {
        if (await remindUser(user.id)) result.sent++
        else result.skipped++
      } catch (error) {
        result.skipped++
        logWarn('bonus_box_reminders.user_failed', {
          userId: user.id,
          errorType: error instanceof Error ? error.name : 'unknown',
        })
      }
    }
    if (users.length < batchSize) break
  }
  return result

  async function remindUser(userId: string) {
    await grantWeeklyBonusBoxAttempts(userId)
    const unused = await prisma.bonusBoxAttempt.count({
      where: {
        userId,
        usedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
      },
    })
    if (unused === 0) return false

    // Не пишем в тот же день, когда уже ушла рекламная рассылка.
    const promoToday = await prisma.broadcastDelivery.count({
      where: {
        userId,
        createdAt: { gte: dayStart },
        status: { not: 'CANCELED' },
        campaign: { service: false },
      },
    })
    if (promoToday > 0) return false

    const outcome = await notifyUser({
      userId,
      type: 'BONUS_GRANTED',
      dedupeKey: weeklyReminderDedupeKey(userId, now, config.weeklyDay),
      title: TITLE,
      body: BODY,
      actionHref: ACTION_HREF,
      actionLabel: ACTION_LABEL,
      telegramText: `<b>${TITLE}</b>\n${BODY}`,
      telegramBotButtons: [{ label: '🎰 Крутить', data: 'avp:bonus' }],
      telegramActionUrl: `${appUrl}${ACTION_HREF}`,
      telegramActionLabel: ACTION_LABEL,
    })
    return outcome.telegram === 'sent'
  }
}
