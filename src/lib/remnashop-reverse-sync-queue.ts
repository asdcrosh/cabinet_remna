import { prisma } from './prisma'

// A skipped sync (for example, the user has no Remnashop account yet) will not
// succeed on the next worker pass, so it is retried a few times a day instead.
export const REMNASHOP_SKIPPED_RETRY_INTERVAL_MS = 6 * 60 * 60 * 1000

export async function findRemnashopReverseSyncPaymentIds(options: {
  now?: Date
  lookbackDays: number
  batchSize: number
}): Promise<string[]> {
  const now = options.now ?? new Date()
  const payments = await prisma.payment.findMany({
    where: {
      status: 'SUCCEEDED',
      purchaseType: 'SUBSCRIPTION',
      subscriptionProvisionedAt: { not: null },
      OR: [
        { remnashopSyncedAt: null },
        { remnashopSyncError: { not: null } },
      ],
      updatedAt: {
        gte: new Date(now.getTime() - options.lookbackDays * 24 * 60 * 60 * 1000),
      },
    },
    orderBy: { updatedAt: 'desc' },
    take: options.batchSize,
    select: { id: true },
  })
  const paymentIds = payments.map((payment) => payment.id)
  if (paymentIds.length === 0) return []

  const delayed = await prisma.syncEvent.findMany({
    where: {
      direction: 'CABINET_TO_REMNASHOP',
      entityType: 'payment',
      entityId: { in: paymentIds },
      operation: 'upsert',
      OR: [
        { status: 'FAILED', nextRetryAt: { gt: now } },
        { status: 'SKIPPED', updatedAt: { gt: new Date(now.getTime() - REMNASHOP_SKIPPED_RETRY_INTERVAL_MS) } },
      ],
    },
    select: { entityId: true },
  })
  const delayedIds = new Set(delayed.map((event) => event.entityId))
  return paymentIds.filter((paymentId) => !delayedIds.has(paymentId))
}
