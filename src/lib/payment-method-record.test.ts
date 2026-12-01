import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  logError: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: { payment: { update: mocks.update } } }))
vi.mock('@/lib/logger', () => ({ logError: mocks.logError }))

import { recordProviderPaymentMethod } from '@/lib/payment-method-record'
import type { YooPayment } from '@/lib/yookassa'

const payment = (extra: Partial<YooPayment>) => ({ id: 'yoo-1', status: 'succeeded', ...extra }) as YooPayment

describe('recordProviderPaymentMethod', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.update.mockResolvedValue({})
  })

  it('stores the actual provider method and saved flag', async () => {
    const result = await recordProviderPaymentMethod('local-1', payment({ payment_method: { type: 'sberbank', saved: true } }))
    expect(result).toBe(true)
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'local-1' },
      data: { providerPaymentMethodType: 'sberbank', providerPaymentMethodSaved: true },
    })
  })

  it('stores saved=false when the provider did not save the method', async () => {
    await recordProviderPaymentMethod('local-1', payment({ payment_method: { type: 'sbp' } }))
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'local-1' },
      data: { providerPaymentMethodType: 'sbp', providerPaymentMethodSaved: false },
    })
  })

  it('does nothing without a payment method', async () => {
    expect(await recordProviderPaymentMethod('local-1', payment({}))).toBe(false)
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('swallows and logs update failures', async () => {
    mocks.update.mockRejectedValue(new Error('db down'))
    expect(await recordProviderPaymentMethod('local-1', payment({ payment_method: { type: 'sbp' } }))).toBe(false)
    expect(mocks.logError).toHaveBeenCalledWith('payment.provider_method_record_failed', expect.any(Error), { paymentId: 'local-1' })
  })
})
