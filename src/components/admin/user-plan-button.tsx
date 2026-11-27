'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { CalendarPlus, Search, Save } from 'lucide-react'
import { AdminModal } from '@/components/admin/admin-modal'
import { apiFetch } from '@/lib/api-client'
import { toast } from '@/components/ui/toaster'
import { formatPrice } from '@/lib/format'
import { FormAlert } from '@/components/ui/form-alert'

export interface UserPlanOption {
  id: string
  name: string
  priceKopecks: number
  durationDays: number
  isActive: boolean
  deviceLimit: number
  unlimitedDevices: boolean
}

export function UserPlanButton({
  userId,
  email,
  currentPlanId,
  currentDeviceLimit,
  plans,
  showLabel = false,
  label = 'Назначить тариф',
  primary = false,
}: {
  userId: string
  email: string
  currentPlanId: string | null
  currentDeviceLimit: number | null
  plans: UserPlanOption[]
  showLabel?: boolean
  label?: string
  primary?: boolean
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [planId, setPlanId] = useState(currentPlanId ?? plans[0]?.id ?? '')
  // По умолчанию срок добавляется к текущему: перезапись подписки — осознанный выбор.
  const [mode, setMode] = useState<'REPLACE' | 'EXTEND'>('EXTEND')
  const [deviceLimitOverride, setDeviceLimitOverride] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [query, setQuery] = useState('')
  const [serverError, setServerError] = useState<string | null>(null)
  const selectedPlan = plans.find((plan) => plan.id === planId)
  const defaultDeviceLimit = mode === 'EXTEND' && planId === currentPlanId
    ? currentDeviceLimit ?? selectedPlan?.deviceLimit
    : selectedPlan?.deviceLimit
  const filteredPlans = plans.filter((plan) =>
    `${plan.name} ${plan.durationDays} ${formatPrice(plan.priceKopecks)}`
      .toLowerCase()
      .includes(query.trim().toLowerCase())
  )

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setServerError(null)
    if (!selectedPlan) {
      setServerError('Выберите тариф')
      return
    }
    setLoading(true)
    try {
      const { autoRenewalStatus } = await apiFetch<{ autoRenewalStatus: 'ACTIVE' | 'PAUSED' | 'UNCHECKED' | null }>(`/api/admin/users/${userId}/plan`, {
        method: 'POST',
        body: JSON.stringify({
          planId,
          mode,
          deviceLimit: !selectedPlan.unlimitedDevices && deviceLimitOverride != null
            ? Number(deviceLimitOverride)
            : undefined,
        }),
      })
      const message = mode === 'REPLACE' ? 'Тариф назначен, новый период начат' : 'Тариф начислен к текущему сроку'
      toast(autoRenewalStatus === 'PAUSED' ? `${message}. Автопродление на паузе.` : message, 'success')
      if (autoRenewalStatus === 'UNCHECKED') toast('Не удалось проверить состояние автопродления')
      setOpen(false)
      router.refresh()
    } catch (error) {
      setServerError(error instanceof Error ? error.message : 'Не удалось назначить тариф')
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className={`${primary ? 'btn-primary' : 'btn-secondary hover:text-emerald-700 dark:hover:text-emerald-300'} h-10 min-h-10 shrink-0 ${showLabel ? 'px-3' : 'w-10 px-0'}`}
        onClick={() => {
          setDeviceLimitOverride(null)
          setServerError(null)
          setOpen(true)
        }}
        title={label}
        aria-label={label}
      >
        <CalendarPlus className="h-4 w-4" />
        {showLabel ? <span>{label}</span> : null}
      </button>

      <AdminModal
        open={open}
        onClose={() => !loading && setOpen(false)}
        title={label}
        description={email}
        size="md"
      >
        <form onSubmit={submit} className="space-y-5">
          <label className="block">
            <span className="label">Поиск тарифа</span>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                className="input pl-9"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Название, срок или цена"
              />
            </div>
          </label>

          <fieldset className="grid max-h-[18rem] gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
            <legend className="sr-only">Доступные тарифы</legend>
            {filteredPlans.map((plan) => (
              <label
                key={plan.id}
                className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition-colors hover:bg-slate-50 dark:hover:bg-white/5 ${
                  planId === plan.id ? 'border-slate-950 bg-slate-50 dark:border-white dark:bg-white/5' : ''
                }`}
              >
                <input type="radio" name="plan" checked={planId === plan.id} onChange={() => {
                  setPlanId(plan.id)
                  setDeviceLimitOverride(null)
                }} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{plan.name}</span>
                  <span className="text-xs text-slate-500">
                    {plan.durationDays} дней · {formatPrice(plan.priceKopecks)}{!plan.isActive ? ' · скрыт' : ''}
                  </span>
                </span>
              </label>
            ))}
            {filteredPlans.length === 0 && (
              <div className="rounded-xl border border-dashed px-3 py-8 text-center text-sm text-slate-500 sm:col-span-2">
                Тарифы не найдены
              </div>
            )}
          </fieldset>

          <div className="grid gap-2 rounded-xl bg-slate-50 p-1 dark:bg-white/5 sm:grid-cols-2">
            <button type="button" aria-pressed={mode === 'EXTEND'} className={mode === 'EXTEND' ? 'btn-primary' : 'btn-secondary'} onClick={() => setMode('EXTEND')}>
              Добавить дни
            </button>
            <button type="button" aria-pressed={mode === 'REPLACE'} className={mode === 'REPLACE' ? 'btn-primary' : 'btn-secondary'} onClick={() => setMode('REPLACE')}>
              Выдать заново
            </button>
          </div>
          <p className="text-sm text-slate-500">
            {mode === 'REPLACE'
              ? 'Текущая подписка заменится выбранным тарифом с сегодняшней даты.'
              : 'Срок выбранного тарифа добавится к текущей подписке.'}
          </p>

          {selectedPlan && (selectedPlan.unlimitedDevices ? (
            <div>
              <div className="label">Количество устройств</div>
              <p className="text-sm">Безлимит</p>
            </div>
          ) : (
            <label className="block">
              <span className="label">Количество устройств</span>
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={deviceLimitOverride == null ? Math.max(100, defaultDeviceLimit ?? 0) : 100}
                step={1}
                required
                disabled={loading}
                className="input"
                value={deviceLimitOverride ?? defaultDeviceLimit ?? ''}
                onChange={(event) => setDeviceLimitOverride(event.target.value)}
              />
            </label>
          ))}

          {serverError && (
            <FormAlert>{serverError}</FormAlert>
          )}

          <div className="grid grid-cols-2 gap-2 border-t pt-4 sm:flex sm:justify-end">
            <button type="button" className="btn-secondary" onClick={() => setOpen(false)} disabled={loading}>Отмена</button>
            <button type="submit" className="btn-primary" disabled={loading || !selectedPlan}>
              <Save className="h-4 w-4" />
              {loading ? 'Применяем...' : 'Назначить'}
            </button>
          </div>
        </form>
      </AdminModal>
    </>
  )
}
