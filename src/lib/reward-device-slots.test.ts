import { describe, expect, it } from 'vitest'
import {
  activeRewardDeviceSlots,
  deviceLimitDisplay,
  localDeviceLimitFromRemote,
  remnawaveDeviceLimitFor,
} from './reward-device-slots'

const now = new Date('2026-12-04T12:00:00.000Z')
const later = new Date('2026-12-08T12:00:00.000Z')
const earlier = new Date('2026-12-03T12:00:00.000Z')
const subscriptionEnd = new Date('2026-12-30T00:00:00.000Z')

const active = { rewardDeviceSlots: 1, rewardDeviceExpireAt: later, expireAt: subscriptionEnd }
const expired = { rewardDeviceSlots: 1, rewardDeviceExpireAt: earlier, expireAt: subscriptionEnd }
const none = { rewardDeviceSlots: 0, rewardDeviceExpireAt: null, expireAt: subscriptionEnd }

describe('activeRewardDeviceSlots', () => {
  it('counts the slot until the reward expires', () => {
    expect(activeRewardDeviceSlots(active, now)).toBe(1)
  })

  it('drops the slot after the reward expires', () => {
    expect(activeRewardDeviceSlots(expired, now)).toBe(0)
    expect(activeRewardDeviceSlots({ ...active, rewardDeviceExpireAt: now }, now)).toBe(0)
  })

  it('drops the slot after the subscription ends', () => {
    expect(activeRewardDeviceSlots({ ...active, expireAt: earlier }, now)).toBe(0)
  })

  it('has no slot without a reward', () => {
    expect(activeRewardDeviceSlots(none, now)).toBe(0)
    expect(activeRewardDeviceSlots({ ...none, rewardDeviceSlots: 1 }, now)).toBe(0)
  })
})

describe('remnawaveDeviceLimitFor', () => {
  it('adds the active reward slot to the paid limit', () => {
    expect(remnawaveDeviceLimitFor(3, active, now)).toBe(4)
  })

  it('sends the paid limit once the reward is over', () => {
    expect(remnawaveDeviceLimitFor(3, expired, now)).toBe(3)
    expect(remnawaveDeviceLimitFor(3, none, now)).toBe(3)
    expect(remnawaveDeviceLimitFor(3, null, now)).toBe(3)
  })

  it('keeps an unlimited limit unlimited', () => {
    expect(remnawaveDeviceLimitFor(0, active, now)).toBe(0)
  })
})

describe('localDeviceLimitFromRemote', () => {
  it('stores the paid limit without the active reward slot', () => {
    expect(localDeviceLimitFromRemote(4, active, now)).toBe(3)
  })

  it('keeps the remote limit when the reward is over', () => {
    expect(localDeviceLimitFromRemote(4, expired, now)).toBe(4)
    expect(localDeviceLimitFromRemote(4, none, now)).toBe(4)
    expect(localDeviceLimitFromRemote(4, null, now)).toBe(4)
  })

  it('never goes below one device', () => {
    expect(localDeviceLimitFromRemote(1, active, now)).toBe(1)
    expect(localDeviceLimitFromRemote(1, { ...active, rewardDeviceSlots: 2 }, now)).toBe(1)
    expect(localDeviceLimitFromRemote(2, { ...active, rewardDeviceSlots: 2 }, now)).toBe(2)
  })

  it('leaves an absent or unlimited remote limit as is', () => {
    expect(localDeviceLimitFromRemote(null, active, now)).toBeNull()
    expect(localDeviceLimitFromRemote(0, active, now)).toBe(0)
  })
})

describe('deviceLimitDisplay', () => {
  it('adds the active reward slot and names its end date in Moscow time', () => {
    const lateEvening = { ...active, rewardDeviceExpireAt: new Date('2026-12-08T22:30:00.000Z') }
    expect(deviceLimitDisplay(3, lateEvening, now)).toEqual({
      limit: 4,
      rewardLine: '+1 устройство из рулетки до 09.12.2026',
    })
  })

  it('shows the paid limit without a line when there is no active reward', () => {
    expect(deviceLimitDisplay(3, expired, now)).toEqual({ limit: 3, rewardLine: null })
    expect(deviceLimitDisplay(3, none, now)).toEqual({ limit: 3, rewardLine: null })
    expect(deviceLimitDisplay(3, null, now)).toEqual({ limit: 3, rewardLine: null })
  })

  it('keeps unlimited devices unlimited', () => {
    expect(deviceLimitDisplay(null, active, now)).toEqual({ limit: null, rewardLine: null })
    expect(deviceLimitDisplay(0, active, now)).toEqual({ limit: 0, rewardLine: null })
  })
})
