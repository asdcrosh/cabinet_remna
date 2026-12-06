'use client'

import type { ReactNode } from 'react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Check } from 'lucide-react'
import { cn } from '@/lib/cn'
import { apiFetch } from '@/lib/api-client'
import { canAutoOpenCheckout, parseRequestedDevices, type LinkedPromoStatus } from '@/lib/checkout-link-params'
import { formatPrice } from '@/lib/format'
import { formatMonthlyHint, planMonthlyPriceKopecks, showsMonthlyPrice } from '@/lib/plan-showcase'
import { Modal } from '@/components/ui/modal'
import { PlanCard, type PlanCardProps } from './plan-card'
import styles from './plan-catalog.module.css'

type CatalogPlan = PlanCardProps

export function PlanCatalog({
  plans: catalogPlans,
  initialPlanId,
  requestedDevices,
  openCheckout = false,
}: {
  plans: CatalogPlan[]
  initialPlanId?: string
  // Ссылка «оплатить заново»: число устройств и сразу открытое оформление для выбранного тарифа.
  requestedDevices?: string
  openCheckout?: boolean
}) {
  const [linkedPromo, setLinkedPromo] = useState<{
    status: LinkedPromoStatus
    applied?: NonNullable<PlanCardProps['initialAppliedPromo']>
  }>({ status: 'validating' })
  const plans = useMemo(() => {
    if (!initialPlanId || (!requestedDevices && !openCheckout)) return catalogPlans
    return catalogPlans.map((plan) => {
      if (plan.id !== initialPlanId) return plan
      const maxDevices = Math.max(plan.deviceLimit, plan.maxDeviceLimit)
      const devices = parseRequestedDevices(requestedDevices, {
        min: plan.deviceLimit,
        max: maxDevices,
        adjustable: !plan.isPromo && !plan.unlimitedDevices && plan.deviceAddonEnabled
          && maxDevices > plan.deviceLimit && plan.extraDevicePriceKopecks > 0,
      })
      const next = devices === undefined ? plan : { ...plan, initialDeviceLimit: devices }
      if (!openCheckout) return next
      // Отклонённый промокод из ссылки убираем: тот же заказ, но без промокода и без ошибки.
      if (linkedPromo.status === 'failed') return { ...next, initialPromoCode: undefined }
      return linkedPromo.status === 'applied' ? { ...next, initialAppliedPromo: linkedPromo.applied } : next
    })
  }, [catalogPlans, initialPlanId, requestedDevices, openCheckout, linkedPromo])
  const featuredId = useMemo(() => {
    if (initialPlanId && plans.some((plan) => plan.id === initialPlanId)) return initialPlanId
    return plans.find((plan) => plan.current)?.id ?? plans.find((plan) => plan.popular)?.id ?? plans[0]?.id ?? ''
  }, [initialPlanId, plans])
  const orderedPlans = useMemo(() => {
    const featured = plans.find((plan) => plan.id === featuredId)
    return featured ? [featured, ...plans.filter((plan) => plan.id !== featured.id)] : plans
  }, [featuredId, plans])
  const [selectedPlanId, setSelectedPlanId] = useState(featuredId)
  const [mobileCheckoutPlanId, setMobileCheckoutPlanId] = useState<string | null>(null)
  const [autoOpenDesktopPlanId, setAutoOpenDesktopPlanId] = useState<string | null>(null)
  const activePlanId = orderedPlans.some((plan) => plan.id === selectedPlanId) ? selectedPlanId : featuredId
  const activePlan = orderedPlans.find((plan) => plan.id === activePlanId) ?? orderedPlans[0]
  const mobileCheckoutPlan = orderedPlans.find((plan) => plan.id === mobileCheckoutPlanId) ?? null

  // checkout=1: сначала применяем промокод из ссылки, затем оформление открывается само —
  // листом на телефоне, подтверждением на широком экране. Пока проверка идёт, не открываем.
  const checkoutPlan = openCheckout ? catalogPlans.find((item) => item.id === initialPlanId) : undefined
  const linkedPromoCode = checkoutPlan && !checkoutPlan.isPromo && checkoutPlan.promoCodesEnabled !== false
    ? checkoutPlan.initialPromoCode?.trim() : undefined
  const validationStarted = useRef(false)
  useEffect(() => {
    if (!checkoutPlan || !linkedPromoCode || validationStarted.current) return
    validationStarted.current = true
    const devices = plans.find((item) => item.id === checkoutPlan.id)?.initialDeviceLimit ?? checkoutPlan.initialDeviceLimit ?? checkoutPlan.deviceLimit
    apiFetch<NonNullable<PlanCardProps['initialAppliedPromo']>>('/api/promo-codes/validate', {
      method: 'POST',
      silent: true,
      body: JSON.stringify({ planId: checkoutPlan.id, deviceLimit: devices, promoCode: linkedPromoCode }),
    })
      .then((applied) => setLinkedPromo({ status: 'applied', applied }))
      .catch(() => setLinkedPromo({ status: 'failed' }))
  }, [checkoutPlan, linkedPromoCode, plans])

  const checkoutOpened = useRef(false)
  useEffect(() => {
    if (!checkoutPlan || checkoutOpened.current) return
    if (!canAutoOpenCheckout({ hasLinkedPromo: Boolean(linkedPromoCode), promoStatus: linkedPromo.status })) return
    checkoutOpened.current = true
    if (checkoutPlan.isPromo || checkoutPlan.paymentProviders?.length === 0) return
    if (window.matchMedia('(min-width: 1360px)').matches) setAutoOpenDesktopPlanId(checkoutPlan.id)
    else setMobileCheckoutPlanId(checkoutPlan.id)
  }, [checkoutPlan, linkedPromoCode, linkedPromo.status])

  if (orderedPlans.length === 0) return null

  return (
    <section className={styles.catalog} aria-label="Выбор тарифа">
      <div className={styles.heading}>
        <div><span className={styles.eyebrow}>01 / Тариф</span><h2>Выберите свой вариант</h2></div>
        <p>Стоимость указана за весь срок.<br />Количество устройств уточните перед оплатой.</p>
      </div>

      <div className={styles.layout}>
        <div>
          <div className={styles.mobileList}>
            {orderedPlans.map((plan) => (
              <article key={plan.id} className={cn(styles.option, plan.current && styles.current)}>
                <PlanOptionDetails plan={plan} />
                <div className={styles.mobilePrice}>
                  <span><PlanOptionPrice plan={plan} /></span>
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    onClick={() => setMobileCheckoutPlanId(plan.id)}
                    disabled={!plan.isPromo && plan.paymentProviders?.length === 0}
                    className={styles.choose}
                  >
                    {mobileCtaLabel(plan)}<ArrowRight className="h-4 w-4" />
                  </button>
                </div>
              </article>
            ))}
          </div>

          <div className={styles.desktopList} role="radiogroup" aria-label="Выбор тарифа">
            {orderedPlans.map((plan) => {
              const selected = plan.id === activePlanId
              return (
                <button
                  key={plan.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setSelectedPlanId(plan.id)}
                  onKeyDown={(event) => {
                    const offset = ['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 0
                    if (!offset && !['Home', 'End'].includes(event.key)) return
                    event.preventDefault()
                    const index = orderedPlans.findIndex((item) => item.id === plan.id)
                    const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? orderedPlans.length - 1 : (index + offset + orderedPlans.length) % orderedPlans.length
                    setSelectedPlanId(orderedPlans[nextIndex]!.id)
                    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIndex]?.focus()
                  }}
                  tabIndex={selected ? 0 : -1}
                  className={cn(styles.option, selected && styles.selected)}
                >
                  <span className={styles.optionTop}>
                    <span className={styles.radio} aria-hidden="true">{selected ? <Check className="h-3 w-3" /> : null}</span>
                    <span className={styles.price}><PlanOptionPrice plan={plan} /></span>
                  </span>
                  <PlanOptionDetails plan={plan} />
                </button>
              )
            })}
          </div>
          <p className={styles.footnote}>Дополнительные устройства и опции рассчитываются отдельно. Полную сумму покажем до перехода к оплате.</p>
        </div>
        <div className={styles.checkout}>
          <div className={styles.checkoutHeading}><span className={styles.eyebrow}>02 / Настройка</span><h2>Ваша подписка</h2></div>
          {activePlan ? <div key={`${activePlan.id}:${openCheckout ? linkedPromo.status : ''}`}><PlanCard {...activePlan} autoOpenCheckout={activePlan.id === autoOpenDesktopPlanId} /></div> : null}
        </div>
      </div>

      <Modal
        open={Boolean(mobileCheckoutPlan)}
        title="Оформление подписки"
        description="Выберите устройства и проверьте полную стоимость"
        variant="sheet"
        overlayClassName="min-[1360px]:hidden"
        panelClassName="sm:max-w-[32rem]"
        bodyClassName="px-4 pb-1 pt-3 sm:px-5"
        onClose={() => setMobileCheckoutPlanId(null)}
      >
        {mobileCheckoutPlan ? <div key={mobileCheckoutPlan.id}><PlanCard {...mobileCheckoutPlan} display="checkout" /></div> : null}
      </Modal>
    </section>
  )
}

function PlanOptionDetails({ plan }: { plan: CatalogPlan }) {
  const discountPercent = displayedDiscountPercent(plan)
  return (
    <span className={styles.details}>
      <span className={styles.badges}>
        {plan.current ? <PlanPickerBadge>Текущий тариф</PlanPickerBadge> : null}
        {plan.popular ? <PlanPickerBadge>Выгодно</PlanPickerBadge> : null}
        {plan.isPromo ? <PlanPickerBadge>Пробный</PlanPickerBadge> : discountPercent > 0 ? <PlanPickerBadge>Ваша скидка −{discountPercent}%</PlanPickerBadge> : null}
      </span>
      <span className={styles.duration}>{plan.unlimitedDuration ? 'Бессрочно' : `${plan.durationDays} ${dayLabel(plan.durationDays)}`}</span>
      <span className={styles.name}>{plan.name}</span>
      <span className={styles.facts}>
        <span>{plan.unlimitedDevices ? 'Безлимит устройств' : `Включено устройств: ${plan.deviceLimit}`}</span>
        <span>{plan.trafficLimitGb == null ? 'Безлимитный трафик' : `${plan.trafficLimitGb} ГБ трафика`}</span>
      </span>
    </span>
  )
}

function PlanPickerBadge({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-[5px] bg-brand-50 px-1.5 py-0.5 font-mono text-xs font-semibold uppercase text-brand-700 dark:bg-brand-500/10 dark:text-brand-300">
      {children}
    </span>
  )
}

function dailyRateLabel(plan: CatalogPlan) {
  if (plan.isPromo || plan.priceKopecks <= 0) return 'Бесплатно'
  if (plan.unlimitedDuration) return 'Разовая оплата'
  const dailyPrice = Math.round(discountedPlanPriceKopecks(plan) / Math.max(1, plan.durationDays))
  return `${formatPrice(dailyPrice)} в день`
}

function priceCaption(plan: CatalogPlan, discountedKopecks: number) {
  const discounted = discountedKopecks < plan.priceKopecks
  const shown = discounted ? { ...plan, priceKopecks: discountedKopecks } : plan
  if (showsMonthlyPrice({ ...shown, isPromo: Boolean(shown.isPromo) })) {
    if (discounted) {
      const monthlyKopecks = planMonthlyPriceKopecks(discountedKopecks, plan.durationDays)
      if (monthlyKopecks > 0) return formatMonthlyHint(monthlyKopecks, plan.savingsPercent)
    } else if (plan.monthlyHint) {
      return plan.monthlyHint
    }
  }
  return dailyRateLabel(plan)
}

function displayedDiscountPercent(plan: CatalogPlan) {
  const linkedCode = plan.initialPromoCode?.trim().toUpperCase()
  const linkedPromo = linkedCode && !plan.isPromo && plan.promoCodesEnabled !== false
    ? plan.availablePromoCodes?.find((promo) => promo.code.toUpperCase() === linkedCode)
    : undefined
  return Math.max(
    plan.personalDiscountPercent ?? 0,
    plan.nextPurchaseDiscountPercent ?? 0,
    linkedPromo?.discountPercent ?? 0
  )
}

function discountedPlanPriceKopecks(plan: CatalogPlan) {
  const percent = displayedDiscountPercent(plan)
  if (percent <= 0 || plan.priceKopecks <= 100) return plan.priceKopecks
  const discount = Math.min(
    Math.floor((plan.priceKopecks * percent) / 100),
    plan.priceKopecks - 100
  )
  return plan.priceKopecks - discount
}

function PlanOptionPrice({ plan }: { plan: CatalogPlan }) {
  const priceKopecks = discountedPlanPriceKopecks(plan)
  return (
    <>
      <span className="inline-flex flex-wrap items-baseline gap-x-2">
        <strong>{formatPrice(priceKopecks)}</strong>
        {priceKopecks < plan.priceKopecks ? <del className="text-xs text-[var(--app-muted)]">{formatPrice(plan.priceKopecks)}</del> : null}
      </span>
      <small>{priceCaption(plan, priceKopecks)}</small>
    </>
  )
}

function dayLabel(days: number) {
  const lastTwo = days % 100
  if (lastTwo >= 11 && lastTwo <= 14) return 'дней'
  const last = days % 10
  if (last === 1) return 'день'
  if (last >= 2 && last <= 4) return 'дня'
  return 'дней'
}

function mobileCtaLabel(plan: CatalogPlan) {
  if (plan.isPromo) return 'Активировать'
  if (plan.current) return 'Продлить'
  return 'Выбрать'
}
