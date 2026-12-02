// Общая логика кнопок оплаты (сайт, мини-приложение, бот). Без серверных импортов.

export type CheckoutActionKind = 'AUTO_RENEWAL' | 'ONE_TIME'
export type CheckoutAction = { kind: CheckoutActionKind; label: string; primary: boolean }

export function getCheckoutActions(input: {
  provider: 'YOOKASSA' | 'PAYANYWAY' | 'PLATEGA' | 'TELEGRAM_STARS'
  paymentMethodType?: 'bank_card' | 'sbp'
  unlimitedDuration: boolean
  autoRenewalActiveForPlan: boolean
  oneTimeOnly?: boolean
}): { actions: CheckoutAction[]; hint: string | null } {
  const autoRenewalPossible =
    input.provider === 'YOOKASSA' &&
    !input.unlimitedDuration &&
    !input.autoRenewalActiveForPlan &&
    !input.oneTimeOnly

  if (autoRenewalPossible) {
    if (input.paymentMethodType === 'sbp') {
      return {
        actions: [{ kind: 'ONE_TIME', label: 'Оплатить через СБП (без автопродления)', primary: true }],
        hint: 'Автопродление доступно при оплате картой или SberPay',
      }
    }
    return {
      actions: [
        { kind: 'AUTO_RENEWAL', label: 'Оплатить с автопродлением', primary: true },
        { kind: 'ONE_TIME', label: 'Оплатить один раз', primary: false },
      ],
      hint: null,
    }
  }

  const label =
    input.paymentMethodType === 'bank_card'
      ? 'Оплатить картой'
      : input.paymentMethodType === 'sbp'
        ? 'Оплатить по СБП'
        : 'Оплатить'
  return { actions: [{ kind: 'ONE_TIME', label, primary: true }], hint: null }
}

export function autoRenewalTermsLine(price: string, durationDays: number): string {
  return `Дальше ${price} раз в ${durationDays} дн. Отключить можно в любой момент.`
}
