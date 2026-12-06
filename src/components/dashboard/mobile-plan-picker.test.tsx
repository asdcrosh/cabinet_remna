import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PlanCatalog } from './mobile-plan-picker'
import type { PlanCardProps } from './plan-card'

function makePlan(overrides: Partial<PlanCardProps>): PlanCardProps {
  return {
    id: 'p', name: 'Доступ', description: null, price: '400 ₽',
    priceKopecks: 40000, monthlyPrice: '400 ₽', savingsPercent: 0,
    durationDays: 30, unlimitedDuration: false, trafficLimitGb: null,
    deviceLimit: 3, unlimitedDevices: false, maxDeviceLimit: 3,
    deviceAddonEnabled: false, extraDevicePriceKopecks: 0,
    paymentProviders: [{ id: 'YOOKASSA', label: 'ЮKassa' }],
    ...overrides,
  }
}

describe('витрина тарифов', () => {
  const plans = [
    makePlan({ id: 'd90', durationDays: 90, priceKopecks: 100000, savingsPercent: 17, popular: true, monthlyPriceKopecks: 33300, monthlyHint: '333 ₽/мес · −17%' }),
    makePlan({ id: 'd30', durationDays: 30, priceKopecks: 40000, monthlyPriceKopecks: 40000, monthlyHint: '400 ₽/мес' }),
    makePlan({ id: 'd180', durationDays: 180, priceKopecks: 180000, savingsPercent: 25, monthlyPriceKopecks: 30000, monthlyHint: '300 ₽/мес · −25%' }),
  ]

  it('помечает выделенный тариф «Выгодно» и показывает цену за месяц', () => {
    const html = renderToStaticMarkup(<PlanCatalog plans={plans} />)
    expect(html).toContain('Выгодно')
    expect(html).toContain('333 ₽/мес · −17%')
    expect(html).toContain('400 ₽/мес')
    expect(html).not.toContain('Популярный')
  })
})
