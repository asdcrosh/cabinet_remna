import { prisma } from './prisma'
import { createAdminNotification } from './admin-notifications'
import { adminTelegramConfigured } from './admin-telegram-notifications'

const day = 86_400_000
const moscow = 3 * 3_600_000

export function reportStart(now: Date, yesterday = false) {
  return new Date(Math.floor((now.getTime() + moscow) / day) * day - moscow - (yesterday ? day : 0))
}

export function paidDuring(start: Date) {
  return { status: 'SUCCEEDED' as const, amountKopecks: { gt: 0 },
    paidAt: { gte: start, lt: new Date(start.getTime() + day) } }
}

export async function adminReport(start: Date) {
  const where = paidDuring(start)
  const [income, connected, renewals] = await Promise.all([
    prisma.payment.groupBy({ by: ['provider'], where, _count: true, _sum: { amountKopecks: true, starsAmount: true } }),
    prisma.user.count({ where: { vpnFirstConnectedAt: where.paidAt } }),
    // Каждая платная подписка после первой, включая повторную покупку в тот же день.
    prisma.$queryRaw<{ total: number }[]>`
      SELECT count(*)::int AS total FROM "Payment" p
      WHERE p.status = 'SUCCEEDED' AND p."purchaseType" = 'SUBSCRIPTION' AND p."amountKopecks" > 0
        AND p."paidAt" >= ${start} AND p."paidAt" < ${where.paidAt.lt}
        AND EXISTS (
          SELECT 1 FROM "Payment" prev WHERE prev."userId" = p."userId"
            AND prev.status = 'SUCCEEDED' AND prev."purchaseType" = 'SUBSCRIPTION' AND prev."amountKopecks" > 0
            AND (prev."paidAt", prev.id) < (p."paidAt", p.id)
        )`,
  ])
  const rubles = income.reduce((sum, item) => item.provider === 'TELEGRAM_STARS'
    ? sum : sum + (item._sum.amountKopecks ?? 0), 0) / 100
  const stars = income.find(item => item.provider === 'TELEGRAM_STARS')?._sum.starsAmount ?? 0
  return {
    title: `Отчёт за ${start.toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' })} · МСК`,
    rows: [
      ['Поступления', `${rubles.toLocaleString('ru-RU')} ₽`],
      ['Telegram Stars', `${stars} ⭐`],
      ['Успешные оплаты', String(income.reduce((sum, item) => sum + item._count, 0))],
      ['Первые подключения', String(connected)],
      ['Повторные покупки подписки', String(renewals[0]?.total ?? 0)],
    ],
  }
}

export async function enqueueAdminDailyReport(now = new Date()) {
  const start = reportStart(now, true)
  if (now.getTime() < start.getTime() + day + 9 * 3_600_000 || !adminTelegramConfigured()) return
  const dedupeKey = `admin:daily:${start.getTime()}`
  if (await prisma.adminNotification.findUnique({ where: { dedupeKey }, select: { id: true } })) return
  const { title, rows } = await adminReport(start)
  const body = rows.map(([label, value]) => `${label} — ${value}`).join('\n')
  // Общая лента доступна и модераторам. Цифры остаются в административном чате.
  await createAdminNotification({ type: 'ADMIN_DAILY_REPORT', dedupeKey, title, body: 'Отчёт подготовлен для администраторов.',
    telegram: { text: `<b>${title}</b>\n${body}` } })
}
