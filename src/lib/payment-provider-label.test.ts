import { describe, expect, it } from 'vitest'
import { paymentProviderLabel } from './payment-provider-label'

describe('paymentProviderLabel', () => {
  it('labels a manual admin payment as manual', () => {
    expect(paymentProviderLabel('LOCAL', 'manual_transfer')).toBe('Вручную')
    expect(paymentProviderLabel('LOCAL', 'manual_cash')).toBe('Вручную')
    expect(paymentProviderLabel('LOCAL', 'manual_provisioning_failed')).toBe('Вручную')
  })

  it('labels a canceled manual payment', () => {
    expect(paymentProviderLabel('LOCAL', 'manual_canceled')).toBe('Вручную · отменено')
  })

  it('keeps other local payments as free', () => {
    expect(paymentProviderLabel('LOCAL')).toBe('Без оплаты')
    expect(paymentProviderLabel('LOCAL', null)).toBe('Без оплаты')
    expect(paymentProviderLabel('LOCAL', 'CHANNEL_REWARD')).toBe('Без оплаты')
  })

  it('labels external providers by name', () => {
    expect(paymentProviderLabel('YOOKASSA', 'succeeded')).toBe('ЮKassa')
  })
})
