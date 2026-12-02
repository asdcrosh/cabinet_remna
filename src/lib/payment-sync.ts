import { prisma } from './prisma'
import { logError } from './logger'
import { notifyPaymentCanceled, notifyPaymentStuck } from './notifications'
import { getPlategaTransaction, type PlategaTransaction } from './platega'
import { ProvisioningInProgressError, provisionPaymentSubscription } from './provisioning'
import { cancelPayment, getPayment } from './yookassa'
import type { PaymentStatus as YooKassaPaymentStatus } from './yookassa'
import { paymentErrorDetails, recordPaymentEvent } from './payment-events'
import {
  captureSavedPaymentMethodBestEffort,
  notifyAutoRenewalNotSavedBestEffort,
  registerAutoRenewalFailureBestEffort,
} from './auto-renewal'
import { recordProviderPaymentMethod } from './payment-method-record'
import { restoreNextPurchaseDiscountBestEffort } from './user-discounts'
import { applyPlategaChargeback } from './platega-chargeback'
import { validateYooKassaPayment } from './yookassa-payment-validation'

const DEFAULT_PENDING_TTL_SECONDS = 600

export type PaymentSyncResult =
  | { ok: true; status: 'not_found' | 'missing_external_id' | 'pending' | 'canceled'; provisioned: false }
  | { ok: true; status: 'provisioning_pending'; provisioned: false }
  | { ok: true; status: 'succeeded'; provisioned: true; alreadyProvisioned?: boolean; subscriptionId?: string }
  | { ok: false; status: 'check_failed' | 'provisioning_failed' | 'reversal_failed'; provisioned: false; error: string }

type PendingPaymentForCancel = {
  id: string
  userId: string
  provider: 'YOOKASSA' | 'PAYANYWAY' | 'PLATEGA' | 'TELEGRAM_STARS' | 'LOCAL'
  externalPaymentId: string | null
  yookassaId: string | null
}

function getYooKassaPaymentId(payment: {
  provider: PendingPaymentForCancel['provider']
  externalPaymentId: string | null
  yookassaId: string | null
}) {
  if (payment.provider !== 'YOOKASSA') return null
  return payment.yookassaId || payment.externalPaymentId
}

export async function syncPaymentProvisioning(input: {
  paymentId: string
  userId?: string
  cancelPendingOlderThanMs?: number
}): Promise<PaymentSyncResult> {
  const payment = await prisma.payment.findFirst({
    where: {
      id: input.paymentId,
      ...(input.userId ? { userId: input.userId } : {}),
    },
    include: { user: true, plan: true, subscription: true },
  })

  if (!payment) return { ok: true, status: 'not_found', provisioned: false }
  await recordPaymentEvent({
    paymentId: payment.id,
    stage: 'PAYMENT',
    status: 'INFO',
    source: 'payment-sync',
    message: 'Запущена проверка состояния платежа',
    details: { provider: payment.provider, currentStatus: payment.status },
    dedupeKey: 'sync-started',
  })
  if (payment.status === 'CANCELED' || payment.status === 'REFUNDED') {
    return { ok: true, status: 'canceled', provisioned: false }
  }
  if (payment.status === 'SUCCEEDED') {
    if (payment.subscriptionProvisionedAt && payment.subscription) {
      return {
        ok: true,
        status: 'succeeded',
        provisioned: true,
        alreadyProvisioned: true,
        subscriptionId: payment.subscription.id,
      }
    }
    return provisionSubscription(payment)
  }
  // PayAnyWay подтверждает оплату подписанным Pay URL. Без Merchant API
  // мы не отменяем и не считаем такой платёж неоплаченным по таймеру.
  if (payment.provider === 'PAYANYWAY' || payment.provider === 'TELEGRAM_STARS') {
    return { ok: true, status: 'pending', provisioned: false }
  }
  if (payment.provider === 'PLATEGA') {
    if (!payment.externalPaymentId) {
      await prisma.payment.update({
        where: { id: payment.id },
        data: { providerStatus: 'MISSING_EXTERNAL_ID' },
      })
      return { ok: true, status: 'missing_external_id', provisioned: false }
    }

    let plategaPayment: PlategaTransaction
    try {
      plategaPayment = await getPlategaTransaction(payment.externalPaymentId)
      validatePlategaTransaction(payment, plategaPayment)
    } catch (e) {
      const message = e instanceof Error ? e.message : 'payment status check failed'
      await prisma.payment.update({
        where: { id: payment.id },
        data: { provisioningError: message.slice(0, 1000) },
      })
      await recordPaymentEvent({
        paymentId: payment.id,
        stage: 'PROVIDER',
        status: 'ERROR',
        source: 'payment-sync',
        message: 'Не удалось получить статус платежа Platega',
        details: paymentErrorDetails(e),
        dedupeKey: 'provider-status-check-failed',
      })
      return { ok: false, status: 'check_failed', provisioned: false, error: message }
    }

    if (plategaPayment.status === 'CANCELED') {
      await prisma.$transaction([
        prisma.payment.update({
          where: { id: payment.id },
          data: { status: 'CANCELED', providerStatus: 'CANCELED' },
        }),
        prisma.promoCodeRedemption.updateMany({
          where: { paymentId: payment.id, status: 'PENDING' },
          data: { status: 'CANCELED' },
        }),
      ])
      await restoreNextPurchaseDiscountBestEffort(payment.id)
      await notifyPaymentCanceled(payment.id)
      await recordPaymentEvent({
        paymentId: payment.id,
        stage: 'PAYMENT',
        status: 'WARNING',
        source: 'payment-sync',
        message: 'Platega сообщила об отмене платежа',
        dedupeKey: 'payment-canceled',
      })
      return { ok: true, status: 'canceled', provisioned: false }
    }

    if (plategaPayment.status === 'CHARGEBACKED') {
      try {
        await applyPlategaChargeback({
          paymentId: payment.id,
          userId: payment.userId,
          purchaseType: payment.purchaseType,
          amountKopecks: payment.amountKopecks,
          externalPaymentId: payment.externalPaymentId,
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Platega chargeback processing failed'
        logError('payment-sync.platega_chargeback_failed', error, { paymentId: payment.id })
        await recordPaymentEvent({
          paymentId: payment.id,
          stage: 'REFUND',
          status: 'ERROR',
          source: 'payment-sync',
          message: 'Не удалось полностью обработать chargeback Platega',
          details: paymentErrorDetails(error),
          dedupeKey: 'platega-chargeback-failed',
        })
        return { ok: false, status: 'reversal_failed', provisioned: false, error: message }
      }
      return { ok: true, status: 'canceled', provisioned: false }
    }

    if (plategaPayment.status === 'PENDING') {
      await prisma.payment.update({
        where: { id: payment.id },
        data: { providerStatus: 'PENDING', provisioningError: null },
      })
      return { ok: true, status: 'pending', provisioned: false }
    }

    await prisma.$transaction([
      prisma.payment.update({
        where: { id: payment.id },
        data: {
          status: 'SUCCEEDED',
          providerStatus: 'CONFIRMED',
          paidAt: payment.paidAt ?? new Date(),
          provisioningError: null,
        },
      }),
      prisma.promoCodeRedemption.updateMany({
        where: { paymentId: payment.id, status: 'PENDING' },
        data: { status: 'SUCCEEDED' },
      }),
    ])
    if (payment.purchaseType !== 'WHITELIST_ADDON' && payment.purchaseType !== 'DEVICE_LIMIT_ADDON') {
      await cancelOtherPendingPaymentsForUser(payment.userId, payment.id)
    }
    await recordPaymentEvent({
      paymentId: payment.id,
      stage: 'PAYMENT',
      status: 'SUCCESS',
      source: 'payment-sync',
      message: 'Platega подтвердила оплату при сверке',
      dedupeKey: 'payment-succeeded',
    })

    if (payment.subscriptionProvisionedAt && payment.subscription) {
      return {
        ok: true,
        status: 'succeeded',
        provisioned: true,
        alreadyProvisioned: true,
        subscriptionId: payment.subscription.id,
      }
    }

    return provisionSubscription(payment)
  }
  const yooKassaPaymentId = getYooKassaPaymentId(payment)
  if (!yooKassaPaymentId) {
    if (
      input.cancelPendingOlderThanMs &&
      Date.now() - payment.createdAt.getTime() >= input.cancelPendingOlderThanMs
    ) {
      await cancelLocalPayment(payment.id, null)
      await notifyPaymentCanceled(payment.id, 'Платёж отменён, потому что ссылка на оплату устарела.')
      return { ok: true, status: 'canceled', provisioned: false }
    }
    await prisma.payment.update({
      where: { id: payment.id },
      data: { providerStatus: 'MISSING_EXTERNAL_ID' },
    })
    return { ok: true, status: 'missing_external_id', provisioned: false }
  }

  let yooPayment
  try {
    yooPayment = await getPayment(yooKassaPaymentId)
    validateYooKassaPayment(payment, yooPayment, yooKassaPaymentId)
  } catch (e) {
    const message = e instanceof Error ? e.message : 'payment status check failed'
    await prisma.payment.update({
      where: { id: payment.id },
      data: { provisioningError: message.slice(0, 1000) },
    })
    await recordPaymentEvent({
      paymentId: payment.id,
      stage: 'PROVIDER',
      status: 'ERROR',
      source: 'payment-sync',
      message: 'Не удалось получить статус платежа ЮKassa',
      details: paymentErrorDetails(e),
      dedupeKey: 'provider-status-check-failed',
    })
    return { ok: false, status: 'check_failed', provisioned: false, error: message }
  }

  if (yooPayment.status === 'canceled') {
    await prisma.$transaction([
      prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'CANCELED', yookassaStatus: 'canceled', providerStatus: 'canceled' },
      }),
      prisma.promoCodeRedemption.updateMany({
        where: { paymentId: payment.id, status: 'PENDING' },
        data: { status: 'CANCELED' },
      }),
    ])
    await restoreNextPurchaseDiscountBestEffort(payment.id)
    await notifyPaymentCanceled(payment.id)
    await registerAutoRenewalFailureBestEffort(
      payment.id,
      yooPayment.cancellation_details?.reason ?? 'ЮKassa отменила автоплатёж'
    )
    await recordPaymentEvent({
      paymentId: payment.id,
      stage: 'PAYMENT',
      status: 'WARNING',
      source: 'payment-sync',
      message: 'ЮKassa сообщила об отмене платежа',
      details: {
        providerStatus: yooPayment.status,
        cancellationParty: yooPayment.cancellation_details?.party ?? null,
        cancellationReason: yooPayment.cancellation_details?.reason ?? null,
      },
      dedupeKey: 'payment-canceled',
    })

    return { ok: true, status: 'canceled', provisioned: false }
  }

  if (yooPayment.status !== 'succeeded') {
    if (
      yooPayment.status === 'waiting_for_capture' &&
      input.cancelPendingOlderThanMs &&
      Date.now() - payment.createdAt.getTime() >= input.cancelPendingOlderThanMs
    ) {
      const canceled = await cancelPendingPayment(
        payment,
        'Платёж отменён, потому что слишком долго ожидал подтверждения.'
      )
      if (canceled === 'canceled') return { ok: true, status: 'canceled', provisioned: false }
    }

    await prisma.payment.update({
      where: { id: payment.id },
      data: { yookassaStatus: yooPayment.status, providerStatus: yooPayment.status },
    })

    return { ok: true, status: 'pending', provisioned: false }
  }

  await prisma.$transaction([
    prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: 'SUCCEEDED',
        yookassaStatus: 'succeeded',
        providerStatus: 'succeeded',
        paidAt: payment.paidAt ?? new Date(),
      },
    }),
    prisma.promoCodeRedemption.updateMany({
      where: { paymentId: payment.id, status: 'PENDING' },
      data: { status: 'SUCCEEDED' },
    }),
  ])
  const saved = await captureSavedPaymentMethodBestEffort({ localPaymentId: payment.id, providerPayment: yooPayment })
  if (!saved) await notifyAutoRenewalNotSavedBestEffort(payment.id, yooPayment)
  await recordProviderPaymentMethod(payment.id, yooPayment)
  if (payment.purchaseType !== 'WHITELIST_ADDON' && payment.purchaseType !== 'DEVICE_LIMIT_ADDON') {
    await cancelOtherPendingPaymentsForUser(payment.userId, payment.id)
  }
  await recordPaymentEvent({
    paymentId: payment.id,
    stage: 'PAYMENT',
    status: 'SUCCESS',
    source: 'payment-sync',
    message: 'ЮKassa подтвердила оплату при сверке',
    dedupeKey: 'payment-succeeded',
  })

  if (payment.subscriptionProvisionedAt && payment.subscription) {
    return {
      ok: true,
      status: 'succeeded',
      provisioned: true,
      alreadyProvisioned: true,
      subscriptionId: payment.subscription.id,
    }
  }

  return provisionSubscription(payment)
}

export async function cancelOtherPendingPaymentsForUser(userId: string, paidPaymentId: string, limit = 25) {
  const payments = await prisma.payment.findMany({
    where: {
      userId,
      status: 'PENDING',
      provider: 'YOOKASSA',
      id: { not: paidPaymentId },
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: { id: true, userId: true, provider: true, externalPaymentId: true, yookassaId: true },
  })

  let canceled = 0
  let paid = 0

  for (const payment of payments) {
    const result = await cancelPendingPayment(payment, 'Платёж отменён, потому что другая оплата уже завершена.').catch(
      (error) => {
        logError('payment_sync.sibling_cancellation_failed', error, {
          paymentId: payment.id,
          userId,
          message: error instanceof Error ? error.message : 'unknown error',
        })
        return null
      }
    )

    if (result === 'paid') {
      paid += 1
      await syncPaymentProvisioning({ paymentId: payment.id, userId }).catch((error) => {
        logError('payment_sync.sibling_paid_provisioning_failed', error, {
          paymentId: payment.id,
          userId,
          message: error instanceof Error ? error.message : 'unknown error',
        })
      })
    } else if (result === 'canceled') {
      canceled += 1
    }
  }

  return { canceled, paid }
}

async function cancelPendingPayment(payment: PendingPaymentForCancel, reason: string) {
  if (payment.provider !== 'YOOKASSA') return null
  const yooKassaPaymentId = getYooKassaPaymentId(payment)
  if (!yooKassaPaymentId) {
    await cancelLocalPayment(payment.id, null)
    await notifyPaymentCanceled(payment.id, reason)
    return 'canceled' as const
  }

  let remoteStatus: YooKassaPaymentStatus | null = null
  try {
    const remotePayment = await getPayment(yooKassaPaymentId)
    remoteStatus = remotePayment.status
    if (remotePayment.status === 'succeeded') return 'paid' as const
    if (remotePayment.status === 'canceled') {
      await cancelLocalPayment(payment.id, 'canceled')
      await notifyPaymentCanceled(payment.id, reason)
      return 'canceled' as const
    }

    // YooKassa keeps redirect payments in `pending` while it waits for the
    // customer. The cancel endpoint is intended for `waiting_for_capture`, so
    // a pending payment must stay pending until the provider reports a final
    // status. Otherwise a failed cancel request creates a false local cancel.
    if (remotePayment.status !== 'waiting_for_capture') return 'pending' as const

    const canceledPayment = await cancelPayment(yooKassaPaymentId, `cancel-${payment.id}`)
    remoteStatus = canceledPayment.status
    if (canceledPayment.status === 'succeeded') return 'paid' as const
    if (canceledPayment.status === 'canceled') {
      await cancelLocalPayment(payment.id, 'canceled')
      await notifyPaymentCanceled(payment.id, reason)
      return 'canceled' as const
    }
  } catch (error) {
    try {
      const remotePayment = await getPayment(yooKassaPaymentId)
      remoteStatus = remotePayment.status
      if (remotePayment.status === 'succeeded') return 'paid' as const
      if (remotePayment.status === 'canceled') {
        await cancelLocalPayment(payment.id, 'canceled')
        await notifyPaymentCanceled(payment.id, reason)
        return 'canceled' as const
      }
    } catch (statusError) {
      const message = error instanceof Error ? error.message : 'payment cancellation failed'
      logError('payment_sync.remote_status_after_cancel_failed', error, {
        paymentId: payment.id,
        message,
        statusCheckMessage: statusError instanceof Error ? statusError.message : 'unknown error',
      })
    }
  }

  await recordPaymentEvent({
    paymentId: payment.id,
    stage: 'PROVIDER',
    status: 'WARNING',
    source: 'payment-sync',
    message: 'ЮKassa не подтвердила отмену платежа',
    details: { providerStatus: remoteStatus },
    dedupeKey: 'provider-cancellation-not-confirmed',
  })
  return 'pending' as const
}

async function cancelLocalPayment(paymentId: string, yookassaStatus: YooKassaPaymentStatus | null) {
  await prisma.$transaction([
    prisma.payment.update({
      where: { id: paymentId },
      data: {
        status: 'CANCELED',
        yookassaStatus,
        providerStatus: yookassaStatus ?? 'canceled',
      },
    }),
    prisma.promoCodeRedemption.updateMany({
      where: { paymentId, status: 'PENDING' },
      data: { status: 'CANCELED' },
    }),
  ])
  await restoreNextPurchaseDiscountBestEffort(paymentId)
  await recordPaymentEvent({
    paymentId,
    stage: 'PAYMENT',
    status: 'WARNING',
    source: 'payment-sync',
    message: 'Ожидавший платёж отменён',
    details: { providerStatus: yookassaStatus ?? 'canceled' },
    dedupeKey: 'payment-canceled',
  })
  await registerAutoRenewalFailureBestEffort(paymentId, 'Автоплатёж не был подтверждён вовремя')
}

export function getPendingPaymentTtlMs() {
  const uiTtl = readPositiveInt('PAYMENT_PENDING_UI_TTL_SECONDS')
  const cancelTtl = readPositiveInt('PAYMENT_CANCEL_PENDING_AFTER_SECONDS')
  return (uiTtl ?? cancelTtl ?? DEFAULT_PENDING_TTL_SECONDS) * 1000
}

export function getFreshPendingPaymentCutoff(now = Date.now()) {
  return new Date(now - getPendingPaymentTtlMs())
}

export async function reconcileStalePendingPaymentsForUser(userId: string, limit = 5) {
  const cutoff = getFreshPendingPaymentCutoff()
  const stalePayments = await prisma.payment.findMany({
    where: {
      userId,
      status: 'PENDING',
      provider: { in: ['YOOKASSA', 'PLATEGA'] },
      createdAt: { lte: cutoff },
    },
    orderBy: { createdAt: 'asc' },
    take: limit,
    select: { id: true },
  })

  for (const payment of stalePayments) {
    await syncPaymentProvisioning({
      paymentId: payment.id,
      userId,
      cancelPendingOlderThanMs: getPendingPaymentTtlMs(),
    }).catch((error) => {
      logError('payment_sync.stale_pending_reconciliation_failed', error, {
        paymentId: payment.id,
        userId,
        message: error instanceof Error ? error.message : 'unknown error',
      })
    })
  }

  return { checked: stalePayments.length }
}

function readPositiveInt(name: string) {
  const raw = process.env[name]
  if (!raw) return null
  const value = Number(raw)
  return Number.isInteger(value) && value > 0 ? value : null
}

function validatePlategaTransaction(
  payment: { id: string; amountKopecks: number; externalPaymentId: string | null },
  transaction: PlategaTransaction
) {
  if (transaction.id !== payment.externalPaymentId) {
    throw new Error('Platega transaction id mismatch')
  }
  if (transaction.payload && transaction.payload !== payment.id) {
    throw new Error('Platega transaction payload mismatch')
  }
  if (transaction.paymentDetails.currency !== 'RUB') {
    throw new Error('Platega transaction currency mismatch')
  }
  const receivedAmountKopecks = Math.round(transaction.paymentDetails.amount * 100)
  if (transaction.status === 'CONFIRMED' && receivedAmountKopecks < payment.amountKopecks) {
    throw new Error(
      `Platega transaction amount below expected: expected ${payment.amountKopecks}, received ${receivedAmountKopecks}`
    )
  }
}

async function provisionSubscription(payment: {
  id: string
  user: { id: string; email: string }
  plan: {
    id: string
    name: string
    durationDays: number
    unlimitedDuration?: boolean
    trafficLimitGb: number | null
    deviceLimit: number
    unlimitedDevices?: boolean
    activeInternalSquads: string[]
  }
}): Promise<PaymentSyncResult> {
  try {
    const result = await provisionPaymentSubscription({
      userId: payment.user.id,
      email: payment.user.email,
      paymentId: payment.id,
      plan: payment.plan,
    })

    return {
      ok: true,
      status: 'succeeded',
      provisioned: true,
      subscriptionId: result.subscription.id,
    }
  } catch (e) {
    if (e instanceof ProvisioningInProgressError) {
      return { ok: true, status: 'provisioning_pending', provisioned: false }
    }
    const message = e instanceof Error ? e.message : 'subscription provisioning failed'
    await prisma.payment.update({
      where: { id: payment.id },
      data: { provisioningError: message.slice(0, 1000) },
    })
    await notifyPaymentStuck(payment.id, 'Платёж прошёл, но подписка пока не выдана автоматически.')
    return { ok: false, status: 'provisioning_failed', provisioned: false, error: message }
  }
}
