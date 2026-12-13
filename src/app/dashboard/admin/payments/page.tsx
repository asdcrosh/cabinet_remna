import Link from 'next/link'
import { ArrowLeft, Download } from 'lucide-react'
import { AdminPageShell } from '@/components/admin/admin-page-shell'
import { AdminPaymentsFilters } from '@/components/admin/admin-payments-filters'
import { AdminPaymentsList, type AdminPaymentRow } from '@/components/admin/admin-payments-list'
import { LazyListLoader } from '@/components/admin/lazy-list-loader'
import { PaymentLiveSync } from '@/components/admin/payment-live-sync'
import { appendReturnTo, sanitizeAdminSupportReturnPath } from '@/components/support/support-panel-model'
import { parseAdminListLimit, ADMIN_LIST_PAGE_SIZE } from '@/lib/admin-list'
import {
  buildAdminPaymentsExportHref,
  buildAdminPaymentsHref,
  buildAdminPaymentsWhere,
  extractPromoCodeFromSnapshot,
  hasActiveAdminPaymentsFilters,
  parseAdminPaymentsFilters,
  purchaseChannelLabel,
  purchaseTypeLabel,
  resolvePaymentItemSummary,
} from '@/lib/admin-payments'
import { formatAdminUserLabel } from '@/lib/admin-search'
import { requireAdminPage } from '@/lib/auth/admin-page'
import { formatPrice } from '@/lib/format'
import { isEditableManualPayment, manualPaymentMethodFromStatus } from '@/lib/manual-payment-status'
import { paymentProviderLabel } from '@/lib/payment-provider-label'
import { prisma } from '@/lib/prisma'
import { describeSyncError } from '@/lib/sync-error'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Платежи — Админка' }

export default async function AdminPaymentsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  await requireAdminPage()

  const params = await searchParams
  const returnTo = sanitizeAdminSupportReturnPath(firstParam(params.returnTo))
  const initialPaymentId = firstParam(params.payment) ?? null
  const limit = parseAdminListLimit(firstParam(params.limit))
  const filters = parseAdminPaymentsFilters({
    q: firstParam(params.q),
    status: firstParam(params.status),
    provider: firstParam(params.provider),
    delivery: firstParam(params.delivery),
    needsProvisioning: firstParam(params.needsProvisioning),
    purchaseType: firstParam(params.purchaseType),
    channel: firstParam(params.channel),
    origin: firstParam(params.origin),
    range: firstParam(params.range),
    from: firstParam(params.from),
    to: firstParam(params.to),
  })

  const where = buildAdminPaymentsWhere(filters)
  const summaryWhere = buildAdminPaymentsWhere(filters, { omitStatusAndDelivery: true })

  const [
    total,
    payments,
    succeededAgg,
    pendingAgg,
    retryCount,
    remnashopRetryCount,
    canceledCount,
    refundedCount,
  ] = await prisma.$transaction([
    prisma.payment.count({ where }),
    prisma.payment.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      select: {
        id: true,
        userId: true,
        createdAt: true,
        paidAt: true,
        provider: true,
        providerStatus: true,
        purchaseType: true,
        purchaseChannel: true,
        origin: true,
        status: true,
        externalPaymentId: true,
        yookassaId: true,
        confirmationUrl: true,
        amountKopecks: true,
        originalAmountKopecks: true,
        discountKopecks: true,
        starsAmount: true,
        promoCodeSnapshot: true,
        deviceLimit: true,
        planSnapshot: true,
        addonSnapshot: true,
        subscriptionProvisionedAt: true,
        remnashopSyncedAt: true,
        provisioningError: true,
        remnashopSyncError: true,
        abandonReason: true,
        user: {
          select: {
            id: true,
            email: true,
            name: true,
            telegramId: true,
            telegramUsername: true,
          },
        },
        plan: {
          select: {
            name: true,
            durationDays: true,
            deviceLimit: true,
            unlimitedDevices: true,
          },
        },
        subscription: {
          select: {
            deviceLimit: true,
          },
        },
        refunds: {
          select: {
            amountKopecks: true,
          },
        },
      },
    }),
    prisma.payment.aggregate({
      where: { ...summaryWhere, status: 'SUCCEEDED' },
      _count: { _all: true },
      _sum: { amountKopecks: true },
    }),
    prisma.payment.aggregate({
      where: { ...summaryWhere, status: 'PENDING' },
      _count: { _all: true },
      _sum: { amountKopecks: true },
    }),
    prisma.payment.count({
      where: { ...summaryWhere, status: 'SUCCEEDED', subscriptionProvisionedAt: null },
    }),
    prisma.payment.count({
      where: {
        ...summaryWhere,
        status: 'SUCCEEDED',
        subscriptionProvisionedAt: { not: null },
        remnashopSyncedAt: null,
      },
    }),
    prisma.payment.count({
      where: { ...summaryWhere, status: 'CANCELED' },
    }),
    prisma.payment.count({
      where: { ...summaryWhere, status: 'REFUNDED' },
    }),
  ])

  const autoSyncPaymentIds = payments
    .filter((payment) => payment.status === 'PENDING' && (
      (payment.provider === 'YOOKASSA' && Boolean(payment.yookassaId || payment.externalPaymentId))
      || (payment.provider === 'PLATEGA' && Boolean(payment.externalPaymentId))
    ))
    .map((payment) => payment.id)

  const rows: AdminPaymentRow[] = payments.map((payment) => {
    const canCheck = payment.status === 'PENDING' && (
      (payment.provider === 'YOOKASSA' && Boolean(payment.yookassaId || payment.externalPaymentId))
      || (payment.provider === 'PLATEGA' && Boolean(payment.externalPaymentId))
    )
    const canRetryProvisioning = payment.status === 'SUCCEEDED' && !payment.subscriptionProvisionedAt
    const canRetryRemnashop =
      payment.status === 'SUCCEEDED'
      && Boolean(payment.subscriptionProvisionedAt)
      && !payment.remnashopSyncedAt
    const isManual = isEditableManualPayment(payment)

    return {
      id: payment.id,
      userId: payment.userId,
      userLabel: formatAdminUserLabel(payment.user),
      userName: payment.user.name,
      createdAt: payment.createdAt.toISOString(),
      paidAt: payment.paidAt?.toISOString() ?? null,
      provider: payment.provider,
      providerLabel: paymentProviderLabel(payment.provider, payment.providerStatus),
      providerStatus: payment.providerStatus,
      purchaseType: payment.purchaseType,
      purchaseTypeLabel: purchaseTypeLabel(payment.purchaseType),
      purchaseChannel: payment.purchaseChannel,
      purchaseChannelLabel: purchaseChannelLabel(payment.purchaseChannel),
      origin: payment.origin,
      status: payment.status,
      externalId: payment.externalPaymentId || payment.yookassaId || null,
      confirmationUrl: payment.status === 'PENDING' ? payment.confirmationUrl : null,
      amountKopecks: payment.amountKopecks,
      originalAmountKopecks: payment.originalAmountKopecks,
      discountKopecks: payment.discountKopecks,
      starsAmount: payment.starsAmount,
      promoCode: extractPromoCodeFromSnapshot(payment.promoCodeSnapshot)?.code ?? null,
      refundedAmountKopecks: payment.refunds.reduce((sum, item) => sum + item.amountKopecks, 0),
      provisioned: Boolean(payment.subscriptionProvisionedAt),
      remnashopSynced: Boolean(payment.remnashopSyncedAt),
      provisioningError: payment.provisioningError,
      remnashopSyncError: payment.remnashopSyncError
        ? describeSyncError(new Error(payment.remnashopSyncError))
        : null,
      abandonReason: payment.abandonReason,
      itemSummary: resolvePaymentItemSummary(payment),
      canCheck,
      canCancelPending: payment.status === 'PENDING',
      canRetryProvisioning,
      canRetryRemnashop,
      isEditableManual: isManual,
      manualMethod: isManual ? manualPaymentMethodFromStatus(payment.providerStatus) : null,
    }
  })

  const succeededCount = succeededAgg._count._all
  const succeededAmount = succeededAgg._sum.amountKopecks ?? 0
  const pendingCount = pendingAgg._count._all
  const pendingAmount = pendingAgg._sum.amountKopecks ?? 0
  const attentionCount = retryCount + remnashopRetryCount
  const canceledAndRefundedCount = canceledCount + refundedCount

  const succeededActive = filters.status === 'SUCCEEDED' && filters.delivery === 'ALL'
  const pendingActive = filters.status === 'PENDING' && filters.delivery === 'ALL'
  const attentionActive = filters.delivery === 'RETRY' || filters.delivery === 'REMNASHOP_RETRY'
  const canceledActive = filters.status === 'CANCELED' || filters.status === 'REFUNDED'

  const attentionTargetDelivery = retryCount > 0 || remnashopRetryCount === 0 ? 'RETRY' : 'REMNASHOP_RETRY'

  return (
    <AdminPageShell
      title="Платежи"
      description="Заказы, выручка, отмена ожидающих оплат и диагностика выдачи"
      action={
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
          {returnTo ? (
            <Link href={returnTo} className="btn-secondary w-full sm:w-auto">
              <ArrowLeft className="h-4 w-4" />
              К обращению
            </Link>
          ) : null}
          <Link href={buildAdminPaymentsExportHref(filters)} className="btn-secondary w-full sm:w-auto">
            <Download className="h-4 w-4" />
            Экспорт CSV
          </Link>
        </div>
      }
    >
      <section className="grid grid-cols-2 gap-2.5 lg:grid-cols-4" aria-label="Сводка по платежам">
        <PaymentStat
          title="Оплачено (выручка)"
          value={formatPrice(succeededAmount)}
          subtitle={`${succeededCount} оплаченных`}
          tone="emerald"
          href={buildAdminPaymentsHref(
            filters,
            { status: succeededActive ? 'ALL' : 'SUCCEEDED', delivery: 'ALL' },
            returnTo
          )}
          active={succeededActive}
        />
        <PaymentStat
          title="Ожидают оплаты"
          value={String(pendingCount)}
          subtitle={pendingCount > 0 ? `на ${formatPrice(pendingAmount)}` : 'нет активных'}
          tone="amber"
          href={buildAdminPaymentsHref(
            filters,
            { status: pendingActive ? 'ALL' : 'PENDING', delivery: 'ALL' },
            returnTo
          )}
          active={pendingActive}
        />
        <PaymentStat
          title="Требуют внимания"
          value={String(attentionCount)}
          subtitle={`Выдача: ${retryCount} · Remnashop: ${remnashopRetryCount}`}
          tone={attentionCount > 0 ? 'red' : 'slate'}
          href={buildAdminPaymentsHref(
            filters,
            {
              status: 'ALL',
              delivery: attentionActive ? 'ALL' : attentionTargetDelivery,
            },
            returnTo
          )}
          active={attentionActive}
        />
        <PaymentStat
          title="Отмены и возвраты"
          value={String(canceledAndRefundedCount)}
          subtitle={`Отмен: ${canceledCount} · Возвратов: ${refundedCount}`}
          tone="slate"
          href={buildAdminPaymentsHref(
            filters,
            { status: canceledActive ? 'ALL' : 'CANCELED', delivery: 'ALL' },
            returnTo
          )}
          active={canceledActive}
        />
      </section>

      <PaymentLiveSync paymentIds={autoSyncPaymentIds} />

      <AdminPaymentsFilters
        filters={filters}
        resetHref={appendReturnTo('/dashboard/admin/payments', returnTo)}
        resetVisible={hasActiveAdminPaymentsFilters(filters)}
        count={{ shown: rows.length, total }}
        returnTo={returnTo}
      />

      <AdminPaymentsList
        payments={rows}
        initialPaymentId={initialPaymentId}
        returnTo={returnTo}
        renderedAtIso={new Date().toISOString()}
      />

      <LazyListLoader loaded={rows.length} total={total} step={ADMIN_LIST_PAGE_SIZE} />
    </AdminPageShell>
  )
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function PaymentStat({
  title,
  value,
  subtitle,
  tone,
  href,
  active,
}: {
  title: string
  value: string
  subtitle: string
  tone: 'amber' | 'emerald' | 'red' | 'slate'
  href: string
  active: boolean
}) {
  const toneClass = {
    amber: 'text-amber-700 dark:text-amber-200',
    emerald: 'text-emerald-700 dark:text-emerald-200',
    red: 'text-red-700 dark:text-red-200',
    slate: 'text-slate-700 dark:text-slate-200',
  }[tone]

  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={`min-w-0 rounded-2xl border px-3.5 py-3 transition-colors sm:px-4 ${
        active
          ? 'border-cyan-300 bg-cyan-50/70 dark:border-cyan-500/30 dark:bg-cyan-500/10'
          : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50 dark:border-white/10 dark:bg-white/[0.025] dark:hover:bg-white/[0.05]'
      }`}
    >
      <div className="truncate text-xs text-slate-500 dark:text-slate-400">{title}</div>
      <div className={`mt-0.5 truncate text-lg font-semibold tabular-nums sm:text-2xl ${toneClass}`}>
        {value}
      </div>
      <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">{subtitle}</div>
    </Link>
  )
}
