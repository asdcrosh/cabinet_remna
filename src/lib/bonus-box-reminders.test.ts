import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  userFindMany: vi.fn(),
  attemptCount: vi.fn(),
  deliveryCount: vi.fn(),
  notifyUser: vi.fn(),
  grant: vi.fn(),
  isFeatureEnabled: vi.fn(),
  getBonusBoxConfig: vi.fn(),
  getBonusBoxSettings: vi.fn(),
}))

vi.mock('./prisma', () => ({
  prisma: {
    user: { findMany: mocks.userFindMany },
    bonusBoxAttempt: { count: mocks.attemptCount },
    broadcastDelivery: { count: mocks.deliveryCount },
  },
}))
vi.mock('./notifications', () => ({ notifyUser: mocks.notifyUser }))
vi.mock('./feature-flags', () => ({ isFeatureEnabled: mocks.isFeatureEnabled }))
vi.mock('./app-url', () => ({ getAppUrl: () => 'https://app.test' }))
vi.mock('./logger', () => ({ logInfo: vi.fn(), logWarn: vi.fn(), logError: vi.fn() }))
vi.mock('./bonus-box', () => ({
  grantWeeklyBonusBoxAttempts: mocks.grant,
  getBonusBoxConfig: mocks.getBonusBoxConfig,
  getBonusBoxSettings: mocks.getBonusBoxSettings,
}))

import {
  isWeeklyReminderWindow,
  sendWeeklyBonusBoxReminders,
  weeklyReminderDedupeKey,
} from './bonus-box-reminders'

const FRIDAY_EVENING = new Date('2026-12-11T15:30:00Z')

describe('isWeeklyReminderWindow', () => {
  it('is open from 18:00 Moscow on the weekly day', () => {
    expect(isWeeklyReminderWindow(new Date('2026-12-11T15:00:00Z'), 5)).toBe(true)
  })
  it('is closed before 18:00 Moscow', () => {
    expect(isWeeklyReminderWindow(new Date('2026-12-11T14:59:00Z'), 5)).toBe(false)
  })
  it('is closed on another weekday', () => {
    expect(isWeeklyReminderWindow(new Date('2026-12-10T20:00:00Z'), 5)).toBe(false)
  })
  it('uses the Moscow weekday late in the evening', () => {
    // 21:30 UTC Friday is already Saturday 00:30 in Moscow.
    expect(isWeeklyReminderWindow(new Date('2026-12-11T21:30:00Z'), 5)).toBe(false)
    expect(isWeeklyReminderWindow(new Date('2026-12-11T21:30:00Z'), 6)).toBe(false)
  })
})

describe('weeklyReminderDedupeKey', () => {
  it('uses the weekly bonus date', () => {
    expect(weeklyReminderDedupeKey('u1', FRIDAY_EVENING, 5)).toBe('bonus-weekly:u1:2026-12-11')
  })

  it('gives different users different keys', () => {
    expect(weeklyReminderDedupeKey('u1', FRIDAY_EVENING, 5)).not.toBe(weeklyReminderDedupeKey('u2', FRIDAY_EVENING, 5))
  })
})

describe('sendWeeklyBonusBoxReminders', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.isFeatureEnabled.mockResolvedValue(true)
    mocks.getBonusBoxConfig.mockReturnValue({ enabled: true, weeklyEnabled: true, weeklyDay: 5 })
    mocks.getBonusBoxSettings.mockResolvedValue({ weeklyReminderEnabled: true })
    mocks.userFindMany.mockResolvedValueOnce([{ id: 'u1' }]).mockResolvedValue([])
    mocks.grant.mockResolvedValue({ granted: 0 })
    mocks.attemptCount.mockResolvedValue(1)
    mocks.deliveryCount.mockResolvedValue(0)
    mocks.notifyUser.mockResolvedValue({ telegram: 'sent', email: 'skipped' })
  })

  it('sends once to an active subscriber with an unused spin', async () => {
    const result = await sendWeeklyBonusBoxReminders({ now: FRIDAY_EVENING })

    expect(result).toEqual({ checked: 1, sent: 1, skipped: 0 })
    expect(mocks.grant).toHaveBeenCalledWith('u1')
    expect(mocks.notifyUser).toHaveBeenCalledTimes(1)
    expect(mocks.notifyUser).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u1',
      type: 'BONUS_GRANTED',
      dedupeKey: 'bonus-weekly:u1:2026-12-11',
      title: 'Есть вращение рулетки',
      body: 'Крутите — может выпасть скидка или дополнительное устройство.',
      telegramText: '<b>Есть вращение рулетки</b>\nКрутите — может выпасть скидка или дополнительное устройство.',
      telegramBotButtons: [{ label: '🎰 Крутить', data: 'avp:bonus' }],
      telegramActionUrl: 'https://app.test/dashboard/bonus-box',
      telegramActionLabel: 'Крутить',
      actionHref: '/dashboard/bonus-box',
      actionLabel: 'Крутить',
    }))
    const input = mocks.notifyUser.mock.calls[0]![0]
    expect(input.emailSubject).toBeUndefined()
    expect(input.emailText).toBeUndefined()
  })

  it('does not count a send that notifyUser deduplicated', async () => {
    mocks.notifyUser.mockResolvedValue({ telegram: 'duplicate', email: 'skipped' })
    const result = await sendWeeklyBonusBoxReminders({ now: FRIDAY_EVENING })
    expect(result).toEqual({ checked: 1, sent: 0, skipped: 1 })
  })

  it('selects only subscribers who accept broadcasts', async () => {
    await sendWeeklyBonusBoxReminders({ now: FRIDAY_EVENING })
    const where = mocks.userFindMany.mock.calls[0]![0].where
    expect(where.subscriptions.some).toMatchObject({
      status: { in: ['ACTIVE', 'LIMITED'] },
      expireAt: { gt: FRIDAY_EVENING },
    })
    expect(where.NOT).toEqual({ notificationPreference: { is: { broadcastsEnabled: false } } })
  })

  it('pages candidates by id cursor', async () => {
    mocks.userFindMany.mockReset()
    mocks.userFindMany
      .mockResolvedValueOnce([{ id: 'u1' }, { id: 'u2' }])
      .mockResolvedValueOnce([{ id: 'u3' }])
    const result = await sendWeeklyBonusBoxReminders({ now: FRIDAY_EVENING, batchSize: 2 })
    expect(result.checked).toBe(3)
    expect(mocks.userFindMany.mock.calls[1]![0].where.id).toEqual({ gt: 'u2' })
  })

  it('stops when asked to', async () => {
    const result = await sendWeeklyBonusBoxReminders({ now: FRIDAY_EVENING, shouldStop: () => true })
    expect(result.checked).toBe(0)
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it.each([
    ['outside the window', () => undefined, new Date('2026-12-11T14:00:00Z')],
    ['reminder switched off', () => mocks.getBonusBoxSettings.mockResolvedValue({ weeklyReminderEnabled: false }), FRIDAY_EVENING],
    ['feature off', () => mocks.isFeatureEnabled.mockResolvedValue(false), FRIDAY_EVENING],
    ['weekly disabled', () => mocks.getBonusBoxConfig.mockReturnValue({ enabled: true, weeklyEnabled: false, weeklyDay: 5 }), FRIDAY_EVENING],
  ])('does nothing: %s', async (_name, setup, now) => {
    setup()
    const result = await sendWeeklyBonusBoxReminders({ now })
    expect(result).toEqual({ checked: 0, sent: 0, skipped: 0 })
    expect(mocks.userFindMany).not.toHaveBeenCalled()
    expect(mocks.notifyUser).not.toHaveBeenCalled()
  })

  it('skips a user with no unused unexpired spins', async () => {
    mocks.attemptCount.mockResolvedValue(0)
    const result = await sendWeeklyBonusBoxReminders({ now: FRIDAY_EVENING })
    expect(result).toEqual({ checked: 1, sent: 0, skipped: 1 })
    expect(mocks.notifyUser).not.toHaveBeenCalled()
    expect(mocks.attemptCount.mock.calls[0]![0].where).toMatchObject({
      userId: 'u1',
      usedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: FRIDAY_EVENING } }],
    })
  })

  it('skips a user who got a promo broadcast today (Moscow day)', async () => {
    mocks.deliveryCount.mockResolvedValue(1)
    const result = await sendWeeklyBonusBoxReminders({ now: FRIDAY_EVENING })
    expect(result).toEqual({ checked: 1, sent: 0, skipped: 1 })
    expect(mocks.notifyUser).not.toHaveBeenCalled()
    expect(mocks.deliveryCount.mock.calls[0]![0].where).toMatchObject({
      userId: 'u1',
      status: { not: 'CANCELED' },
      campaign: { service: false },
      // Moscow midnight of 2026-12-11 is 2026-12-10T21:00:00Z.
      createdAt: { gte: new Date('2026-12-10T21:00:00Z') },
    })
  })

  it('continues after one user fails', async () => {
    mocks.userFindMany.mockReset()
    mocks.userFindMany.mockResolvedValueOnce([{ id: 'u1' }, { id: 'u2' }]).mockResolvedValue([])
    mocks.grant.mockRejectedValueOnce(new Error('boom'))
    const result = await sendWeeklyBonusBoxReminders({ now: FRIDAY_EVENING })
    expect(result).toEqual({ checked: 2, sent: 1, skipped: 1 })
  })
})
