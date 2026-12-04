import { describe, expect, it } from 'vitest'
import {
  compareCabinetAndRemnawave,
  expectedRemnawaveDeviceLimit,
  statusFromIssues,
  type SubscriptionHealthIssue,
} from './subscription-health'

function issue(severity: SubscriptionHealthIssue['severity']): SubscriptionHealthIssue {
  return {
    code: `TEST_${severity}`,
    severity,
    source: 'CABINET',
    title: 'Проверка',
    detail: 'Тестовое расхождение',
    repair: 'AUTO',
  }
}

describe('statusFromIssues', () => {
  it('returns HEALTHY when no issues exist', () => {
    expect(statusFromIssues([], null)).toBe('HEALTHY')
  })

  it('returns WARNING for non-critical mismatches', () => {
    expect(statusFromIssues([issue('WARNING')], null)).toBe('WARNING')
  })

  it('returns ERROR for critical issues or failed repairs', () => {
    expect(statusFromIssues([issue('ERROR')], null)).toBe('ERROR')
    expect(statusFromIssues([], 'Remnawave недоступен')).toBe('ERROR')
  })
})

describe('device limit with a temporary roulette device', () => {
  const now = new Date()
  const day = 86_400_000
  const plan = { trafficLimitGb: null, unlimitedDevices: false, deviceLimit: 3 }
  const local = (reward: { rewardDeviceSlots: number; rewardDeviceExpireAt: Date | null }) => ({
    status: 'ACTIVE',
    expireAt: new Date(now.getTime() + 20 * day),
    trafficLimitBytes: null,
    deviceLimit: 3,
    plan,
    ...reward,
  })
  const remote = (hwidDeviceLimit: number) => ({
    status: 'ACTIVE',
    expireAt: new Date(now.getTime() + 20 * day).toISOString(),
    trafficLimitBytes: '0',
    hwidDeviceLimit,
  })
  const deviceIssues = (sub: ReturnType<typeof local>, hwidDeviceLimit: number) => {
    const issues: SubscriptionHealthIssue[] = []
    compareCabinetAndRemnawave({ subscriptions: [sub] } as never, remote(hwidDeviceLimit) as never, issues)
    return issues.filter((item) => item.code === 'PLAN_DEVICE_MISMATCH')
  }

  it('expects the paid limit plus the active temporary device in Remnawave', () => {
    const active = local({ rewardDeviceSlots: 1, rewardDeviceExpireAt: new Date(now.getTime() + 3 * day) })
    expect(expectedRemnawaveDeviceLimit(active, plan, now)).toBe(4)
    expect(deviceIssues(active, 4)).toEqual([])
    expect(deviceIssues(active, 3)).toHaveLength(1)
  })

  it('expects only the paid limit once the temporary device is over', () => {
    const expired = local({ rewardDeviceSlots: 1, rewardDeviceExpireAt: new Date(now.getTime() - day) })
    expect(expectedRemnawaveDeviceLimit(expired, plan, now)).toBe(3)
    expect(deviceIssues(expired, 4)).toHaveLength(1)
    expect(deviceIssues(expired, 3)).toEqual([])
  })

  it('expects unlimited devices as 0 regardless of the reward', () => {
    const active = local({ rewardDeviceSlots: 1, rewardDeviceExpireAt: new Date(now.getTime() + 3 * day) })
    expect(expectedRemnawaveDeviceLimit(active, { ...plan, unlimitedDevices: true }, now)).toBe(0)
  })
})
