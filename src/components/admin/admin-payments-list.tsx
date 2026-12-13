'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type {
  CheckoutAbandonReason,
  PaymentOrigin,
  PaymentProvider,
  PaymentPurchaseType,
  PaymentStatus,
  PurchaseChannel,
} from '@prisma/client'
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Copy,
  Eye,
  Link2,
  Loader2,
  Pencil,
  RefreshCw,
  UserRound,
} from 'lucide-react'
import { AdminActionsMenu } from '@/components/admin/admin-actions-menu'
import { PaymentBadge } from '@/components/admin/admin-badges'
import { AdminEmptyState } from '@/components/admin/admin-empty-state'
import { AdminModal } from '@/components/admin/admin-modal'
import {
  CancelPendingPaymentModal,
  type CancelPendingPaymentTarget,
} from '@/components/admin/cancel-pending-payment-modal'
import { formatRubles, parseRubles, resolvePaidAtIso, toDateInput } from '@/components/admin/manual-payment-actions-model'
import {
  PaymentDetailsModal,
  type AdminPaymentDetail,
} from '@/components/admin/payment-details-modal'
import { appendReturnTo } from '@/components/support/support-panel-model'
import { toast } from '@/components/ui/toaster'
import {
  abandonReasonLabel,
  providerStatusLabel,
  type PaymentItemSummary,
} from '@/lib/admin-payments-labels'
import { apiFetch } from '@/lib/api-client'
import { formatPrice } from '@/lib/format'
import type { ManualPaymentMethod } from '@/lib/manual-payment-status'

export interface AdminPaymentRow {
  id: string
  userId: string
  userLabel: string
  userName: string | null
  createdAt: string
  paidAt: string | null
  provider: PaymentProvider
  providerLabel: string
  providerStatus: string | null
  purchaseType: PaymentPurchaseType
  purchaseTypeLabel: string
  purchaseChannel: PurchaseChannel | null
  purchaseChannelLabel: string
  origin: PaymentOrigin
  status: PaymentStatus
  externalId: string | null
  confirmationUrl: string | null
  amountKopecks: number
  originalAmountKopecks: number | null
  discountKopecks: number
  starsAmount: number | null
  promoCode: string | null
  refundedAmountKopecks: number
  provisioned: boolean
  remnashopSynced: boolean
  provisioningError: string | null
  remnashopSyncError: string | null
  abandonReason: CheckoutAbandonReason | null
  itemSummary: PaymentItemSummary
  canCheck: boolean
  canCancelPending: boolean
  canRetryProvisioning: boolean
  canRetryRemnashop: boolean
  isEditableManual: boolean
  manualMethod: ManualPaymentMethod | null
}

const MANUAL_METHOD_LABELS: Record<ManualPaymentMethod, string> = {
  TRANSFER: 'Перевод',
  CASH: 'Наличные',
  OTHER: 'Другое',
}

export function AdminPaymentsList({
  payments,
  initialPaymentId,
  returnTo,
  renderedAtIso,
}: {
  payments: AdminPaymentRow[]
  initialPaymentId: string | null
  returnTo: string | null
  renderedAtIso: string
}) {
  const router = useRouter()
  const [selectedPaymentId, setSelectedPaymentId] = useState<string | null>(initialPaymentId)
  const [detailsRefreshNonce, setDetailsRefreshNonce] = useState(0)
  const [busyRowId, setBusyRowId] = useState<string | null>(null)
  const [cancelTarget, setCancelTarget] = useState<CancelPendingPaymentTarget | null>(null)
  const [manualDialog, setManualDialog] = useState<{
    paymentId: string
    amountKopecks: number
    method: ManualPaymentMethod
    paidAt: string
    mode: 'correct' | 'cancel'
  } | null>(null)

  const [manualAmount, setManualAmount] = useState('')
  const [manualMethod, setManualMethod] = useState<ManualPaymentMethod>('TRANSFER')
  const [manualDate, setManualDate] = useState('')
  const [manualReason, setManualReason] = useState('')
  const [manualPending, setManualPending] = useState(false)
  const [manualError, setManualError] = useState<string | null>(null)

  useEffect(() => {
    setSelectedPaymentId(initialPaymentId)
  }, [initialPaymentId])

  function syncPaymentQueryParam(nextId: string | null) {
    if (typeof window === 'undefined') return
    const url = new URL(window.location.href)
    if (nextId) {
      url.searchParams.set('payment', nextId)
    } else {
      url.searchParams.delete('payment')
    }
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  }

  function openDetails(paymentId: string) {
    setSelectedPaymentId(paymentId)
    syncPaymentQueryParam(paymentId)
  }

  function closeDetails() {
    setSelectedPaymentId(null)
    syncPaymentQueryParam(null)
  }

  function openManualModal(
    input: { id: string; amountKopecks: number; manualMethod: ManualPaymentMethod; paidAt: string },
    mode: 'correct' | 'cancel'
  ) {
    setManualError(null)
    setManualAmount(formatRubles(input.amountKopecks))
    setManualMethod(input.manualMethod)
    setManualDate(toDateInput(input.paidAt))
    setManualReason('')
    setManualDialog({
      paymentId: input.id,
      amountKopecks: input.amountKopecks,
      method: input.manualMethod,
      paidAt: input.paidAt,
      mode,
    })
  }

  function closeManualModal() {
    if (manualPending) return
    setManualDialog(null)
  }

  async function submitManual(body: Record<string, unknown>) {
    if (!manualDialog) return
    setManualPending(true)
    setManualError(null)
    try {
      await apiFetch(`/api/admin/payments/${encodeURIComponent(manualDialog.paymentId)}/manual`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      })
      toast(manualDialog.mode === 'correct' ? 'Ручная оплата обновлена' : 'Ручная оплата отменена', 'success')
      setManualDialog(null)
      setDetailsRefreshNonce((n) => n + 1)
      router.refresh()
    } catch (error) {
      setManualError(error instanceof Error ? error.message : 'Не удалось выполнить действие')
    } finally {
      setManualPending(false)
    }
  }

  function saveManualCorrection() {
    if (!manualDialog) return
    const kopecks = parseRubles(manualAmount)
    if (kopecks === null) {
      setManualError('Введите сумму больше нуля')
      return
    }
    if (!manualDate) {
      setManualError('Укажите дату оплаты')
      return
    }
    const paidAtIso = resolvePaidAtIso(manualDate, manualDialog.paidAt)
    if (!paidAtIso) {
      setManualError('Некорректная дата оплаты')
      return
    }
    void submitManual({
      action: 'correct',
      amountKopecks: kopecks,
      method: manualMethod,
      paidAt: paidAtIso,
    })
  }

  function saveManualCancellation() {
    const trimmed = manualReason.trim()
    void submitManual({ action: 'cancel', ...(trimmed ? { reason: trimmed } : {}) })
  }

  async function copyText(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value)
      toast(`${label} скопирован`, 'success')
    } catch {
      toast('Не удалось скопировать в буфер обмена', 'error')
    }
  }

  async function runRowAction(paymentId: string, kind: 'check' | 'provision' | 'remnashop') {
    if (busyRowId) return
    setBusyRowId(paymentId)
    try {
      if (kind === 'check') {
        const result = await apiFetch<{
          paymentStatus?: string
          yookassaStatus?: string
          provisioned?: boolean
          alreadyProvisioned?: boolean
        }>('/api/admin/payment-sync', {
          method: 'POST',
          body: JSON.stringify({ paymentId }),
        })
        if (result.alreadyProvisioned) {
          toast('Платёж проверен, подписка уже была выдана', 'success')
        } else if (result.provisioned) {
          toast('Платёж оплачен, подписка выдана', 'success')
        } else if (result.paymentStatus === 'CANCELED') {
          toast('Провайдер вернул отменённый платёж', 'success')
        } else {
          toast(`Платёж ещё не завершён: ${result.yookassaStatus || result.paymentStatus || 'ожидает'}`, 'success')
        }
      } else if (kind === 'provision') {
        const result = await apiFetch<{ alreadyProvisioned?: boolean }>('/api/admin/sync', {
          method: 'POST',
          body: JSON.stringify({ paymentId }),
        })
        toast(result.alreadyProvisioned ? 'Подписка уже была выдана' : 'Подписка довыдана', 'success')
      } else {
        await apiFetch('/api/admin/remnashop-sync/retry-payment', {
          method: 'POST',
          body: JSON.stringify({ paymentId }),
        })
        toast('Платёж отправлен в Remnashop', 'success')
      }
      router.refresh()
    } catch {
      // apiFetch уже покажет ошибку
    } finally {
      setBusyRowId(null)
    }
  }

  function handleCancelFromDetails(detail: AdminPaymentDetail) {
    setCancelTarget({
      id: detail.id,
      userLabel: detail.user.label,
      itemTitle: detail.itemSummary.title,
      amountKopecks: detail.amountKopecks,
      provider: detail.provider,
      providerLabel: detail.providerLabel,
    })
  }

  function handleManualFromDetails(detail: AdminPaymentDetail, mode: 'correct' | 'cancel') {
    if (!detail.capabilities.manualMethod) return
    openManualModal(
      {
        id: detail.id,
        amountKopecks: detail.amountKopecks,
        manualMethod: detail.capabilities.manualMethod,
        paidAt: detail.paidAt ?? detail.createdAt,
      },
      mode
    )
  }

  return (
    <>
      {payments.length === 0 ? (
        <AdminEmptyState title="Платежи не найдены" description="Измените фильтры или сбросьте поиск." />
      ) : (
        <div className="admin-list">
        <div className="admin-list-header grid-cols-[minmax(15rem,1.2fr)_minmax(11rem,.85fr)_minmax(15rem,1fr)_auto] items-center gap-5">
          <span>Покупатель и заказ</span>
          <span>Покупка и сумма</span>
          <span>Статус и обработка</span>
          <span className="text-right">Действия</span>
        </div>

        {payments.map((row) => {
          const needsAttention =
            row.canRetryProvisioning
            || row.canRetryRemnashop
            || Boolean(row.provisioningError)
            || Boolean(row.remnashopSyncError)
          const rowBusy = busyRowId === row.id
          const hasDiscount = row.discountKopecks > 0 && row.originalAmountKopecks != null
          const userHref = appendReturnTo(`/dashboard/admin/users/${row.userId}`, returnTo ?? '')

          const primaryButton = row.canRetryProvisioning ? (
            <button
              type="button"
              className="btn-primary h-9 min-h-9 px-3 text-xs"
              disabled={rowBusy}
              onClick={() => void runRowAction(row.id, 'provision')}
            >
              {rowBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Довыдать
            </button>
          ) : row.canCheck ? (
            <button
              type="button"
              className="btn-secondary h-9 min-h-9 px-3 text-xs"
              disabled={rowBusy}
              onClick={() => void runRowAction(row.id, 'check')}
            >
              {rowBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Проверить
            </button>
          ) : row.canRetryRemnashop ? (
            <button
              type="button"
              className="btn-secondary h-9 min-h-9 px-3 text-xs"
              disabled={rowBusy}
              onClick={() => void runRowAction(row.id, 'remnashop')}
            >
              {rowBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
              Sync
            </button>
          ) : null

          return (
            <article
              key={row.id}
              className={`admin-list-row overflow-hidden ${
                needsAttention ? 'bg-red-50/45 dark:bg-red-500/[0.035]' : ''
              }`}
            >
              <div className="grid gap-3 px-4 py-3.5 lg:grid-cols-[minmax(15rem,1.2fr)_minmax(11rem,.85fr)_minmax(15rem,1fr)_auto] lg:items-center lg:gap-5">
                {/* 1. Покупатель и заказ */}
                <div className="min-w-0">
                  <div className="flex items-start justify-between gap-2">
                    <Link
                      href={userHref}
                      className="break-words text-sm font-semibold text-slate-900 transition hover:text-brand-600 dark:text-white dark:hover:text-cyan-300"
                    >
                      {row.userLabel}
                    </Link>
                    <div className="shrink-0 lg:hidden">
                      <PaymentBadge status={row.status} />
                    </div>
                  </div>
                  {row.userName && row.userName !== row.userLabel ? (
                    <div className="mt-0.5 truncate text-xs text-slate-500">{row.userName}</div>
                  ) : null}
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
                    <span>{formatPaymentDate(row.createdAt)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{row.providerLabel}</span>
                    {row.purchaseChannel ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-white/[0.06] dark:text-slate-300">
                          {row.purchaseChannelLabel}
                        </span>
                      </>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => void copyText(row.id, 'ID заказа')}
                      className="inline-flex items-center gap-1 rounded px-1 py-0.5 font-mono text-[11px] text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/[0.08] dark:hover:text-slate-200"
                      title={`Скопировать ID: ${row.id}`}
                    >
                      <span>{shortId(row.externalId || row.id)}</span>
                      <Copy className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>

                {/* 2. Покупка и сумма */}
                <div className="min-w-0 rounded-xl border border-slate-200 bg-white/70 p-3 dark:border-white/[0.07] dark:bg-white/[0.025] lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0 lg:dark:bg-transparent">
                  <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-slate-400 lg:hidden">
                    Покупка и сумма
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">
                      {row.itemSummary.title}
                    </span>
                    {row.origin === 'AUTO_RENEWAL' ? (
                      <span className="rounded bg-cyan-50 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-700 dark:bg-cyan-500/10 dark:text-cyan-300">
                        Авто
                      </span>
                    ) : null}
                    {row.itemSummary.bundledWhitelistAddon ? (
                      <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300">
                        +БС
                      </span>
                    ) : null}
                  </div>
                  {row.itemSummary.subtitle ? (
                    <div className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
                      {row.itemSummary.subtitle}
                    </div>
                  ) : null}
                  <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                    <span className="text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
                      {formatPrice(row.amountKopecks)}
                    </span>
                    {hasDiscount ? (
                      <span className="text-xs text-slate-400">
                        <span className="line-through">{formatPrice(row.originalAmountKopecks!)}</span>
                        <span className="ml-1 text-emerald-600">−{formatPrice(row.discountKopecks)}</span>
                      </span>
                    ) : null}
                    {row.starsAmount != null ? (
                      <span className="text-xs font-medium text-amber-600 dark:text-amber-300">
                        ★ {row.starsAmount}
                      </span>
                    ) : null}
                  </div>
                  {row.promoCode ? (
                    <div className="mt-0.5 text-xs text-slate-500">Промокод {row.promoCode}</div>
                  ) : null}
                  {row.refundedAmountKopecks > 0 ? (
                    <div className="mt-0.5 text-xs font-medium text-rose-600 dark:text-rose-300">
                      Возврат: {formatPrice(row.refundedAmountKopecks)}
                    </div>
                  ) : null}
                </div>

                {/* 3. Статус и обработка */}
                <div className="min-w-0 space-y-2 rounded-xl border border-slate-200 bg-white/70 p-3 dark:border-white/[0.07] dark:bg-white/[0.025] lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0 lg:dark:bg-transparent">
                  <div className="hidden items-center gap-2 lg:flex">
                    <PaymentBadge status={row.status} />
                    {row.status === 'PENDING' ? (
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {formatPendingAge(row.createdAt, renderedAtIso)}
                      </span>
                    ) : null}
                  </div>

                  {row.status === 'SUCCEEDED' ? (
                    <PaymentFlow
                      paid
                      provisioned={row.provisioned}
                      remnashopSynced={row.remnashopSynced}
                    />
                  ) : row.status === 'PENDING' ? (
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      Ожидает оплаты {row.confirmationUrl ? '· есть ссылка' : ''}
                    </div>
                  ) : row.status === 'CANCELED' ? (
                    <div className="text-xs text-slate-500 dark:text-slate-400">
                      {formatCanceledSummary(row)}
                    </div>
                  ) : (
                    <div className="text-xs text-rose-700 dark:text-rose-300">
                      Возвращено {formatPrice(row.refundedAmountKopecks || row.amountKopecks)}
                    </div>
                  )}

                  {row.provisioningError || (row.provisioned && !row.remnashopSynced) ? (
                    <button
                      type="button"
                      onClick={() => openDetails(row.id)}
                      className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50/90 px-2.5 py-1.5 text-left text-xs font-medium text-amber-800 transition hover:bg-amber-100 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-200 dark:hover:bg-amber-500/20"
                    >
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">
                        {row.provisioningError
                          ? row.provisioningError
                          : `Remnashop: ${humanSyncError(row.remnashopSyncError)}`}
                      </span>
                    </button>
                  ) : null}
                </div>

                {/* 4. Действия */}
                <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-3 dark:border-white/[0.07] lg:flex-nowrap lg:border-0 lg:pt-0">
                  {primaryButton}
                  <button
                    type="button"
                    className="btn-secondary h-9 min-h-9 px-3 text-xs"
                    onClick={() => openDetails(row.id)}
                  >
                    <Eye className="h-3.5 w-3.5" />
                    Детали
                  </button>
                  <AdminActionsMenu compact label="Действия с заказом">
                    <button type="button" className="btn-secondary text-xs" onClick={() => openDetails(row.id)}>
                      <Eye className="h-3.5 w-3.5" />
                      Открыть детали
                    </button>
                    <Link href={userHref} className="btn-secondary text-xs">
                      <UserRound className="h-3.5 w-3.5" />
                      Карточка клиента
                    </Link>
                    <button
                      type="button"
                      className="btn-secondary text-xs"
                      onClick={() => void copyText(row.id, 'ID заказа')}
                    >
                      <Copy className="h-3.5 w-3.5" />
                      Скопировать ID
                    </button>
                    {row.confirmationUrl ? (
                      <button
                        type="button"
                        className="btn-secondary text-xs"
                        onClick={() => void copyText(row.confirmationUrl!, 'Ссылка на оплату')}
                      >
                        <Link2 className="h-3.5 w-3.5" />
                        Скопировать ссылку оплаты
                      </button>
                    ) : null}
                    {row.canCheck ? (
                      <button
                        type="button"
                        className="btn-secondary text-xs"
                        onClick={() => void runRowAction(row.id, 'check')}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Проверить статус
                      </button>
                    ) : null}
                    {row.canRetryProvisioning ? (
                      <button
                        type="button"
                        className="btn-secondary text-xs"
                        onClick={() => void runRowAction(row.id, 'provision')}
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Довыдать подписку
                      </button>
                    ) : null}
                    {row.canRetryRemnashop ? (
                      <button
                        type="button"
                        className="btn-secondary text-xs"
                        onClick={() => void runRowAction(row.id, 'remnashop')}
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        Повторить Remnashop
                      </button>
                    ) : null}
                    {row.canCancelPending ? (
                      <button
                        type="button"
                        className="btn-secondary text-xs text-rose-700 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-500/10"
                        onClick={() =>
                          setCancelTarget({
                            id: row.id,
                            userLabel: row.userLabel,
                            itemTitle: row.itemSummary.title,
                            amountKopecks: row.amountKopecks,
                            provider: row.provider,
                            providerLabel: row.providerLabel,
                          })
                        }
                      >
                        <Ban className="h-3.5 w-3.5" />
                        Отменить заказ
                      </button>
                    ) : null}
                    {row.isEditableManual && row.manualMethod ? (
                      <>
                        <button
                          type="button"
                          className="btn-secondary text-xs"
                          onClick={() =>
                            openManualModal(
                              {
                                id: row.id,
                                amountKopecks: row.amountKopecks,
                                manualMethod: row.manualMethod!,
                                paidAt: row.paidAt ?? row.createdAt,
                              },
                              'correct'
                            )
                          }
                        >
                          <Pencil className="h-3.5 w-3.5" />
                          Исправить ручную оплату
                        </button>
                        <button
                          type="button"
                          className="btn-secondary text-xs text-rose-700 hover:bg-rose-50 dark:text-rose-300 dark:hover:bg-rose-500/10"
                          onClick={() =>
                            openManualModal(
                              {
                                id: row.id,
                                amountKopecks: row.amountKopecks,
                                manualMethod: row.manualMethod!,
                                paidAt: row.paidAt ?? row.createdAt,
                              },
                              'cancel'
                            )
                          }
                        >
                          <Ban className="h-3.5 w-3.5" />
                          Отменить ручную оплату
                        </button>
                      </>
                    ) : null}
                  </AdminActionsMenu>
                </div>
              </div>
            </article>
          )
        })}
        </div>
      )}

      <PaymentDetailsModal
        paymentId={selectedPaymentId}
        returnTo={returnTo}
        refreshNonce={detailsRefreshNonce}
        onClose={closeDetails}
        onRequestCancelPending={handleCancelFromDetails}
        onRequestEditManual={handleManualFromDetails}
        onMutated={() => router.refresh()}
      />

      <CancelPendingPaymentModal
        payment={cancelTarget}
        onClose={() => setCancelTarget(null)}
        onCanceled={() => {
          setDetailsRefreshNonce((n) => n + 1)
          router.refresh()
        }}
      />

      <AdminModal
        open={manualDialog?.mode === 'correct'}
        onClose={closeManualModal}
        title="Исправить ручную оплату"
        size="md"
        footer={(
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={closeManualModal} disabled={manualPending}>
              Назад
            </button>
            <button type="button" className="btn-primary" onClick={saveManualCorrection} disabled={manualPending}>
              {manualPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              Сохранить
            </button>
          </div>
        )}
      >
        <div className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-500">Сумма, ₽</span>
            <input
              className="input"
              inputMode="decimal"
              value={manualAmount}
              onChange={(event) => setManualAmount(event.target.value)}
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-500">Способ</span>
            <select
              className="input"
              value={manualMethod}
              onChange={(event) => setManualMethod(event.target.value as ManualPaymentMethod)}
            >
              {(Object.keys(MANUAL_METHOD_LABELS) as ManualPaymentMethod[]).map((key) => (
                <option key={key} value={key}>{MANUAL_METHOD_LABELS[key]}</option>
              ))}
            </select>
          </label>
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-500">Дата оплаты</span>
            <input
              className="input"
              type="date"
              max={toDateInput(new Date().toISOString())}
              value={manualDate}
              onChange={(event) => setManualDate(event.target.value)}
            />
          </label>
          {manualError ? (
            <p
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-200"
            >
              {manualError}
            </p>
          ) : null}
        </div>
      </AdminModal>

      <AdminModal
        open={manualDialog?.mode === 'cancel'}
        onClose={closeManualModal}
        title="Отменить ручную оплату"
        size="md"
        footer={(
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={closeManualModal} disabled={manualPending}>
              Назад
            </button>
            <button type="button" className="btn-primary" onClick={saveManualCancellation} disabled={manualPending}>
              {manualPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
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
            <input
              className="input"
              maxLength={300}
              value={manualReason}
              onChange={(event) => setManualReason(event.target.value)}
            />
          </label>
          {manualError ? (
            <p
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-200"
            >
              {manualError}
            </p>
          ) : null}
        </div>
      </AdminModal>
    </>
  )
}

function PaymentFlow({ paid, provisioned, remnashopSynced }: { paid: boolean; provisioned: boolean; remnashopSynced: boolean }) {
  const steps = [
    { label: 'Оплата', done: paid },
    { label: 'Выдача', done: provisioned },
    { label: 'Remnashop', done: remnashopSynced },
  ]

  return (
    <div className="grid grid-cols-3 gap-1.5" aria-label="Этапы обработки платежа">
      {steps.map((step) => (
        <div
          key={step.label}
          className={`flex min-w-0 items-center justify-center gap-1.5 rounded-lg px-1.5 py-1.5 text-[11px] font-medium ${
            step.done
              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-300'
              : 'bg-slate-100 text-slate-400 dark:bg-white/[0.05]'
          }`}
        >
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${step.done ? 'bg-emerald-500' : 'bg-slate-300 dark:bg-slate-600'}`} />
          <span className="truncate">{step.label}</span>
        </div>
      ))}
    </div>
  )
}

function formatCanceledSummary(row: AdminPaymentRow) {
  const abandon = abandonReasonLabel(row.abandonReason)
  if (abandon) return `Отказ клиента: ${abandon}`
  if (row.providerStatus) return providerStatusLabel(row.provider, row.providerStatus)
  return 'Заказ отменён'
}

function humanSyncError(value: string | null) {
  return value || 'ждёт sync'
}

function formatPaymentDate(iso: string) {
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Moscow',
  }).format(new Date(iso))
}

function formatPendingAge(iso: string, referenceIso: string) {
  const diffMinutes = Math.max(0, Math.floor((new Date(referenceIso).getTime() - new Date(iso).getTime()) / 60_000))
  if (diffMinutes < 1) return 'только что'
  if (diffMinutes < 60) return `${diffMinutes} мин назад`
  const diffHours = Math.floor(diffMinutes / 60)
  if (diffHours < 24) return `${diffHours} ч назад`
  const diffDays = Math.floor(diffHours / 24)
  return `${diffDays} дн. назад`
}

function shortId(id: string) {
  return id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-4)}` : id
}
