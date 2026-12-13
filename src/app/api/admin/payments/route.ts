import type { Prisma } from '@prisma/client'
import {
  buildAdminPaymentsWhere,
  extractPromoCodeFromSnapshot,
  parseAdminPaymentsFilters,
  paymentOriginLabel,
  purchaseChannelLabel,
  purchaseTypeLabel,
} from '@/lib/admin-payments'
import { serializePayment } from '@/lib/api-serializers'
import { requireAdmin, withAuth } from '@/lib/auth/guard'
import { csvResponse } from '@/lib/csv'
import { jsonResponse } from '@/lib/json-response'
import { prisma } from '@/lib/prisma'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export const GET = withAuth(async (req: Request) => {
  await requireAdmin()

  const url = new URL(req.url)
  const filters = parseAdminPaymentsFilters({
    q: url.searchParams.get('q'),
    status: url.searchParams.get('status'),
    provider: url.searchParams.get('provider'),
    delivery: url.searchParams.get('delivery'),
    needsProvisioning: url.searchParams.get('needsProvisioning'),
    purchaseType: url.searchParams.get('purchaseType'),
    channel: url.searchParams.get('channel'),
    origin: url.searchParams.get('origin'),
    range: url.searchParams.get('range'),
    from: url.searchParams.get('from'),
    to: url.searchParams.get('to'),
  })
  const format = url.searchParams.get('format')
  const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') || '100') || 100))
  const cursor = parsePaymentCursor(url.searchParams.get('cursor'))

  const baseWhere = buildAdminPaymentsWhere(filters)

  if (format === 'csv') {
    const payments = await prisma.payment.findMany({
      where: baseWhere,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 5000,
      select: {
        id: true,
        createdAt: true,
        paidAt: true,
        amountKopecks: true,
        originalAmountKopecks: true,
        discountKopecks: true,
        promoCodeSnapshot: true,
        starsAmount: true,
        purchaseType: true,
        origin: true,
        purchaseChannel: true,
        status: true,
        provider: true,
        providerStatus: true,
        externalPaymentId: true,
        yookassaId: true,
        subscriptionProvisionedAt: true,
        remnashopSyncedAt: true,
        user: { select: { email: true, name: true, telegramUsername: true, telegramId: true } },
        plan: { select: { name: true } },
      },
    })

    return csvResponse('payments.csv', payments.map((payment) => {
      const promo = extractPromoCodeFromSnapshot(payment.promoCodeSnapshot)
      const telegram = payment.user.telegramUsername
        ? `@${payment.user.telegramUsername}`
        : payment.user.telegramId
          ? payment.user.telegramId.toString()
          : ''

      return {
        id: payment.id,
        createdAt: payment.createdAt,
        paidAt: payment.paidAt ?? '',
        userEmail: payment.user.email,
        userName: payment.user.name ?? '',
        userTelegram: telegram,
        plan: payment.plan.name,
        purchaseType: purchaseTypeLabel(payment.purchaseType),
        origin: paymentOriginLabel(payment.origin),
        purchaseChannel: purchaseChannelLabel(payment.purchaseChannel),
        amountRub: (payment.amountKopecks / 100).toFixed(2),
        originalAmountRub: payment.originalAmountKopecks != null ? (payment.originalAmountKopecks / 100).toFixed(2) : '',
        discountRub: (payment.discountKopecks / 100).toFixed(2),
        promoCode: promo?.code ?? '',
        starsAmount: payment.starsAmount ?? '',
        status: payment.status,
        provider: payment.provider,
        providerStatus: payment.providerStatus ?? '',
        externalPaymentId: payment.externalPaymentId ?? '',
        yookassaId: payment.yookassaId ?? '',
        provisionedAt: payment.subscriptionProvisionedAt ?? '',
        remnashopSyncedAt: payment.remnashopSyncedAt ?? '',
      }
    }))
  }

  const where: Prisma.PaymentWhereInput = cursor
    ? { AND: [baseWhere, { OR: buildPaymentCursorWhere(cursor) }] }
    : baseWhere

  const payments = await prisma.payment.findMany({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: pageSize + 1,
    include: {
      user: { select: { id: true, email: true, name: true } },
      plan: true,
      subscription: { include: { plan: true } },
    },
  })
  const visiblePayments = payments.slice(0, pageSize)
  const nextPayment = payments[pageSize]

  return jsonResponse({
    payments: visiblePayments.map(serializePayment),
    pagination: {
      pageSize,
      nextCursor: nextPayment ? formatPaymentCursor(nextPayment) : null,
    },
  })
})

type PaymentCursor = {
  createdAt: Date
  id: string
}

function parsePaymentCursor(raw: string | null): PaymentCursor | null {
  if (!raw) return null
  const [createdAtRaw, id] = raw.split('|')
  const createdAt = new Date(createdAtRaw || '')
  if (!id || Number.isNaN(createdAt.getTime())) return null
  return { createdAt, id }
}

function buildPaymentCursorWhere(cursor: PaymentCursor): Prisma.PaymentWhereInput[] {
  return [
    { createdAt: { lt: cursor.createdAt } },
    { createdAt: cursor.createdAt, id: { lt: cursor.id } },
  ]
}

function formatPaymentCursor(item: { createdAt: Date; id: string }) {
  return `${item.createdAt.toISOString()}|${item.id}`
}
