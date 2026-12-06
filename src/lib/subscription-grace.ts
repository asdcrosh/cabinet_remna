import { prisma } from './prisma'
import { hasRemnawaveUserReference, remnawave, remnawaveUserReference } from './remnawave'
import { logError } from './logger'

export const SUBSCRIPTION_GRACE_HOURS = 24
const GRACE_MS = SUBSCRIPTION_GRACE_HOURS * 60 * 60 * 1000

// The remote sync runs every worker pass; a subscription that keeps failing
// (for example, its Remnawave user was deleted) is logged a few times a day.
const REMOTE_SYNC_FAILURE_LOG_INTERVAL_MS = 6 * 60 * 60 * 1000
const remoteSyncFailureLoggedAt = new Map<string, number>()

function shouldLogRemoteSyncFailure(subscriptionId: string, now: Date) {
  const loggedAt = remoteSyncFailureLoggedAt.get(subscriptionId)
  if (loggedAt !== undefined && now.getTime() - loggedAt < REMOTE_SYNC_FAILURE_LOG_INTERVAL_MS) return false
  remoteSyncFailureLoggedAt.set(subscriptionId, now.getTime())
  return true
}

export async function reconcileSubscriptionGracePeriods(options?: { now?: Date; limit?: number }) {
  const now = options?.now ?? new Date()
  const limit = options?.limit ?? 100
  const localCandidates = await prisma.subscription.findMany({
    where: {
      graceExpireAt: null,
      expireAt: { gt: new Date(now.getTime() - GRACE_MS), lte: now },
      status: { in: ['ACTIVE', 'LIMITED', 'EXPIRED'] },
    },
    orderBy: { expireAt: 'asc' },
    take: limit,
    include: { user: true },
  })
  const candidateById = new Map(localCandidates.map((subscription) => [subscription.id, subscription]))
  let failed = 0

  // Remnawave is authoritative for the paid expiration date. The local row may
  // still contain an old future date, so rotate through active subscriptions
  // and pull the real date before deciding whether grace must start.
  const remoteCandidates = await prisma.subscription.findMany({
    where: {
      graceExpireAt: null,
      expireAt: { gt: now },
      status: { in: ['ACTIVE', 'LIMITED', 'EXPIRED'] },
    },
    orderBy: [{ lastSyncedAt: 'asc' }, { id: 'asc' }],
    take: limit,
    include: { user: true },
  })
  for (const subscription of remoteCandidates) {
    if (!hasRemnawaveUserReference(subscription.user)) continue
    try {
      const remoteUser = (await remnawave.getUser(remnawaveUserReference(subscription.user))).response
      const remoteExpireAt = new Date(remoteUser.expireAt)
      if (!Number.isFinite(remoteExpireAt.getTime())) throw new Error('Remnawave returned an invalid expiration date')
      await prisma.subscription.update({
        where: { id: subscription.id },
        data: { expireAt: remoteExpireAt, lastSyncedAt: now },
      })
      remoteSyncFailureLoggedAt.delete(subscription.id)
      if (remoteExpireAt <= now && remoteExpireAt > new Date(now.getTime() - GRACE_MS)) {
        candidateById.set(subscription.id, { ...subscription, expireAt: remoteExpireAt })
      }
    } catch (error) {
      failed += 1
      if (shouldLogRemoteSyncFailure(subscription.id, now)) {
        logError('subscription_grace.remote_expiry_sync_failed', error, { subscriptionId: subscription.id })
      }
    }
  }

  const candidates = [...candidateById.values()]
  let started = 0
  for (const subscription of candidates) {
    const graceExpireAt = new Date(subscription.expireAt.getTime() + GRACE_MS)
    if (graceExpireAt <= now) continue
    try {
      if (hasRemnawaveUserReference(subscription.user)) {
        await remnawave.updateUser(remnawaveUserReference(subscription.user), {
          expireAt: graceExpireAt.toISOString(),
          status: 'ACTIVE',
        })
      }
      await prisma.subscription.update({
        where: { id: subscription.id },
        data: { graceStartedAt: now, graceExpireAt, status: 'LIMITED' },
      })
      await prisma.auditLog.create({
        data: {
          targetId: subscription.userId,
          action: 'ADMIN_FEATURES_UPDATED',
          message: 'Начался 24-часовой льготный период',
          metadata: { subscriptionId: subscription.id, graceExpireAt: graceExpireAt.toISOString() },
        },
      })
      started += 1
    } catch (error) {
      failed += 1
      logError('subscription_grace.start_failed', error, { subscriptionId: subscription.id })
    }
  }

  const ending = await prisma.subscription.findMany({
    where: {
      graceExpireAt: { lte: now },
      status: { not: 'EXPIRED' },
    },
    select: { id: true, userId: true },
    take: limit,
  })
  const expired = await prisma.subscription.updateMany({
    where: {
      id: { in: ending.map((subscription) => subscription.id) },
      status: { not: 'EXPIRED' },
    },
    data: { status: 'EXPIRED' },
  })
  if (ending.length > 0) {
    await prisma.auditLog.createMany({
      data: ending.map((subscription) => ({
        targetId: subscription.userId,
        action: 'ADMIN_FEATURES_UPDATED' as const,
        message: 'Льготный период завершён',
        metadata: { subscriptionId: subscription.id },
      })),
    })
  }
  return { checked: candidates.length, started, expired: expired.count, failed }
}
