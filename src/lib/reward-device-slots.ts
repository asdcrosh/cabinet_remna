import { formatDiscountDate } from './bonus-box-overview'

// Временные устройства из рулетки живут отдельно от оплаченного лимита.
// Subscription.deviceLimit — только оплаченный лимит; в Remnawave уходит
// оплаченный лимит плюс действующие временные устройства.

export type RewardDeviceSlotsState = {
  rewardDeviceSlots: number
  rewardDeviceExpireAt: Date | null
  expireAt: Date
}

export function activeRewardDeviceSlots(
  sub: RewardDeviceSlotsState | null | undefined,
  now: Date = new Date()
): number {
  if (!sub || !(sub.rewardDeviceSlots > 0) || !sub.rewardDeviceExpireAt) return 0
  if (sub.rewardDeviceExpireAt.getTime() <= now.getTime()) return 0
  if (sub.expireAt.getTime() <= now.getTime()) return 0
  return sub.rewardDeviceSlots
}

// Лимит для Remnawave: оплаченный плюс действующие временные устройства. 0 — безлимит, не трогаем.
export function remnawaveDeviceLimitFor(
  deviceLimit: number,
  sub: RewardDeviceSlotsState | null | undefined,
  now: Date = new Date()
): number {
  if (deviceLimit <= 0) return deviceLimit
  return deviceLimit + activeRewardDeviceSlots(sub, now)
}

// Лимит для показа пользователю: тот же, что в Remnawave, плюс строка о временном устройстве.
// null/0 — безлимит, как и раньше.
export function deviceLimitDisplay(
  deviceLimit: number | null | undefined,
  sub: RewardDeviceSlotsState | null | undefined,
  now: Date = new Date()
): { limit: number | null; rewardLine: string | null } {
  if (deviceLimit == null || deviceLimit <= 0) return { limit: deviceLimit ?? null, rewardLine: null }
  const slots = activeRewardDeviceSlots(sub, now)
  if (slots <= 0 || !sub?.rewardDeviceExpireAt) return { limit: deviceLimit, rewardLine: null }
  const what = slots === 1 ? '+1 устройство' : `+${slots} устройства`
  return {
    limit: remnawaveDeviceLimitFor(deviceLimit, sub, now),
    rewardLine: `${what} из рулетки до ${formatDiscountDate(sub.rewardDeviceExpireAt)}`,
  }
}

// Оплаченный лимит из лимита Remnawave: вычитаем действующие временные устройства, но не ниже 1.
export function localDeviceLimitFromRemote(
  remoteLimit: number | null,
  sub: RewardDeviceSlotsState | null | undefined,
  now: Date = new Date()
): number | null {
  if (remoteLimit == null || remoteLimit <= 0) return remoteLimit
  const slots = activeRewardDeviceSlots(sub, now)
  if (slots <= 0 || remoteLimit <= slots) return remoteLimit
  return remoteLimit - slots
}

// Ключ уведомления «ещё 2 дня»: по нему же воркер отличает уже предупреждённых.
export function rewardDeviceEndingDedupeKey(subscriptionId: string, rewardExpireAt: Date): string {
  return `reward-device:ending:${subscriptionId}:${rewardExpireAt.toISOString()}`
}
