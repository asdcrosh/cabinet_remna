import { prisma } from '@/lib/prisma'

export async function listFreeAccess(now: Date = new Date()) {
  const subscriptions = await prisma.subscription.findMany({
    where: {
      accessType: { in: ['FREE', 'TEST'] },
      status: { in: ['ACTIVE', 'LIMITED'] },
      expireAt: { gt: now },
    },
    orderBy: { expireAt: 'asc' },
    select: {
      accessType: true,
      accessReason: true,
      accessUntil: true,
      expireAt: true,
      user: {
        select: {
          id: true,
          name: true,
          telegramUsername: true,
          _count: { select: { devices: true } },
        },
      },
    },
  })

  return subscriptions.map((subscription) => ({
    userId: subscription.user.id,
    name: subscription.user.name,
    telegramUsername: subscription.user.telegramUsername,
    accessType: subscription.accessType as 'FREE' | 'TEST',
    accessReason: subscription.accessReason,
    accessUntil: subscription.accessUntil,
    overdue: subscription.accessUntil != null && subscription.accessUntil < now,
    deviceCount: subscription.user._count.devices,
    expireAt: subscription.expireAt,
  }))
}
