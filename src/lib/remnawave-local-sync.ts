import type { Prisma } from '@prisma/client'
import type { UserResponse } from './remnawave'
import { prisma } from './prisma'
import { readRemnawaveBigInt } from './remnawave-usage'
import { activeRewardDeviceSlots, localDeviceLimitFromRemote } from './reward-device-slots'
import { getWhitelistAddonPauseAt, getWhitelistAddonRemainingSeconds, isWhitelistAddonCurrentlyActive } from './whitelist-addon-policy'

export async function upsertLocalSubscriptionFromRemnawave(input: {
  localUserId: string
  remnashopUserId?: number | null
  planId?: string | null
  startAt?: Date | null
  remnawaveUser: UserResponse
}, db: Prisma.TransactionClient = prisma) {
  const trafficLimit = readRemnawaveBigInt(input.remnawaveUser, ['trafficLimitBytes', 'trafficLimit'])
  const trafficUsed = readRemnawaveBigInt(input.remnawaveUser, ['usedTrafficBytes', 'trafficUsedBytes'])
  const lifetimeUsed = readRemnawaveBigInt(input.remnawaveUser, [
    'lifetimeUsedTrafficBytes',
    'lifetimeTrafficUsedBytes',
  ])
  const remnawaveCreatedAt = new Date(input.remnawaveUser.createdAt)
  const startAt =
    input.startAt && !Number.isNaN(input.startAt.getTime())
      ? input.startAt
      : Number.isNaN(remnawaveCreatedAt.getTime())
        ? new Date()
        : remnawaveCreatedAt

  await db.user.update({
    where: { id: input.localUserId },
    data: {
      ...(input.remnashopUserId ? { remnashopUserId: input.remnashopUserId } : {}),
      remnashopSyncedAt: input.remnashopUserId ? new Date() : undefined,
      remnawaveId: input.remnawaveUser.id,
      remnawaveUuid: input.remnawaveUser.uuid ?? null,
      remnawaveShortUuid: input.remnawaveUser.shortUuid,
      remnawaveUsername: input.remnawaveUser.username,
    },
  })

  const [existing, activePause] = await Promise.all([
    db.subscription.findFirst({
      where: { userId: input.localUserId },
      orderBy: { expireAt: 'desc' },
    }),
    db.subscriptionRetention.findFirst({
      where: { userId: input.localUserId, status: 'PAUSED', action: 'SUBSCRIPTION_PAUSED' },
      select: { subscriptionId: true },
      orderBy: { createdAt: 'desc' },
    }),
  ])

  const now = new Date()
  const remoteExpireAt = new Date(input.remnawaveUser.expireAt)
  const renewedAfterGrace = Boolean(
    existing?.graceExpireAt && remoteExpireAt > existing.graceExpireAt
  )
  const preservePaidExpireAt = Boolean(existing?.graceExpireAt && !renewedAfterGrace)
  const graceActive = Boolean(
    existing?.graceExpireAt && existing.graceExpireAt > now && !renewedAfterGrace
  )

  const data = {
    ...(shouldReplacePlanFromExternalSync(existing, input.planId) ? { planId: input.planId } : {}),
    expireAt: preservePaidExpireAt ? existing!.expireAt : remoteExpireAt,
    status: graceActive
      ? 'LIMITED' as const
      : activePause && (!existing || activePause.subscriptionId === existing.id)
      ? 'PAUSED' as const
      : mapRemnawaveStatus(input.remnawaveUser.status),
    ...(renewedAfterGrace ? { graceStartedAt: null, graceExpireAt: null } : {}),
    trafficLimitBytes: trafficLimit === 0n ? null : trafficLimit,
    trafficUsedBytes: trafficUsed,
    lifetimeUsedBytes: lifetimeUsed,
    deviceLimit: paidDeviceLimitFromRemnawave(
      normalizeRemnawaveDeviceLimit(input.remnawaveUser.hwidDeviceLimit),
      existing,
      now
    ),
    lastSyncedAt: new Date(),
    pendingSync: false,
  }

  if (existing) {
    // A gift/external renewal can arrive before the pause worker. Save the old
    // unused add-on time before replacing primary expiry, without overwriting
    // an add-on payment that was granted after this sync read the row.
    if (existing.whitelistAddonActive && !isWhitelistAddonCurrentlyActive(existing, now)) {
      const pausedAt = getWhitelistAddonPauseAt(existing, now)
      const remaining = getWhitelistAddonRemainingSeconds(existing.whitelistAddonExpireAt, pausedAt)
      if (remaining > 0n) {
        await db.subscription.updateMany({
          where: { id: existing.id, whitelistAddonActive: true, whitelistAddonExpireAt: existing.whitelistAddonExpireAt },
          data: {
            whitelistAddonActive: false, whitelistAddonExpireAt: null,
            whitelistAddonPausedAt: pausedAt, whitelistAddonRemainingSeconds: remaining,
          },
        })
      }
    }
    return db.subscription.update({
      where: { id: existing.id },
      data,
    })
  }

  return db.subscription.create({
    data: {
      userId: input.localUserId,
      startAt,
      ...data,
    },
  })
}

export function shouldReplacePlanFromExternalSync(
  existing: { planManagedByCabinet: boolean } | null,
  incomingPlanId: string | null | undefined
): incomingPlanId is string {
  return Boolean(incomingPlanId && !existing?.planManagedByCabinet)
}

// В Remnawave лежит оплаченный лимит плюс временные устройства из рулетки; локально храним только оплаченный.
function paidDeviceLimitFromRemnawave(
  remoteLimit: number | null,
  existing: {
    deviceLimit: number | null
    rewardDeviceSlots: number
    rewardDeviceExpireAt: Date | null
    expireAt: Date
  } | null,
  now: Date
) {
  if (existing && existing.deviceLimit != null && remoteLimit != null) {
    const activeSlots = activeRewardDeviceSlots(existing, now)
    // Награда действует, но +1 ещё не дошёл до Remnawave (сбой выдачи, пересоздание профиля, внешняя запись):
    // оплаченный лимит не уменьшаем, слот вернут повтор синка или починка.
    if (activeSlots > 0 && remoteLimit === existing.deviceLimit) return existing.deviceLimit
    // Награда истекла, а Remnawave ещё держит +1: не делаем его оплаченным. Окно ограничено —
    // задача снятия временного устройства сначала пишет лимит в Remnawave, затем обнуляет эти поля.
    if (
      activeSlots === 0 &&
      existing.rewardDeviceSlots > 0 &&
      existing.rewardDeviceExpireAt != null &&
      remoteLimit === existing.deviceLimit + existing.rewardDeviceSlots
    ) {
      return existing.deviceLimit
    }
  }
  return localDeviceLimitFromRemote(remoteLimit, existing, now)
}

export function normalizeRemnawaveDeviceLimit(value: number | null | undefined) {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

export function mapRemnawaveStatus(status: UserResponse['status']) {
  switch (status) {
    case 'ACTIVE':
      return 'ACTIVE' as const
    case 'LIMITED':
      return 'LIMITED' as const
    case 'EXPIRED':
      return 'EXPIRED' as const
    case 'DISABLED':
      return 'DISABLED' as const
  }
}
