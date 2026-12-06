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

  it('пересчитывает цену за месяц от цены со скидкой', () => {
    const html = renderToStaticMarkup(<PlanCatalog plans={plans.map((plan) => ({ ...plan, personalDiscountPercent: 20 }))} />)
    expect(html).toContain('267 ₽/мес · −17%')
    expect(html).not.toContain('333 ₽/мес · −17%')
    const next = renderToStaticMarkup(<PlanCatalog plans={plans.map((plan) => ({ ...plan, nextPurchaseDiscountPercent: 20 }))} />)
    expect(next).toContain('267 ₽/мес · −17%')
  })

  it('для 7-дневного и пробного тарифа оставляет цену в день и «Бесплатно»', () => {
    const short = [
      makePlan({ id: 'd7', name: 'Неделя', durationDays: 7, priceKopecks: 7000, monthlyHint: null }),
      makePlan({ id: 'trial', name: 'Пробный', durationDays: 3, priceKopecks: 0, isPromo: true, monthlyHint: null }),
    ]
    const html = renderToStaticMarkup(<PlanCatalog plans={short} />)
    expect(html).toContain('10 ₽ в день')
    expect(html).toContain('Бесплатно')
    expect(html).not.toContain('/мес')
  })

  it('не показывает «0 ₽/мес» при скидке 100%', () => {
    const html = renderToStaticMarkup(<PlanCatalog plans={plans.map((plan) => ({ ...plan, personalDiscountPercent: 100 }))} />)
    expect(html).not.toContain('0 ₽/мес')
    expect(html).toContain(' в день')
  })

  it('метка «Выгодно» стоит у 90-дневного тарифа, у текущего показываются обе метки', () => {
    const html = renderToStaticMarkup(<PlanCatalog plans={plans} />)
    const options = html.split('</article>').slice(0, plans.length)
    const marked = options.filter((option) => option.includes('Выгодно'))
    expect(marked).toHaveLength(1)
    expect(marked[0]).toContain('90 дней')
    const both = renderToStaticMarkup(<PlanCatalog plans={plans.map((plan) => plan.id === 'd90' ? { ...plan, current: true } : plan)} />)
    expect(both).toContain('Текущий тариф')
    expect(both).toContain('Выгодно')
  })
})
