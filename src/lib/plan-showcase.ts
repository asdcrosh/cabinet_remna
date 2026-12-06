// Цена за месяц, экономия по линейке и порядок витрины тарифов.
// Листовой модуль: его импортируют и серверный каталог, и клиентские компоненты.

import { formatPrice } from '@/lib/format'

export type ShowcasePlan = {
  id: string
  priceKopecks: number
  durationDays: number
  unlimitedDuration: boolean
  isPromo: boolean
  remnashopPlanId: number | null
}

export function planMonths(durationDays: number): number {
  return Math.max(1, Math.round(durationDays / 30))
}

export function planMonthlyPriceKopecks(priceKopecks: number, durationDays: number): number {
  return Math.round(priceKopecks / planMonths(durationDays) / 100) * 100
}

export function showsMonthlyPrice(
  plan: Pick<ShowcasePlan, 'priceKopecks' | 'durationDays' | 'unlimitedDuration' | 'isPromo'>
): boolean {
  return !plan.isPromo && !plan.unlimitedDuration && plan.priceKopecks > 0 && plan.durationDays >= 30
}

function unroundedMonthly(plan: ShowcasePlan): number {
  return plan.priceKopecks / planMonths(plan.durationDays)
}

/** Экономия к 30-дневному тарифу той же линейки (или к самому короткому от 30 дней). */
export function planSavingsPercents(plans: ShowcasePlan[]): Map<string, number> {
  const lines = new Map<number | null, ShowcasePlan[]>()
  for (const plan of plans) {
    if (!showsMonthlyPrice(plan)) continue
    const line = lines.get(plan.remnashopPlanId)
    if (line) line.push(plan)
    else lines.set(plan.remnashopPlanId, [plan])
  }

  const result = new Map<string, number>()
  for (const line of lines.values()) {
    const thirtyDay = line.filter((plan) => plan.durationDays === 30)
    const candidates = thirtyDay.length > 0 ? thirtyDay : line
    const reference = candidates.reduce((best, plan) =>
      plan.durationDays < best.durationDays
        || (plan.durationDays === best.durationDays && plan.priceKopecks < best.priceKopecks)
        ? plan
        : best
    )
    const referenceMonthly = unroundedMonthly(reference)
    for (const plan of line) {
      const percent = Math.round((1 - unroundedMonthly(plan) / referenceMonthly) * 100)
      result.set(plan.id, Math.max(0, percent))
    }
  }
  return result
}

export function formatMonthlyHint(monthlyPriceKopecks: number, savingsPercent: number): string {
  const price = `${formatPrice(monthlyPriceKopecks)}/мес`
  return savingsPercent > 0 ? `${price} · −${savingsPercent}%` : price
}

/** Порядок витрины: текущий тариф, выделенный, остальные в исходном порядке. */
export function orderShowcasePlans<T extends { id: string; current: boolean; popular: boolean }>(plans: T[]): T[] {
  const current = plans.filter((plan) => plan.current)
  const featured = plans.filter((plan) => plan.popular && !plan.current)
  const rest = plans.filter((plan) => !plan.popular && !plan.current)
  return [...current, ...featured, ...rest]
}
