import { jsonResponse } from '@/lib/json-response'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { requireAdmin, withAuth } from '@/lib/auth/guard'
import { ensureRemnawaveSubscription } from '@/lib/subscription'
import { writeAuditLog } from '@/lib/audit-log'
import { logError } from '@/lib/logger'
import { RemnawaveError } from '@/lib/remnawave'
import { terminateUserSubscription } from '@/lib/subscription-termination'
import { buildServerErrorDiagnostics } from '@/lib/error-diagnostics'
import { refreshAutoRenewalSchedule } from '@/lib/auto-renewal'
import { withDistributedLock } from '@/lib/distributed-lock'
import {
  alignManualPaymentDeviceLimit,
  cancelManualPayment,
  createManualPaymentRecord,
  MAX_MANUAL_PAYMENT_KOPECKS,
  validateManualPayment,
} from '@/lib/manual-payment'
import { notifyPaymentSucceeded } from '@/lib/notifications'
import { syncCabinetPaymentToRemnashopBestEffort } from '@/lib/remnashop-reverse-sync'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({
  planId: z.string().min(1),
  mode: z.enum(['REPLACE', 'EXTEND']).default('REPLACE'),
  deviceLimit: z.number().int().min(1).max(100).optional(),
  accessType: z.enum(['PAID', 'FREE', 'TEST']).optional(),
  accessReason: z.string().trim().max(200).optional(),
  accessUntil: z.string().min(1).optional(),
  payment: z.object({
    amountKopecks: z.number().int().max(MAX_MANUAL_PAYMENT_KOPECKS),
    method: z.enum(['TRANSFER', 'CASH', 'OTHER']),
    paidAt: z.string().min(1),
    notifyUser: z.boolean().optional(),
  }).optional(),
})

export const POST = withAuth(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const session = await requireAdmin()
  const { id } = await params
  const body = await req.json().catch(() => null)
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    const invalidLimit = parsed.error.issues.some((issue) => issue.path[0] === 'deviceLimit')
    const invalidAccess = parsed.error.issues.some((issue) =>
      ['accessType', 'accessReason', 'accessUntil', 'payment'].includes(String(issue.path[0])))
    return jsonResponse({
      error: invalidLimit
        ? 'Укажите целое количество устройств от 1 до 100'
        : invalidAccess
          ? 'Проверьте тип доступа и данные оплаты'
          : 'Выберите тариф и способ начисления',
    }, { status: 400 })
  }
  const { planId, mode, deviceLimit, payment, accessReason } = parsed.data
  const accessType = parsed.data.accessType ?? 'PAID'

  const accessUntil = parsed.data.accessUntil ? new Date(parsed.data.accessUntil) : null
  if (accessUntil && Number.isNaN(accessUntil.getTime())) {
    return jsonResponse({ error: 'Некорректная дата «До»' }, { status: 400 })
  }
  if (payment && accessType !== 'PAID') {
    return jsonResponse({ error: 'Оплаченная подписка не может быть бесплатной' }, { status: 422 })
  }
  const paidAt = payment ? new Date(payment.paidAt) : null
  if (payment && paidAt) {
    const paymentError = validateManualPayment({ amountKopecks: payment.amountKopecks, paidAt })
    if (paymentError) return jsonResponse({ error: paymentError }, { status: 400 })
  }

  const [actor, user, plan] = await Promise.all([
    prisma.user.findUnique({ where: { id: session.uid }, select: { role: true } }),
    prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, role: true },
    }),
    prisma.plan.findUnique({ where: { id: planId } }),
  ])

  if (!actor || !user) {
    return jsonResponse({ error: 'Пользователь не найден' }, { status: 404 })
  }
  if (!plan) {
    return jsonResponse({ error: 'Тариф не найден' }, { status: 404 })
  }
  if (user.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
    return jsonResponse({ error: 'Изменять главного администратора нельзя' }, { status: 403 })
  }
  if (plan.unlimitedDevices && deviceLimit != null) {
    return jsonResponse({ error: 'В тарифе уже включён безлимит устройств' }, { status: 422 })
  }

  const grant = await withDistributedLock(`payment-provisioning:${user.id}`, async () => {
    // Платёж создаём до выдачи: ensureRemnawaveSubscription сам отметит его выданным и сделает подписку платной.
    const manualPayment = payment && paidAt
      ? await createManualPaymentRecord({
          userId: user.id,
          plan,
          deviceLimit: deviceLimit ?? plan.deviceLimit,
          amountKopecks: payment.amountKopecks,
          method: payment.method,
          paidAt,
        })
      : null

    let provisioned: Awaited<ReturnType<typeof ensureRemnawaveSubscription>>
    try {
      provisioned = await ensureRemnawaveSubscription({
        userId: user.id,
        email: user.email,
        periodMode: mode,
        deviceLimitOverride: deviceLimit,
        plan,
        ...(manualPayment ? { paymentId: manualPayment.paymentId } : {}),
      })
    } catch (error) {
      if (manualPayment) {
        await cancelManualPayment(manualPayment.paymentId, error).catch((cancelError) => {
          logError('admin.manual_payment_cancel_failed', cancelError, { userId: user.id, paymentId: manualPayment.paymentId })
        })
      }
      throw error
    }
    const { subscription, remnawaveUser } = provisioned

    if (manualPayment) {
      if (subscription.deviceLimit != null && subscription.deviceLimit !== (deviceLimit ?? plan.deviceLimit)) {
        await alignManualPaymentDeviceLimit(manualPayment.paymentId, plan, subscription.deviceLimit)
      }
      await syncCabinetPaymentToRemnashopBestEffort(manualPayment.paymentId)
    }

    // Без явного типа доступа подписка сохраняет свой тип, причину и срок.
    const accessSelect = { accessType: true, accessReason: true } as const
    const access = !manualPayment && parsed.data.accessType
      ? await prisma.subscription.update({
          where: { id: subscription.id },
          data: {
            accessType,
            accessReason: accessReason || null,
            accessUntil,
          },
          select: accessSelect,
        })
      : await prisma.subscription.findUnique({ where: { id: subscription.id }, select: accessSelect })

    const autoRenewalStatus = await refreshAutoRenewalSchedule(user.id).catch((error) => {
      logError('admin.subscription_auto_renewal_refresh_failed', error, { userId: user.id })
      return 'UNCHECKED' as const
    })

    await writeAuditLog({
      actorId: session.uid,
      targetId: user.id,
      action: 'ADMIN_PLAN_ASSIGNED',
      message: mode === 'REPLACE' ? 'Администратор назначил тариф' : 'Администратор продлил тариф',
      metadata: {
        planId: plan.id,
        planName: plan.name,
        mode,
        subscriptionId: subscription.id,
        expireAt: subscription.expireAt.toISOString(),
        deviceLimit: subscription.deviceLimit,
        externalSquadUuid: remnawaveUser?.externalSquadUuid ?? null,
        accessType: access?.accessType ?? null,
        accessReason: access?.accessReason ?? null,
      },
      request: req,
    })

    if (manualPayment && payment) {
      await writeAuditLog({
        actorId: session.uid,
        targetId: user.id,
        action: 'ADMIN_MANUAL_PAYMENT_RECORDED',
        message: 'Администратор записал ручную оплату',
        metadata: {
          paymentId: manualPayment.paymentId,
          amountKopecks: payment.amountKopecks,
          method: payment.method,
          planId: plan.id,
          subscriptionId: subscription.id,
        },
        request: req,
      })
    }

    return { subscription, autoRenewalStatus, paymentId: manualPayment?.paymentId ?? null }
  }, { timeoutMs: 120_000 })
  if (!grant.acquired) {
    return jsonResponse({ error: 'Подписка уже обновляется. Попробуйте ещё раз.' }, { status: 409 })
  }

  const { subscription, autoRenewalStatus, paymentId } = grant.value
  if (paymentId && payment?.notifyUser === true) {
    await notifyPaymentSucceeded(paymentId).catch((error) => {
      logError('admin.manual_payment_notify_failed', error, { userId: user.id, paymentId })
    })
  }
  return jsonResponse({
    subscription: {
      id: subscription.id,
      planId: subscription.planId,
      expireAt: subscription.expireAt.toISOString(),
      status: subscription.status,
      deviceLimit: subscription.deviceLimit,
    },
    autoRenewalStatus: autoRenewalStatus ?? null,
  })
})

export const DELETE = withAuth(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const session = await requireAdmin()
  const { id } = await params
  const [actor, user] = await Promise.all([
    prisma.user.findUnique({ where: { id: session.uid }, select: { role: true } }),
    prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, role: true, remnawaveId: true, remnawaveUuid: true },
    }),
  ])
  if (!actor || !user) {
    return jsonResponse({ error: 'Пользователь не найден' }, { status: 404 })
  }
  if (user.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
    return jsonResponse({ error: 'Изменять главного администратора нельзя' }, { status: 403 })
  }

  try {
    const result = await terminateUserSubscription({
      userId: user.id,
      source: 'ADMIN_REQUEST',
    })
    if (!result.hadSubscription) {
      return jsonResponse({ error: 'Активная подписка не найдена' }, { status: 404 })
    }
  } catch (error) {
    if (error instanceof RemnawaveError) {
      logError('admin.subscription_disable_failed', error, {
        userId: user.id,
        remnawaveId: user.remnawaveId,
        remnawaveUuid: user.remnawaveUuid,
        status: error.status,
      })
      return jsonResponse(
        {
          error: 'Не удалось отключить подписку в Remnawave. Повторите позже.',
          details: buildServerErrorDiagnostics(error),
        },
        { status: 502 }
      )
    }
    throw error
  }

  await writeAuditLog({
    actorId: session.uid,
    targetId: user.id,
    action: 'ADMIN_SUBSCRIPTION_DISABLED',
    message: 'Администратор отключил подписку пользователя',
    metadata: {
      email: user.email,
      remnawaveId: user.remnawaveId,
      remnawaveUuid: user.remnawaveUuid,
    },
    request: req,
  })

  return jsonResponse({ ok: true })
})
