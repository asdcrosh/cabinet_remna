// Окончание временного устройства из рулетки: предупреждение за 2 дня и снятие по сроку.
// Живёт отдельно от reward-device-slots.ts, чтобы чистые помощники не тянули prisma и уведомления.
import { prisma } from './prisma'
import { hasRemnawaveUserReference, remnawave, remnawaveUserReference } from './remnawave'
import { withDistributedLock } from './distributed-lock'
import { logError } from './logger'
import { trimUserDevicesToLimit } from './hwid-device-limit'
import { calculateDeviceLimitAddon } from './device-limit-addon'
import { notifyRewardDeviceEnded, notifyRewardDeviceEnding } from './notifications'
import { remnawaveDeviceLimitFor, rewardDeviceEndingDedupeKey } from './reward-device-slots'

const WARN_AHEAD_MS = 48 * 60 * 60 * 1000

type PlanPrice = {
  durationDays: number
  extraDevicePriceKopecks: number
  maxDeviceLimit: number
  deviceAddonEnabled: boolean
} | null

// Цена оставить/вернуть устройство до конца подписки; null — предложения нет.
function addonPriceKopecks(sub: { deviceLimit: number | null; expireAt: Date; plan: PlanPrice }, now: Date) {
  const plan = sub.plan
  if (!plan || !plan.deviceAddonEnabled || !sub.deviceLimit || sub.deviceLimit <= 0) return null
  try {
    return calculateDeviceLimitAddon({
      currentLimit: sub.deviceLimit,
      targetLimit: sub.deviceLimit + 1,
      maxLimit: plan.maxDeviceLimit,
      durationDays: plan.durationDays,
      extraDevicePriceKopecks: plan.extraDevicePriceKopecks,
      expireAt: sub.expireAt,
      now,
    }).priceKopecks
  } catch {
    return null
  }
}

const planSelect = {
  select: { durationDays: true, extraDevicePriceKopecks: true, maxDeviceLimit: true, deviceAddonEnabled: true },
} as const

export async function reconcileRewardDeviceSlots(options?: { now?: Date; batchSize?: number }) {
  const now = options?.now ?? new Date()
  const take = options?.batchSize ?? 100
  let warned = 0
  let ended = 0

  // Окно 48 часов небольшое, поэтому берём все строки и отбрасываем уже предупреждённых
  // (по записи уведомления с тем же ключом), а лимит партии применяем к оставшимся.
  const windowRows = await prisma.subscription.findMany({
    where: {
      rewardDeviceSlots: { gt: 0 },
      rewardDeviceExpireAt: { gt: now, lte: new Date(now.getTime() + WARN_AHEAD_MS) },
      status: { in: ['ACTIVE', 'LIMITED'] },
      expireAt: { gt: now },
    },
    orderBy: { rewardDeviceExpireAt: 'asc' },
    include: { plan: planSelect },
  })
  const keyOf = (sub: { id: string; rewardDeviceExpireAt: Date | null }) =>
    sub.rewardDeviceExpireAt ? `BONUS_GRANTED:${rewardDeviceEndingDedupeKey(sub.id, sub.rewardDeviceExpireAt)}` : null
  const keys = windowRows.map(keyOf).filter((key): key is string => key != null)
  const alreadyWarned = new Set<string>()
  if (keys.length > 0) {
    const [inApp, logs] = await Promise.all([
      prisma.userNotification.findMany({ where: { dedupeKey: { in: keys } }, select: { dedupeKey: true } }),
      prisma.notificationLog.findMany({ where: { dedupeKey: { in: keys } }, select: { dedupeKey: true } }),
    ])
    for (const record of [...inApp, ...logs]) alreadyWarned.add(record.dedupeKey)
  }
  const warnRows = windowRows.filter((sub) => {
    const key = keyOf(sub)
    return key != null && !alreadyWarned.has(key)
  }).slice(0, take)
  for (const sub of warnRows) {
    try {
      if (!sub.rewardDeviceExpireAt || !sub.deviceLimit || sub.deviceLimit <= 0) continue
      const devices = await prisma.device.count({ where: { userId: sub.userId } })
      await notifyRewardDeviceEnding({
        userId: sub.userId,
        subscriptionId: sub.id,
        rewardExpireAt: sub.rewardDeviceExpireAt,
        priceKopecks: addonPriceKopecks(sub, now),
        hasExtraDevices: devices > sub.deviceLimit,
      })
      warned += 1
    } catch (error) {
      logError('reward_device.warning_failed', error, { subscriptionId: sub.id, userId: sub.userId })
    }
  }

  const expiredRows = await prisma.subscription.findMany({
    where: {
      rewardDeviceSlots: { gt: 0 },
      OR: [
        { rewardDeviceExpireAt: null },
        { rewardDeviceExpireAt: { lte: now } },
        { expireAt: { lte: now } },
      ],
    },
    orderBy: { updatedAt: 'asc' },
    take,
    select: { id: true, userId: true },
  })
  for (const candidate of expiredRows) {
    try {
      const locked = await withDistributedLock(`payment-provisioning:${candidate.userId}`, async () => {
        const sub = await prisma.subscription.findUnique({
          where: { id: candidate.id },
          include: { user: true, plan: planSelect },
        })
        if (!sub || sub.rewardDeviceSlots <= 0) return false
        const active = ['ACTIVE', 'LIMITED'].includes(sub.status) && sub.expireAt.getTime() > now.getTime()
        const rewardLive = sub.rewardDeviceExpireAt != null && sub.rewardDeviceExpireAt.getTime() > now.getTime()
        if (active && rewardLive) return false

        const clear = () => prisma.subscription.updateMany({
          where: {
            id: sub.id,
            rewardDeviceSlots: sub.rewardDeviceSlots,
            rewardDeviceExpireAt: sub.rewardDeviceExpireAt,
          },
          data: { rewardDeviceSlots: 0, rewardDeviceExpireAt: null },
        })

        // Подписка уже закончилась: сообщение не нужно. Оплаченный лимит возвращаем в Remnawave
        // по возможности, иначе синхронизация примет оплаченный+1 за оплаченный. Сбой не мешает очистке.
        if (!active) {
          if (hasRemnawaveUserReference(sub.user)) {
            try {
              await remnawave.updateUser(remnawaveUserReference(sub.user), { hwidDeviceLimit: sub.deviceLimit ?? 0 })
            } catch (error) {
              logError('reward_device.inactive_reset_failed', error, { subscriptionId: sub.id, userId: sub.userId })
            }
          }
          await clear()
          return false
        }

        const paidLimit = sub.deviceLimit ?? 0
        if (paidLimit > 0 && hasRemnawaveUserReference(sub.user)) {
          await remnawave.updateUser(remnawaveUserReference(sub.user), {
            hwidDeviceLimit: remnawaveDeviceLimitFor(paidLimit, sub, now),
          })
        }
        const cleared = await clear()
        if (cleared.count === 0) return false

        if (paidLimit > 0) {
          try {
            await trimUserDevicesToLimit({ localUserId: sub.userId, deviceLimit: paidLimit })
          } catch (error) {
            logError('reward_device.trim_failed', error, { subscriptionId: sub.id, userId: sub.userId })
          }
          if (sub.rewardDeviceExpireAt) {
            try {
              await notifyRewardDeviceEnded({
                userId: sub.userId,
                subscriptionId: sub.id,
                rewardExpireAt: sub.rewardDeviceExpireAt,
                priceKopecks: addonPriceKopecks(sub, now),
              })
            } catch (error) {
              logError('reward_device.notify_failed', error, { subscriptionId: sub.id, userId: sub.userId })
            }
          }
        }
        return true
      })
      if (locked.acquired && locked.value) ended += 1
    } catch (error) {
      logError('reward_device.expiry_failed', error, { subscriptionId: candidate.id, userId: candidate.userId })
    }
  }

  return { warned, ended }
}
