import { beforeEach, expect, it, vi } from 'vitest'
import { adminReport, enqueueAdminDailyReport, reportStart } from './admin-daily-report'

const { db, notify } = vi.hoisted(() => ({
  db: { payment: { groupBy: vi.fn() }, user: { count: vi.fn() }, $queryRaw: vi.fn(), adminNotification: { findUnique: vi.fn() } },
  notify: vi.fn(),
}))
vi.mock('./prisma', () => ({ prisma: db }))
vi.mock('./admin-notifications', () => ({ createAdminNotification: notify }))
vi.mock('./admin-telegram-notifications', () => ({ adminTelegramConfigured: () => true }))

beforeEach(() => {
  vi.resetAllMocks()
  db.payment.groupBy.mockResolvedValue([
    { provider: 'YOOKASSA', _count: 2, _sum: { amountKopecks: 32500 } },
    { provider: 'TELEGRAM_STARS', _count: 1, _sum: { amountKopecks: 6000, starsAmount: 50 } },
  ])
  db.user.count.mockResolvedValue(7)
  db.$queryRaw.mockResolvedValue([{ total: 1 }])
})

it('считает сутки по Москве и разделяет рубли и Stars', async () => {
  const start = reportStart(new Date('2026-12-13T21:00:00Z'))
  const summary = await adminReport(start)
  expect(summary.title).toContain('14.12.2026')
  expect(summary.rows.map(row => row[1])).toEqual(['325 ₽', '50 ⭐', '3', '7', '1'])
  expect(db.payment.groupBy.mock.calls[0]?.[0].where).toEqual({ status: 'SUCCEEDED', amountKopecks: { gt: 0 },
    paidAt: { gte: start, lt: new Date('2026-12-14T21:00:00Z') } })
})

it('ставит вчерашний отчёт в очередь с 09:00 один раз, скрывает выручку в общей ленте', async () => {
  await enqueueAdminDailyReport(new Date('2026-12-14T05:59:59Z'))
  expect(notify).not.toHaveBeenCalled()
  await enqueueAdminDailyReport(new Date('2026-12-14T06:00:00Z'))
  db.adminNotification.findUnique.mockResolvedValue({ id: 'existing' })
  await enqueueAdminDailyReport(new Date('2026-12-14T19:00:00Z'))
  expect(notify).toHaveBeenCalledTimes(1)
  const data = notify.mock.calls[0]?.[0]
  expect(data.telegram.text).toContain('13.12.2026')
  expect(data.telegram.text).toContain('325 ₽')
  expect(data.body).not.toContain('325')
  expect(data.dedupeKey).toBe(db.adminNotification.findUnique.mock.calls[1]?.[0].where.dedupeKey)
})
