// Сигнал «все места заняты»: раз за оплаченный период предлагаем докупить устройство.
// Решение принимается по свежему списку устройств из Remnawave; сбой синхронизации — пропуск.
import { prisma } from './prisma'
import { hasRemnawaveUserReference, remnawaveUserReference } from './remnawave'
import { syncLocalDevicesFromRemnawave } from './remnawave-device-sync'
import { quoteDeviceAddon } from './device-addon-quote'
import { activeRewardDeviceSlots } from './reward-device-slots'
import { notifyDeviceLimitReached } from './notifications'
import { logError } from './logger'

const MIN_DAYS_LEFT_MS = 3 * 24 * 60 * 60 * 1000
const NOTIFICATION_TYPE = 'DEVICE_LIMIT_REACHED'

export function deviceLimitOfferDedupeKey(subscriptionId: string, expireAt: Date): string {
  return `device-full:${subscriptionId}:${expireAt.toISOString()}`
}

export async function reconcileDeviceLimitOffers(input: {
  now?: Date
  batchSize?: number
  afterId?: string | null
  shouldStop?: () => boolean
} = {}): Promise<{ checked: number; offered: number; failed: number; nextAfterId: string | null }> {
  const now = input.now ?? new Date()
  const take = input.batchSize ?? 25
  let checked = 0
  let offered = 0
  let failed = 0
  let lastId: string | null = null

  const candidates = await prisma.subscription.findMany({
    where: {
      status: { in: ['ACTIVE', 'LIMITED'] },
      accessType: 'PAID',
      expireAt: { gt: new Date(now.getTime() + MIN_DAYS_LEFT_MS) },
      plan: { deviceAddonEnabled: true },
      deviceLimit: { not: null },
    },
    orderBy: { id: 'asc' },
    include: { user: true, plan: true },
  })

  const eligible = candidates
    .map((sub) => ({ sub, quote: quoteDeviceAddon(sub, now) }))
    .filter(({ sub, quote }) => quote != null && activeRewardDeviceSlots(sub, now) === 0 && hasRemnawaveUserReference(sub.user))

  // notifyUser хранит ключ как `${type}:${dedupeKey}`. Уже предложенное отбрасываем до обращения к Remnawave.
  const keyOf = (sub: { id: string; expireAt: Date }) =>
    `${NOTIFICATION_TYPE}:${deviceLimitOfferDedupeKey(sub.id, sub.expireAt)}`
  const keys = eligible.map(({ sub }) => keyOf(sub))
  const alreadyOffered = new Set<string>()
  if (keys.length > 0) {
    const [inApp, logs] = await Promise.all([
      prisma.userNotification.findMany({ where: { dedupeKey: { in: keys } }, select: { dedupeKey: true } }),
      prisma.notificationLog.findMany({ where: { dedupeKey: { in: keys } }, select: { dedupeKey: true } }),
    ])
    for (const record of [...inApp, ...logs]) alreadyOffered.add(record.dedupeKey)
  }

  // Очередь по id с курсором: каждый проход берёт следующие take строк после afterId и, дойдя до конца, продолжает с начала.
  const pending = eligible.filter(({ sub }) => !alreadyOffered.has(keyOf(sub)))
  const after = input.afterId ?? null
  const ordered = after == null
    ? pending
    : [...pending.filter(({ sub }) => sub.id > after), ...pending.filter(({ sub }) => sub.id <= after)]
  const batch = ordered.slice(0, take)
  for (const { sub, quote } of batch) {
    if (input.shouldStop?.()) break
    if (!quote || !sub.deviceLimit) continue
    checked += 1
    lastId = sub.id
    try {
      await syncLocalDevicesFromRemnawave({ localUserId: sub.userId, reference: remnawaveUserReference(sub.user) })
    } catch (error) {
      logError('device_limit_offers.sync_failed', error, { subscriptionId: sub.id, userId: sub.userId })
      failed += 1
      continue
    }
    try {
      const deviceCount = await prisma.device.count({ where: { userId: sub.userId } })
      if (deviceCount < sub.deviceLimit) continue
      await notifyDeviceLimitReached({
        userId: sub.userId,
        subscriptionId: sub.id,
        expireAt: sub.expireAt,
        deviceCount,
        deviceLimit: sub.deviceLimit,
        priceKopecks: quote.options[0]!.priceKopecks,
      })
      offered += 1
    } catch (error) {
      logError('device_limit_offers.notify_failed', error, { subscriptionId: sub.id, userId: sub.userId })
      failed += 1
    }
  }
  // Конец списка — курсор сбрасывается; иначе следующий проход продолжит после последней обработанной строки.
  const finalId = pending.length > 0 ? pending[pending.length - 1]!.sub.id : null
  const nextAfterId = lastId == null ? after : lastId === finalId ? null : lastId
  return { checked, offered, failed, nextAfterId }
}
