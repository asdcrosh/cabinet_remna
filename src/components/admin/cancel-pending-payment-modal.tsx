'use client'

import { useEffect, useState } from 'react'
import type { PaymentProvider } from '@prisma/client'
import { AlertTriangle, Ban, Loader2 } from 'lucide-react'
import { AdminModal } from '@/components/admin/admin-modal'
import { toast } from '@/components/ui/toaster'
import { apiFetch, isApiFetchError } from '@/lib/api-client'
import { formatPrice } from '@/lib/format'

export interface CancelPendingPaymentTarget {
  id: string
  userLabel: string
  itemTitle: string
  amountKopecks: number
  provider: PaymentProvider
  providerLabel: string
}

const REASON_PRESETS = [
  'По просьбе клиента',
  'Ошибочный тариф',
  'Зависшая оплата',
  'Дубликат заказа',
] as const

export function CancelPendingPaymentModal({
  payment,
  onClose,
  onCanceled,
}: {
  payment: CancelPendingPaymentTarget | null
  onClose: () => void
  onCanceled: () => void
}) {
  const [reason, setReason] = useState('')
  const [notifyUser, setNotifyUser] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [canForceLocal, setCanForceLocal] = useState(false)

  useEffect(() => {
    if (!payment) return
    setReason('')
    setNotifyUser(false)
    setError(null)
    setCanForceLocal(false)
  }, [payment])

  function handleClose() {
    if (pending) return
    onClose()
  }

  async function submit(forceLocal = false) {
    if (!payment) return
    setPending(true)
    setError(null)
    try {
      const result = await apiFetch<{
        ok: true
        paymentId: string
        status: 'CANCELED'
        providerCanceled: boolean
        warning: string | null
      }>(`/api/admin/payments/${encodeURIComponent(payment.id)}/cancel`, {
        method: 'POST',
        silent: true,
        body: JSON.stringify({
          ...(reason.trim() ? { reason: reason.trim() } : {}),
          notifyUser,
          forceLocal,
        }),
      })

      toast(result.warning ?? 'Заказ отменён', 'success')
      onClose()
      onCanceled()
    } catch (err) {
      if (isApiFetchError(err)) {
        const code = typeof err.data === 'object' && err.data && 'code' in err.data
          ? String((err.data as { code?: unknown }).code ?? '')
          : ''

        if (code === 'ALREADY_PAID' || code === 'ALREADY_REVERSED') {
          toast(err.message, 'success')
          onClose()
          onCanceled()
          return
        }

        if (code === 'PROVIDER_CHECK_FAILED') {
          setCanForceLocal(true)
        }
      }
      setError(err instanceof Error ? err.message : 'Не удалось отменить заказ')
    } finally {
      setPending(false)
    }
  }

  const checksProvider = payment?.provider === 'YOOKASSA' || payment?.provider === 'PLATEGA'

  return (
    <AdminModal
      open={Boolean(payment)}
      onClose={handleClose}
      title="Отменить ожидающий заказ"
      description={payment ? `Заказ ${shortId(payment.id)} · ${payment.providerLabel}` : undefined}
      size="md"
      footer={(
        <div className="flex flex-wrap items-center justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={handleClose} disabled={pending}>
            Назад
          </button>
          {canForceLocal ? (
            <button
              type="button"
              className="btn-secondary border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-500/30 dark:text-rose-300 dark:hover:bg-rose-500/10"
              onClick={() => void submit(true)}
              disabled={pending}
            >
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
              Отменить локально принудительно
            </button>
          ) : null}
          <button
            type="button"
            className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 text-sm font-semibold text-white transition hover:bg-rose-700 disabled:opacity-50"
            onClick={() => void submit(false)}
            disabled={pending}
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Ban className="h-4 w-4" />}
            Отменить заказ
          </button>
        </div>
      )}
    >
      {payment ? (
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 text-sm dark:border-white/10 dark:bg-white/[0.03]">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="truncate font-semibold text-slate-900 dark:text-white">{payment.userLabel}</div>
                <div className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">{payment.itemTitle}</div>
              </div>
              <div className="shrink-0 text-right">
                <div className="font-semibold tabular-nums text-slate-900 dark:text-white">
                  {formatPrice(payment.amountKopecks)}
                </div>
                <div className="text-xs text-slate-500">{payment.providerLabel}</div>
              </div>
            </div>
          </div>

          <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-xs leading-5 text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              {checksProvider
                ? 'Перед отменой сервер проверит актуальный статус у провайдера. Если клиент уже оплатил заказ, вместо отмены будет выполнена выдача подписки.'
                : 'Заказ перейдёт в статус «Отменён», привязанный промокод и одноразовая скидка будут освобождены.'}
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-slate-500 dark:text-slate-400">Причина отмены (необязательно)</div>
            <div className="flex flex-wrap gap-1.5">
              {REASON_PRESETS.map((preset) => {
                const active = reason === preset
                return (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setReason(active ? '' : preset)}
                    className={`rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? 'border-cyan-400 bg-cyan-50 text-cyan-800 dark:border-cyan-500/40 dark:bg-cyan-500/15 dark:text-cyan-200'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-300 dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    {preset}
                  </button>
                )
              })}
            </div>
            <input
              className="input"
              maxLength={300}
              placeholder="Укажите причину для журнала событий"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </div>

          <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm text-slate-700 dark:border-white/10 dark:text-slate-200">
            <input
              type="checkbox"
              checked={notifyUser}
              onChange={(event) => setNotifyUser(event.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
            />
            <span>Уведомить пользователя об отмене заказа</span>
          </label>

          {error ? (
            <p
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-200"
            >
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </AdminModal>
  )
}

function shortId(value: string) {
  return value.length > 14 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value
}
