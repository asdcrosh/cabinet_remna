import type { YookassaPaymentStatus } from '@prisma/client'
import { writeAuditLog } from '@/lib/audit-log'
import { logError } from '@/lib/logger'
import { notifyAdminCanceledPayment } from '@/lib/notifications'
import { recordPaymentEvent } from '@/lib/payment-events'
import { syncPaymentProvisioning } from '@/lib/payment-sync'
import { getPlategaTransaction } from '@/lib/platega'
import { prisma } from '@/lib/prisma'
import { restoreNextPurchaseDiscountBestEffort } from '@/lib/user-discounts'
import { cancelPayment, getPayment } from '@/lib/yookassa'

export type AdminCancelPaymentErrorCode =
  | 'NOT_FOUND'
  | 'ACTOR_NOT_FOUND'
  | 'FORBIDDEN'
  | 'NOT_PENDING'
  | 'ALREADY_PAID'
  | 'ALREADY_REVERSED'
  | 'PROVIDER_CHECK_FAILED'

export type CancelPendingPaymentResult =
  | {
      ok: true
      paymentId: string
      status: 'CANCELED'
      providerCanceled: boolean
      warning: string | null
    }
  | {
      ok: false
      status: 403 | 404 | 409 | 502
      code: AdminCancelPaymentErrorCode
      error: string
    }

export async function cancelPendingPaymentByAdmin(input: {
  paymentId: string
  actorId: string
  reason?: string | null
  notifyUser?: boolean
  forceLocal?: boolean
  request?: Request
}): Promise<CancelPendingPaymentResult> {
  const [payment, actor] = await Promise.all([
    prisma.payment.findUnique({
      where: { id: input.paymentId },
      select: {
        id: true,
        userId: true,
        provider: true,
        status: true,
        externalPaymentId: true,
        yookassaId: true,
        user: { select: { id: true, role: true } },
      },
    }),
    prisma.user.findUnique({
      where: { id: input.actorId },
      select: { role: true },
    }),
  ])

  if (!payment) {
    return { ok: false, status: 404, code: 'NOT_FOUND', error: 'Платёж не найден' }
  }
  if (!actor) {
    return { ok: false, status: 404, code: 'ACTOR_NOT_FOUND', error: 'Пользователь не найден' }
  }
  if (payment.user.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
    return { ok: false, status: 403, code: 'FORBIDDEN', error: 'Изменять главного администратора нельзя' }
  }
  if (payment.status !== 'PENDING') {
    return { ok: false, status: 409, code: 'NOT_PENDING', error: 'Отменить можно только ожидающий платёж' }
  }

  let providerCanceled = false
  let nextProviderStatus = 'admin_canceled'
  let nextYookassaStatus: YookassaPaymentStatus | undefined
  let warning: string | null = null

  if (!input.forceLocal) {
    if (payment.provider === 'YOOKASSA') {
      const yooId = payment.yookassaId || payment.externalPaymentId
      if (yooId) {
        let remote
        try {
          remote = await getPayment(yooId)
        } catch {
          return {
            ok: false,
            status: 502,
            code: 'PROVIDER_CHECK_FAILED',
            error: 'Не удалось проверить статус платежа в ЮKassa. Повторите попытку или используйте принудительную локальную отмену.',
          }
        }

        if (remote.status === 'succeeded') {
          await syncPaymentProvisioning({ paymentId: payment.id })
          return {
            ok: false,
            status: 409,
            code: 'ALREADY_PAID',
            error: 'ЮKassa уже подтвердила оплату — заказ проведён вместо отмены',
          }
        }

        if (remote.status === 'waiting_for_capture') {
          try {
            const canceled = await cancelPayment(yooId, `admin-cancel-${payment.id}`)
            if (canceled.status === 'succeeded') {
              await syncPaymentProvisioning({ paymentId: payment.id })
              return {
                ok: false,
                status: 409,
                code: 'ALREADY_PAID',
                error: 'ЮKassa уже подтвердила оплату — заказ проведён вместо отмены',
              }
            }
            providerCanceled = canceled.status === 'canceled'
            nextProviderStatus = canceled.status === 'canceled' ? 'canceled' : 'admin_canceled'
            if (canceled.status === 'canceled') nextYookassaStatus = 'canceled'
          } catch {
            return {
              ok: false,
              status: 502,
              code: 'PROVIDER_CHECK_FAILED',
              error: 'Не удалось отменить платёж в ЮKassa. Повторите попытку или используйте принудительную локальную отмену.',
            }
          }
        } else if (remote.status === 'canceled') {
          providerCanceled = true
          nextProviderStatus = 'canceled'
          nextYookassaStatus = 'canceled'
        } else {
          // ЮKassa не позволяет отменить через API заказ в статусе pending до авторизации оплаты.
          nextProviderStatus = 'admin_canceled'
          warning = 'Заказ отменён в кабинете. Ссылка в ЮKassa протухнет автоматически; если клиент успеет оплатить её до истечения срока, вебхук проведёт оплату.'
        }
      }
    } else if (payment.provider === 'PLATEGA' && payment.externalPaymentId) {
      let remote
      try {
        remote = await getPlategaTransaction(payment.externalPaymentId)
      } catch {
        return {
          ok: false,
          status: 502,
          code: 'PROVIDER_CHECK_FAILED',
          error: 'Не удалось проверить статус платежа в Platega. Повторите попытку или используйте принудительную локальную отмену.',
        }
      }

      if (remote.status === 'CONFIRMED') {
        await syncPaymentProvisioning({ paymentId: payment.id })
        return {
          ok: false,
          status: 409,
          code: 'ALREADY_PAID',
          error: 'Platega уже подтвердила оплату — заказ проведён вместо отмены',
        }
      }

      if (remote.status === 'CHARGEBACKED') {
        await syncPaymentProvisioning({ paymentId: payment.id })
        return {
          ok: false,
          status: 409,
          code: 'ALREADY_REVERSED',
          error: 'По этому заказу уже зафиксирован возврат в Platega',
        }
      }

      if (remote.status === 'CANCELED') {
        providerCanceled = true
        nextProviderStatus = 'CANCELED'
      } else {
        nextProviderStatus = 'admin_canceled'
        warning = 'Заказ отменён в кабинете. Если клиент завершит оплату по открытой ссылке Platega, вебхук обработает её автоматически.'
      }
    }
  }

  const trimmedReason = input.reason?.trim() || null

  const updated = await prisma.$transaction(async (tx) => {
    const paymentUpdate = await tx.payment.updateMany({
      where: { id: payment.id, status: 'PENDING' },
      data: {
        status: 'CANCELED',
        providerStatus: nextProviderStatus,
        ...(nextYookassaStatus ? { yookassaStatus: nextYookassaStatus } : {}),
        provisioningError: null,
      },
    })
    if (paymentUpdate.count === 0) return false

    await tx.promoCodeRedemption.updateMany({
      where: { paymentId: payment.id, status: 'PENDING' },
      data: { status: 'CANCELED' },
    })
    return true
  })

  if (!updated) {
    return { ok: false, status: 409, code: 'NOT_PENDING', error: 'Статус платежа уже изменился' }
  }

  await restoreNextPurchaseDiscountBestEffort(payment.id)
  await recordPaymentEvent({
    paymentId: payment.id,
    stage: 'PAYMENT',
    status: 'WARNING',
    source: 'admin-payment-cancel',
    message: trimmedReason ? `Заказ отменён администратором: ${trimmedReason}` : 'Заказ отменён администратором',
    details: {
      actorId: input.actorId,
      reason: trimmedReason,
      providerStatus: nextProviderStatus,
      providerCanceled,
      forceLocal: Boolean(input.forceLocal),
    },
  })
  await writeAuditLog({
    actorId: input.actorId,
    targetId: payment.userId,
    action: 'PAYMENT_SYNCED',
    message: 'Администратор отменил ожидающий платёж',
    metadata: {
      paymentId: payment.id,
      operation: 'admin_canceled',
      provider: payment.provider,
      reason: trimmedReason,
      providerCanceled,
      forceLocal: Boolean(input.forceLocal),
      notifyUser: Boolean(input.notifyUser),
    },
    request: input.request,
  })

  if (input.notifyUser) {
    try {
      await notifyAdminCanceledPayment(payment.id, trimmedReason)
    } catch (error) {
      logError('admin_payment_cancel.notify_failed', error, { paymentId: payment.id })
    }
  }

  return {
    ok: true,
    paymentId: payment.id,
    status: 'CANCELED',
    providerCanceled,
    warning,
  }
}
