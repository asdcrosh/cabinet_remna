import {
  extractPromoCodeFromSnapshot,
  paymentOriginLabel,
  purchaseChannelLabel,
  purchaseTypeLabel,
  resolvePaymentItemSummary,
} from '@/lib/admin-payments'
import { formatAdminUserLabel } from '@/lib/admin-search'
import { requireAdmin, withAuth } from '@/lib/auth/guard'
import { jsonResponse } from '@/lib/json-response'
import { isEditableManualPayment, manualPaymentMethodFromStatus } from '@/lib/manual-payment-status'
import { paymentProviderLabel } from '@/lib/payment-provider-label'
import { prisma } from '@/lib/prisma'
import { describeSyncError } from '@/lib/sync-error'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withAuth(async (_req: Request, { params }: { params: Promise<{ id: string }> }) => {
  await requireAdmin()
  const { id } = await params

  const payment = await prisma.payment.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      subscriptionId: true,
      planId: true,
      autoRenewalId: true,
      amountKopecks: true,
      originalAmountKopecks: true,
      discountPercent: true,
      discountKopecks: true,
      userDiscountType: true,
      promoCodeSnapshot: true,
      deviceLimit: true,
      planSnapshot: true,
      addonSnapshot: true,
      provider: true,
      origin: true,
      purchaseType: true,
      purchaseChannel: true,
      externalPaymentId: true,
      providerStatus: true,
      starsAmount: true,
      starsRateKopecks: true,
      yookassaId: true,
      yookassaStatus: true,
      yookassaPaymentMethodType: true,
      providerPaymentMethodType: true,
      providerPaymentMethodSaved: true,
      confirmationUrl: true,
      autoRenewalConsentAcceptedAt: true,
      autoRenewalConsentVersion: true,
      abandonedAt: true,
      abandonReason: true,
      abandonReasonAt: true,
      abandonReminderSentAt: true,
      status: true,
      paidAt: true,
      subscriptionProvisionedAt: true,
      provisioningError: true,
      remnashopSyncedAt: true,
      remnashopSyncError: true,
      createdAt: true,
      updatedAt: true,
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
          id: true,
          name: true,
          durationDays: true,
          deviceLimit: true,
          unlimitedDevices: true,
        },
      },
      subscription: {
        select: {
          id: true,
          status: true,
          startAt: true,
          expireAt: true,
          deviceLimit: true,
          accessType: true,
        },
      },
      provisioningJob: {
        select: {
          status: true,
          attempts: true,
          nextRetryAt: true,
          lastError: true,
        },
      },
      refunds: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          providerRefundId: true,
          amountKopecks: true,
          createdAt: true,
        },
      },
      events: {
        orderBy: { updatedAt: 'desc' },
        take: 100,
        select: {
          id: true,
          stage: true,
          status: true,
          source: true,
          message: true,
          details: true,
          attempts: true,
          createdAt: true,
          updatedAt: true,
        },
      },
    },
  })

  if (!payment) {
    return jsonResponse({ error: 'Платёж не найден' }, { status: 404 })
  }

  const refundedAmountKopecks = payment.refunds.reduce((sum, item) => sum + item.amountKopecks, 0)
  const itemSummary = resolvePaymentItemSummary(payment)
  const promo = extractPromoCodeFromSnapshot(payment.promoCodeSnapshot)
  const isManual = isEditableManualPayment(payment)
  const canCheck = payment.status === 'PENDING' && (
    (payment.provider === 'YOOKASSA' && Boolean(payment.yookassaId || payment.externalPaymentId))
    || (payment.provider === 'PLATEGA' && Boolean(payment.externalPaymentId))
  )

  return jsonResponse({
    payment: {
      id: payment.id,
      userId: payment.userId,
      subscriptionId: payment.subscriptionId,
      planId: payment.planId,
      autoRenewalId: payment.autoRenewalId,
      amountKopecks: payment.amountKopecks,
      originalAmountKopecks: payment.originalAmountKopecks,
      discountPercent: payment.discountPercent,
      discountKopecks: payment.discountKopecks,
      userDiscountType: payment.userDiscountType,
      promo,
      deviceLimit: payment.deviceLimit,
      provider: payment.provider,
      providerLabel: paymentProviderLabel(payment.provider, payment.providerStatus),
      origin: payment.origin,
      originLabel: paymentOriginLabel(payment.origin),
      purchaseType: payment.purchaseType,
      purchaseTypeLabel: purchaseTypeLabel(payment.purchaseType),
      purchaseChannel: payment.purchaseChannel,
      purchaseChannelLabel: purchaseChannelLabel(payment.purchaseChannel),
      externalPaymentId: payment.externalPaymentId,
      providerStatus: payment.providerStatus,
      starsAmount: payment.starsAmount,
      starsRateKopecks: payment.starsRateKopecks,
      yookassaId: payment.yookassaId,
      yookassaStatus: payment.yookassaStatus,
      yookassaPaymentMethodType: payment.yookassaPaymentMethodType,
      providerPaymentMethodType: payment.providerPaymentMethodType,
      providerPaymentMethodSaved: payment.providerPaymentMethodSaved,
      confirmationUrl: payment.status === 'PENDING' ? payment.confirmationUrl : null,
      autoRenewalConsentAcceptedAt: payment.autoRenewalConsentAcceptedAt?.toISOString() ?? null,
      autoRenewalConsentVersion: payment.autoRenewalConsentVersion,
      abandonedAt: payment.abandonedAt?.toISOString() ?? null,
      abandonReason: payment.abandonReason,
      abandonReasonAt: payment.abandonReasonAt?.toISOString() ?? null,
      abandonReminderSentAt: payment.abandonReminderSentAt?.toISOString() ?? null,
      status: payment.status,
      paidAt: payment.paidAt?.toISOString() ?? null,
      subscriptionProvisionedAt: payment.subscriptionProvisionedAt?.toISOString() ?? null,
      provisioningError: payment.provisioningError,
      remnashopSyncedAt: payment.remnashopSyncedAt?.toISOString() ?? null,
      remnashopSyncError: payment.remnashopSyncError
        ? describeSyncError(new Error(payment.remnashopSyncError))
        : null,
      createdAt: payment.createdAt.toISOString(),
      updatedAt: payment.updatedAt.toISOString(),
      refundedAmountKopecks,
      itemSummary,
      user: {
        id: payment.user.id,
        email: payment.user.email,
        label: formatAdminUserLabel(payment.user),
        name: payment.user.name,
        telegramId: payment.user.telegramId ? payment.user.telegramId.toString() : null,
        telegramUsername: payment.user.telegramUsername,
      },
      plan: payment.plan,
      subscription: payment.subscription
        ? {
            id: payment.subscription.id,
            status: payment.subscription.status,
            startAt: payment.subscription.startAt.toISOString(),
            expireAt: payment.subscription.expireAt.toISOString(),
            deviceLimit: payment.subscription.deviceLimit,
            accessType: payment.subscription.accessType,
          }
        : null,
      provisioningJob: payment.provisioningJob
        ? {
            status: payment.provisioningJob.status,
            attempts: payment.provisioningJob.attempts,
            nextRetryAt: payment.provisioningJob.nextRetryAt?.toISOString() ?? null,
            lastError: payment.provisioningJob.lastError,
          }
        : null,
      refunds: payment.refunds.map((refund) => ({
        id: refund.id,
        providerRefundId: refund.providerRefundId,
        amountKopecks: refund.amountKopecks,
        createdAt: refund.createdAt.toISOString(),
      })),
      events: payment.events.map((event) => ({
        ...event,
        createdAt: event.createdAt.toISOString(),
        updatedAt: event.updatedAt.toISOString(),
      })),
      capabilities: {
        canCheck,
        canCancelPending: payment.status === 'PENDING',
        canRetryProvisioning: payment.status === 'SUCCEEDED' && !payment.subscriptionProvisionedAt,
        canRetryRemnashop:
          payment.status === 'SUCCEEDED'
          && Boolean(payment.subscriptionProvisionedAt)
          && !payment.remnashopSyncedAt,
        isEditableManual: isManual,
        manualMethod: isManual ? manualPaymentMethodFromStatus(payment.providerStatus) : null,
      },
    },
  })
})
