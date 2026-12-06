'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Ban, Loader2, Pencil } from 'lucide-react'
import { AdminModal } from './admin-modal'
import { apiFetch } from '@/lib/api-client'
import type { ManualPaymentMethod } from '@/lib/manual-payment-status'

const METHOD_LABELS: Record<ManualPaymentMethod, string> = {
  TRANSFER: 'Перевод',
  CASH: 'Наличные',
  OTHER: 'Другое',
}

export function ManualPaymentActions({ paymentId, amountKopecks, method, paidAt }: {
  paymentId: string
  amountKopecks: number
  method: ManualPaymentMethod
  paidAt: string
}) {
  const router = useRouter()
  const [dialog, setDialog] = useState<'correct' | 'cancel' | null>(null)
  const [amount, setAmount] = useState(formatRubles(amountKopecks))
  const [methodValue, setMethodValue] = useState<ManualPaymentMethod>(method)
  const [date, setDate] = useState(toDateInput(paidAt))
  const [reason, setReason] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  function open(next: 'correct' | 'cancel') {
    setError(null)
    setDialog(next)
  }

  function close() {
    if (pending) return
    setDialog(null)
  }

  async function submit(body: Record<string, unknown>) {
    setPending(true)
    setError(null)
    try {
      await apiFetch(`/api/admin/payments/${encodeURIComponent(paymentId)}/manual`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      })
      setDialog(null)
      router.refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось выполнить действие')
    } finally {
      setPending(false)
    }
  }

  function save() {
    const kopecks = parseRubles(amount)
    if (kopecks === null) {
      setError('Введите сумму больше нуля')
      return
    }
    if (!date) {
      setError('Укажите дату оплаты')
      return
    }
    const paidAtDate = new Date(`${date}T12:00:00`)
    if (Number.isNaN(paidAtDate.getTime())) {
      setError('Некорректная дата оплаты')
      return
    }
    void submit({ action: 'correct', amountKopecks: kopecks, method: methodValue, paidAt: paidAtDate.toISOString() })
  }

  function cancelPayment() {
    const trimmed = reason.trim()
    void submit({ action: 'cancel', ...(trimmed ? { reason: trimmed } : {}) })
  }

  const errorBlock = error ? (
    <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-200">{error}</p>
  ) : null

  return (
    <>
      <button type="button" className="btn-secondary w-full min-w-[112px] px-3 text-xs lg:w-auto" onClick={() => open('correct')}>
        <Pencil className="h-3.5 w-3.5" />
        Исправить
      </button>
      <button type="button" className="btn-secondary w-full min-w-[112px] px-3 text-xs lg:w-auto" onClick={() => open('cancel')}>
        <Ban className="h-3.5 w-3.5" />
        Отменить
      </button>

      <AdminModal
        open={dialog === 'correct'}
        onClose={close}
        title="Исправить ручную оплату"
        size="md"
        footer={(
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={close} disabled={pending}>Назад</button>
            <button type="button" className="btn-primary" onClick={save} disabled={pending}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Сохранить
            </button>
          </div>
        )}
      >
        <div className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-500">Сумма, ₽</span>
            <input className="input" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-500">Способ</span>
            <select className="input" value={methodValue} onChange={(event) => setMethodValue(event.target.value as ManualPaymentMethod)}>
              {(Object.keys(METHOD_LABELS) as ManualPaymentMethod[]).map((key) => (
                <option key={key} value={key}>{METHOD_LABELS[key]}</option>
              ))}
            </select>
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-500">Дата оплаты</span>
            <input className="input" type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </label>
          {errorBlock}
        </div>
      </AdminModal>

      <AdminModal
        open={dialog === 'cancel'}
        onClose={close}
        title="Отменить ручную оплату"
        size="md"
        footer={(
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={close} disabled={pending}>Назад</button>
            <button type="button" className="btn-primary" onClick={cancelPayment} disabled={pending}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Отменить оплату
            </button>
          </div>
        )}
      >
        <div className="space-y-4">
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Платёж перестанет учитываться в выручке. Срок подписки не изменится — если нужно, назначьте тариф заново в карточке пользователя.
          </p>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-500">Причина (необязательно)</span>
            <input className="input" maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
          </label>
          {errorBlock}
        </div>
      </AdminModal>
    </>
  )
}

function formatRubles(kopecks: number) {
  const rubles = kopecks / 100
  return Number.isInteger(rubles) ? String(rubles) : rubles.toFixed(2)
}

function parseRubles(value: string): number | null {
  const normalized = value.trim().replace(/\s/g, '').replace(',', '.')
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null
  const kopecks = Math.round(Number(normalized) * 100)
  return Number.isSafeInteger(kopecks) && kopecks > 0 ? kopecks : null
}

function toDateInput(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
