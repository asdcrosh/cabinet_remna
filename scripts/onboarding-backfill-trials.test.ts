import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  userFindMany: vi.fn(),
  grantWelcomeTrial: vi.fn(),
  notifyWelcomeTrialReady: vi.fn(),
}))

vi.mock('../src/lib/prisma', () => ({
  prisma: { user: { findMany: mocks.userFindMany }, $disconnect: vi.fn() },
}))
vi.mock('../src/lib/welcome-trial', () => ({
  grantWelcomeTrial: mocks.grantWelcomeTrial,
  notifyWelcomeTrialReady: mocks.notifyWelcomeTrialReady,
}))
vi.mock('../src/lib/logger', () => ({ logInfo: vi.fn(), logError: vi.fn(), logWarn: vi.fn() }))

import { findBackfillCandidates, runBackfill } from './onboarding-backfill-trials'

const now = new Date('2026-12-02T12:00:00Z')

function row(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    email: `${id}@example.com`,
    telegramUsername: null,
    createdAt: new Date('2026-11-20T00:00:00Z'),
    ...extra,
  }
}

describe('findBackfillCandidates', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('filters recent users without subscriptions, payments or redemptions', async () => {
    mocks.userFindMany.mockResolvedValue([row('u1'), row('u2', { telegramUsername: 'ivan' })])

    const result = await findBackfillCandidates(now)

    expect(mocks.userFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        role: 'USER',
        createdAt: { gte: new Date('2026-10-03T12:00:00Z') },
        subscriptions: { none: {} },
        payments: { none: { status: 'SUCCEEDED' } },
        trialPlanRedemptions: { none: {} },
        welcomeBonusRedemptions: { none: {} },
      },
    }))
    expect(result).toEqual([
      { userId: 'u1', label: 'u1@example.com', createdAt: new Date('2026-11-20T00:00:00Z') },
      { userId: 'u2', label: '@ivan', createdAt: new Date('2026-11-20T00:00:00Z') },
    ])
  })
})

describe('runBackfill', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    mocks.userFindMany.mockResolvedValue([row('u1'), row('u2'), row('u3')])
    mocks.notifyWelcomeTrialReady.mockResolvedValue(undefined)
  })

  it('writes nothing without apply', async () => {
    const result = await runBackfill({ apply: false, now })

    expect(result).toEqual({ candidates: 3, granted: 0, skipped: [] })
    expect(mocks.grantWelcomeTrial).not.toHaveBeenCalled()
    expect(mocks.notifyWelcomeTrialReady).not.toHaveBeenCalled()
  })

  it('grants to every candidate and notifies on granted and provisioning', async () => {
    mocks.grantWelcomeTrial
      .mockResolvedValueOnce({ status: 'granted', paymentId: 'p1', planName: 'Старт', durationDays: 3 })
      .mockResolvedValueOnce({ status: 'provisioning', paymentId: 'p2' })
      .mockResolvedValueOnce({ status: 'ineligible', reason: 'untrusted' })

    const result = await runBackfill({ apply: true, now })

    expect(mocks.grantWelcomeTrial).toHaveBeenCalledTimes(3)
    expect(mocks.grantWelcomeTrial).toHaveBeenCalledWith({ userId: 'u1', channel: 'ADMIN' }, now)
    expect(mocks.notifyWelcomeTrialReady).toHaveBeenCalledTimes(2)
    expect(mocks.notifyWelcomeTrialReady).toHaveBeenCalledWith(
      'u1',
      { status: 'granted', paymentId: 'p1', planName: 'Старт', durationDays: 3 },
      { telegram: true }
    )
    expect(mocks.notifyWelcomeTrialReady).toHaveBeenCalledWith(
      'u2',
      { status: 'provisioning', paymentId: 'p2' },
      { telegram: true }
    )
    expect(result).toEqual({ candidates: 3, granted: 2, skipped: [{ userId: 'u3', reason: 'untrusted' }] })
  })

  it('records a thrown error and continues with the next user', async () => {
    mocks.grantWelcomeTrial
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ status: 'granted', paymentId: 'p2', planName: 'Старт', durationDays: 3 })
      .mockResolvedValueOnce({ status: 'ineligible', reason: 'existing_customer' })

    const result = await runBackfill({ apply: true, now })

    expect(result).toEqual({
      candidates: 3,
      granted: 1,
      skipped: [
        { userId: 'u1', reason: 'error' },
        { userId: 'u3', reason: 'existing_customer' },
      ],
    })
  })

  it('does not lose a grant when the notification fails', async () => {
    mocks.userFindMany.mockResolvedValue([row('u1')])
    mocks.grantWelcomeTrial.mockResolvedValue({ status: 'granted', paymentId: 'p1', planName: 'Старт', durationDays: 3 })
    mocks.notifyWelcomeTrialReady.mockRejectedValue(new Error('smtp'))

    const result = await runBackfill({ apply: true, now })

    expect(result.granted).toBe(1)
    expect(result.skipped).toEqual([{ userId: 'u1', reason: 'notify_error' }])
  })
})
