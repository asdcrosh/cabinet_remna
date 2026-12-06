import { buildPlanCatalog } from '@/lib/plan-catalog'
import { planMonthlyPriceKopecks, showsMonthlyPrice } from '@/lib/plan-showcase'

export function planMonthlyRubles(plan: { priceKopecks: number; durationDays: number }) {
  return planMonthlyPriceKopecks(plan.priceKopecks, plan.durationDays) / 100
}

// Цены за месяц по платным срочным тарифам, доступным пользователю; первая самая низкая — «выгоднее всего».
export async function monthlyOffers(userId: string) {
  const catalog = await buildPlanCatalog({ userId })
  const offers = catalog.plans
    .filter((plan) => showsMonthlyPrice(plan))
    .map((plan) => ({
      id: plan.id,
      name: plan.name,
      monthlyRubles: planMonthlyRubles(plan),
    }))
  const best = offers.reduce<(typeof offers)[number] | null>(
    (min, offer) => (!min || offer.monthlyRubles < min.monthlyRubles ? offer : min),
    null
  )
  return { offers, best }
}

export async function cheapestMonthlyPlan(userId: string) {
  const { best } = await monthlyOffers(userId)
  return best ? { planId: best.id, name: best.name, monthlyRubles: best.monthlyRubles } : null
}
