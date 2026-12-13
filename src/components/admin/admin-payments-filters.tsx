'use client'

import { useEffect, useState } from 'react'
import { ChevronDown, Search, SlidersHorizontal } from 'lucide-react'
import { AdminFilterBar, AdminFilterField } from '@/components/admin/admin-filter-bar'
import { ADMIN_LIST_PAGE_SIZE } from '@/lib/admin-list'
import type {
  AdminPaymentChannelFilter,
  AdminPaymentDeliveryFilter,
  AdminPaymentOriginFilter,
  AdminPaymentProviderFilter,
  AdminPaymentPurchaseTypeFilter,
  AdminPaymentRangeFilter,
  AdminPaymentStatusFilter,
  AdminPaymentsFilters as FiltersState,
} from '@/lib/admin-payments-labels'

export function AdminPaymentsFilters({
  filters,
  resetHref,
  resetVisible,
  count,
  returnTo,
}: {
  filters: FiltersState
  resetHref: string
  resetVisible: boolean
  count: { shown: number; total: number }
  returnTo: string | null
}) {
  const [q, setQ] = useState(filters.q)
  const [status, setStatus] = useState<AdminPaymentStatusFilter>(filters.status)
  const [provider, setProvider] = useState<AdminPaymentProviderFilter>(filters.provider)
  const [delivery, setDelivery] = useState<AdminPaymentDeliveryFilter>(filters.delivery)
  const [purchaseType, setPurchaseType] = useState<AdminPaymentPurchaseTypeFilter>(filters.purchaseType)
  const [channel, setChannel] = useState<AdminPaymentChannelFilter>(filters.channel)
  const [origin, setOrigin] = useState<AdminPaymentOriginFilter>(filters.origin)
  const [range, setRange] = useState<AdminPaymentRangeFilter>(filters.range)
  const [from, setFrom] = useState(filters.from)
  const [to, setTo] = useState(filters.to)

  const secondaryCount =
    (delivery !== 'ALL' ? 1 : 0)
    + (purchaseType !== 'ALL' ? 1 : 0)
    + (channel !== 'ALL' ? 1 : 0)
    + (origin !== 'ALL' ? 1 : 0)
    + (range === 'CUSTOM' && (from || to) ? 1 : 0)

  const [moreOpen, setMoreOpen] = useState(secondaryCount > 0 || filters.range === 'CUSTOM')

  useEffect(() => {
    setQ(filters.q)
    setStatus(filters.status)
    setProvider(filters.provider)
    setDelivery(filters.delivery)
    setPurchaseType(filters.purchaseType)
    setChannel(filters.channel)
    setOrigin(filters.origin)
    setRange(filters.range)
    setFrom(filters.from)
    setTo(filters.to)
    if (
      filters.delivery !== 'ALL'
      || filters.purchaseType !== 'ALL'
      || filters.channel !== 'ALL'
      || filters.origin !== 'ALL'
      || filters.range === 'CUSTOM'
    ) {
      setMoreOpen(true)
    }
  }, [filters])

  return (
    <AdminFilterBar
      action="/dashboard/admin/payments"
      resetHref={resetHref}
      resetVisible={resetVisible}
      count={count}
      className="md:grid-cols-[minmax(0,1fr)_auto] items-end"
    >
      <input type="hidden" name="limit" value={ADMIN_LIST_PAGE_SIZE} />
      {returnTo ? <input type="hidden" name="returnTo" value={returnTo} /> : null}

      <div className="min-w-0 space-y-2.5">
        <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-[minmax(14rem,1.4fr)_repeat(3,minmax(9rem,1fr))_auto]">
          <AdminFilterField label="Поиск платежей">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                name="q"
                value={q}
                onChange={(event) => setQ(event.target.value)}
                className="input pl-9"
                placeholder="Email, @telegram, имя, тариф или ID"
              />
            </div>
          </AdminFilterField>

          <AdminFilterField label="Статус оплаты">
            <select
              name="status"
              value={status}
              onChange={(event) => setStatus(event.target.value as AdminPaymentStatusFilter)}
              className="input"
            >
              <option value="ALL">Все статусы</option>
              <option value="PENDING">Ожидают оплаты</option>
              <option value="SUCCEEDED">Оплачены</option>
              <option value="CANCELED">Отменены</option>
              <option value="REFUNDED">Возвраты</option>
            </select>
          </AdminFilterField>

          <AdminFilterField label="Провайдер">
            <select
              name="provider"
              value={provider}
              onChange={(event) => setProvider(event.target.value as AdminPaymentProviderFilter)}
              className="input"
            >
              <option value="ALL">Все провайдеры</option>
              <option value="YOOKASSA">ЮKassa</option>
              <option value="PAYANYWAY">PayAnyWay</option>
              <option value="PLATEGA">Platega</option>
              <option value="TELEGRAM_STARS">Telegram Stars</option>
              <option value="LOCAL">Без оплаты / вручную</option>
            </select>
          </AdminFilterField>

          <AdminFilterField label="Период">
            <select
              name="range"
              value={range}
              onChange={(event) => {
                const next = event.target.value as AdminPaymentRangeFilter
                setRange(next)
                if (next === 'CUSTOM') setMoreOpen(true)
              }}
              className="input"
            >
              <option value="ALL">Всё время</option>
              <option value="TODAY">Сегодня</option>
              <option value="WEEK">7 дней</option>
              <option value="30D">30 дней</option>
              <option value="CUSTOM">Свой период</option>
            </select>
          </AdminFilterField>

          <div className="flex items-end">
            <button
              type="button"
              className="btn-secondary w-full whitespace-nowrap xl:w-auto"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((value) => !value)}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Ещё фильтры</span>
              {secondaryCount > 0 ? (
                <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-brand-600 px-1.5 text-[11px] font-semibold text-white">
                  {secondaryCount}
                </span>
              ) : null}
              <ChevronDown className={`h-3.5 w-3.5 text-slate-400 transition-transform ${moreOpen ? 'rotate-180' : ''}`} />
            </button>
          </div>
        </div>

        <div
          className={
            moreOpen || range === 'CUSTOM'
              ? 'grid gap-2 border-t border-slate-200/80 pt-2.5 dark:border-white/[0.08] sm:grid-cols-2 lg:grid-cols-4'
              : 'hidden'
          }
        >
          <AdminFilterField label="Выдача и синхронизация">
            <select
              name="delivery"
              value={delivery}
              onChange={(event) => setDelivery(event.target.value as AdminPaymentDeliveryFilter)}
              className="input"
            >
              <option value="ALL">Любая выдача</option>
              <option value="DELIVERED">Подписка выдана</option>
              <option value="RETRY">Нужна довыдача</option>
              <option value="REMNASHOP_RETRY">Ждёт Remnashop sync</option>
            </select>
          </AdminFilterField>

          <AdminFilterField label="Тип покупки">
            <select
              name="purchaseType"
              value={purchaseType}
              onChange={(event) => setPurchaseType(event.target.value as AdminPaymentPurchaseTypeFilter)}
              className="input"
            >
              <option value="ALL">Все типы</option>
              <option value="SUBSCRIPTION">Подписка</option>
              <option value="WHITELIST_ADDON">Белые списки</option>
              <option value="DEVICE_LIMIT_ADDON">Доп. устройства</option>
            </select>
          </AdminFilterField>

          <AdminFilterField label="Канал оплаты">
            <select
              name="channel"
              value={channel}
              onChange={(event) => setChannel(event.target.value as AdminPaymentChannelFilter)}
              className="input"
            >
              <option value="ALL">Все каналы</option>
              <option value="WEB">Сайт</option>
              <option value="BOT">Telegram-бот</option>
              <option value="MINIAPP">Mini App</option>
              <option value="MOBILE_APP">Приложение</option>
              <option value="ADMIN">Админка</option>
            </select>
          </AdminFilterField>

          <AdminFilterField label="Происхождение">
            <select
              name="origin"
              value={origin}
              onChange={(event) => setOrigin(event.target.value as AdminPaymentOriginFilter)}
              className="input"
            >
              <option value="ALL">Все заказы</option>
              <option value="MANUAL">Обычный заказ</option>
              <option value="AUTO_RENEWAL">Автопродление</option>
            </select>
          </AdminFilterField>

          {range === 'CUSTOM' ? (
            <>
              <AdminFilterField label="Дата от">
                <input
                  name="from"
                  type="date"
                  value={from}
                  onChange={(event) => setFrom(event.target.value)}
                  className="input"
                />
              </AdminFilterField>
              <AdminFilterField label="Дата до">
                <input
                  name="to"
                  type="date"
                  value={to}
                  onChange={(event) => setTo(event.target.value)}
                  className="input"
                />
              </AdminFilterField>
            </>
          ) : null}
        </div>
      </div>
    </AdminFilterBar>
  )
}
