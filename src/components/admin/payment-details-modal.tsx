'use client'

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import Link from 'next/link'
import type {
  CheckoutAbandonReason,
  PaymentOrigin,
  PaymentProvider,
  PaymentPurchaseType,
  PaymentStatus,
  PurchaseChannel,
  UserDiscountType,
} from '@prisma/client'
import {
  AlertTriangle,
  Ban,
  Check,
  Copy,
  Link2,
  Loader2,
  Pencil,
  RefreshCw,
  RotateCcw,
  UserRound,
  X,
} from 'lucide-react'
import { PaymentBadge, SubscriptionBadge } from '@/components/admin/admin-badges'
import { AdminModal } from '@/components/admin/admin-modal'
import { appendReturnTo } from '@/components/support/support-panel-model'
import { Tabs } from '@/components/ui/tabs'
import { toast } from '@/components/ui/toaster'
import {
  abandonReasonLabel,
  providerPaymentMethodLabel,
  providerStatusLabel,
  userDiscountTypeLabel,
  type PaymentItemSummary,
} from '@/lib/admin-payments-labels'
import { apiFetch } from '@/lib/api-client'
import { formatPrice } from '@/lib/format'
import type { ManualPaymentMethod } from '@/lib/manual-payment-status'

type TimelineStatus = 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR'
type TimelineStage =
  | 'ORDER'
  | 'PROVIDER'
  | 'WEBHOOK'
  | 'PAYMENT'
  | 'PROVISIONING'
  | 'SUBSCRIPTION'
  | 'REMNASHOP'
  | 'NOTIFICATION'
  | 'REFUND'

export interface AdminPaymentDetail {
  id: string
  userId: string
  subscriptionId: string | null
  planId: string
  autoRenewalId: string | null
  amountKopecks: number
  originalAmountKopecks: number | null
  discountPercent: number | null
  discountKopecks: number
  userDiscountType: UserDiscountType | null
  promo: {
    code: string
    discountPercent?: number
    discountAmountKopecks?: number
  } | null
  deviceLimit: number | null
  provider: PaymentProvider
  providerLabel: string
  origin: PaymentOrigin
  originLabel: string
  purchaseType: PaymentPurchaseType
  purchaseTypeLabel: string
  purchaseChannel: PurchaseChannel | null
  purchaseChannelLabel: string
  externalPaymentId: string | null
  providerStatus: string | null
  starsAmount: number | null
  starsRateKopecks: number | null
  yookassaId: string | null
  yookassaStatus: string | null
  yookassaPaymentMethodType: string | null
  providerPaymentMethodType: string | null
  providerPaymentMethodSaved: boolean | null
  confirmationUrl: string | null
  autoRenewalConsentAcceptedAt: string | null
  autoRenewalConsentVersion: string | null
  abandonedAt: string | null
  abandonReason: CheckoutAbandonReason | null
  abandonReasonAt: string | null
  abandonReminderSentAt: string | null
  status: PaymentStatus
  paidAt: string | null
  subscriptionProvisionedAt: string | null
  provisioningError: string | null
  remnashopSyncedAt: string | null
  remnashopSyncError: string | null
  createdAt: string
  updatedAt: string
  refundedAmountKopecks: number
  itemSummary: PaymentItemSummary
  user: {
    id: string
    email: string
    label: string
    name: string | null
    telegramId: string | null
    telegramUsername: string | null
  }
  plan: {
    id: string
    name: string
    durationDays: number
    deviceLimit: number
    unlimitedDevices: boolean
  }
  subscription: {
    id: string
    status: string
    startAt: string
    expireAt: string
    deviceLimit: number | null
    accessType: string
  } | null
  provisioningJob: {
    status: string
    attempts: number
    nextRetryAt: string | null
    lastError: string | null
  } | null
  refunds: Array<{
    id: string
    providerRefundId: string
    amountKopecks: number
    createdAt: string
  }>
  events: Array<{
    id: string
    stage: TimelineStage
    status: TimelineStatus
    source: string
    message: string
    details: unknown
    attempts: number
    createdAt: string
    updatedAt: string
  }>
  capabilities: {
    canCheck: boolean
    canCancelPending: boolean
    canRetryProvisioning: boolean
    canRetryRemnashop: boolean
    isEditableManual: boolean
    manualMethod: ManualPaymentMethod | null
  }
}

export function PaymentDetailsModal({
  paymentId,
  returnTo,
  refreshNonce = 0,
  onClose,
  onRequestCancelPending,
  onRequestEditManual,
  onMutated,
}: {
  paymentId: string | null
  returnTo?: string | null
  refreshNonce?: number
  onClose: () => void
  onRequestCancelPending: (payment: AdminPaymentDetail) => void
  onRequestEditManual: (payment: AdminPaymentDetail, mode: 'correct' | 'cancel') => void
  onMutated: () => void
}) {
  const [tab, setTab] = useState<'OVERVIEW' | 'EVENTS'>('OVERVIEW')
  const [data, setData] = useState<AdminPaymentDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [actionBusy, setActionBusy] = useState<string | null>(null)

  const loadDetails = useCallback(async (id: string, signal?: AbortSignal) => {
    setLoading(true)
    setError(null)
    try {
      const response = await apiFetch<{ payment: AdminPaymentDetail }>(
        `/api/admin/payments/${encodeURIComponent(id)}`,
        { signal, silent: true }
      )
      setData(response.payment)
    } catch (err) {
      if (signal?.aborted) return
      setError(err instanceof Error ? err.message : 'Не удалось загрузить данные заказа')
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!paymentId) {
      setData(null)
      setError(null)
      return
    }
    setTab('OVERVIEW')
    const controller = new AbortController()
    void loadDetails(paymentId, controller.signal)
    return () => controller.abort()
  }, [paymentId, refreshNonce, loadDetails])

  const orderedEvents = useMemo(
    () => [...(data?.events ?? [])].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()),
    [data?.events]
  )

  async function copyText(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value)
      toast(`${label} скопирован`, 'success')
    } catch {
      toast('Не удалось скопировать в буфер обмена', 'error')
    }
  }

  async function runAction(kind: 'check' | 'provision' | 'remnashop') {
    if (!data || actionBusy) return
    setActionBusy(kind)
    try {
      if (kind === 'check') {
        const result = await apiFetch<{
          paymentStatus?: string
          yookassaStatus?: string
          provisioned?: boolean
          alreadyProvisioned?: boolean
        }>('/api/admin/payment-sync', {
          method: 'POST',
          body: JSON.stringify({ paymentId: data.id }),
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
          body: JSON.stringify({ paymentId: data.id }),
        })
        toast(result.alreadyProvisioned ? 'Подписка уже была выдана' : 'Подписка довыдана', 'success')
      } else {
        await apiFetch('/api/admin/remnashop-sync/retry-payment', {
          method: 'POST',
          body: JSON.stringify({ paymentId: data.id }),
        })
        toast('Платёж отправлен в Remnashop', 'success')
      }
      await loadDetails(data.id)
      onMutated()
    } catch {
      // apiFetch покажет ошибку в error center / toast
    } finally {
      setActionBusy(null)
    }
  }

  const description = data
    ? `${formatDateTime(data.createdAt)} · ${data.providerLabel} · ${data.purchaseChannelLabel}`
    : 'Загрузка сведений о заказе…'

  return (
    <AdminModal
      open={Boolean(paymentId)}
      onClose={onClose}
      title={data ? `Заказ ${shortId(data.id)}` : 'Детали заказа'}
      description={description}
      size="xl"
    >
      {loading && !data ? (
        <div className="flex min-h-48 items-center justify-center gap-2 text-sm text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" /> Загружаем детали заказа…
        </div>
      ) : error && !data ? (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-200">
          <p>{error}</p>
          {paymentId ? (
            <button type="button" className="btn-secondary mt-3" onClick={() => void loadDetails(paymentId)}>
              Повторить
            </button>
          ) : null}
        </div>
      ) : data ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-white/10 dark:bg-white/[0.03]">
            <div className="flex flex-wrap items-center gap-2">
              <PaymentBadge status={data.status} />
              <span className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300">
                {data.purchaseTypeLabel}
              </span>
              {data.origin === 'AUTO_RENEWAL' ? (
                <span className="rounded-lg border border-cyan-200 bg-cyan-50 px-2.5 py-1 text-xs font-medium text-cyan-700 dark:border-cyan-500/25 dark:bg-cyan-500/10 dark:text-cyan-300">
                  Автопродление
                </span>
              ) : null}
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs text-slate-600 transition hover:bg-slate-100 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300 dark:hover:bg-white/[0.08]"
                onClick={() => void copyText(data.id, 'ID заказа')}
                title="Скопировать полный ID заказа"
              >
                <span>{data.id}</span>
                <Copy className="h-3 w-3 text-slate-400" />
              </button>
            </div>

            <button
              type="button"
              className="btn-secondary h-9 min-h-9 px-3 text-xs"
              onClick={() => void loadDetails(data.id)}
              disabled={loading}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Обновить
            </button>
          </div>

          <div className="flex flex-wrap gap-2">
            <Link
              href={appendReturnTo(`/dashboard/admin/users/${data.user.id}`, returnTo ?? '')}
              className="btn-secondary h-9 min-h-9 px-3 text-xs"
            >
              <UserRound className="h-3.5 w-3.5" />
              Карточка клиента
            </Link>

            {data.confirmationUrl ? (
              <button
                type="button"
                className="btn-secondary h-9 min-h-9 px-3 text-xs"
                onClick={() => void copyText(data.confirmationUrl!, 'Ссылка на оплату')}
              >
                <Link2 className="h-3.5 w-3.5" />
                Скопировать ссылку оплаты
              </button>
            ) : null}

            {data.capabilities.canCheck ? (
              <button
                type="button"
                className="btn-secondary h-9 min-h-9 px-3 text-xs"
                onClick={() => void runAction('check')}
                disabled={Boolean(actionBusy)}
              >
                {actionBusy === 'check' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Проверить статус
              </button>
            ) : null}

            {data.capabilities.canRetryProvisioning ? (
              <button
                type="button"
                className="btn-primary h-9 min-h-9 px-3 text-xs"
                onClick={() => void runAction('provision')}
                disabled={Boolean(actionBusy)}
              >
                {actionBusy === 'provision' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Довыдать подписку
              </button>
            ) : null}

            {data.capabilities.canRetryRemnashop ? (
              <button
                type="button"
                className="btn-secondary h-9 min-h-9 px-3 text-xs"
                onClick={() => void runAction('remnashop')}
                disabled={Boolean(actionBusy)}
              >
                {actionBusy === 'remnashop' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                Повторить Remnashop
              </button>
            ) : null}

            {data.capabilities.canCancelPending ? (
              <button
                type="button"
                className="inline-flex h-9 min-h-9 items-center justify-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:bg-rose-500/20"
                onClick={() => onRequestCancelPending(data)}
              >
                <Ban className="h-3.5 w-3.5" />
                Отменить заказ
              </button>
            ) : null}

            {data.capabilities.isEditableManual ? (
              <>
                <button
                  type="button"
                  className="btn-secondary h-9 min-h-9 px-3 text-xs"
                  onClick={() => onRequestEditManual(data, 'correct')}
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Исправить оплату
                </button>
                <button
                  type="button"
                  className="inline-flex h-9 min-h-9 items-center justify-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:bg-rose-500/20"
                  onClick={() => onRequestEditManual(data, 'cancel')}
                >
                  <Ban className="h-3.5 w-3.5" />
                  Отменить ручную оплату
                </button>
              </>
            ) : null}
          </div>

          <Tabs
            value={tab}
            onValueChange={setTab}
            className="w-full"
            items={[
              { value: 'OVERVIEW', label: 'Обзор и детали' },
              { value: 'EVENTS', label: `События ${orderedEvents.length}` },
            ]}
          />

          {tab === 'OVERVIEW' ? (
            <div className="space-y-4">
              {data.provisioningError || data.remnashopSyncError || data.provisioningJob?.lastError ? (
                <div className="space-y-1.5 rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-800 dark:border-red-500/20 dark:bg-red-500/10 dark:text-red-200">
                  <div className="text-sm font-semibold">Проблемы обработки заказа</div>
                  {data.provisioningError ? <div>Выдача: {data.provisioningError}</div> : null}
                  {data.provisioningJob?.lastError && data.provisioningJob.lastError !== data.provisioningError ? (
                    <div>Очередь выдачи: {data.provisioningJob.lastError}</div>
                  ) : null}
                  {data.remnashopSyncError ? (
                    <div>Remnashop: {data.remnashopSyncError}</div>
                  ) : null}
                </div>
              ) : null}

              <div className="grid gap-4 md:grid-cols-2">
                <DetailSection title="Клиент">
                  <FactRow label="Аккаунт" value={data.user.label} />
                  {data.user.name ? <FactRow label="Имя" value={data.user.name} /> : null}
                  {!data.user.email.endsWith('@pending.invalid') ? (
                    <FactRow
                      label="Email"
                      value={data.user.email}
                      copyValue={data.user.email}
                      onCopy={() => void copyText(data.user.email, 'Email')}
                    />
                  ) : null}
                  {data.user.telegramUsername ? (
                    <FactRow label="Telegram" value={`@${data.user.telegramUsername}`} />
                  ) : null}
                  {data.user.telegramId ? (
                    <FactRow
                      label="Telegram ID"
                      value={data.user.telegramId}
                      mono
                      copyValue={data.user.telegramId}
                      onCopy={() => void copyText(data.user.telegramId!, 'Telegram ID')}
                    />
                  ) : null}
                </DetailSection>

                <DetailSection title="Покупка и финансы">
                  <FactRow label="Позиция" value={data.itemSummary.title} />
                  {data.itemSummary.subtitle ? <FactRow label="Условия" value={data.itemSummary.subtitle} /> : null}
                  {data.itemSummary.switchFromPlanName ? (
                    <FactRow label="Переход с тарифа" value={data.itemSummary.switchFromPlanName} />
                  ) : null}
                  {data.itemSummary.bundledWhitelistAddon ? (
                    <FactRow label="Дополнение" value="Включены белые списки" />
                  ) : null}
                  <FactRow label="Тип покупки" value={data.purchaseTypeLabel} />
                  <FactRow label="Происхождение" value={data.originLabel} />
                  {data.originalAmountKopecks != null && data.originalAmountKopecks !== data.amountKopecks ? (
                    <FactRow label="Базовая сумма" value={formatPrice(data.originalAmountKopecks)} />
                  ) : null}
                  {data.discountKopecks > 0 ? (
                    <FactRow
                      label={userDiscountTypeLabel(data.userDiscountType) ?? 'Скидка'}
                      value={`−${formatPrice(data.discountKopecks)}${data.discountPercent ? ` (${data.discountPercent}%)` : ''}`}
                    />
                  ) : null}
                  {data.promo ? (
                    <FactRow
                      label="Промокод"
                      value={`${data.promo.code}${data.promo.discountPercent ? ` (−${data.promo.discountPercent}%)` : ''}`}
                      mono
                    />
                  ) : null}
                  <FactRow label="Итоговая сумма" value={formatPrice(data.amountKopecks)} strong />
                  {data.starsAmount != null ? (
                    <FactRow
                      label="Telegram Stars"
                      value={`${data.starsAmount} ★${data.starsRateKopecks ? ` (${formatPrice(data.starsRateKopecks)}/★)` : ''}`}
                    />
                  ) : null}
                  {data.refundedAmountKopecks > 0 ? (
                    <FactRow label="Возвращено" value={formatPrice(data.refundedAmountKopecks)} />
                  ) : null}
                </DetailSection>

                <DetailSection title="Провайдер и идентификаторы">
                  <FactRow label="Провайдер" value={data.providerLabel} />
                  <FactRow label="Статус у провайдера" value={providerStatusLabel(data.provider, data.providerStatus)} />
                  <FactRow label="Канал оплаты" value={data.purchaseChannelLabel} />
                  <FactRow
                    label="Способ оплаты"
                    value={providerPaymentMethodLabel(data.providerPaymentMethodType ?? data.yookassaPaymentMethodType)}
                  />
                  {data.providerPaymentMethodSaved != null ? (
                    <FactRow label="Способ сохранён" value={data.providerPaymentMethodSaved ? 'Да' : 'Нет'} />
                  ) : null}
                  {data.autoRenewalConsentAcceptedAt ? (
                    <FactRow
                      label="Согласие на автосписание"
                      value={`${formatDateTime(data.autoRenewalConsentAcceptedAt)}${data.autoRenewalConsentVersion ? ` (${data.autoRenewalConsentVersion})` : ''}`}
                    />
                  ) : null}
                  {data.externalPaymentId ? (
                    <FactRow
                      label="Внешний ID"
                      value={data.externalPaymentId}
                      mono
                      copyValue={data.externalPaymentId}
                      onCopy={() => void copyText(data.externalPaymentId!, 'Внешний ID')}
                    />
                  ) : null}
                  {data.yookassaId ? (
                    <FactRow
                      label="ЮKassa ID"
                      value={data.yookassaId}
                      mono
                      copyValue={data.yookassaId}
                      onCopy={() => void copyText(data.yookassaId!, 'ЮKassa ID')}
                    />
                  ) : null}
                  {data.autoRenewalId ? (
                    <FactRow
                      label="Автопродление ID"
                      value={data.autoRenewalId}
                      mono
                      copyValue={data.autoRenewalId}
                      onCopy={() => void copyText(data.autoRenewalId!, 'ID автопродления')}
                    />
                  ) : null}
                </DetailSection>

                <DetailSection title="Выдача и подписка">
                  <FactRow label="Создан" value={formatDateTime(data.createdAt)} />
                  <FactRow label="Оплачен" value={data.paidAt ? formatDateTime(data.paidAt) : '—'} />
                  <FactRow
                    label="Выдача подписки"
                    value={data.subscriptionProvisionedAt ? formatDateTime(data.subscriptionProvisionedAt) : 'Не выдана'}
                  />
                  <FactRow
                    label="Remnashop sync"
                    value={data.remnashopSyncedAt ? formatDateTime(data.remnashopSyncedAt) : 'Не синхронизирован'}
                  />
                  <FactRow
                    label="Очередь выдачи"
                    value={data.provisioningJob ? `${jobStatusLabel(data.provisioningJob.status)} (попыток: ${data.provisioningJob.attempts})` : 'Нет задачи'}
                  />
                  {data.provisioningJob?.nextRetryAt ? (
                    <FactRow label="Следующий повтор" value={formatDateTime(data.provisioningJob.nextRetryAt)} />
                  ) : null}
                  {data.subscription ? (
                    <>
                      <div className="flex items-center justify-between gap-3 py-1">
                        <span className="text-slate-500">Подписка</span>
                        <SubscriptionBadge status={data.subscription.status} />
                      </div>
                      <FactRow label="Действует до" value={formatDateTime(data.subscription.expireAt)} />
                      {data.subscription.deviceLimit != null ? (
                        <FactRow label="Устройств в подписке" value={String(data.subscription.deviceLimit)} />
                      ) : null}
                      <FactRow
                        label="ID подписки"
                        value={data.subscription.id}
                        mono
                        copyValue={data.subscription.id}
                        onCopy={() => void copyText(data.subscription!.id, 'ID подписки')}
                      />
                    </>
                  ) : null}
                </DetailSection>
              </div>

              {data.refunds.length > 0 ? (
                <DetailSection title={`Возвраты (${data.refunds.length})`}>
                  <div className="divide-y divide-slate-200 dark:divide-white/10">
                    {data.refunds.map((refund) => (
                      <div key={refund.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                        <span className="font-mono text-slate-600 dark:text-slate-300">{refund.providerRefundId}</span>
                        <div className="flex items-center gap-3">
                          <span className="text-slate-400">{formatDateTime(refund.createdAt)}</span>
                          <span className="font-semibold text-slate-900 dark:text-white">{formatPrice(refund.amountKopecks)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </DetailSection>
              ) : null}

              {data.abandonedAt || data.abandonReason ? (
                <DetailSection title="Брошенная оплата">
                  {data.abandonedAt ? <FactRow label="Зафиксирована" value={formatDateTime(data.abandonedAt)} /> : null}
                  {data.abandonReason ? (
                    <FactRow label="Причина со слов клиента" value={abandonReasonLabel(data.abandonReason) ?? data.abandonReason} />
                  ) : null}
                  {data.abandonReminderSentAt ? (
                    <FactRow label="Напоминание отправлено" value={formatDateTime(data.abandonReminderSentAt)} />
                  ) : null}
                </DetailSection>
              ) : null}
            </div>
          ) : (
            <section>
              {orderedEvents.length ? (
                <ol className="relative space-y-0 before:absolute before:bottom-5 before:left-[17px] before:top-5 before:w-px before:bg-slate-200 dark:before:bg-white/10">
                  {orderedEvents.map((event) => (
                    <li key={event.id} className="relative grid grid-cols-[36px_minmax(0,1fr)] gap-3 py-2">
                      <span className={`relative z-10 grid h-9 w-9 place-items-center rounded-full border ${eventTone(event.status)}`}>
                        <EventIcon status={event.status} />
                      </span>
                      <div className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-white/[0.025]">
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <div className="text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                              {stageLabel(event.stage)}
                            </div>
                            <div className="mt-1 text-sm font-medium">{event.message}</div>
                          </div>
                          <time className="shrink-0 text-[11px] text-slate-400">{formatDateTime(event.updatedAt)}</time>
                        </div>
                        <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-slate-500">
                          <span>{event.source}</span>
                          {event.attempts > 1 ? <span>повторов: {event.attempts}</span> : null}
                        </div>
                        {hasDetails(event.details) ? (
                          <details className="mt-2 rounded-lg bg-slate-50 px-3 py-2 text-xs dark:bg-black/15">
                            <summary className="cursor-pointer font-medium text-slate-600 dark:text-slate-300">
                              Диагностика
                            </summary>
                            <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-slate-500">
                              {formatDetails(event.details)}
                            </pre>
                          </details>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <div className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500 dark:border-white/15">
                  По этому заказу ещё не записано событий. История появится при проверке, вебхуке или отмене.
                </div>
              )}
            </section>
          )}
        </div>
      ) : null}
    </AdminModal>
  )
}

function DetailSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-slate-50/60 p-4 dark:border-white/10 dark:bg-white/[0.025]">
      <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-[0.08em] text-slate-400 dark:text-slate-500">
        {title}
      </h3>
      <div className="space-y-1.5 text-xs">{children}</div>
    </section>
  )
}

function FactRow({
  label,
  value,
  mono = false,
  strong = false,
  copyValue,
  onCopy,
}: {
  label: string
  value: string
  mono?: boolean
  strong?: boolean
  copyValue?: string
  onCopy?: () => void
}) {
  return (
    <div className="flex min-w-0 items-start justify-between gap-3 py-0.5">
      <span className="shrink-0 text-slate-500 dark:text-slate-400">{label}</span>
      <span className="flex min-w-0 items-center justify-end gap-1.5 text-right">
        <span
          className={`break-all ${mono ? 'font-mono text-[11px]' : ''} ${
            strong ? 'text-sm font-semibold text-slate-950 dark:text-white' : 'font-medium text-slate-800 dark:text-slate-200'
          }`}
        >
          {value}
        </span>
        {copyValue && onCopy ? (
          <button
            type="button"
            className="shrink-0 rounded p-0.5 text-slate-400 transition hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-slate-200"
            onClick={onCopy}
            title={`Скопировать ${label}`}
            aria-label={`Скопировать ${label}`}
          >
            <Copy className="h-3 w-3" />
          </button>
        ) : null}
      </span>
    </div>
  )
}

function EventIcon({ status }: { status: TimelineStatus }) {
  if (status === 'SUCCESS') return <Check className="h-4 w-4" />
  if (status === 'ERROR') return <X className="h-4 w-4" />
  if (status === 'WARNING') return <AlertTriangle className="h-4 w-4" />
  return <RotateCcw className="h-4 w-4" />
}

function eventTone(status: TimelineStatus) {
  if (status === 'SUCCESS') {
    return 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300'
  }
  if (status === 'ERROR') {
    return 'border-red-200 bg-red-50 text-red-700 dark:border-red-500/25 dark:bg-red-500/10 dark:text-red-300'
  }
  if (status === 'WARNING') {
    return 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-300'
  }
  return 'border-slate-200 bg-slate-50 text-slate-500 dark:border-white/10 dark:bg-white/[0.05]'
}

function stageLabel(stage: TimelineStage) {
  return {
    ORDER: 'Заказ',
    PROVIDER: 'Провайдер',
    WEBHOOK: 'Webhook',
    PAYMENT: 'Оплата',
    PROVISIONING: 'Выдача',
    SUBSCRIPTION: 'Подписка',
    REMNASHOP: 'Remnashop',
    NOTIFICATION: 'Уведомления',
    REFUND: 'Возврат',
  }[stage]
}

function jobStatusLabel(status?: string) {
  if (!status) return 'ожидает'
  return { PENDING: 'в очереди', RUNNING: 'выполняется', SUCCEEDED: 'готово', FAILED: 'ошибка' }[status] || status
}

function formatDateTime(value: string) {
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value))
}

function shortId(value: string) {
  return value.length > 14 ? `${value.slice(0, 8)}…${value.slice(-4)}` : value
}

function hasDetails(value: unknown) {
  return Boolean(value && typeof value === 'object' && Object.keys(value as Record<string, unknown>).length)
}

function formatDetails(value: unknown) {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}
