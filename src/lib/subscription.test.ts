import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const prisma = {
    payment: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    subscription: {
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(async (fn) => fn(prisma)),
  }

  const remnawave = {
    createUser: vi.fn(),
    updateUser: vi.fn(),
    resetTraffic: vi.fn(),
  }

  return { prisma, remnawave }
})

vi.mock('./prisma', () => ({ prisma: mocks.prisma }))
vi.mock('./remnawave', () => ({
  remnawave: mocks.remnawave,
  hasRemnawaveUserReference: (user: any) => Boolean(
    user.remnawaveId || user.remnawaveUuid || user.remnawaveUsername
  ),
  remnawaveUserReference: (user: any) => ({
    id: user.remnawaveId,
    uuid: user.remnawaveUuid,
    username: user.remnawaveUsername,
  }),
  RemnawaveError: class RemnawaveError extends Error {
    constructor(public status: number, public body: unknown, message: string) {
      super(message)
      this.name = 'RemnawaveError'
    }
  },
}))

import { ensureRemnawaveSubscription } from './subscription'
import { RemnawaveError } from './remnawave'

const plan = {
  id: 'plan-1',
  name: 'Базовый',
  durationDays: 30,
  trafficLimitGb: 200,
  deviceLimit: 5,
}

const remnawaveUser = {
  uuid: 'rw-1',
  shortUuid: 'short-1',
  username: 'user_1',
  status: 'ACTIVE' as const,
  usedTrafficBytes: '0',
  lifetimeUsedTrafficBytes: '0',
  trafficLimitBytes: '214748364800',
  trafficLimitStrategy: 'MONTH' as const,
  expireAt: '2026-02-14T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
  vlessUuid: 'vless',
  trojanPassword: 'trojan',
  ssPassword: 'ss',
}

describe('ensureRemnawaveSubscription', () => {
  it('extends only the expiry for an admin bonus and refuses a changed subscription', async () => {
    const base = '2026-02-11T00:00:00.000Z'
    const sub = { id: 's1', planId: plan.id, plan, status: 'ACTIVE', expireAt: new Date(base) }
    const user = { remnawaveUuid: 'rw-1', subscriptions: [sub] }
    const input = { userId: 'u1', paymentId: 'p1', email: 'u@test.local', plan }
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'p1', userId: 'u1', subscriptionId: sub.id, status: 'SUCCEEDED',
      provider: 'LOCAL', providerStatus: 'ADMIN_BONUS', planSnapshot: { bonusBase: base, durationDays: 3 },
    })
    mocks.prisma.user.findUnique.mockResolvedValue(user)
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.update.mockResolvedValue(sub)
    await ensureRemnawaveSubscription(input)
    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(expect.anything(), { expireAt: remnawaveUser.expireAt, expectedExpireAt: base })
    expect(mocks.prisma.subscription.update).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: sub.id }), data: { expireAt: new Date(remnawaveUser.expireAt) },
    })
    sub.planId = 'different'
    await expect(ensureRemnawaveSubscription(input)).rejects.toThrow('Subscription changed')
    expect(mocks.remnawave.updateUser).toHaveBeenCalledTimes(1)
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    process.env.REMNAWAVE_INTERNAL_SQUAD_UUIDS = 'squad-1,squad-2'
  })

  afterEach(() => {
    vi.useRealTimers()
    delete process.env.REMNAWAVE_INTERNAL_SQUAD_UUIDS
    delete process.env.REMNAWAVE_INTERNAL_SQUAD_UUID
  })

  it('short-circuits when payment is already provisioned', async () => {
    const subscription = {
      id: 'sub-1',
      userId: 'user-1',
      planId: 'plan-1',
      startAt: new Date(),
      expireAt: new Date(),
      status: 'ACTIVE',
      trafficLimitBytes: null,
      trafficUsedBytes: 0n,
      lifetimeUsedBytes: 0n,
      lastSyncedAt: new Date(),
      pendingSync: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    }
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      subscriptionProvisionedAt: new Date(),
      subscription,
    })

    const result = await ensureRemnawaveSubscription({
      userId: 'user-1',
      email: 'user@example.com',
      paymentId: 'pay-1',
      plan,
    })

    expect(result.idempotent).toBe(true)
    expect(result.subscription).toBe(subscription)
    expect(mocks.remnawave.createUser).not.toHaveBeenCalled()
    expect(mocks.remnawave.updateUser).not.toHaveBeenCalled()
  })

  it('extends existing Remnawave user from current active expireAt', async () => {
    const currentExpireAt = new Date('2026-01-15T00:00:00.000Z')
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      remnawaveUuid: 'rw-1',
      subscriptions: [{ id: 'sub-1', planId: 'plan-1', expireAt: currentExpireAt, status: 'ACTIVE' }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })

    await ensureRemnawaveSubscription({
      userId: 'user-1',
      email: 'user@example.com',
      plan,
    })

    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      expect.objectContaining({
        expireAt: new Date('2026-02-14T00:00:00.000Z').toISOString(),
        hwidDeviceLimit: 5,
        tag: 'IMPORTED',
        activeInternalSquads: ['squad-1', 'squad-2'],
      })
    )
    expect(mocks.prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sub-1' },
        data: expect.objectContaining({
          planId: 'plan-1',
          planManagedByCabinet: true,
        }),
      })
    )
  })

  it.each([
    { periodMode: 'EXTEND', deviceLimitOverride: undefined, expectedLimit: 8 },
    { periodMode: 'EXTEND', deviceLimitOverride: 3, expectedLimit: 3 },
    { periodMode: 'REPLACE', deviceLimitOverride: undefined, expectedLimit: 5 },
  ] as const)('applies the effective limit in $periodMode with override $deviceLimitOverride', async ({ periodMode, deviceLimitOverride, expectedLimit }) => {
    const externalSquadUuid = '11111111-1111-4111-8111-111111111111'
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      remnawaveUuid: 'rw-1',
      subscriptions: [{ id: 'sub-1', planId: plan.id, expireAt: new Date('2026-02-01'), status: 'ACTIVE', deviceLimit: 8 }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.remnawave.resetTraffic.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })

    await ensureRemnawaveSubscription({
      userId: 'user-1', email: 'user@example.com', periodMode, deviceLimitOverride,
      plan: { ...plan, externalSquadUuid },
    })

    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      expect.objectContaining({ hwidDeviceLimit: expectedLimit, externalSquadUuidIfMissing: externalSquadUuid }),
    )
    expect(mocks.prisma.subscription.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ deviceLimit: expectedLimit }),
    }))
  })

  it('keeps an active temporary device in Remnawave on renewal without storing it as paid', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      remnawaveUuid: 'rw-1',
      subscriptions: [{
        id: 'sub-1',
        planId: plan.id,
        expireAt: new Date('2026-01-15T00:00:00.000Z'),
        status: 'ACTIVE',
        deviceLimit: 5,
        rewardDeviceSlots: 1,
        rewardDeviceExpireAt: new Date('2026-01-05T00:00:00.000Z'),
      }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })

    await ensureRemnawaveSubscription({ userId: 'user-1', email: 'user@example.com', plan })

    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      expect.objectContaining({ hwidDeviceLimit: 6 })
    )
    expect(mocks.prisma.subscription.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ deviceLimit: 5 }),
    }))
  })

  it('keeps unlimited devices unlimited on renewal during a temporary device', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      remnawaveUuid: 'rw-1',
      subscriptions: [{
        id: 'sub-1',
        planId: plan.id,
        expireAt: new Date('2026-01-15T00:00:00.000Z'),
        status: 'ACTIVE',
        deviceLimit: 5,
        rewardDeviceSlots: 1,
        rewardDeviceExpireAt: new Date('2026-01-05T00:00:00.000Z'),
      }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })

    await ensureRemnawaveSubscription({ userId: 'user-1', email: 'user@example.com', plan: { ...plan, unlimitedDevices: true } })

    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      expect.objectContaining({ hwidDeviceLimit: 0 })
    )
  })

  it('reapplies the same target after external success and local commit failure', async () => {
    const currentExpireAt = new Date('2026-01-15T00:00:00.000Z')
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-recovery',
      subscriptionProvisionedAt: null,
      subscription: null,
    })
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      remnawaveUuid: 'rw-1',
      subscriptions: [{ id: 'sub-1', planId: 'plan-1', expireAt: currentExpireAt, status: 'ACTIVE' }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })
    mocks.prisma.$transaction
      .mockRejectedValueOnce(new Error('local commit failed'))
      .mockImplementationOnce(async (fn) => fn(mocks.prisma))

    const input = {
      userId: 'user-1',
      email: 'user@example.com',
      paymentId: 'pay-recovery',
      plan,
    }
    await expect(ensureRemnawaveSubscription(input)).rejects.toThrow('local commit failed')
    await expect(ensureRemnawaveSubscription(input)).resolves.toEqual(expect.objectContaining({
      subscription: { id: 'sub-1' },
    }))

    expect(mocks.remnawave.updateUser).toHaveBeenCalledTimes(2)
    for (const [, update] of mocks.remnawave.updateUser.mock.calls) {
      expect(update.expireAt).toBe('2026-02-14T00:00:00.000Z')
    }
  })

  it('preserves both periods when two different payments run sequentially', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      subscriptionProvisionedAt: null,
      subscription: null,
    })
    mocks.prisma.user.findUnique
      .mockResolvedValueOnce({
        id: 'user-1',
        email: 'user@example.com',
        remnawaveUuid: 'rw-1',
        subscriptions: [{ id: 'sub-1', planId: 'plan-1', expireAt: new Date('2026-01-15T00:00:00.000Z'), status: 'ACTIVE' }],
      })
      .mockResolvedValueOnce({
        id: 'user-1',
        email: 'user@example.com',
        remnawaveUuid: 'rw-1',
        subscriptions: [{ id: 'sub-1', planId: 'plan-1', expireAt: new Date('2026-02-14T00:00:00.000Z'), status: 'ACTIVE' }],
      })
    mocks.remnawave.updateUser
      .mockResolvedValueOnce({ response: remnawaveUser })
      .mockResolvedValueOnce({ response: { ...remnawaveUser, expireAt: '2026-03-16T00:00:00.000Z' } })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })

    await ensureRemnawaveSubscription({ userId: 'user-1', email: 'user@example.com', paymentId: 'pay-1', plan })
    await ensureRemnawaveSubscription({ userId: 'user-1', email: 'user@example.com', paymentId: 'pay-2', plan })

    expect(mocks.remnawave.updateUser.mock.calls.map(([, update]) => update.expireAt)).toEqual([
      '2026-02-14T00:00:00.000Z',
      '2026-03-16T00:00:00.000Z',
    ])
  })

  it('provisions unlimited duration, traffic and devices', async () => {
    const unlimitedUser = {
      ...remnawaveUser,
      expireAt: '2099-12-31T23:59:59.000Z',
      trafficLimitBytes: '0',
      hwidDeviceLimit: 0,
    }
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      remnawaveUuid: 'rw-1',
      subscriptions: [{
        id: 'sub-1',
        planId: 'old-plan',
        expireAt: new Date('2026-01-15T00:00:00.000Z'),
        status: 'ACTIVE',
      }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: unlimitedUser })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })

    await ensureRemnawaveSubscription({
      userId: 'user-1',
      email: 'user@example.com',
      plan: {
        ...plan,
        unlimitedDuration: true,
        unlimitedDevices: true,
        trafficLimitGb: null,
      },
    })

    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      expect.objectContaining({
        expireAt: '2099-12-31T23:59:59.000Z',
        trafficLimitBytes: 0,
        hwidDeviceLimit: 0,
      })
    )
    expect(mocks.prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          expireAt: new Date('2099-12-31T23:59:59.000Z'),
          trafficLimitBytes: null,
          deviceLimit: null,
        }),
      })
    )
  })

  it('marks a free subscription as paid after a real payment', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      remnawaveUuid: 'rw-1',
      subscriptions: [{
        id: 'sub-1',
        planId: 'plan-1',
        expireAt: new Date('2026-01-15T00:00:00.000Z'),
        status: 'ACTIVE',
        accessType: 'FREE',
      }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })
    mocks.prisma.payment.update.mockResolvedValue({ amountKopecks: 40000 })

    await ensureRemnawaveSubscription({ userId: 'user-1', email: 'user@example.com', paymentId: 'pay-1', plan })

    expect(mocks.prisma.subscription.updateMany).toHaveBeenCalledWith({
      where: { id: 'sub-1', accessType: 'FREE' },
      data: { accessType: 'PAID', accessReason: null, accessUntil: null },
    })
  })

  it('keeps a test subscription as test after a real payment', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      remnawaveUuid: 'rw-1',
      subscriptions: [{
        id: 'sub-1',
        planId: 'plan-1',
        expireAt: new Date('2026-01-15T00:00:00.000Z'),
        status: 'ACTIVE',
        accessType: 'TEST',
      }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })
    mocks.prisma.payment.update.mockResolvedValue({ amountKopecks: 40000 })

    await ensureRemnawaveSubscription({ userId: 'user-1', email: 'user@example.com', paymentId: 'pay-1', plan })

    // Only a FREE row may flip: the filter leaves TEST untouched at the database level.
    expect(mocks.prisma.subscription.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ accessType: 'PAID' }) })
    )
    for (const [args] of mocks.prisma.subscription.updateMany.mock.calls) {
      expect(args.where).toMatchObject({ accessType: 'FREE' })
    }
  })

  it('keeps the access type when the payment is a zero-amount trial', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      remnawaveUuid: 'rw-1',
      subscriptions: [{
        id: 'sub-1',
        planId: 'plan-1',
        expireAt: new Date('2026-01-15T00:00:00.000Z'),
        status: 'ACTIVE',
        accessType: 'FREE',
      }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })
    mocks.prisma.payment.update.mockResolvedValue({ amountKopecks: 0 })

    await ensureRemnawaveSubscription({ userId: 'user-1', email: 'user@example.com', paymentId: 'pay-1', plan })

    expect(mocks.prisma.subscription.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ accessType: 'PAID' }) })
    )
    expect(mocks.prisma.subscription.updateMany).not.toHaveBeenCalled()
  })

  it('activates a bundled whitelist add-on for the purchased period', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      remnawaveUuid: 'rw-1',
      subscriptions: [{
        id: 'sub-1',
        planId: 'plan-1',
        expireAt: new Date('2026-01-15T00:00:00.000Z'),
        status: 'ACTIVE',
      }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })
    mocks.prisma.payment.update.mockResolvedValue({})

    await ensureRemnawaveSubscription({
      userId: 'user-1',
      email: 'user@example.com',
      paymentId: 'pay-1',
      plan,
      whitelistAddon: { internalSquads: ['whitelist-squad'] },
    })

    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      expect.objectContaining({
        activeInternalSquads: ['squad-1', 'squad-2', 'whitelist-squad'],
      })
    )
    expect(mocks.prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          whitelistAddonActive: true,
          whitelistAddonActivatedAt: expect.any(Date),
          whitelistAddonExpireAt: new Date('2026-01-31T00:00:00.000Z'),
          whitelistAddonPaymentId: 'pay-1',
        }),
      })
    )
  })

  it('resumes a paused whitelist add-on when a new main subscription is purchased', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      remnawaveUuid: 'rw-1',
      subscriptions: [{
        id: 'old-subscription',
        planId: 'old-plan',
        expireAt: new Date('2025-12-01T00:00:00.000Z'),
        status: 'EXPIRED',
        graceExpireAt: null,
        whitelistAddonActive: false,
        whitelistAddonActivatedAt: new Date('2025-11-21T00:00:00.000Z'),
        whitelistAddonExpireAt: null,
        whitelistAddonPausedAt: new Date('2025-12-01T00:00:00.000Z'),
        whitelistAddonRemainingSeconds: 20n * 24n * 60n * 60n,
        whitelistAddonRewardSeconds: 7n * 86400n,
        whitelistAddonRewardSquads: ['whitelist-squad'],
        whitelistAddonPaymentId: 'addon-payment',
        whitelistAddonInternalSquads: ['whitelist-squad'],
        plan: { whitelistAddonInternalSquads: ['whitelist-squad'] },
      }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.create.mockResolvedValue({ id: 'new-subscription' })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'old-subscription' })

    await ensureRemnawaveSubscription({
      userId: 'user-1',
      email: 'user@example.com',
      plan,
    })

    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      expect.objectContaining({
        activeInternalSquads: ['squad-1', 'squad-2', 'whitelist-squad'],
      })
    )
    expect(mocks.prisma.subscription.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          whitelistAddonActive: true,
          whitelistAddonExpireAt: new Date('2026-01-21T00:00:00.000Z'),
          whitelistAddonRewardSeconds: 7n * 86400n,
          whitelistAddonRewardSquads: ['whitelist-squad'],
          whitelistAddonPausedAt: null,
          whitelistAddonRemainingSeconds: null,
        }),
      })
    )
    expect(mocks.prisma.subscription.update).toHaveBeenCalledWith({
      where: { id: 'old-subscription' },
      data: expect.objectContaining({
        whitelistAddonActive: false,
        whitelistAddonRemainingSeconds: null,
      }),
    })
  })

  it('adds a new 30-day purchase after the resumed paused balance', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      remnawaveUuid: 'rw-1',
      subscriptions: [{
        id: 'old-subscription',
        planId: 'old-plan',
        expireAt: new Date('2025-12-01T00:00:00.000Z'),
        status: 'EXPIRED',
        graceExpireAt: null,
        whitelistAddonActive: false,
        whitelistAddonActivatedAt: new Date('2025-11-21T00:00:00.000Z'),
        whitelistAddonExpireAt: null,
        whitelistAddonPausedAt: new Date('2025-12-01T00:00:00.000Z'),
        whitelistAddonRemainingSeconds: 20n * 24n * 60n * 60n,
        whitelistAddonPaymentId: 'old-addon-payment',
        whitelistAddonInternalSquads: ['old-whitelist-squad'],
        plan: { whitelistAddonInternalSquads: ['old-whitelist-squad'] },
      }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.create.mockResolvedValue({ id: 'new-subscription' })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'old-subscription' })
    mocks.prisma.payment.update.mockResolvedValue({})

    await ensureRemnawaveSubscription({
      userId: 'user-1',
      email: 'user@example.com',
      paymentId: 'new-payment',
      plan,
      whitelistAddon: { internalSquads: ['new-whitelist-squad'] },
    })

    expect(mocks.prisma.subscription.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          whitelistAddonExpireAt: new Date('2026-02-20T00:00:00.000Z'),
          whitelistAddonPaymentId: 'new-payment',
          whitelistAddonInternalSquads: ['new-whitelist-squad'],
        }),
      })
    )
  })

  it('starts a fresh period when switching to another plan', async () => {
    const currentExpireAt = new Date('2026-03-01T00:00:00.000Z')
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      remnawaveUuid: 'rw-1',
      subscriptions: [{
        id: 'sub-1',
        planId: 'old-plan',
        expireAt: currentExpireAt,
        status: 'ACTIVE',
        whitelistAddonActive: true,
        whitelistAddonActivatedAt: new Date('2025-12-20T00:00:00.000Z'),
        whitelistAddonExpireAt: new Date('2026-01-20T00:00:00.000Z'),
        whitelistAddonPaymentId: 'addon-payment',
        whitelistAddonInternalSquads: ['old-whitelist-squad'],
        plan: { whitelistAddonInternalSquads: ['legacy-plan-squad'] },
      }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })

    await ensureRemnawaveSubscription({
      userId: 'user-1',
      email: 'user@example.com',
      plan,
    })

    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      expect.objectContaining({
        expireAt: new Date('2026-01-31T00:00:00.000Z').toISOString(),
        activeInternalSquads: ['squad-1', 'squad-2', 'old-whitelist-squad'],
      })
    )
    expect(mocks.prisma.subscription.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sub-1' },
        data: expect.objectContaining({
          planId: 'plan-1',
          startAt: new Date('2026-01-01T00:00:00.000Z'),
          whitelistAddonActive: true,
          whitelistAddonActivatedAt: new Date('2025-12-20T00:00:00.000Z'),
          whitelistAddonExpireAt: new Date('2026-01-20T00:00:00.000Z'),
          whitelistAddonPaymentId: 'addon-payment',
          whitelistAddonInternalSquads: ['old-whitelist-squad'],
        }),
      })
    )
  })

  it('replaces the current period and resets traffic when requested by admin', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      remnawaveUuid: 'rw-1',
      subscriptions: [{ id: 'sub-1', planId: 'plan-1', expireAt: new Date('2026-03-01T00:00:00.000Z'), status: 'ACTIVE' }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.remnawave.resetTraffic.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })

    await ensureRemnawaveSubscription({
      userId: 'user-1',
      email: 'user@example.com',
      plan,
      periodMode: 'REPLACE',
    })

    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      expect.objectContaining({
        expireAt: new Date('2026-01-31T00:00:00.000Z').toISOString(),
      })
    )
    expect(mocks.remnawave.resetTraffic).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' })
    )
  })

  it('uses plan squads before env fallback', async () => {
    const currentExpireAt = new Date('2026-01-15T00:00:00.000Z')
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      remnawaveUuid: 'rw-1',
      subscriptions: [{ id: 'sub-1', planId: 'plan-1', expireAt: currentExpireAt, status: 'ACTIVE' }],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })

    await ensureRemnawaveSubscription({
      userId: 'user-1',
      email: 'user@example.com',
      plan: {
        ...plan,
        activeInternalSquads: ['plan-squad-1', 'plan-squad-2'],
      },
    })

    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      expect.objectContaining({
        activeInternalSquads: ['plan-squad-1', 'plan-squad-2'],
      })
    )
  })

  it('sends Telegram ID, the assigned device limit and the plan squad for a new Remnawave user', async () => {
    const externalSquadUuid = '11111111-1111-4111-8111-111111111111'
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      telegramId: 8507156675n,
      remnawaveUuid: null,
      subscriptions: [],
    })
    mocks.remnawave.createUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.user.update.mockResolvedValue({})
    mocks.prisma.subscription.create.mockResolvedValue({ id: 'sub-1' })

    await ensureRemnawaveSubscription({
      userId: 'user-1',
      email: 'user@example.com',
      deviceLimitOverride: 8,
      plan: { ...plan, externalSquadUuid },
    })

    expect(mocks.remnawave.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        email: 'user@example.com',
        telegramId: 8507156675,
        hwidDeviceLimit: 8,
        externalSquadUuid,
      })
    )
    expect(mocks.prisma.subscription.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ deviceLimit: 8 }),
    }))
  })

  it('reactivates the existing Remnawave profile after a canceled subscription', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      telegramId: null,
      remnawaveUuid: 'rw-1',
      subscriptions: [],
    })
    mocks.remnawave.updateUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.subscription.create.mockResolvedValue({ id: 'sub-new' })

    await ensureRemnawaveSubscription({
      userId: 'user-1',
      email: 'user@example.com',
      plan,
    })

    expect(mocks.remnawave.updateUser).toHaveBeenCalledWith(
      expect.objectContaining({ uuid: 'rw-1' }),
      expect.objectContaining({
        status: 'ACTIVE',
        expireAt: new Date('2026-01-31T00:00:00.000Z').toISOString(),
      })
    )
    expect(mocks.remnawave.createUser).not.toHaveBeenCalled()
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'user-1' },
      data: expect.objectContaining({ remnawaveUuid: 'rw-1' }),
    }))
    expect(mocks.prisma.subscription.create).toHaveBeenCalled()
  })

  it('recreates Remnawave user when local profile was deleted remotely', async () => {
    const currentExpireAt = new Date('2026-01-15T00:00:00.000Z')
    mocks.prisma.payment.findUnique.mockResolvedValue(null)
    mocks.prisma.user.findUnique.mockResolvedValue({
      id: 'user-1',
      email: 'user@example.com',
      remnawaveUuid: 'deleted-rw-1',
      subscriptions: [{ id: 'sub-1', planId: 'plan-1', expireAt: currentExpireAt, status: 'ACTIVE' }],
    })
    mocks.remnawave.updateUser.mockRejectedValue(new RemnawaveError(404, { errorCode: 'A025' }, 'User not found'))
    mocks.remnawave.createUser.mockResolvedValue({ response: remnawaveUser })
    mocks.prisma.user.update.mockResolvedValue({})
    mocks.prisma.subscription.update.mockResolvedValue({ id: 'sub-1' })

    await ensureRemnawaveSubscription({
      userId: 'user-1',
      email: 'user@example.com',
      plan,
    })

    expect(mocks.remnawave.createUser).toHaveBeenCalledWith(
      expect.objectContaining({
        expireAt: new Date('2026-02-14T00:00:00.000Z').toISOString(),
        tag: 'IMPORTED',
        activeInternalSquads: ['squad-1', 'squad-2'],
      })
    )
    expect(mocks.prisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-1' },
        data: expect.objectContaining({ remnawaveUuid: 'rw-1', remnawaveUsername: 'user_1' }),
      })
    )
  })
})
