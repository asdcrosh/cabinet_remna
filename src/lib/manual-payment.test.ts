import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ paymentCreate: vi.fn(), paymentUpdateMany: vi.fn() }))

vi.mock('@/lib/prisma', () => ({ prisma: { payment: { create: mocks.paymentCreate, updateMany: mocks.paymentUpdateMany } } }))

import {
  cancelRecordedManualPayment,
  correctManualPayment,
  createManualPaymentRecord,
  isEditableManualPayment,
  manualPaymentMethodFromStatus,
  validateManualPayment,
} from './manual-payment'

const now = new Date('2026-12-01T12:00:00Z')

describe('validateManualPayment', () => {
  it('rejects amounts below 1 ruble', () => {
    expect(validateManualPayment({ amountKopecks: 99, paidAt: now }, now)).toBe('Сумма должна быть не меньше 1 ₽')
  })

  it('rejects a payment date in the future', () => {
    expect(validateManualPayment({ amountKopecks: 40000, paidAt: new Date('2026-12-02T12:00:00Z') }, now))
      .toBe('Дата оплаты не может быть в будущем')
  })

  it('accepts a past payment', () => {
    expect(validateManualPayment({ amountKopecks: 40000, paidAt: new Date('2026-11-20T00:00:00Z') }, now)).toBeNull()
  })
})

describe('createManualPaymentRecord', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.paymentCreate.mockResolvedValue({ id: 'pay-1' })
  })

  const plan = {
    id: 'plan-1', name: 'Стандарт', priceKopecks: 30000, durationDays: 30, unlimitedDuration: false,
    trafficLimitGb: null, deviceLimit: 5, unlimitedDevices: false, maxDeviceLimit: 5,
    extraDevicePriceKopecks: 5000, activeInternalSquads: ['sq-1'], remnashopPlanId: null,
  }

  it('creates a succeeded LOCAL payment without provisioning mark', async () => {
    const paidAt = new Date('2026-11-20T00:00:00Z')
    const result = await createManualPaymentRecord({
      userId: 'user-1', plan: plan as never, deviceLimit: 8, amountKopecks: 40000, method: 'TRANSFER', paidAt,
    })

    expect(result).toEqual({ paymentId: 'pay-1' })
    const data = mocks.paymentCreate.mock.calls[0]![0].data
    expect(data).toMatchObject({
      userId: 'user-1',
      planId: 'plan-1',
      provider: 'LOCAL',
      status: 'SUCCEEDED',
      amountKopecks: 40000,
      originalAmountKopecks: 40000,
      paidAt,
      providerStatus: 'manual_transfer',
      purchaseChannel: 'ADMIN',
      deviceLimit: 8,
    })
    expect(data.planSnapshot).toMatchObject({ id: 'plan-1', selectedDeviceLimit: 8 })
    expect(data).not.toHaveProperty('subscriptionProvisionedAt')
  })

  it.each([
    ['CASH', 'manual_cash'],
    ['OTHER', 'manual_other'],
  ] as const)('maps %s to %s', async (method, providerStatus) => {
    await createManualPaymentRecord({
      userId: 'user-1', plan: plan as never, deviceLimit: 5, amountKopecks: 100, method, paidAt: now,
    })
    expect(mocks.paymentCreate.mock.calls[0]![0].data.providerStatus).toBe(providerStatus)
  })
})

describe('isEditableManualPayment', () => {
  it('accepts only succeeded manual local payments', () => {
    expect(isEditableManualPayment({ provider: 'LOCAL', providerStatus: 'manual_cash', status: 'SUCCEEDED' })).toBe(true)
    expect(isEditableManualPayment({ provider: 'LOCAL', providerStatus: 'succeeded', status: 'SUCCEEDED' })).toBe(false)
    expect(isEditableManualPayment({ provider: 'YOOKASSA', providerStatus: 'manual_cash', status: 'SUCCEEDED' })).toBe(false)
    expect(isEditableManualPayment({ provider: 'LOCAL', providerStatus: 'manual_cash', status: 'CANCELED' })).toBe(false)
    expect(isEditableManualPayment({ provider: 'LOCAL', providerStatus: null, status: 'SUCCEEDED' })).toBe(false)
  })
})

describe('manualPaymentMethodFromStatus', () => {
  it('maps provider status back to a method', () => {
    expect(manualPaymentMethodFromStatus('manual_transfer')).toBe('TRANSFER')
    expect(manualPaymentMethodFromStatus('manual_cash')).toBe('CASH')
    expect(manualPaymentMethodFromStatus('succeeded')).toBeNull()
    expect(manualPaymentMethodFromStatus(null)).toBeNull()
  })
})

describe('correctManualPayment / cancelRecordedManualPayment', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.paymentUpdateMany.mockResolvedValue({ count: 1 })
  })

  it('conditionally updates amount, method and date', async () => {
    const paidAt = new Date('2026-11-20T00:00:00Z')
    await expect(correctManualPayment('pay-1', { amountKopecks: 50000, method: 'TRANSFER', paidAt })).resolves.toBe(true)
    expect(mocks.paymentUpdateMany).toHaveBeenCalledWith({
      where: { id: 'pay-1', status: 'SUCCEEDED', provider: 'LOCAL', providerStatus: { startsWith: 'manual_' } },
      data: { amountKopecks: 50000, originalAmountKopecks: 50000, providerStatus: 'manual_transfer', paidAt },
    })
  })

  it('conditionally cancels and reports a lost race', async () => {
    mocks.paymentUpdateMany.mockResolvedValue({ count: 0 })
    await expect(cancelRecordedManualPayment('pay-1')).resolves.toBe(false)
    expect(mocks.paymentUpdateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: { status: 'CANCELED', providerStatus: 'manual_canceled' },
    }))
  })
})
