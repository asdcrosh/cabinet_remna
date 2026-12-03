import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  paymentFindFirst: vi.fn(),
  paymentUpdate: vi.fn(),
  promoFindUnique: vi.fn(),
  planFindUnique: vi.fn(),
  validatePromo: vi.fn(),
  eventCreate: vi.fn(),
  eventFind: vi.fn(),
  eventUpdate: vi.fn(),
  eventDelete: vi.fn(),
  cheapest: vi.fn(),
  createTicket: vi.fn(),
  paymentFindMany: vi.fn(),
  paymentUpdateMany: vi.fn(),
  getPayingStatus: vi.fn(),
  notifyReminder: vi.fn(),
  logWarn: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    payment: {
      findFirst: mocks.paymentFindFirst,
      update: mocks.paymentUpdate,
      findMany: mocks.paymentFindMany,
      updateMany: mocks.paymentUpdateMany,
    },
    promoCode: { findUnique: mocks.promoFindUnique },
    plan: { findUnique: mocks.planFindUnique },
    paymentEvent: {
      create: mocks.eventCreate, findUnique: mocks.eventFind, update: mocks.eventUpdate, delete: mocks.eventDelete,
    },
  },
}))
vi.mock('@/lib/plan-monthly-price', () => ({ cheapestMonthlyPlan: mocks.cheapest }))
vi.mock('@/lib/miniapp/support-bot', () => ({ createTicketFromBot: mocks.createTicket }))
vi.mock('@/lib/paying-user', () => ({ getPayingStatus: mocks.getPayingStatus }))
vi.mock('@/lib/logger', () => ({ logWarn: mocks.logWarn }))
vi.mock('@/lib/notifications', () => ({ notifyAbandonedCheckoutReminder: mocks.notifyReminder }))
vi.mock('@/lib/app-url', () => ({ getAppUrl: () => 'https://app.test' }))
vi.mock('@/lib/promo-codes', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/promo-codes')>()),
  validatePromoCodeForPlan: mocks.validatePromo,
}))

import { PromoCodeError } from '@/lib/promo-codes'
import {
  abandonReasonReply,
  ABANDON_REASON_CODES,
  buildRetryUrls,
  findOwnAbandonedPayment,
  isAbandonableCheckout,
  parseAbandonReasonCode,
  reconcileAbandonedCheckoutReminders,
  recordAbandonReason,
  resolveRetryOrder,
} from './abandoned-checkout'

const manual = { purchaseType: 'SUBSCRIPTION', origin: 'MANUAL', amountKopecks: 19900 }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.planFindUnique.mockResolvedValue({ id: 'plan-1', priceKopecks: 19900, promoCodesEnabled: true })
})

describe('isAbandonableCheckout', () => {
  it('accepts a manual plan payment', () => {
    expect(isAbandonableCheckout(manual)).toBe(true)
  })
  it('rejects auto-renewal, add-ons and zero amount', () => {
    expect(isAbandonableCheckout({ ...manual, origin: 'AUTO_RENEWAL' })).toBe(false)
    expect(isAbandonableCheckout({ ...manual, purchaseType: 'WHITELIST_ADDON' })).toBe(false)
    expect(isAbandonableCheckout({ ...manual, purchaseType: 'DEVICE_LIMIT_ADDON' })).toBe(false)
    expect(isAbandonableCheckout({ ...manual, amountKopecks: 0 })).toBe(false)
  })
})

describe('abandon reason codes', () => {
  it('round-trips all reasons and keeps codes short', () => {
    for (const [reason, code] of Object.entries(ABANDON_REASON_CODES)) {
      expect(parseAbandonReasonCode(code)).toBe(reason)
    }
    expect(Object.values(ABANDON_REASON_CODES)).toEqual(['exp', 'method', 'error', 'no'])
  })
  it('returns null for garbage', () => {
    expect(parseAbandonReasonCode('zzz')).toBeNull()
    expect(parseAbandonReasonCode('')).toBeNull()
    expect(parseAbandonReasonCode('EXPENSIVE')).toBeNull()
  })
})

describe('findOwnAbandonedPayment / recordAbandonReason', () => {
  it('queries only own canceled payments', async () => {
    mocks.paymentFindFirst.mockResolvedValue({ id: 'p1', ...manual })
    await expect(findOwnAbandonedPayment('u1', 'p1')).resolves.toMatchObject({ id: 'p1' })
    expect(mocks.paymentFindFirst).toHaveBeenCalledWith({ where: { id: 'p1', userId: 'u1', status: 'CANCELED' } })
  })

  it('returns null for a non-abandonable payment', async () => {
    mocks.paymentFindFirst.mockResolvedValue({ id: 'p1', ...manual, origin: 'AUTO_RENEWAL' })
    await expect(findOwnAbandonedPayment('u1', 'p1')).resolves.toBeNull()
  })

  it('NOT_FOUND for foreign or not canceled payment', async () => {
    mocks.paymentFindFirst.mockResolvedValue(null)
    await expect(recordAbandonReason({ userId: 'u1', paymentId: 'p1', reason: 'EXPENSIVE' }))
      .resolves.toEqual({ ok: false, error: 'NOT_FOUND' })
    expect(mocks.paymentUpdate).not.toHaveBeenCalled()
  })

  it('writes reason and time for own payment', async () => {
    mocks.paymentFindFirst.mockResolvedValue({ id: 'p1', ...manual })
    const now = new Date('2026-12-03T10:00:00.000Z')
    await expect(recordAbandonReason({ userId: 'u1', paymentId: 'p1', reason: 'NO_METHOD' }, now))
      .resolves.toEqual({ ok: true })
    expect(mocks.paymentUpdate).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { abandonReason: 'NO_METHOD', abandonReasonAt: now },
    })
  })
})

describe('resolveRetryOrder', () => {
  const base = { userId: 'u1', planId: 'plan-1', deviceLimit: 3, promoCodeId: null, promoCodeSnapshot: null, addonSnapshot: null }

  it('keeps a valid promo code from the snapshot', async () => {
    mocks.validatePromo.mockResolvedValue({})
    await expect(resolveRetryOrder({ ...base, promoCodeId: 'pc1', promoCodeSnapshot: { code: 'save10' } }))
      .resolves.toEqual({ planId: 'plan-1', deviceLimit: 3, whitelistAddon: false, promoCode: 'SAVE10' })
    expect(mocks.validatePromo).toHaveBeenCalledWith(expect.objectContaining({ code: 'SAVE10', userId: 'u1' }))
  })

  it('drops a used or expired promo code without error', async () => {
    mocks.validatePromo.mockRejectedValue(new PromoCodeError('used', 409, 'PROMO_USER_LIMIT_REACHED'))
    const order = await resolveRetryOrder({ ...base, promoCodeSnapshot: { code: 'SAVE10' } })
    expect(order.promoCode).toBeNull()
  })

  it('rethrows unexpected errors', async () => {
    mocks.validatePromo.mockRejectedValue(new Error('db down'))
    await expect(resolveRetryOrder({ ...base, promoCodeSnapshot: { code: 'SAVE10' } })).rejects.toThrow('db down')
  })

  it('reads the code from the PromoCode row when there is no snapshot', async () => {
    mocks.promoFindUnique.mockResolvedValue({ code: 'ROW1' })
    mocks.validatePromo.mockResolvedValue({})
    const order = await resolveRetryOrder({ ...base, promoCodeId: 'pc1' })
    expect(order.promoCode).toBe('ROW1')
  })

  it('has no promo and no validation when the payment had none', async () => {
    const order = await resolveRetryOrder(base)
    expect(order.promoCode).toBeNull()
    expect(mocks.validatePromo).not.toHaveBeenCalled()
  })

  it('detects the bundled whitelist add-on', async () => {
    const order = await resolveRetryOrder({
      ...base,
      addonSnapshot: { type: 'WHITELIST_ADDON_BUNDLE', name: 'WL', planId: 'plan-1', priceKopecks: 5000, internalSquads: ['s1'] },
    })
    expect(order.whitelistAddon).toBe(true)
  })
})

describe('buildRetryUrls', () => {
  it('builds exact links with all options', () => {
    expect(buildRetryUrls({ planId: 'plan-1', deviceLimit: 3, whitelistAddon: true, promoCode: 'SAVE10' })).toEqual({
      web: 'https://app.test/dashboard/plans?plan=plan-1&devices=3&checkout=1&promo=SAVE10&whitelistAddon=true',
    })
  })
  it('omits optional parts', () => {
    expect(buildRetryUrls({ planId: 'plan-1', deviceLimit: 2, whitelistAddon: false, promoCode: null })).toEqual({
      web: 'https://app.test/dashboard/plans?plan=plan-1&devices=2&checkout=1',
    })
  })
})

describe('abandonReasonReply', () => {
  const payment = {
    ...manual, id: 'pay-1', userId: 'u1', planId: 'plan-1', deviceLimit: 3, amountKopecks: 99000,
    abandonedAt: new Date('2026-12-03T15:00:00Z'), createdAt: new Date('2026-12-03T14:50:00Z'),
  }
  const input = (reason: Parameters<typeof abandonReasonReply>[0]['reason']) => ({ userId: 'u1', paymentId: 'pay-1', reason })

  beforeEach(() => {
    mocks.paymentFindFirst.mockResolvedValue(payment)
    mocks.paymentUpdate.mockResolvedValue({})
    mocks.planFindUnique.mockResolvedValue({ id: 'plan-1', name: 'Годовой' })
    mocks.cheapest.mockResolvedValue({ planId: 'plan-9', name: 'Базовый', monthlyRubles: 199 })
    mocks.eventCreate.mockResolvedValue({ id: 'ev-1' })
    mocks.eventUpdate.mockResolvedValue({})
    mocks.createTicket.mockResolvedValue({ ok: true, ticketId: 'ticket-1' })
  })

  it('records the reason and offers the cheapest plan for EXPENSIVE', async () => {
    const reply = await abandonReasonReply(input('EXPENSIVE'))
    expect(mocks.paymentUpdate).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'pay-1' }, data: expect.objectContaining({ abandonReason: 'EXPENSIVE' }),
    }))
    expect(mocks.cheapest).toHaveBeenCalledWith('u1')
    expect(reply).toMatchObject({
      ok: true,
      text: 'Выгоднее всего — «Базовый»: 199 ₽/мес.',
      cheapest: { planId: 'plan-9', name: 'Базовый', monthlyRubles: 199 },
    })
  })

  it('answers NO_METHOD with the payment methods text', async () => {
    const reply = await abandonReasonReply(input('NO_METHOD'))
    expect(reply).toMatchObject({
      ok: true,
      text: 'Через ЮKassa можно оплатить картой, SberPay, через СБП и ЮMoney. Если ничего не подходит — напишите нам, подберём способ.',
    })
    expect(mocks.createTicket).not.toHaveBeenCalled()
  })

  it('thanks the user for CHANGED_MIND', async () => {
    const reply = await abandonReasonReply(input('CHANGED_MIND'))
    expect(reply).toMatchObject({ ok: true, text: 'Спасибо, что ответили. Больше не напомним об этом заказе.' })
    expect(mocks.paymentUpdate).toHaveBeenCalled()
  })

  it('creates one payment ticket for PAYMENT_ERROR with the exact text', async () => {
    const reply = await abandonReasonReply(input('PAYMENT_ERROR'))
    expect(mocks.eventCreate).toHaveBeenCalledWith({ data: expect.objectContaining({
      paymentId: 'pay-1', dedupeKey: 'pay-1:abandon-ticket',
    }) })
    expect(mocks.createTicket).toHaveBeenCalledTimes(1)
    const [userId, category, text, attachment, options] = mocks.createTicket.mock.calls[0]!
    expect(userId).toBe('u1')
    expect(category).toBe('payment')
    expect(attachment).toBeNull()
    expect(options).toEqual({ skipRateLimit: true })
    expect(text).toBe('Ошибка при оплате. Тариф: Годовой, устройств: 3, сумма: 990 ₽, время: 3 декабря, 18:00 (МСК), платёж: pay-1.')
    expect(mocks.eventUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ details: { ticketId: 'ticket-1' } }) }))
    expect(reply).toMatchObject({ ok: true, text: 'Создали обращение, поддержка ответит здесь.', ticketId: 'ticket-1' })
  })

  it('does not create a second ticket on a repeated tap', async () => {
    mocks.eventCreate.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))
    mocks.eventFind.mockResolvedValue({ details: { ticketId: 'ticket-1' } })
    const reply = await abandonReasonReply(input('PAYMENT_ERROR'))
    expect(mocks.createTicket).not.toHaveBeenCalled()
    expect(reply).toMatchObject({ ok: true, ticketId: 'ticket-1', text: 'Создали обращение, поддержка ответит здесь.' })
  })

  it('releases the claim when the ticket cannot be created', async () => {
    mocks.createTicket.mockResolvedValue({ ok: false, error: 'x' })
    const reply = await abandonReasonReply(input('PAYMENT_ERROR'))
    expect(mocks.eventDelete).toHaveBeenCalledWith({ where: { dedupeKey: 'pay-1:abandon-ticket' } })
    expect(reply).toMatchObject({ ok: true })
    expect((reply as { ticketId?: string }).ticketId).toBeUndefined()
  })

  it('returns NOT_FOUND and writes nothing for a foreign payment', async () => {
    mocks.paymentFindFirst.mockResolvedValue(null)
    for (const reason of ['EXPENSIVE', 'NO_METHOD', 'PAYMENT_ERROR', 'CHANGED_MIND'] as const) {
      await expect(abandonReasonReply(input(reason))).resolves.toEqual({ ok: false, error: 'NOT_FOUND' })
    }
    expect(mocks.paymentUpdate).not.toHaveBeenCalled()
    expect(mocks.eventCreate).not.toHaveBeenCalled()
    expect(mocks.createTicket).not.toHaveBeenCalled()
  })
})

describe('reconcileAbandonedCheckoutReminders', () => {
  const now = new Date('2026-12-03T12:00:00.000Z')
  const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3600_000)

  type Row = {
    id: string
    userId: string
    status: string
    amountKopecks: number
    abandonedAt: Date | null
    abandonReason: string | null
    abandonReasonAt: Date | null
    abandonReminderSentAt: Date | null
    updatedAt: Date
    createdAt: Date
    paidAt: Date | null
    purchaseType: string
    origin: string
  }
  let rows: Row[]

  const row = (id: string, patch: Partial<Row> = {}): Row => ({
    id,
    userId: 'u1',
    status: 'CANCELED',
    amountKopecks: 19900,
    abandonedAt: hoursAgo(25),
    abandonReason: null,
    abandonReasonAt: null,
    abandonReminderSentAt: null,
    updatedAt: hoursAgo(25),
    createdAt: hoursAgo(26),
    paidAt: null,
    purchaseType: 'SUBSCRIPTION',
    origin: 'MANUAL',
    ...patch,
  })

  type Where = Record<string, any>
  const matchesCandidate = (r: Row, where: Where) =>
    r.status === where.status
    && r.purchaseType === where.purchaseType
    && r.origin === where.origin
    && r.amountKopecks > where.amountKopecks.gt
    && r.abandonReason === where.abandonReason
    && r.abandonReminderSentAt === where.abandonReminderSentAt
    && r.abandonedAt !== null
    && r.abandonedAt > where.abandonedAt.gt
    && r.abandonedAt <= where.abandonedAt.lte
    && (!where.id || r.id > where.id.gt)

  beforeEach(() => {
    rows = []
    mocks.paymentFindMany.mockImplementation(async ({ where, take }: { where: Where; take: number }) =>
      rows.filter((r) => matchesCandidate(r, where)).sort((a, b) => a.id.localeCompare(b.id)).slice(0, take)
        .map((r) => ({
          ...r,
          planId: 'plan-1',
          deviceLimit: 3,
          promoCodeId: null,
          promoCodeSnapshot: null,
          addonSnapshot: null,
          user: { id: r.userId, name: 'Анна' },
          plan: { name: 'Стандарт' },
        })))
    mocks.paymentFindFirst.mockImplementation(async ({ where }: { where: Where }) => {
      const others = rows.filter((r) => r.userId === where.userId)
      if ('abandonedAt' in where.OR[0]) {
        return others.find((r) => where.OR.some((clause: Where) => {
          if (clause.abandonedAt) return r.abandonedAt !== null && r.abandonedAt > clause.abandonedAt.gt
          if (clause.abandonReasonAt) return r.abandonReasonAt !== null && r.abandonReasonAt >= clause.abandonReasonAt.gte
          return r.abandonReminderSentAt !== null && r.abandonReminderSentAt >= clause.abandonReminderSentAt.gte
        })) ?? null
      }
      return others.find((r) => where.OR.some((clause: Where) => {
        if (clause.status === 'PENDING') return r.status === 'PENDING' && r.createdAt > clause.createdAt.gt
        if (r.status !== 'SUCCEEDED' || r.amountKopecks <= 0) return false
        return clause.paidAt
          ? r.paidAt !== null && r.paidAt > clause.paidAt.gt
          : r.paidAt === null && r.createdAt > clause.createdAt.gt
      })) ?? null
    })
    mocks.paymentUpdateMany.mockImplementation(async ({ where, data }: { where: Where; data: Partial<Row> }) => {
      const ids: string[] = where.id.in ?? [where.id]
      const hit = rows.filter((r) => ids.includes(r.id) && r.abandonReminderSentAt === where.abandonReminderSentAt)
      for (const r of hit) Object.assign(r, data)
      return { count: hit.length }
    })
    mocks.getPayingStatus.mockResolvedValue({ paying: false })
    mocks.notifyReminder.mockResolvedValue({ telegram: 'sent', email: 'skipped' })
  })

  it('does not remind 23h after abandonment', async () => {
    rows = [row('p1', { abandonedAt: hoursAgo(23) })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 0 })
    expect(mocks.notifyReminder).not.toHaveBeenCalled()
  })

  it('reminds 25h after abandonment and stamps the payment', async () => {
    rows = [row('p1')]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 1 })
    expect(mocks.notifyReminder).toHaveBeenCalledTimes(1)
    expect(mocks.notifyReminder.mock.calls[0]?.[0]).toMatchObject({ id: 'p1' })
    expect(rows[0]?.abandonReminderSentAt).toEqual(now)
  })

  it('does not remind 31h after abandonment', async () => {
    rows = [row('p1', { abandonedAt: hoursAgo(31) })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 0 })
  })

  it('uses abandonedAt rather than updatedAt for the window', async () => {
    rows = [row('p1', { updatedAt: hoursAgo(1) })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 1 })
  })

  it('skips payments with an answered reason, an earlier reminder, or not abandoned yet', async () => {
    rows = [
      row('p1', { abandonReason: 'EXPENSIVE' }),
      row('p2', { userId: 'u2', abandonReminderSentAt: hoursAgo(1) }),
      row('p3', { userId: 'u3', abandonedAt: null }),
    ]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 0 })
  })

  it('skips when a plan payment succeeded after the cancel', async () => {
    rows = [row('p1'), row('p2', { status: 'SUCCEEDED', abandonedAt: null, paidAt: hoursAgo(10) })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 0 })
  })

  it('skips on a success without paidAt created after the cancel', async () => {
    rows = [row('p1'), row('p2', { status: 'SUCCEEDED', abandonedAt: null, createdAt: hoursAgo(10) })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 0 })
  })

  it('ignores a success that happened before the cancel', async () => {
    rows = [row('p1'), row('p2', { status: 'SUCCEEDED', abandonedAt: null, paidAt: hoursAgo(60), createdAt: hoursAgo(61), updatedAt: hoursAgo(60) })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 1 })
  })

  it('an old success whose row was touched after the cancel does not suppress the reminder', async () => {
    rows = [row('p1'), row('p2', {
      status: 'SUCCEEDED', abandonedAt: null, paidAt: hoursAgo(60), createdAt: hoursAgo(61), updatedAt: hoursAgo(2),
    })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 1 })
  })

  it('skips when the user has a pending payment', async () => {
    rows = [row('p1'), row('p2', { status: 'PENDING', abandonedAt: null, createdAt: hoursAgo(5) })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 0 })
  })

  it('a stuck pending payment created before the abandonment does not suppress the reminder', async () => {
    rows = [row('p1'), row('p2', { status: 'PENDING', abandonedAt: null, createdAt: hoursAgo(100) })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 1 })
  })

  it('does not remind about an older order when the user answered on a newer one', async () => {
    rows = [
      row('p1', { abandonedAt: hoursAgo(25) }),
      row('p2', { abandonedAt: hoursAgo(24 - 1), abandonReason: 'CHANGED_MIND', abandonReasonAt: hoursAgo(20) }),
    ]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 0 })
    expect(mocks.notifyReminder).not.toHaveBeenCalled()
  })

  it('does not remind about an older order when a newer order was abandoned', async () => {
    rows = [row('p1', { abandonedAt: hoursAgo(25) }), row('p2', { abandonedAt: hoursAgo(5) })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 0 })
  })

  it('sends exactly one reminder across both windows when the second order stays unanswered', async () => {
    rows = [row('p1', { abandonedAt: hoursAgo(25) }), row('p2', { abandonedAt: hoursAgo(1) })]
    await reconcileAbandonedCheckoutReminders({ now })
    const later = new Date(now.getTime() + 24 * 3600_000)
    await reconcileAbandonedCheckoutReminders({ now: later })
    expect(mocks.notifyReminder).toHaveBeenCalledTimes(1)
    expect(mocks.notifyReminder.mock.calls[0]?.[0]).toMatchObject({ id: 'p2' })
  })

  it('one reminder per episode: a reminder sent after the candidate was abandoned blocks it', async () => {
    rows = [row('p1', { abandonedAt: hoursAgo(25) }), row('p0', { abandonedAt: hoursAgo(80), abandonReminderSentAt: hoursAgo(10) })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 0 })
  })

  it('a reminder from an earlier episode does not block a new abandonment', async () => {
    rows = [row('p1', { abandonedAt: hoursAgo(25) }), row('p0', { abandonedAt: hoursAgo(120), abandonReminderSentAt: hoursAgo(96) })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 1 })
  })

  it('skips an actively paying user', async () => {
    rows = [row('p1')]
    mocks.getPayingStatus.mockResolvedValue({ paying: true })
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 0 })
    expect(mocks.getPayingStatus).toHaveBeenCalledWith('u1', now)
  })

  it('skips when another reminder went out to the user within 24h', async () => {
    rows = [row('p1'), row('p0', { abandonedAt: hoursAgo(40), abandonReminderSentAt: hoursAgo(10) })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 0 })
  })

  it('sends one reminder for the newest of two abandoned orders and stamps both', async () => {
    rows = [row('p1', { abandonedAt: hoursAgo(29) }), row('p2', { abandonedAt: hoursAgo(25) })]
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 1 })
    expect(mocks.notifyReminder).toHaveBeenCalledTimes(1)
    expect(mocks.notifyReminder.mock.calls[0]?.[0]).toMatchObject({ id: 'p2' })
    expect(rows.every((r) => r.abandonReminderSentAt?.getTime() === now.getTime())).toBe(true)
  })

  it('does not send a second time on the next tick', async () => {
    rows = [row('p1')]
    await reconcileAbandonedCheckoutReminders({ now })
    await expect(reconcileAbandonedCheckoutReminders({ now: new Date(now.getTime() + 60_000) })).resolves.toEqual({ sent: 0 })
    expect(mocks.notifyReminder).toHaveBeenCalledTimes(1)
  })

  it('does not send when another worker already claimed the payment', async () => {
    rows = [row('p1')]
    mocks.paymentUpdateMany.mockResolvedValueOnce({ count: 0 })
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 0 })
    expect(mocks.notifyReminder).not.toHaveBeenCalled()
  })

  it('keeps the stamp and logs when sending throws, then continues with other users', async () => {
    rows = [row('p1'), row('p2', { userId: 'u2' })]
    mocks.notifyReminder.mockRejectedValueOnce(new Error('boom'))
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 1 })
    expect(rows[0]?.abandonReminderSentAt).toEqual(now)
    expect(mocks.logWarn).toHaveBeenCalledWith('abandoned_checkout.candidate_failed', expect.objectContaining({ userId: 'u1' }))
  })

  it('counts only real deliveries', async () => {
    rows = [row('p1')]
    mocks.notifyReminder.mockResolvedValue({ telegram: 'skipped', email: 'skipped', inApp: 'created' })
    await expect(reconcileAbandonedCheckoutReminders({ now })).resolves.toEqual({ sent: 0 })
  })

  it('pages candidates by cursor', async () => {
    rows = [row('p1', { userId: 'u1' }), row('p2', { userId: 'u2' }), row('p3', { userId: 'u3' })]
    await expect(reconcileAbandonedCheckoutReminders({ now, batchSize: 2 })).resolves.toEqual({ sent: 3 })
  })

  it('stops when asked to', async () => {
    rows = [row('p1')]
    await expect(reconcileAbandonedCheckoutReminders({ now, shouldStop: () => true })).resolves.toEqual({ sent: 0 })
  })
})
