import type { CheckoutAbandonReason, Prisma } from '@prisma/client'
import { getAppUrl } from '@/lib/app-url'
import { logWarn } from '@/lib/logger'
import { getPayingStatus } from '@/lib/paying-user'
import { cheapestMonthlyPlan } from '@/lib/plan-monthly-price'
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

const moscowDay = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'Europe/Moscow' })
const moscowTime = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Moscow',
})

// «3 декабря, 18:00» по Москве.
function formatMoscowDateTime(value: Date) {
  return `${moscowDay.format(value)}, ${moscowTime.format(value)}`
}

const TICKET_REPLY = 'Создали обращение, поддержка ответит здесь.'
const TICKET_DEDUPE = 'abandon-ticket'

function isUniqueViolation(error: unknown) {
  return typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
}

function readTicketId(details: Prisma.JsonValue | null | undefined) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined
  return typeof details.ticketId === 'string' ? details.ticketId : undefined
}

// Одно обращение на платёж: сначала занимаем уникальный ключ события, затем создаём обращение.
// Двойное нажатие упрётся в ключ и вернёт уже созданное обращение.
async function ensureAbandonTicket(payment: NonNullable<Awaited<ReturnType<typeof findOwnAbandonedPayment>>>) {
  const dedupeKey = `${payment.id}:${TICKET_DEDUPE}`
  try {
    await prisma.paymentEvent.create({
      data: {
        paymentId: payment.id,
        stage: 'NOTIFICATION',
        status: 'INFO',
        source: 'abandoned-checkout',
        message: 'Обращение по брошенной оплате',
        dedupeKey,
      },
    })
  } catch (error) {
    if (!isUniqueViolation(error)) throw error
    const existing = await prisma.paymentEvent.findUnique({ where: { dedupeKey }, select: { details: true } })
    return readTicketId(existing?.details)
  }

  const plan = await prisma.plan.findUnique({ where: { id: payment.planId }, select: { name: true } })
  const rubles = Math.round(payment.amountKopecks / 100).toLocaleString('ru-RU')
  const text = `Ошибка при оплате. Тариф: ${plan?.name ?? 'не указан'}, устройств: ${payment.deviceLimit ?? 'по тарифу'}, `
    + `сумма: ${rubles} ₽, время: ${formatMoscowDateTime(payment.abandonedAt ?? payment.createdAt)} (МСК), платёж: ${payment.id}.`
  // Динамический импорт: support-bot тянет notifications, а те — этот модуль.
  const { createTicketFromBot } = await import('@/lib/miniapp/support-bot')
  try {
    const result = await createTicketFromBot(payment.userId, 'payment', text, null, { skipRateLimit: true })
    if (!result.ok || !result.ticketId) throw new Error(result.ok ? 'no ticket id' : result.error)
    await prisma.paymentEvent.update({ where: { dedupeKey }, data: { details: { ticketId: result.ticketId } } })
    return result.ticketId
  } catch {
    // Освобождаем ключ, чтобы можно было попробовать ещё раз.
    try {
      await prisma.paymentEvent.delete({ where: { dedupeKey } })
    } catch {
      // Ключ останется — повторное нажатие просто не создаст обращение.
    }
    return undefined
  }
}

export type AbandonReasonReply =
  | { ok: false; error: 'NOT_FOUND' }
  | {
    ok: true
    text: string
    ticketId?: string
    cheapest?: { planId: string; name: string; monthlyRubles: number }
  }

// Общий ответ на «Что помешало?» для бота и сайта: записывает причину и возвращает текст ответа.
export async function abandonReasonReply(
  input: { userId: string; paymentId: string; reason: CheckoutAbandonReason },
  now = new Date()
): Promise<AbandonReasonReply> {
  const recorded = await recordAbandonReason(input, now)
  if (!recorded.ok) return recorded

  if (input.reason === 'EXPENSIVE') {
    const cheapest = await cheapestMonthlyPlan(input.userId)
    if (!cheapest) return { ok: true, text: 'Посмотрите актуальные тарифы — есть варианты на разный срок.' }
    return { ok: true, text: `Выгоднее всего — «${cheapest.name}»: ${cheapest.monthlyRubles} ₽/мес.`, cheapest }
  }
  if (input.reason === 'NO_METHOD') {
    return {
      ok: true,
      text: 'Через ЮKassa можно оплатить картой, SberPay, через СБП и ЮMoney. Если ничего не подходит — напишите нам, подберём способ.',
    }
  }
  if (input.reason === 'PAYMENT_ERROR') {
    const payment = await findOwnAbandonedPayment(input.userId, input.paymentId)
    const ticketId = payment ? await ensureAbandonTicket(payment) : undefined
    return ticketId
      ? { ok: true, text: TICKET_REPLY, ticketId }
      : { ok: true, text: 'Не удалось создать обращение. Напишите нам в поддержку — разберёмся.' }
  }
  return { ok: true, text: 'Спасибо, что ответили. Больше не напомним об этом заказе.' }
}

const HOUR_MS = 60 * 60 * 1000
const REMINDER_AFTER_MS = 24 * HOUR_MS
// При простое воркера напоминание старше этого срока уже не шлём.
const REMINDER_UNTIL_MS = 30 * HOUR_MS

async function loadReminderCandidates(now: Date, batchSize: number, shouldStop: () => boolean) {
  const candidates = []
  let cursor: string | undefined
  while (!shouldStop()) {
    const page = await prisma.payment.findMany({
      where: {
        status: 'CANCELED',
        purchaseType: 'SUBSCRIPTION',
        origin: 'MANUAL',
        amountKopecks: { gt: 0 },
        abandonReason: null,
        abandonReminderSentAt: null,
        abandonedAt: {
          gt: new Date(now.getTime() - REMINDER_UNTIL_MS),
          lte: new Date(now.getTime() - REMINDER_AFTER_MS),
        },
        ...(cursor ? { id: { gt: cursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: batchSize,
      include: {
        user: { select: { id: true, name: true } },
        plan: { select: { name: true } },
      },
    })
    candidates.push(...page)
    if (page.length < batchSize) break
    cursor = page[page.length - 1]?.id
  }
  return candidates
}

type ReminderCandidate = Awaited<ReturnType<typeof loadReminderCandidates>>[number]

// Нужно ли пропустить пользователя: заказ вытеснен более новым, уже напоминали, вернулся к оплате или платит сейчас.
async function shouldSkipReminder(payment: ReminderCandidate, now: Date) {
  const abandonedAt = payment.abandonedAt ?? payment.createdAt
  // Более новый брошенный заказ или ответ пользователя вытесняет этот заказ; одно напоминание на эпизод.
  const superseded = await prisma.payment.findFirst({
    where: {
      userId: payment.userId,
      OR: [
        { abandonedAt: { gt: abandonedAt } },
        { abandonReasonAt: { gte: abandonedAt } },
        { abandonReminderSentAt: { gte: abandonedAt } },
      ],
    },
    select: { id: true },
  })
  if (superseded) return true
  const returned = await prisma.payment.findFirst({
    where: {
      userId: payment.userId,
      purchaseType: 'SUBSCRIPTION',
      OR: [
        { status: 'SUCCEEDED', amountKopecks: { gt: 0 }, paidAt: { gt: abandonedAt } },
        { status: 'SUCCEEDED', amountKopecks: { gt: 0 }, paidAt: null, createdAt: { gt: abandonedAt } },
        // Зависший старый PENDING не в счёт: считаем только созданные после отказа.
        { status: 'PENDING', createdAt: { gt: abandonedAt } },
      ],
    },
    select: { id: true },
  })
  if (returned) return true
  return (await getPayingStatus(payment.userId, now)).paying
}

// Одно напоминание на пользователя — по самому свежему брошенному заказу.
export async function reconcileAbandonedCheckoutReminders(options?: {
  now?: Date
  batchSize?: number
  shouldStop?: () => boolean
}) {
  const now = options?.now ?? new Date()
  const batchSize = options?.batchSize ?? 100
  const shouldStop = options?.shouldStop ?? (() => false)

  const candidates = await loadReminderCandidates(now, batchSize, shouldStop)
  const byUser = new Map<string, ReminderCandidate[]>()
  for (const candidate of candidates) {
    byUser.set(candidate.userId, [...(byUser.get(candidate.userId) ?? []), candidate])
  }

  // Динамический импорт: notifications тянет этот модуль (isAbandonableCheckout).
  const { notifyAbandonedCheckoutReminder } = await import('@/lib/notifications')
  let sent = 0
  for (const [userId, items] of byUser) {
    if (shouldStop()) break
    try {
      const newest = items.reduce((a, b) => ((b.abandonedAt?.getTime() ?? 0) > (a.abandonedAt?.getTime() ?? 0) ? b : a))
      if (await shouldSkipReminder(newest, now)) continue
      // Занимаем напоминание до отправки: два воркера не отправят дважды, а сбой отправки не даст дубль.
      const claim = await prisma.payment.updateMany({
        where: { id: newest.id, abandonReminderSentAt: null },
        data: { abandonReminderSentAt: now },
      })
      if (claim.count !== 1) continue
      const older = items.filter((item) => item.id !== newest.id).map((item) => item.id)
      if (older.length > 0) {
        await prisma.payment.updateMany({
          where: { id: { in: older }, abandonReminderSentAt: null },
          data: { abandonReminderSentAt: now },
        })
      }
      const result = await notifyAbandonedCheckoutReminder(newest)
      if (result?.telegram === 'sent' || result?.email === 'sent') sent += 1
    } catch (error) {
      logWarn('abandoned_checkout.candidate_failed', {
        userId,
        message: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return { sent }
}
