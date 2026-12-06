import { z } from 'zod'
import { jsonResponse } from '@/lib/json-response'
import { prisma } from '@/lib/prisma'
import { requireAdmin, withAuth } from '@/lib/auth/guard'
import { writeAuditLog } from '@/lib/audit-log'
import { recordPaymentEvent } from '@/lib/payment-events'
import { syncCabinetPaymentToRemnashopBestEffort } from '@/lib/remnashop-reverse-sync'
import {
  cancelRecordedManualPayment,
  correctManualPayment,
  isEditableManualPayment,
  MAX_MANUAL_PAYMENT_KOPECKS,
  manualPaymentMethodFromStatus,
  validateManualPayment,
} from '@/lib/manual-payment'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('correct'),
    amountKopecks: z.number().int().max(MAX_MANUAL_PAYMENT_KOPECKS),
    method: z.enum(['TRANSFER', 'CASH', 'OTHER']),
    paidAt: z.string().min(1),
  }),
  z.object({
    action: z.literal('cancel'),
    reason: z.string().trim().max(300).optional(),
  }),
])

const NOT_MANUAL = 'Это не ручная оплата'

export const PATCH = withAuth(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const session = await requireAdmin()
  const { id } = await params
  const parsed = schema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return jsonResponse({ error: 'Проверьте данные ручной оплаты' }, { status: 400 })
  }
  const input = parsed.data

  const paidAt = input.action === 'correct' ? new Date(input.paidAt) : null
  if (input.action === 'correct' && paidAt) {
    const error = validateManualPayment({ amountKopecks: input.amountKopecks, paidAt })
    if (error) return jsonResponse({ error }, { status: 400 })
  }

  const payment = await prisma.payment.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      provider: true,
      status: true,
      providerStatus: true,
      amountKopecks: true,
      paidAt: true,
      user: { select: { role: true } },
    },
  })
  if (!payment) return jsonResponse({ error: 'Платёж не найден' }, { status: 404 })
  const actor = await prisma.user.findUnique({ where: { id: session.uid }, select: { role: true } })
  if (!actor) return jsonResponse({ error: 'Пользователь не найден' }, { status: 404 })
  if (payment.user.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
    return jsonResponse({ error: 'Изменять главного администратора нельзя' }, { status: 403 })
  }
  if (!isEditableManualPayment(payment)) return jsonResponse({ error: NOT_MANUAL }, { status: 409 })

  const previous = {
    amountKopecks: payment.amountKopecks,
    method: manualPaymentMethodFromStatus(payment.providerStatus),
    paidAt: payment.paidAt?.toISOString() ?? null,
  }

  if (input.action === 'correct' && paidAt) {
    const updated = await correctManualPayment(id, {
      amountKopecks: input.amountKopecks,
      method: input.method,
      paidAt,
    })
    if (!updated) return jsonResponse({ error: NOT_MANUAL }, { status: 409 })
    const next = { amountKopecks: input.amountKopecks, method: input.method, paidAt: paidAt.toISOString() }
    await writeAuditLog({
      actorId: session.uid,
      targetId: payment.userId,
      action: 'ADMIN_MANUAL_PAYMENT_RECORDED',
      message: 'Администратор исправил ручную оплату',
      metadata: { paymentId: id, operation: 'corrected', previous, next },
      request: req,
    })
    await recordPaymentEvent({
      paymentId: id,
      stage: 'PAYMENT',
      source: 'admin-manual-payment',
      message: 'Ручная оплата исправлена',
      details: { actorId: session.uid, previous, next },
    })
    await syncCabinetPaymentToRemnashopBestEffort(id)
    return jsonResponse({ ok: true })
  }

  const reason = input.action === 'cancel' ? input.reason || null : null
  const canceled = await cancelRecordedManualPayment(id)
  if (!canceled) return jsonResponse({ error: NOT_MANUAL }, { status: 409 })
  await writeAuditLog({
    actorId: session.uid,
    targetId: payment.userId,
    action: 'ADMIN_MANUAL_PAYMENT_RECORDED',
    message: 'Администратор отменил ручную оплату',
    metadata: { paymentId: id, operation: 'canceled', previous, reason },
    request: req,
  })
  await recordPaymentEvent({
    paymentId: id,
    stage: 'PAYMENT',
    source: 'admin-manual-payment',
    message: 'Ручная оплата отменена',
    details: { actorId: session.uid, previous, reason },
  })
  return jsonResponse({ ok: true })
})
