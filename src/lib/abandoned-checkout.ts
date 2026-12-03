import type { CheckoutAbandonReason, Prisma } from '@prisma/client'
import { getAppUrl } from '@/lib/app-url'
import { miniAppUrl } from '@/lib/miniapp/config'
import { prisma } from '@/lib/prisma'
import { PromoCodeError, normalizePromoCode, validatePromoCodeForPlan } from '@/lib/promo-codes'
import { readBundledWhitelistAddonSnapshot } from '@/lib/whitelist-addon'

type CheckoutLike = {
  purchaseType: string
  origin: string
  amountKopecks: number
}

// Брошенной считаем только ручную оплату тарифа на ненулевую сумму.
export function isAbandonableCheckout(payment: CheckoutLike) {
  return payment.purchaseType === 'SUBSCRIPTION'
    && payment.origin === 'MANUAL'
    && payment.amountKopecks > 0
}

// Короткие коды для callback_data бота (лимит Telegram — 64 байта).
export const ABANDON_REASON_CODES: Record<CheckoutAbandonReason, 'exp' | 'method' | 'error' | 'no'> = {
  EXPENSIVE: 'exp',
  NO_METHOD: 'method',
  PAYMENT_ERROR: 'error',
  CHANGED_MIND: 'no',
}

export function parseAbandonReasonCode(code: string): CheckoutAbandonReason | null {
  for (const [reason, short] of Object.entries(ABANDON_REASON_CODES)) {
    if (short === code) return reason as CheckoutAbandonReason
  }
  return null
}

export async function findOwnAbandonedPayment(userId: string, paymentId: string) {
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, userId, status: 'CANCELED' },
  })
  return payment && isAbandonableCheckout(payment) ? payment : null
}

export type RetryOrder = {
  planId: string
  deviceLimit: number | null
  whitelistAddon: boolean
  promoCode: string | null
}

type RetryPayment = {
  userId: string
  planId: string
  deviceLimit: number | null
  promoCodeId?: string | null
  promoCodeSnapshot?: Prisma.JsonValue | null
  addonSnapshot?: Prisma.JsonValue | null
}

function snapshotPromoCode(snapshot: Prisma.JsonValue | null | undefined) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null
  return typeof snapshot.code === 'string' ? normalizePromoCode(snapshot.code) : null
}

// Тот же заказ: тариф, устройства, доп. «белые списки» и промокод — если он ещё действует для пользователя.
export async function resolveRetryOrder(payment: RetryPayment): Promise<RetryOrder> {
  const order: RetryOrder = {
    planId: payment.planId,
    deviceLimit: payment.deviceLimit,
    whitelistAddon: Boolean(readBundledWhitelistAddonSnapshot(payment.addonSnapshot)),
    promoCode: null,
  }

  let code = snapshotPromoCode(payment.promoCodeSnapshot)
  if (!code && payment.promoCodeId) {
    const row = await prisma.promoCode.findUnique({
      where: { id: payment.promoCodeId },
      select: { code: true },
    })
    code = normalizePromoCode(row?.code)
  }
  if (!code) return order

  const plan = await prisma.plan.findUnique({
    where: { id: payment.planId },
    select: { id: true, priceKopecks: true, promoCodesEnabled: true },
  })
  if (!plan) return order
  try {
    await validatePromoCodeForPlan({ prisma, code, userId: payment.userId, plan })
    order.promoCode = code
  } catch (error) {
    if (!(error instanceof PromoCodeError)) throw error
  }
  return order
}

export function buildRetryUrls(order: RetryOrder) {
  const common = [`plan=${encodeURIComponent(order.planId)}`]
  if (order.deviceLimit != null) common.push(`devices=${order.deviceLimit}`)
  const tail = [
    ...(order.promoCode ? [`promo=${encodeURIComponent(order.promoCode)}`] : []),
    ...(order.whitelistAddon ? ['whitelistAddon=true'] : []),
  ]
  return {
    web: `${getAppUrl()}/dashboard/plans?${[...common, 'checkout=1', ...tail].join('&')}`,
    miniApp: `${miniAppUrl()}?${[...common, ...tail].join('&')}`,
  }
}

export async function recordAbandonReason(
  input: { userId: string; paymentId: string; reason: CheckoutAbandonReason },
  now = new Date()
): Promise<{ ok: true } | { ok: false; error: 'NOT_FOUND' }> {
  const payment = await findOwnAbandonedPayment(input.userId, input.paymentId)
  if (!payment) return { ok: false, error: 'NOT_FOUND' }
  await prisma.payment.update({
    where: { id: payment.id },
    data: { abandonReason: input.reason, abandonReasonAt: now },
  })
  return { ok: true }
}
