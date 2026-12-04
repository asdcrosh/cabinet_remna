import type {
  BonusBoxPrizeAudience,
  SubscriptionAccessType,
  SubscriptionStatus,
} from '@prisma/client'
import { isPayingSubscription } from './paying-user'

export type BonusBoxAudience = 'PAYING' | 'NON_PAYING'

const ACTIVE_STATUSES: SubscriptionStatus[] = ['ACTIVE', 'LIMITED']

// Платящий для рулетки: платная подписка с оплатой, а также бесплатные (FREE) и тестовые (TEST) активные подписки.
export function bonusBoxAudienceFor(
  input: {
    subscription: { accessType: SubscriptionAccessType; status: SubscriptionStatus; expireAt: Date } | null
    hasPaidPayment: boolean
  },
  now: Date = new Date()
): BonusBoxAudience {
  const subscription = input.subscription
  if (!subscription) return 'NON_PAYING'

  if (subscription.accessType === 'PAID') {
    return isPayingSubscription({ ...subscription, hasPaidPayment: input.hasPaidPayment }, now)
      ? 'PAYING'
      : 'NON_PAYING'
  }

  const active =
    ACTIVE_STATUSES.includes(subscription.status) && subscription.expireAt.getTime() > now.getTime()
  return active ? 'PAYING' : 'NON_PAYING'
}

export function prizeMatchesAudience(
  prize: { audience: BonusBoxPrizeAudience },
  audience: BonusBoxAudience
): boolean {
  return prize.audience === 'ALL' || prize.audience === audience
}
