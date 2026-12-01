import { describe, expect, it } from 'vitest'
import { autoRenewalTermsLine, getCheckoutActions } from './checkout-actions'

const base = { provider: 'YOOKASSA', unlimitedDuration: false, autoRenewalActiveForPlan: false } as const

describe('getCheckoutActions', () => {
  it('offers auto-renewal and one-time buttons when auto-renewal is possible', () => {
    expect(getCheckoutActions({ ...base })).toEqual({
      actions: [
        { kind: 'AUTO_RENEWAL', label: 'Оплатить с автопродлением', primary: true },
        { kind: 'ONE_TIME', label: 'Оплатить один раз', primary: false },
      ],
      hint: null,
    })
  })

  it('keeps both buttons for a bank card preset', () => {
    const { actions } = getCheckoutActions({ ...base, paymentMethodType: 'bank_card' })
    expect(actions.map((a) => a.kind)).toEqual(['AUTO_RENEWAL', 'ONE_TIME'])
  })

  it('offers SBP one-time only with a hint when auto-renewal is possible', () => {
    expect(getCheckoutActions({ ...base, paymentMethodType: 'sbp' })).toEqual({
      actions: [{ kind: 'ONE_TIME', label: 'Оплатить через СБП (без автопродления)', primary: true }],
      hint: 'Автопродление доступно при оплате картой или SberPay',
    })
  })

  it('offers a single pay button for an unlimited plan', () => {
    expect(getCheckoutActions({ ...base, unlimitedDuration: true })).toEqual({
      actions: [{ kind: 'ONE_TIME', label: 'Оплатить', primary: true }],
      hint: null,
    })
  })

  it('offers a single pay button when auto-renewal is already on for this plan', () => {
    expect(getCheckoutActions({ ...base, autoRenewalActiveForPlan: true })).toEqual({
      actions: [{ kind: 'ONE_TIME', label: 'Оплатить', primary: true }],
      hint: null,
    })
  })

  it('never offers auto-renewal for Stars, Platega or PayAnyWay', () => {
    for (const provider of ['TELEGRAM_STARS', 'PLATEGA', 'PAYANYWAY'] as const) {
      const { actions } = getCheckoutActions({ ...base, provider })
      expect(actions.some((a) => a.kind === 'AUTO_RENEWAL')).toBe(false)
      expect(actions).toEqual([{ kind: 'ONE_TIME', label: 'Оплатить', primary: true }])
    }
  })

  it('one-time preset hides auto-renewal', () => {
    expect(getCheckoutActions({ ...base, oneTimeOnly: true, paymentMethodType: 'bank_card' })).toEqual({
      actions: [{ kind: 'ONE_TIME', label: 'Оплатить картой', primary: true }],
      hint: null,
    })
  })

  it('labels a single SBP payment when auto-renewal is impossible', () => {
    expect(getCheckoutActions({ ...base, unlimitedDuration: true, paymentMethodType: 'sbp' })).toEqual({
      actions: [{ kind: 'ONE_TIME', label: 'Оплатить по СБП', primary: true }],
      hint: null,
    })
  })
})

describe('autoRenewalTermsLine', () => {
  it('formats the terms line', () => {
    expect(autoRenewalTermsLine('499 ₽', 30)).toBe('Дальше 499 ₽ раз в 30 дн. Отключить можно в любой момент.')
  })
})
