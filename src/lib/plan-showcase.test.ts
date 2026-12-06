import { describe, expect, it } from 'vitest'
import {
  formatMonthlyHint,
  orderShowcasePlans,
  planMonthlyPriceKopecks,
  planSavingsPercents,
  showsMonthlyPrice,
  type ShowcasePlan,
} from '@/lib/plan-showcase'

function plan(id: string, priceKopecks: number, durationDays: number, line: number | null, extra: Partial<ShowcasePlan> = {}): ShowcasePlan {
  return { id, priceKopecks, durationDays, unlimitedDuration: false, isPromo: false, remnashopPlanId: line, ...extra }
}

describe('planMonthlyPriceKopecks', () => {
  it('rounds the per-month price to whole rubles', () => {
    expect(planMonthlyPriceKopecks(40000, 30)).toBe(40000)
    expect(planMonthlyPriceKopecks(100000, 90)).toBe(33300)
    expect(planMonthlyPriceKopecks(190000, 180)).toBe(31700)
    expect(planMonthlyPriceKopecks(350000, 365)).toBe(29200)
  })
})

describe('showsMonthlyPrice', () => {
  const base = { priceKopecks: 40000, durationDays: 30, unlimitedDuration: false, isPromo: false }
  it('is true for a 30-day paid plan', () => {
    expect(showsMonthlyPrice(base)).toBe(true)
  })
  it('is false for trial, unlimited, short and free plans', () => {
    expect(showsMonthlyPrice({ ...base, isPromo: true })).toBe(false)
    expect(showsMonthlyPrice({ ...base, unlimitedDuration: true })).toBe(false)
    expect(showsMonthlyPrice({ ...base, durationDays: 7 })).toBe(false)
    expect(showsMonthlyPrice({ ...base, priceKopecks: 0 })).toBe(false)
  })
})

describe('planSavingsPercents', () => {
  const access = [
    plan('a30', 40000, 30, 12),
    plan('a90', 100000, 90, 12),
    plan('a180', 190000, 180, 12),
    plan('a365', 350000, 365, 12),
  ]

  it('computes savings against the 30-day plan of the line', () => {
    const map = planSavingsPercents(access)
    expect(map.get('a30')).toBe(0)
    expect(map.get('a90')).toBe(17)
    expect(map.get('a180')).toBe(21)
    expect(map.get('a365')).toBe(27)
  })

  it('keeps lines separate and skips plans without a monthly price', () => {
    const map = planSavingsPercents([
      plan('p7', 35000, 7, 11),
      plan('p30', 110000, 30, 11),
      plan('p90', 300000, 90, 11),
      plan('unl', 100, 1, 4, { unlimitedDuration: true }),
      ...access,
    ])
    expect(map.get('p90')).toBe(9)
    expect(map.has('p7')).toBe(false)
    expect(map.has('unl')).toBe(false)
    expect(map.get('a90')).toBe(17)
  })

  it('uses the shortest paid plan from 30 days when there is no 30-day plan', () => {
    const map = planSavingsPercents([plan('b90', 100000, 90, 7), plan('b180', 190000, 180, 7)])
    expect(map.get('b90')).toBe(0)
    expect(map.get('b180')).toBe(5)
  })

  it('groups plans without remnashopPlanId into one line', () => {
    const map = planSavingsPercents([plan('n30', 40000, 30, null), plan('n90', 100000, 90, null)])
    expect(map.get('n90')).toBe(17)
  })
})

describe('formatMonthlyHint', () => {
  it('formats with and without savings', () => {
    expect(formatMonthlyHint(33300, 17)).toBe('333 ₽/мес · −17%')
    expect(formatMonthlyHint(40000, 0)).toBe('400 ₽/мес')
  })
})

describe('orderShowcasePlans', () => {
  const mk = (id: string, popular = false, current = false) => ({ id, popular, current })
  const ids = (list: { id: string }[]) => list.map((p) => p.id)

  it('puts current first, then featured, then the rest', () => {
    const list = [mk('trial'), mk('a30'), mk('a90', true), mk('a180'), mk('a365', false, true)]
    expect(ids(orderShowcasePlans(list))).toEqual(['a365', 'a90', 'trial', 'a30', 'a180'])
  })
  it('works without a current plan', () => {
    const list = [mk('trial'), mk('a30'), mk('a90', true), mk('a180'), mk('a365')]
    expect(ids(orderShowcasePlans(list))).toEqual(['a90', 'trial', 'a30', 'a180', 'a365'])
  })
  it('shows a plan that is both current and featured once, first', () => {
    const list = [mk('a30'), mk('a90', true, true), mk('a180')]
    expect(ids(orderShowcasePlans(list))).toEqual(['a90', 'a30', 'a180'])
  })
  it('keeps original order without current and featured', () => {
    const list = [mk('a'), mk('b'), mk('c')]
    expect(ids(orderShowcasePlans(list))).toEqual(['a', 'b', 'c'])
  })
})
