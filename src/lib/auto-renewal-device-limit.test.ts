import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  createPayment: vi.fn(),
  paymentFindUnique: vi.fn(),
  paymentFindFirst: vi.fn(),
  paymentCreate: vi.fn(),
  paymentUpdate: vi.fn(),
  autoRenewalFindMany: vi.fn(),
  autoRenewalFindFirst: vi.fn(),
  autoRenewalFindUnique: vi.fn(),
  autoRenewalUpdate: vi.fn(),
  subscriptionFindFirst: vi.fn(),
  userFindUnique: vi.fn(),
  transactionAutoRenewalUpdate: vi.fn(),
  notifyUser: vi.fn(),
  withDistributedLock: vi.fn(),
  transactionUserUpdateMany: vi.fn(),
  restoreDiscount: vi.fn(),
}))

vi.mock('./prisma', () => ({
  prisma: {
    autoRenewal: {
      findMany: mocks.autoRenewalFindMany,
      findFirst: mocks.autoRenewalFindFirst,
      findUnique: mocks.autoRenewalFindUnique,
      update: mocks.autoRenewalUpdate,
    },
    subscription: { findFirst: mocks.subscriptionFindFirst },
    user: { findUnique: mocks.userFindUnique },
    payment: {
      findUnique: mocks.paymentFindUnique,
      findFirst: mocks.paymentFindFirst,
      update: mocks.paymentUpdate,
    },
    $transaction: (callback: (tx: unknown) => unknown) => callback({
      payment: { create: mocks.paymentCreate },
      autoRenewal: { update: mocks.transactionAutoRenewalUpdate },
      user: { updateMany: mocks.transactionUserUpdateMany },
    }),
  },
}))
vi.mock('./yookassa', () => ({ createPayment: mocks.createPayment }))
vi.mock('./payment-settings-crypto', () => ({
  encryptPaymentSecret: (value: string) => `encrypted:${value}`,
  decryptPaymentSecret: () => 'saved-method',
}))
vi.mock('./notifications', () => ({ notifyUser: mocks.notifyUser }))
vi.mock('./logger', () => ({ logError: vi.fn(), logInfo: vi.fn(), logWarn: vi.fn() }))
vi.mock('./app-url', () => ({ getAppUrl: () => 'https://cabinet.example' }))
vi.mock('./distributed-lock', () => ({ withDistributedLock: mocks.withDistributedLock }))
vi.mock('./user-discounts', async (importOriginal) => ({
  ...await importOriginal<typeof import('./user-discounts')>(),
  restoreNextPurchaseDiscountBestEffort: mocks.restoreDiscount,
}))

import { processDueAutoRenewals, refreshAutoRenewalSchedule } from './auto-renewal'
import { AUTO_RENEWAL_CONSENT_VERSION } from './auto-renewal-consent'

describe('automatic renewal device pricing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.paymentFindUnique.mockResolvedValue(null)
    mocks.paymentFindFirst.mockResolvedValue(null)
    mocks.paymentCreate.mockResolvedValue({ id: 'payment-1', amountKopecks: 110000 })
    mocks.paymentUpdate.mockResolvedValue({})
    mocks.transactionAutoRenewalUpdate.mockResolvedValue({})
    mocks.createPayment.mockResolvedValue({ id: 'yoo-1', status: 'pending' })
    mocks.transactionUserUpdateMany.mockResolvedValue({ count: 1 })
    mocks.restoreDiscount.mockResolvedValue(true)
    const setting = {
      id: 'renewal-1',
      userId: 'user-1',
      planId: 'plan-1',
      status: 'ACTIVE',
      paymentMethodIdEncrypted: 'encrypted-method',
      consentAcceptedAt: new Date('2026-08-01T00:00:00.000Z'),
      consentVersion: AUTO_RENEWAL_CONSENT_VERSION,
      consentPriceKopecks: 110000,
      consentDurationDays: 30,
      deviceLimit: 8,
      whitelistAddonEnabled: false,
      nextChargeAt: new Date('2026-08-21T00:00:00.000Z'),
      retryCount: 0,
      user: { id: 'user-1', email: 'user@example.com', personalDiscountPercent: 0 },
      plan: {
        id: 'plan-1',
        name: 'Premium',
        priceKopecks: 70000,
        durationDays: 30,
        trafficLimitGb: null,
        deviceLimit: 4,
        maxDeviceLimit: 20,
        extraDevicePriceKopecks: 10000,
        activeInternalSquads: ['squad-1'],
        whitelistAddonEnabled: true,
        whitelistAddonPriceKopecks: 20000,
        whitelistAddonInternalSquads: ['whitelist-squad'],
        remnashopPlanId: 10,
        isPromo: false,
        updatedAt: new Date('2026-08-01T00:00:00.000Z'),
      },
    }
    mocks.autoRenewalFindMany.mockResolvedValue([setting])
    mocks.autoRenewalFindFirst.mockImplementation(async () => (await mocks.autoRenewalFindMany())[0] ?? null)
    mocks.withDistributedLock.mockImplementation(async (_key: string, task: () => Promise<unknown>) => ({
      acquired: true,
      value: await task(),
    }))
  })

  it('charges and provisions the frozen selected device count', async () => {
    await expect(processDueAutoRenewals()).resolves.toEqual({ checked: 1, created: 1, failed: 0 })

    expect(mocks.paymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amountKopecks: 110000,
        originalAmountKopecks: 110000,
        deviceLimit: 8,
        planSnapshot: expect.objectContaining({
          selectedDeviceLimit: 8,
          extraDeviceCount: 4,
          extraDeviceAmountKopecks: 40000,
        }),
      }),
    })
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      amount: 1100,
      metadata: expect.objectContaining({ deviceLimit: '8' }),
    }))
  })

  it.each([
    { deviceLimit: 8, status: 'ACTIVE' },
    { deviceLimit: 6, status: 'PAUSED' },
    { deviceLimit: 25, status: 'PAUSED' },
  ])('refreshes the renewal to $status when the effective limit is $deviceLimit', async ({ deviceLimit, status }) => {
    const [setting] = await mocks.autoRenewalFindMany()
    mocks.autoRenewalFindUnique.mockResolvedValue(setting)
    mocks.userFindUnique.mockResolvedValue(setting.user)
    mocks.subscriptionFindFirst.mockResolvedValue({
      plan: setting.plan,
      deviceLimit,
      expireAt: new Date('2027-01-31T00:00:00.000Z'),
    })

    await expect(refreshAutoRenewalSchedule('user-1')).resolves.toBe(status)
    expect(mocks.autoRenewalUpdate).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status, nextChargeAt: status === 'PAUSED' ? null : expect.any(Date) }),
    }))
  })

  it('includes the whitelist add-on in an automatic renewal', async () => {
    const [setting] = await mocks.autoRenewalFindMany()
    setting.whitelistAddonEnabled = true
    setting.consentPriceKopecks = 130000
    mocks.autoRenewalFindMany.mockResolvedValue([setting])
    mocks.paymentCreate.mockResolvedValue({ id: 'payment-1', amountKopecks: 130000 })

    await expect(processDueAutoRenewals()).resolves.toEqual({ checked: 1, created: 1, failed: 0 })

    expect(mocks.paymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amountKopecks: 130000,
        originalAmountKopecks: 130000,
        addonSnapshot: expect.objectContaining({
          type: 'WHITELIST_ADDON_BUNDLE',
          priceKopecks: 20000,
          internalSquads: ['whitelist-squad'],
        }),
      }),
    })
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({
      amount: 1300,
      metadata: expect.objectContaining({ whitelistAddon: 'true' }),
    }))
  })

  it('discounts only the base tariff during automatic renewal', async () => {
    const [setting] = await mocks.autoRenewalFindMany()
    setting.user.personalDiscountPercent = 20
    setting.consentPriceKopecks = 96000
    mocks.autoRenewalFindMany.mockResolvedValue([setting])
    mocks.paymentCreate.mockResolvedValue({ id: 'payment-1', amountKopecks: 96000 })

    await expect(processDueAutoRenewals()).resolves.toEqual({ checked: 1, created: 1, failed: 0 })

    expect(mocks.paymentCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        amountKopecks: 96000,
        originalAmountKopecks: 110000,
        discountPercent: 20,
        discountKopecks: 14000,
        userDiscountType: 'PERSONAL',
      }),
    })
    expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 960 }))
  })

  it('does not charge when a manual subscription checkout is pending', async () => {
    mocks.paymentFindFirst.mockResolvedValue({ id: 'manual-payment' })

    await expect(processDueAutoRenewals()).resolves.toEqual({ checked: 1, created: 0, failed: 0 })

    expect(mocks.paymentCreate).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('does not use stale settings after auto-renewal was disabled', async () => {
    mocks.autoRenewalFindFirst.mockResolvedValue(null)

    await expect(processDueAutoRenewals()).resolves.toEqual({ checked: 1, created: 0, failed: 0 })

    expect(mocks.paymentFindFirst).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('leaves a due renewal for the next worker when the user lock is busy', async () => {
    mocks.withDistributedLock.mockResolvedValue({ acquired: false })

    await expect(processDueAutoRenewals()).resolves.toEqual({ checked: 1, created: 0, failed: 0 })

    expect(mocks.autoRenewalFindFirst).not.toHaveBeenCalled()
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('pauses charging when the current price exceeds the accepted amount', async () => {
    const [setting] = await mocks.autoRenewalFindMany()
    setting.plan.priceKopecks = 120000
    mocks.autoRenewalFindMany.mockResolvedValue([setting])

    await expect(processDueAutoRenewals()).resolves.toEqual({ checked: 1, created: 0, failed: 0 })

    expect(mocks.autoRenewalUpdate).toHaveBeenCalledWith({
      where: { id: 'renewal-1' },
      data: expect.objectContaining({ status: 'PAUSED', nextChargeAt: null }),
    })
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  it('pauses charging when the accepted device limit is no longer valid', async () => {
    const [setting] = await mocks.autoRenewalFindMany()
    setting.plan.maxDeviceLimit = 6
    mocks.autoRenewalFindMany.mockResolvedValue([setting])

    await expect(processDueAutoRenewals()).resolves.toEqual({ checked: 1, created: 0, failed: 0 })

    expect(mocks.autoRenewalUpdate).toHaveBeenCalledWith({
      where: { id: 'renewal-1' },
      data: expect.objectContaining({ status: 'PAUSED', nextChargeAt: null }),
    })
    expect(mocks.createPayment).not.toHaveBeenCalled()
  })

  describe('roulette next-purchase discount', () => {
    async function withDiscount(percent: number, expiresAt: Date | null, personal = 0) {
      const [setting] = await mocks.autoRenewalFindMany()
      setting.user = {
        ...setting.user,
        personalDiscountPercent: personal,
        nextPurchaseDiscountPercent: percent,
        nextPurchaseDiscountExpiresAt: expiresAt,
      }
      mocks.autoRenewalFindMany.mockResolvedValue([setting])
      return setting
    }
    const future = () => new Date(Date.now() + 10 * 86400_000)

    it('charges the discounted amount and consumes the discount with the payment', async () => {
      await withDiscount(15, future())
      mocks.paymentCreate.mockResolvedValue({ id: 'payment-1', amountKopecks: 99500 })

      await expect(processDueAutoRenewals()).resolves.toEqual({ checked: 1, created: 1, failed: 0 })

      expect(mocks.paymentCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({
          amountKopecks: 99500,
          originalAmountKopecks: 110000,
          discountPercent: 15,
          discountKopecks: 10500,
          userDiscountType: 'NEXT_PURCHASE',
        }),
      })
      expect(mocks.transactionUserUpdateMany).toHaveBeenCalledWith({
        where: { id: 'user-1', nextPurchaseDiscountPercent: 15 },
        data: { nextPurchaseDiscountPercent: 0 },
      })
      expect(mocks.createPayment).toHaveBeenCalledWith(expect.objectContaining({ amount: 995 }))
      expect(mocks.restoreDiscount).not.toHaveBeenCalled()
    })

    it('keeps the larger personal discount and leaves the roulette discount alone', async () => {
      const setting = await withDiscount(10, future(), 20)
      setting.consentPriceKopecks = 96000
      mocks.paymentCreate.mockResolvedValue({ id: 'payment-1', amountKopecks: 96000 })

      await processDueAutoRenewals()

      expect(mocks.paymentCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({ amountKopecks: 96000, discountPercent: 20, userDiscountType: 'PERSONAL' }),
      })
      expect(mocks.transactionUserUpdateMany).not.toHaveBeenCalled()
    })

    it('ignores an expired discount', async () => {
      await withDiscount(15, new Date(Date.now() - 1000))

      await processDueAutoRenewals()

      expect(mocks.paymentCreate).toHaveBeenCalledWith({
        data: expect.objectContaining({ amountKopecks: 110000, discountKopecks: 0 }),
      })
      expect(mocks.paymentCreate.mock.calls[0]![0].data.userDiscountType).toBeUndefined()
      expect(mocks.transactionUserUpdateMany).not.toHaveBeenCalled()
    })

    it('checks the consent against the undiscounted price', async () => {
      const setting = await withDiscount(15, future())
      setting.plan.priceKopecks = 75000
      setting.consentPriceKopecks = 110000

      await expect(processDueAutoRenewals()).resolves.toEqual({ checked: 1, created: 0, failed: 0 })

      expect(mocks.autoRenewalUpdate).toHaveBeenCalledWith({
        where: { id: 'renewal-1' },
        data: expect.objectContaining({ status: 'PAUSED', nextChargeAt: null }),
      })
      expect(mocks.transactionUserUpdateMany).not.toHaveBeenCalled()
      expect(mocks.createPayment).not.toHaveBeenCalled()
    })

    it('does not charge when the discount changed before it could be consumed', async () => {
      await withDiscount(15, future())
      mocks.transactionUserUpdateMany.mockResolvedValue({ count: 0 })

      await expect(processDueAutoRenewals()).resolves.toEqual({ checked: 1, created: 0, failed: 1 })

      expect(mocks.createPayment).not.toHaveBeenCalled()
    })

    it('returns the discount when the provider rejects the charge', async () => {
      await withDiscount(15, future())
      mocks.paymentCreate.mockResolvedValue({ id: 'payment-1', amountKopecks: 99500 })
      mocks.createPayment.mockResolvedValue({ id: 'yoo-1', status: 'canceled', cancellation_details: { reason: 'insufficient_funds' } })

      await processDueAutoRenewals()

      expect(mocks.restoreDiscount).toHaveBeenCalledWith('payment-1')
    })

    it('returns the discount when the charge cannot be created', async () => {
      await withDiscount(15, future())
      mocks.paymentCreate.mockResolvedValue({ id: 'payment-1', amountKopecks: 99500 })
      mocks.createPayment.mockRejectedValue(new Error('provider down'))

      await expect(processDueAutoRenewals()).resolves.toEqual({ checked: 1, created: 0, failed: 1 })

      expect(mocks.restoreDiscount).toHaveBeenCalledWith('payment-1')
    })
  })
})
