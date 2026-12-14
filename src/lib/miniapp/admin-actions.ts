import { createHash, randomBytes } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { isAdminRole } from '@/lib/auth/roles'
import { prisma } from '@/lib/prisma'
import { syncPaymentProvisioning } from '@/lib/payment-sync'
import { buildPlanPurchaseSnapshot, calculatePlanPurchase } from '@/lib/plan-purchase'
import { paymentProviderLabel } from '@/lib/payment-provider-label'
import { setBotDialogState } from './bot-dialog'

export const identity = { id: true, telegramUsername: true, telegramId: true, remnawaveUsername: true } as const
type Identity = Prisma.UserGetPayload<{ select: typeof identity }>

export function clientLabel(user: Identity) {
  const name = user.telegramUsername ? `@${user.telegramUsername}` : user.remnawaveUsername
  return [name?.slice(0, 30), user.telegramId?.toString() ?? user.id].filter(Boolean).join(' · ')
}

export const paymentFields = { id: true, provider: true, providerStatus: true, status: true,
  amountKopecks: true, starsAmount: true, subscriptionProvisionedAt: true, createdAt: true } as const
type Order = Prisma.PaymentGetPayload<{ select: typeof paymentFields }>

export function amount(p: Order) {
  return p.provider === 'TELEGRAM_STARS' ? `${p.starsAmount ?? '—'} ⭐` : `${p.amountKopecks / 100} ₽`
}

export function orderStatus(p: Order) {
  if (p.status === 'SUCCEEDED') return p.subscriptionProvisionedAt ? 'Выдано' : 'Не выдано'
  return { PENDING: 'Ожидает оплаты', REFUNDED: 'Возврат', CANCELED: 'Отменён' }[p.status]
}

export function canSync(p: Order) {
  return p.status === 'SUCCEEDED' ? !p.subscriptionProvisionedAt
    : p.status === 'PENDING' && (p.provider === 'YOOKASSA' || p.provider === 'PLATEGA')
}

const actions = /^(days1|days3|days7|promo10|promo20|sync):([a-zA-Z0-9_-]{1,40})$/
const ttl = 300_000
const expired = 'Подтверждение устарело или уже использовано. Откройте карточку заново.'

async function resolveAction(db: Prisma.TransactionClient, command: string) {
  const match = actions.exec(command)
  if (!match?.[1] || !match[2]) return null
  const [, kind, id] = match
  if (kind === 'sync') {
    const payment = await db.payment.findUnique({ where: { id }, select: { ...paymentFields,
      user: { select: identity }, plan: { select: { name: true } } } })
    if (!payment || !canSync(payment)) return null
    return { type: 'sync' as const, user: payment.user, payment,
      description: `Проверить заказ …${id.slice(-8)} · ${payment.plan.name} · ${paymentProviderLabel(payment.provider, payment.providerStatus)} · ${amount(payment)}. При подтверждённой оплате запустится выдача.` }
  }
  const user = await db.user.findUnique({ where: { id }, select: { ...identity, email: true } })
  if (!user) return null
  if (kind.startsWith('promo')) {
    const percent = Number(kind.slice(5))
    return { type: 'promo' as const, user, percent, description: `Создать личный промокод на скидку ${percent}% · 1 покупка · 30 дней.` }
  }
  const subscription = await db.subscription.findFirst({ where: { userId: id, status: 'ACTIVE', expireAt: { gt: new Date() } },
    orderBy: { expireAt: 'desc' }, include: { plan: true } })
  if (!subscription?.plan || subscription.plan.unlimitedDuration) return null
  const days = Number(kind.slice(4))
  return { type: 'days' as const, user, days, subscription, plan: subscription.plan,
    description: `Добавить дни к тарифу «${subscription.plan.name}» без оплаты · +${days} дн.` }
}

type Action = NonNullable<Awaited<ReturnType<typeof resolveAction>>>
function fingerprint(action: Action) {
  const target = action.type === 'days'
    ? [action.subscription.id, action.subscription.expireAt, action.subscription.deviceLimit, action.plan.id]
    : action.type === 'promo' ? action.user.email : [action.payment.id, action.payment.status]
  return createHash('sha256').update(JSON.stringify([action.user.id, clientLabel(action.user), action.description, target])).digest('hex')
}

export async function prepareAction(actorId: string, command: string) {
  const action = await resolveAction(prisma, command)
  if (!action) return null
  const nonce = randomBytes(12).toString('hex')
  await setBotDialogState(actorId, `admin:confirm:${nonce}`, `${command}:${fingerprint(action)}`)
  return { nonce, userId: action.user.id, client: clientLabel(action.user), description: action.description }
}

export async function confirmAction(actorId: string, telegramId: number, nonce: string): Promise<{ message: string; userId?: string }> {
  if (!/^[a-f0-9]{24}$/.test(nonce)) return { message: expired }
  const result = await prisma.$transaction(async tx => {
    const actor = await tx.user.findUnique({ where: { id: actorId }, select: { role: true, telegramId: true } })
    if (!isAdminRole(actor?.role) || actor?.telegramId !== BigInt(telegramId)) return
    const state = `admin:confirm:${nonce}`
    const dialog = await tx.telegramBotDialog.findUnique({ where: { userId: actorId } })
    if (!dialog?.payload || dialog.state !== state || Date.now() - dialog.updatedAt.getTime() > ttl) return
    const claimed = await tx.telegramBotDialog.deleteMany({ where: { userId: actorId, state, payload: dialog.payload } })
    if (!claimed.count) return
    const command = dialog.payload.slice(0, dialog.payload.lastIndexOf(':'))
    const action = await resolveAction(tx, command)
    if (!action || dialog.payload !== `${command}:${fingerprint(action)}`) return
    const userId = action.user.id
    const audit = { actorId, targetId: userId, message: action.description }
    if (action.type === 'sync') {
      const paymentId = action.payment.id
      await tx.auditLog.create({ data: { ...audit, action: 'PAYMENT_SYNCED', metadata: { source: 'bot', paymentId, stage: 'requested' } } })
      return { userId, paymentId }
    }
    if (action.type === 'promo') {
      const promo = await tx.promoCode.create({ data: {
        code: `VP${randomBytes(6).toString('hex').toUpperCase()}`, discountPercent: action.percent,
        audience: 'PERSONAL', allowedEmails: [action.user.email.toLowerCase()],
        maxUses: 1, maxUsesPerUser: 1, expiresAt: new Date(Date.now() + 30 * 86_400_000),
      } })
      await tx.auditLog.create({ data: { ...audit, action: 'PROMO_CODE_CREATED', metadata: { source: 'bot', promoId: promo.id } } })
      return { userId, message: `Промокод ${promo.code} доступен клиенту в разделе промокодов.` }
    }
    const deviceLimit = action.subscription.deviceLimit ?? action.plan.deviceLimit
    const plan = { ...action.plan, durationDays: action.days, priceKopecks: 0,
      deviceLimit, maxDeviceLimit: deviceLimit, extraDevicePriceKopecks: 0 }
    const payment = await tx.payment.create({ data: {
      userId, planId: plan.id, subscriptionId: action.subscription.id,
      provider: 'LOCAL', providerStatus: 'ADMIN_BONUS', purchaseChannel: 'ADMIN',
      status: 'SUCCEEDED', amountKopecks: 0, deviceLimit, paidAt: new Date(), checkoutKey: `admin-bonus:${nonce}`,
      planSnapshot: { ...buildPlanPurchaseSnapshot(plan, calculatePlanPurchase(plan)),
        bonusBase: action.subscription.expireAt.toISOString(), deviceLimitSelectionConfirmed: false } as Prisma.InputJsonValue,
      provisioningJob: { create: { status: 'PENDING', attempts: 0 } },
    } })
    await tx.auditLog.create({ data: { ...audit, action: 'ADMIN_PLAN_ASSIGNED',
      metadata: { source: 'bot', paymentId: payment.id, days: action.days } } })
    return { userId, message: `Бонус +${action.days} дн. в очереди на выдачу. Статус можно проверить в карточке.` }
  })
  if (!result) return { message: expired }
  if (result.message !== undefined) return { userId: result.userId, message: result.message }
  const { userId, paymentId } = result
  const outcome = await syncPaymentProvisioning({ userId, paymentId })
  await prisma.auditLog.create({ data: { actorId, targetId: userId, action: 'PAYMENT_SYNCED',
    message: 'Результат проверки заказа в боте', metadata: { source: 'bot', paymentId, status: outcome.status } } })
  const messages = {
    succeeded: 'Оплата подтверждена, заказ выдан.', pending: 'Провайдер ещё не подтвердил оплату.',
    canceled: 'Заказ отменён или возвращён.', provisioning_pending: 'Выдача в очереди.',
    missing_external_id: 'У заказа нет номера у провайдера.', not_found: 'Заказ не найден.',
    check_failed: 'Не удалось получить статус у провайдера.', provisioning_failed: 'Оплата найдена. Ошибка выдачи.',
    reversal_failed: 'Не удалось обработать отмену.',
  }
  return { userId, message: messages[outcome.status] }
}
