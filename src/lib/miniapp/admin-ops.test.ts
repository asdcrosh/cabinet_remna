import { beforeEach, describe, expect, it, vi } from 'vitest'
import { readPlanPurchaseSnapshot } from '@/lib/plan-purchase'
import { adminScreen } from './admin-ops'

const { db, sync } = vi.hoisted(() => {
  const db = {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    telegramBotDialog: { findUnique: vi.fn(), deleteMany: vi.fn(), upsert: vi.fn() },
    subscription: { findFirst: vi.fn() },
    payment: { create: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    promoCode: { create: vi.fn() }, auditLog: { create: vi.fn() }, $transaction: vi.fn(),
  }
  return { db, sync: vi.fn() }
})
vi.mock('@/lib/prisma', () => ({ prisma: db }))
vi.mock('@/lib/payment-sync', () => ({ syncPaymentProvisioning: sync }))
vi.mock('@/lib/rate-limit', () => ({ rateLimitKey: async () => ({ ok: true }) }))

const actor = { id: 'ops', role: 'ADMIN', telegramId: 123n }
const user = { id: 'target', email: 'A@test.local', telegramId: 992n, telegramUsername: 'ivan' }
const sub = { id: 'active', expireAt: new Date(Date.now() + 86_400_000), deviceLimit: 5,
  plan: { id: 'p', name: 'План', priceKopecks: 7000, deviceLimit: 2, unlimitedDuration: false, durationDays: 30,
    unlimitedDevices: false, activeInternalSquads: [], trafficLimitGb: null } }
const payment = { id: 'order', status: 'PENDING', amountKopecks: 7000, provider: 'YOOKASSA', plan: sub.plan, user }
const dialog = db.telegramBotDialog

beforeEach(() => {
  vi.resetAllMocks()
  db.user.findUnique.mockImplementation(({ where }) => where.id === user.id ? user : actor)
  db.subscription.findFirst.mockResolvedValue(sub)
  db.payment.findUnique.mockResolvedValue(payment)
  db.payment.create.mockResolvedValue({ id: 'bonus' })
  db.promoCode.create.mockImplementation(({ data }) => ({ ...data, id: 'promo' }))
  db.$transaction.mockImplementation(fn => fn(db))
  dialog.deleteMany.mockResolvedValue({ count: 1 })
})

async function request(command: string) {
  const html = await adminScreen(123, command)
  const nonce = html.match(/avp:ops:ok:([a-f0-9]{24})/)?.[1]
  expect(nonce).toBeTruthy()
  const data = dialog.upsert.mock.calls.at(-1)?.[0].create
  dialog.findUnique.mockResolvedValue({ ...data, updatedAt: new Date() })
  return `ok:${nonce}`
}

describe('управление в чате', () => {
  it.each(['MODERATOR', 'USER'])('закрывает чтение и запись для %s', async role => {
    db.user.findUnique.mockResolvedValue({ ...actor, role })
    for (const command of ['user:target', 'issues', 'find', 'promo20:target', 'watch', 'report', 'ok:fake']) {
      expect(await adminScreen(123, command, 'ivan')).toContain('avp:home')
    }
    expect(db.user.findMany).not.toHaveBeenCalled()
    expect(db.payment.findMany).not.toHaveBeenCalled()
    expect(dialog.upsert).not.toHaveBeenCalled()
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('показывает совпадения без раскрытия email и внедрения разметки', async () => {
    db.user.findMany.mockResolvedValue([user, { ...user, id: 'other', telegramUsername: '<b>' }])
    const html = await adminScreen(123, 'find', '@ivan')
    expect(html).toContain('avp:ops:user:target')
    expect(html).toContain('&lt;b&gt;')
    expect(html).not.toContain(user.email)
    expect(db.user.findMany.mock.calls[0]?.[0].where.OR[0].telegramUsername.equals).toBe('ivan')
  })

  it('ставит дни в очередь однократно, сохраняя лимит устройств', async () => {
    const ok = await request('days3:target')
    expect(db.payment.create).not.toHaveBeenCalled()
    dialog.deleteMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })
    await Promise.all([adminScreen(123, ok), adminScreen(123, ok)])
    expect(db.payment.create).toHaveBeenCalledTimes(1)
    const data = db.payment.create.mock.calls[0]?.[0].data
    expect(readPlanPurchaseSnapshot(data.planSnapshot)).toMatchObject({ durationDays: 3, selectedDeviceLimit: 5 })
    expect(data).toMatchObject({ userId: 'target', amountKopecks: 0, provisioningJob: { create: { status: 'PENDING' } } })
    expect(db.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ actorId: 'ops', targetId: 'target' }) })
  })

  it('не продлевает изменённую или бессрочную подписку', async () => {
    const ok = await request('days7:target')
    db.subscription.findFirst.mockResolvedValue({ ...sub, id: 'other' })
    expect(await adminScreen(123, ok)).toContain('устарело')
    db.subscription.findFirst.mockResolvedValue({ ...sub, plan: { ...sub.plan, unlimitedDuration: true } })
    expect(await adminScreen(123, 'days7:target')).not.toContain('ops:ok:')
    expect(db.payment.create).not.toHaveBeenCalled()
  })

  it('не принимает просроченное или подменённое подтверждение', async () => {
    const ok = await request('promo10:target')
    expect(await adminScreen(123, `ok:${'0'.repeat(24)}`)).toContain('устарело')
    dialog.findUnique.mockResolvedValue({ ...dialog.upsert.mock.calls[0]?.[0].create, updatedAt: new Date(0) })
    expect(await adminScreen(123, ok)).toContain('устарело')
    expect(db.promoCode.create).not.toHaveBeenCalled()
  })

  it('привязывает скидку к одному клиенту на одну оплату', async () => {
    const ok = await request('promo20:target')
    expect(await adminScreen(123, ok)).toContain('Промокод VP')
    expect(db.promoCode.create.mock.calls[0]?.[0].data).toMatchObject({
      audience: 'PERSONAL', allowedEmails: ['a@test.local'], maxUses: 1, discountPercent: 20,
    })
  })

  it('сверяет заказ через штатный сервис без принудительной отмены', async () => {
    const ok = await request('sync:order')
    expect(sync).not.toHaveBeenCalled()
    sync.mockResolvedValue({ status: 'pending' })
    expect(await adminScreen(123, ok)).toContain('ещё не подтвердил')
    expect(sync).toHaveBeenCalledWith({ userId: 'target', paymentId: 'order' })
  })

  it('не предлагает ручную выдачу неподтверждённых Stars и не проверяет возврат', async () => {
    db.payment.findUnique.mockResolvedValueOnce({ ...payment, provider: 'TELEGRAM_STARS' })
    expect(await adminScreen(123, 'sync:order')).not.toContain('ops:ok:')
    const ok = await request('sync:order')
    db.payment.findUnique.mockResolvedValue({ ...payment, status: 'REFUNDED' })
    await adminScreen(123, ok)
    expect(sync).not.toHaveBeenCalled()
  })
})
