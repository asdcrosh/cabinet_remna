import { notifySubscriptionExpiring } from './notifications'
import { prisma } from './prisma'

const DAY_MS = 24 * 60 * 60 * 1000

type ExpiryCandidate = { id: string; userId: string; planId: string | null }

// Неоплаченный пробный: у пользователя есть выдача пробного на тариф этой подписки
// и ни одной успешной платной оплаты. Эти моменты ведёт онбординг (п. 10.5),
// общие «истекает» и «истекла» таким подпискам не шлём. Два запроса на всю пачку.
async function findUnpaidTrialSubscriptionIds(subscriptions: ExpiryCandidate[]) {
  const userIds = [...new Set(subscriptions.map((item) => item.userId))]
  if (userIds.length === 0) return new Set<string>()
  const [redemptions, payers] = await Promise.all([
    prisma.trialPlanRedemption.findMany({
      where: { userId: { in: userIds } },
      select: { userId: true, planId: true },
    }),
    prisma.payment.findMany({
      where: { userId: { in: userIds }, status: 'SUCCEEDED', amountKopecks: { gt: 0 } },
      distinct: ['userId'],
      select: { userId: true },
    }),
  ])
  const trialKeys = new Set(redemptions.map((item) => `${item.userId}:${item.planId}`))
  const paidUsers = new Set(payers.map((item) => item.userId))
  return new Set(subscriptions
    .filter((item) => item.planId && trialKeys.has(`${item.userId}:${item.planId}`) && !paidUsers.has(item.userId))
    .map((item) => item.id))
}

export async function reconcileSubscriptionExpiryNotifications(options?: {
  now?: Date
  batchSize?: number
  shouldStop?: () => boolean
}) {
  const now = options?.now ?? new Date()
  const nowMs = now.getTime()
  const batchSize = options?.batchSize ?? 100
  const shouldStop = options?.shouldStop ?? (() => false)
  const select = {
    id: true,
    userId: true,
    planId: true,
    expireAt: true,
    plan: { select: { name: true } },
  } as const

  const [upcoming, graceEnding, expired] = await Promise.all([
    prisma.subscription.findMany({
      where: {
        status: { in: ['ACTIVE', 'LIMITED'] },
        expireAt: {
          gt: now,
          lte: new Date(nowMs + 3 * DAY_MS),
        },
      },
      orderBy: { expireAt: 'asc' },
      take: batchSize,
      select,
    }),
    prisma.subscription.findMany({
      where: {
        status: 'LIMITED',
        graceExpireAt: {
          gt: now,
          lte: new Date(nowMs + DAY_MS),
        },
      },
      orderBy: { graceExpireAt: 'asc' },
      take: batchSize,
      select: {
        id: true,
        userId: true,
        planId: true,
        graceExpireAt: true,
        plan: { select: { name: true } },
      },
    }),
    prisma.subscription.findMany({
      where: {
        status: { in: ['ACTIVE', 'LIMITED', 'EXPIRED'] },
        graceExpireAt: null,
        expireAt: {
          gt: new Date(nowMs - DAY_MS),
          lte: now,
        },
      },
      orderBy: { expireAt: 'desc' },
      take: batchSize,
      select,
    }),
  ])

  const unpaidTrials = await findUnpaidTrialSubscriptionIds([...upcoming, ...expired])

  let sent = 0
  for (const subscription of upcoming) {
    if (shouldStop()) break
    if (unpaidTrials.has(subscription.id)) continue
    const leftMs = subscription.expireAt.getTime() - nowMs
    await notifySubscriptionExpiring({
      userId: subscription.userId,
      subscriptionId: subscription.id,
      expireAt: subscription.expireAt,
      stage: leftMs <= DAY_MS ? '1d' : '3d',
      planId: subscription.planId,
      planName: subscription.plan?.name,
    })
    sent += 1
  }

  for (const subscription of graceEnding) {
    if (shouldStop()) break
    if (!subscription.graceExpireAt) continue
    await notifySubscriptionExpiring({
      userId: subscription.userId,
      subscriptionId: subscription.id,
      expireAt: subscription.graceExpireAt,
      stage: 'grace_1d',
      planId: subscription.planId,
      planName: subscription.plan?.name,
    })
    sent += 1
  }

  for (const subscription of expired) {
    if (shouldStop()) break
    if (unpaidTrials.has(subscription.id)) continue
    await notifySubscriptionExpiring({
      userId: subscription.userId,
      subscriptionId: subscription.id,
      expireAt: subscription.expireAt,
      stage: 'expired',
      planId: subscription.planId,
      planName: subscription.plan?.name,
    })
    sent += 1
  }

  return { checked: upcoming.length + graceEnding.length + expired.length, sent }
}
