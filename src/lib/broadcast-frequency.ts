import { prisma } from '@/lib/prisma'

// Рекламные рассылки — не чаще одной в 7 дней на пользователя.
// «Служебные» кампании (service) не учитываются и не ограничиваются.
export const PROMO_FREQUENCY_DAYS = 7

export async function findRecentPromoRecipientIds(userIds: string[], now: Date) {
  if (userIds.length === 0) return new Set<string>()
  const since = new Date(now.getTime() - PROMO_FREQUENCY_DAYS * 24 * 60 * 60 * 1000)
  const rows = await prisma.broadcastDelivery.findMany({
    where: {
      userId: { in: userIds },
      createdAt: { gte: since },
      status: { not: 'CANCELED' },
      campaign: { service: false },
    },
    select: { userId: true },
    distinct: ['userId'],
  })
  return new Set(rows.map((row) => row.userId))
}

export async function applyPromoFrequencyLimit<T extends { id: string }>(
  users: T[],
  options: { service: boolean; now: Date }
): Promise<{ users: T[]; skipped: number }> {
  if (options.service) return { users, skipped: 0 }
  const recent = await findRecentPromoRecipientIds(users.map((user) => user.id), options.now)
  if (recent.size === 0) return { users, skipped: 0 }
  const allowed = users.filter((user) => !recent.has(user.id))
  return { users: allowed, skipped: users.length - allowed.length }
}
