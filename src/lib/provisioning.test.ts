import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const subscription = { id: 'sub-1' }
  const prisma = {
    payment: {
      findUnique: vi.fn(),
    },
    provisioningJob: {
      upsert: vi.fn(),
      update: vi.fn(),
    },
  }

  const ensureRemnawaveSubscription = vi.fn()
  const grantReferralRewardForPayment = vi.fn()
  const applyPendingReferralRewardsForUser = vi.fn()
  const grantPaymentBonusBoxAttempts = vi.fn()
  const grantReferralBonusBoxAttemptsForPayment = vi.fn()
  const notifyPaymentSucceeded = vi.fn()
  const syncCabinetPaymentToRemnashopBestEffort = vi.fn()
  const logError = vi.fn()
  const logWarn = vi.fn()
  const trimUserDevicesToLimit = vi.fn()
  const withDistributedLock = vi.fn()

  return {
    prisma,
    ensureRemnawaveSubscription,
    grantReferralRewardForPayment,
    applyPendingReferralRewardsForUser,
    grantPaymentBonusBoxAttempts,
    grantReferralBonusBoxAttemptsForPayment,
    notifyPaymentSucceeded,
    syncCabinetPaymentToRemnashopBestEffort,
    logError,
    logWarn,
    trimUserDevicesToLimit,
    subscription,
    withDistributedLock,
  }
})

vi.mock('./prisma', () => ({ prisma: mocks.prisma }))
vi.mock('./subscription', () => ({
  ensureRemnawaveSubscription: mocks.ensureRemnawaveSubscription,
}))
vi.mock('./referral-rewards', () => ({
  grantReferralRewardForPayment: mocks.grantReferralRewardForPayment,
  applyPendingReferralRewardsForUser: mocks.applyPendingReferralRewardsForUser,
}))
vi.mock('./bonus-box', () => ({
  grantPaymentBonusBoxAttempts: mocks.grantPaymentBonusBoxAttempts,
  grantReferralBonusBoxAttemptsForPayment: mocks.grantReferralBonusBoxAttemptsForPayment,
}))
vi.mock('./notifications', () => ({
  notifyPaymentSucceeded: mocks.notifyPaymentSucceeded,
}))
vi.mock('./remnashop-reverse-sync', () => ({
  syncCabinetPaymentToRemnashopBestEffort: mocks.syncCabinetPaymentToRemnashopBestEffort,
}))
vi.mock('./logger', () => ({ logError: mocks.logError, logWarn: mocks.logWarn }))
vi.mock('./hwid-device-limit', () => ({
  trimUserDevicesToLimit: mocks.trimUserDevicesToLimit,
}))
vi.mock('./distributed-lock', () => ({
  withDistributedLock: mocks.withDistributedLock,
}))

import { provisionPaymentSubscription } from './provisioning'

const plan = {
  id: 'plan-1',
  name: 'Базовый',
  durationDays: 30,
  trafficLimitGb: 200,
  deviceLimit: 5,
}

const input = {
  userId: 'user-1',
  email: 'user@example.com',
  paymentId: 'pay-1',
  plan,
}

describe('provisionPaymentSubscription', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'))
    mocks.trimUserDevicesToLimit.mockResolvedValue({ total: 0, removed: 0 })
    mocks.withDistributedLock.mockImplementation(async (
      _key: string,
      task: () => Promise<unknown>
    ) => ({ acquired: true, value: await task() }))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('short-circuits and marks job succeeded when payment is already provisioned', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      subscriptionProvisionedAt: new Date(),
      subscription: mocks.subscription,
      provisioningJob: null,
    })

    const result = await provisionPaymentSubscription(input)

    expect(result.idempotent).toBe(true)
    expect(result.subscription).toBe(mocks.subscription)
    expect(mocks.prisma.provisioningJob.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { paymentId: 'pay-1' },
        update: expect.objectContaining({ status: 'SUCCEEDED' }),
      })
    )
    expect(mocks.ensureRemnawaveSubscription).not.toHaveBeenCalled()
    expect(mocks.grantPaymentBonusBoxAttempts).toHaveBeenCalledWith('pay-1')
    expect(mocks.grantReferralRewardForPayment).toHaveBeenCalledWith('pay-1')
    expect(mocks.grantReferralBonusBoxAttemptsForPayment).toHaveBeenCalledWith('pay-1')
    expect(mocks.applyPendingReferralRewardsForUser).toHaveBeenCalledWith('user-1')
    expect(mocks.syncCabinetPaymentToRemnashopBestEffort).toHaveBeenCalledWith('pay-1')
  })

  it('creates a running job and marks it succeeded after provisioning', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      subscriptionProvisionedAt: null,
      subscription: null,
      provisioningJob: null,
    })
    mocks.prisma.provisioningJob.upsert.mockResolvedValue({ id: 'job-1', attempts: 1 })
    mocks.ensureRemnawaveSubscription.mockResolvedValue({
      subscription: mocks.subscription,
      remnawaveUser: null,
      isNew: true,
      idempotent: false,
    })

    const result = await provisionPaymentSubscription(input)

    expect(result.jobStatus).toBe('SUCCEEDED')
    expect(mocks.prisma.provisioningJob.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ status: 'RUNNING', attempts: 1 }),
        update: expect.objectContaining({ status: 'RUNNING', attempts: { increment: 1 } }),
      })
    )
    expect(mocks.prisma.provisioningJob.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: expect.objectContaining({ status: 'SUCCEEDED', lastError: null }),
    })
    expect(mocks.grantPaymentBonusBoxAttempts).toHaveBeenCalledWith('pay-1')
    expect(mocks.grantReferralRewardForPayment).toHaveBeenCalledWith('pay-1')
    expect(mocks.grantReferralBonusBoxAttemptsForPayment).toHaveBeenCalledWith('pay-1')
    expect(mocks.applyPendingReferralRewardsForUser).toHaveBeenCalledWith('user-1')
    expect(mocks.syncCabinetPaymentToRemnashopBestEffort).toHaveBeenCalledWith('pay-1')
  })

  it('does not reward or notify for an already provisioned manual admin payment', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      purchaseChannel: 'ADMIN',
      subscriptionProvisionedAt: new Date(),
      subscription: mocks.subscription,
      provisioningJob: null,
    })

    const result = await provisionPaymentSubscription(input)

    expect(result.idempotent).toBe(true)
    expect(mocks.grantPaymentBonusBoxAttempts).not.toHaveBeenCalled()
    expect(mocks.grantReferralRewardForPayment).not.toHaveBeenCalled()
    expect(mocks.grantReferralBonusBoxAttemptsForPayment).not.toHaveBeenCalled()
    expect(mocks.applyPendingReferralRewardsForUser).not.toHaveBeenCalled()
    expect(mocks.notifyPaymentSucceeded).not.toHaveBeenCalled()
    expect(mocks.syncCabinetPaymentToRemnashopBestEffort).toHaveBeenCalledWith('pay-1')
  })

  it('does not reward or notify when a worker provisions a manual admin payment', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      purchaseChannel: 'ADMIN',
      subscriptionProvisionedAt: null,
      subscription: null,
      provisioningJob: null,
    })
    mocks.prisma.provisioningJob.upsert.mockResolvedValue({ id: 'job-1', attempts: 1 })
    mocks.ensureRemnawaveSubscription.mockResolvedValue({
      subscription: mocks.subscription,
      remnawaveUser: null,
      isNew: false,
      idempotent: false,
    })

    const result = await provisionPaymentSubscription(input)

    expect(result.jobStatus).toBe('SUCCEEDED')
    expect(mocks.ensureRemnawaveSubscription).toHaveBeenCalled()
    expect(mocks.grantPaymentBonusBoxAttempts).not.toHaveBeenCalled()
    expect(mocks.grantReferralRewardForPayment).not.toHaveBeenCalled()
    expect(mocks.grantReferralBonusBoxAttemptsForPayment).not.toHaveBeenCalled()
    expect(mocks.applyPendingReferralRewardsForUser).not.toHaveBeenCalled()
    expect(mocks.notifyPaymentSucceeded).not.toHaveBeenCalled()
    expect(mocks.syncCabinetPaymentToRemnashopBestEffort).toHaveBeenCalledWith('pay-1')
  })

  it('marks job failed and schedules retry when provisioning throws', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      subscriptionProvisionedAt: null,
      subscription: null,
      provisioningJob: null,
    })
    mocks.prisma.provisioningJob.upsert.mockResolvedValue({ id: 'job-1', attempts: 2 })
    mocks.ensureRemnawaveSubscription.mockRejectedValue(new Error('Remnawave timeout'))

    await expect(provisionPaymentSubscription(input)).rejects.toThrow('Remnawave timeout')

    expect(mocks.prisma.provisioningJob.update).toHaveBeenCalledWith({
      where: { id: 'job-1' },
      data: expect.objectContaining({
        status: 'FAILED',
        lastError: 'Remnawave timeout',
        nextRetryAt: new Date('2026-01-01T00:04:00.000Z'),
      }),
    })
    expect(mocks.grantReferralRewardForPayment).not.toHaveBeenCalled()
    expect(mocks.grantPaymentBonusBoxAttempts).not.toHaveBeenCalled()
    expect(mocks.grantReferralBonusBoxAttemptsForPayment).not.toHaveBeenCalled()
    expect(mocks.syncCabinetPaymentToRemnashopBestEffort).not.toHaveBeenCalled()
  })

  it('uses the paid device limit and the plan external squad, and trims only excess devices', async () => {
    const externalSquadUuid = '11111111-1111-4111-8111-111111111111'
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      deviceLimit: 8,
      plan: { externalSquadUuid },
      planSnapshot: {
        version: 1,
        id: 'plan-1',
        remnashopPlanId: 10,
        name: 'Базовый',
        durationDays: 30,
        trafficLimitGb: 200,
        baseDeviceLimit: 4,
        maxDeviceLimit: 20,
        selectedDeviceLimit: 8,
        extraDevicePriceKopecks: 10000,
        extraDeviceCount: 4,
        extraDeviceAmountKopecks: 40000,
        basePriceKopecks: 70000,
        originalAmountKopecks: 110000,
        activeInternalSquads: ['squad-1'],
        deviceLimitSelectionConfirmed: true,
      },
      subscriptionProvisionedAt: null,
      subscription: null,
      provisioningJob: null,
    })
    mocks.prisma.provisioningJob.upsert.mockResolvedValue({ id: 'job-1', attempts: 1 })
    mocks.ensureRemnawaveSubscription.mockResolvedValue({
      subscription: mocks.subscription,
      remnawaveUser: null,
      isNew: false,
      idempotent: false,
    })

    await provisionPaymentSubscription(input)

    expect(mocks.ensureRemnawaveSubscription).toHaveBeenCalledWith(expect.objectContaining({
      plan: expect.objectContaining({
        deviceLimit: 8,
        activeInternalSquads: ['squad-1'],
        externalSquadUuid,
      }),
    }))
    expect(mocks.trimUserDevicesToLimit).toHaveBeenCalledWith({
      localUserId: 'user-1',
      deviceLimit: 8,
    })
  })

  it('does not unlink the active temporary roulette device after a renewal', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      deviceLimit: 8,
      planSnapshot: {
        version: 1,
        id: 'plan-1',
        name: 'Базовый',
        durationDays: 30,
        trafficLimitGb: 200,
        baseDeviceLimit: 4,
        maxDeviceLimit: 20,
        selectedDeviceLimit: 8,
        extraDevicePriceKopecks: 10000,
        extraDeviceCount: 4,
        extraDeviceAmountKopecks: 40000,
        basePriceKopecks: 70000,
        originalAmountKopecks: 110000,
        activeInternalSquads: ['squad-1'],
        deviceLimitSelectionConfirmed: true,
      },
      subscriptionProvisionedAt: null,
      subscription: null,
      provisioningJob: null,
    })
    mocks.prisma.provisioningJob.upsert.mockResolvedValue({ id: 'job-1', attempts: 1 })
    mocks.ensureRemnawaveSubscription.mockResolvedValue({
      subscription: {
        id: 'sub-1',
        deviceLimit: 8,
        expireAt: new Date('2026-02-01T00:00:00.000Z'),
        rewardDeviceSlots: 1,
        rewardDeviceExpireAt: new Date('2026-01-05T00:00:00.000Z'),
      },
      remnawaveUser: null,
      isNew: false,
      idempotent: false,
    })

    await provisionPaymentSubscription(input)

    expect(mocks.trimUserDevicesToLimit).toHaveBeenCalledWith({
      localUserId: 'user-1',
      deviceLimit: 9,
    })
  })

  it('uses the immutable purchase snapshot after the plan is edited', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      planSnapshot: {
        version: 1,
        id: 'plan-1',
        remnashopPlanId: 10,
        name: 'Условия при оплате',
        durationDays: 30,
        unlimitedDuration: false,
        trafficLimitGb: 200,
        unlimitedDevices: false,
        baseDeviceLimit: 4,
        maxDeviceLimit: 10,
        selectedDeviceLimit: 6,
        extraDevicePriceKopecks: 10000,
        extraDeviceCount: 2,
        extraDeviceAmountKopecks: 20000,
        basePriceKopecks: 70000,
        originalAmountKopecks: 90000,
        activeInternalSquads: ['paid-squad'],
        deviceLimitSelectionConfirmed: true,
        switchFromPlan: null,
      },
      subscriptionProvisionedAt: null,
      subscription: null,
      provisioningJob: null,
    })
    mocks.prisma.provisioningJob.upsert.mockResolvedValue({ id: 'job-1', attempts: 1 })
    mocks.ensureRemnawaveSubscription.mockResolvedValue({
      subscription: mocks.subscription,
      remnawaveUser: null,
      isNew: false,
      idempotent: false,
    })

    await provisionPaymentSubscription({
      ...input,
      plan: {
        ...plan,
        name: 'Изменённый тариф',
        durationDays: 90,
        trafficLimitGb: null,
        deviceLimit: 10,
        activeInternalSquads: ['new-squad'],
      },
    })

    expect(mocks.ensureRemnawaveSubscription).toHaveBeenCalledWith(expect.objectContaining({
      plan: {
        id: 'plan-1',
        name: 'Условия при оплате',
        durationDays: 30,
        unlimitedDuration: false,
        trafficLimitGb: 200,
        deviceLimit: 6,
        unlimitedDevices: false,
        activeInternalSquads: ['paid-squad'],
      },
    }))
  })

  it('passes a bundled whitelist add-on to subscription provisioning', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      purchaseType: 'SUBSCRIPTION',
      addonSnapshot: {
        type: 'WHITELIST_ADDON_BUNDLE',
        name: 'Доступ к серверам с белыми списками',
        planId: 'plan-1',
        priceKopecks: 20000,
        internalSquads: ['whitelist-squad'],
      },
      subscriptionProvisionedAt: null,
      subscription: null,
      provisioningJob: null,
    })
    mocks.prisma.provisioningJob.upsert.mockResolvedValue({ id: 'job-1', attempts: 1 })
    mocks.ensureRemnawaveSubscription.mockResolvedValue({
      subscription: mocks.subscription,
      remnawaveUser: null,
      isNew: false,
      idempotent: false,
    })

    await provisionPaymentSubscription(input)

    expect(mocks.ensureRemnawaveSubscription).toHaveBeenCalledWith(expect.objectContaining({
      whitelistAddon: {
        internalSquads: ['whitelist-squad'],
        activatedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    }))
  })

  it('keeps provisioning successful when only the notification fails', async () => {
    mocks.prisma.payment.findUnique.mockResolvedValue({
      id: 'pay-1',
      subscriptionProvisionedAt: null,
      subscription: null,
      provisioningJob: null,
    })
    mocks.prisma.provisioningJob.upsert.mockResolvedValue({ id: 'job-1', attempts: 1 })
    mocks.ensureRemnawaveSubscription.mockResolvedValue({
      subscription: mocks.subscription,
      remnawaveUser: null,
      isNew: true,
      idempotent: false,
    })
    mocks.notifyPaymentSucceeded.mockRejectedValue(new Error('Telegram unavailable'))

    await expect(provisionPaymentSubscription(input)).resolves.toEqual(expect.objectContaining({
      jobStatus: 'SUCCEEDED',
    }))

    expect(mocks.prisma.provisioningJob.update).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.provisioningJob.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'SUCCEEDED' }),
    }))
    expect(mocks.logError).toHaveBeenCalledWith(
      'provisioning.payment_notification_failed',
      expect.any(Error),
      expect.objectContaining({ paymentId: 'pay-1' })
    )
  })

  it('does not start a second provisioning operation for the same user', async () => {
    mocks.withDistributedLock.mockResolvedValue({ acquired: false })

    await expect(provisionPaymentSubscription(input)).rejects.toMatchObject({
      name: 'ProvisioningInProgressError',
    })
    expect(mocks.prisma.payment.findUnique).not.toHaveBeenCalled()
  })
})
