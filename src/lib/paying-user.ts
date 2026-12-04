import type { SubscriptionAccessType, SubscriptionStatus } from '@prisma/client'
import { prisma } from './prisma'

export const ACTIVE_STATUSES: SubscriptionStatus[] = ['ACTIVE', 'LIMITED']

export function isPayingSubscription(
  input: {
    accessType: SubscriptionAccessType
    status: SubscriptionStatus
    expireAt: Date
    hasPaidPayment: boolean
  },
  now: Date = new Date()
): boolean {
  return (
    input.accessType === 'PAID' &&
    ACTIVE_STATUSES.includes(input.status) &&
    input.expireAt.getTime() > now.getTime() &&
    input.hasPaidPayment
  )
}

export async function getPayingStatus(
  userId: string,
  now: Date = new Date()
): Promise<{ paying: boolean; accessType: SubscriptionAccessType | null; subscriptionId: string | null }> {
  const subscription = await prisma.subscription.findFirst({
    where: { userId, status: { in: ACTIVE_STATUSES }, expireAt: { gt: now } },
    orderBy: { expireAt: 'desc' },
    select: { id: true, accessType: true, status: true, expireAt: true },
  })

  if (!subscription) return { paying: false, accessType: null, subscriptionId: null }

  const paidCount = await prisma.payment.count({
    where: { userId, status: 'SUCCEEDED', amountKopecks: { gt: 0 } },
  })

  return {
    paying: isPayingSubscription({ ...subscription, hasPaidPayment: paidCount > 0 }, now),
    accessType: subscription.accessType,
    subscriptionId: subscription.id,
  }
}

// Число платящих клиентов одним запросом: успешная оплата > 0 и активная платная подписка.
export function countPayingUsers(now: Date = new Date()): Promise<number> {
  return prisma.user.count({
    where: {
      role: 'USER',
      payments: { some: { status: 'SUCCEEDED', amountKopecks: { gt: 0 } } },
      subscriptions: {
        some: { accessType: 'PAID', status: { in: ACTIVE_STATUSES }, expireAt: { gt: now } },
      },
    },
  })
}
