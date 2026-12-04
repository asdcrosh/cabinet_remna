// Только для сервера: импортирует Prisma. Клиентский код берёт отсюда лишь тип (import type).
import { calculateDeviceLimitAddon } from './device-limit-addon'
import { prisma } from './prisma'
import { buildDeviceAddonOffer } from './subscription-addon-offers'

export type DeviceAddonQuote = {
  planId: string
  subscriptionId: string
  currentLimit: number // оплаченный лимит, без устройства из рулетки
  maxLimit: number
  expireAt: string // ISO
  options: Array<{ targetLimit: number; priceKopecks: number }>
}

export type DeviceAddonQuoteSubscription = {
  id: string
  planId: string | null
  accessType: string
  status: string
  expireAt: Date
  deviceLimit: number | null
  rewardDeviceSlots: number
  rewardDeviceExpireAt: Date | null
  plan: {
    deviceAddonEnabled: boolean
    unlimitedDevices: boolean
    deviceLimit: number
    maxDeviceLimit: number
    extraDevicePriceKopecks: number
    durationDays: number
  } | null
}

const MAX_OPTIONS = 5

// Device limit is the PAID limit: the temporary roulette slot never counts here.
export function quoteDeviceAddon(subscription: DeviceAddonQuoteSubscription, now: Date): DeviceAddonQuote | null {
  if (subscription.accessType !== 'PAID') return null
  const offer = buildDeviceAddonOffer({
    subscription,
    usable: ['ACTIVE', 'LIMITED'].includes(subscription.status) && subscription.expireAt.getTime() > now.getTime(),
    expireAt: subscription.expireAt,
    now,
  })
  if (!offer) return null

  const options: DeviceAddonQuote['options'] = []
  const lastLimit = Math.min(offer.maxLimit, offer.currentLimit + MAX_OPTIONS)
  for (let targetLimit = offer.currentLimit + 1; targetLimit <= lastLimit; targetLimit += 1) {
    const { priceKopecks } = calculateDeviceLimitAddon({
      currentLimit: offer.currentLimit,
      targetLimit,
      maxLimit: offer.maxLimit,
      durationDays: offer.durationDays,
      extraDevicePriceKopecks: offer.extraDevicePriceKopecks,
      expireAt: subscription.expireAt,
      now,
    })
    options.push({ targetLimit, priceKopecks })
  }
  if (options.length === 0) return null

  return {
    planId: offer.planId,
    subscriptionId: subscription.id,
    currentLimit: offer.currentLimit,
    maxLimit: offer.maxLimit,
    expireAt: offer.expireAt,
    options,
  }
}

export async function getDeviceAddonQuote(userId: string, now: Date = new Date()): Promise<DeviceAddonQuote | null> {
  const subscription = await prisma.subscription.findFirst({
    where: { userId, status: { in: ['ACTIVE', 'LIMITED'] }, expireAt: { gt: now } },
    orderBy: { expireAt: 'desc' },
    include: { plan: true },
  })
  return subscription ? quoteDeviceAddon(subscription, now) : null
}
