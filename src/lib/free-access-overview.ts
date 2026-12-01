import type { SubscriptionAccessType, SubscriptionStatus } from '@prisma/client'

export function isAccessOverdue(accessUntil: Date | null, now: Date): boolean {
  return accessUntil != null && accessUntil.getTime() < now.getTime()
}

export function pickSubscriptionForAccess<
  T extends { accessType: SubscriptionAccessType; status: SubscriptionStatus; expireAt: Date },
>(subscriptions: T[], access: SubscriptionAccessType, now: Date): T | null {
  return subscriptions.find((item) => (
    item.accessType === access
    && (item.status === 'ACTIVE' || item.status === 'LIMITED')
    && item.expireAt.getTime() > now.getTime()
  )) ?? null
}
