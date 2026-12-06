import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ buildPlanCatalog: vi.fn() }))
vi.mock('@/lib/plan-catalog', () => ({ buildPlanCatalog: mocks.buildPlanCatalog }))

import { cheapestMonthlyPlan, planMonthlyRubles } from './plan-monthly-price'

const plan = (id: string, priceKopecks: number, durationDays: number, extra = {}) => ({
  id, name: id, priceKopecks, durationDays, isPromo: false, unlimitedDuration: false, ...extra,
})

beforeEach(() => vi.resetAllMocks())

describe('planMonthlyRubles', () => {
  it('converts to rubles per 30 days', () => {
    expect(planMonthlyRubles({ priceKopecks: 59900, durationDays: 90 })).toBe(200)
    expect(planMonthlyRubles({ priceKopecks: 19900, durationDays: 30 })).toBe(199)
    expect(planMonthlyRubles({ priceKopecks: 350000, durationDays: 365 })).toBe(292)
  })
})

describe('cheapestMonthlyPlan', () => {
  it('skips promo, unlimited and free plans', async () => {
    mocks.buildPlanCatalog.mockResolvedValue({ plans: [
      plan('trial', 100, 7, { isPromo: true }),
      plan('forever', 100, 36500, { unlimitedDuration: true }),
      plan('free', 0, 30),
      plan('m1', 19900, 30),
      plan('y1', 120000, 365),
    ] })
    await expect(cheapestMonthlyPlan('u1')).resolves.toEqual({ planId: 'y1', name: 'y1', monthlyRubles: 100 })
  })
  it('never quotes short plans per month', async () => {
    mocks.buildPlanCatalog.mockResolvedValue({ plans: [
      plan('d1', 1000, 1),
      plan('d7', 5000, 7),
      plan('m1', 19900, 30),
    ] })
    await expect(cheapestMonthlyPlan('u1')).resolves.toEqual({ planId: 'm1', name: 'm1', monthlyRubles: 199 })
  })
  it('returns null without suitable plans', async () => {
    mocks.buildPlanCatalog.mockResolvedValue({ plans: [plan('trial', 100, 7, { isPromo: true })] })
    await expect(cheapestMonthlyPlan('u1')).resolves.toBeNull()
  })
})
