// Параметры ссылки «оплатить заново»: число устройств и признак «сразу открыть оформление».

export function parseRequestedDevices(
  raw: string | null | undefined,
  range: { min: number; max: number; adjustable: boolean }
): number | undefined {
  if (!range.adjustable || !raw || !/^\d{1,4}$/.test(raw)) return undefined
  const value = Number(raw)
  return value >= range.min && value <= range.max ? value : undefined
}

export function isCheckoutRequested(raw: string | null | undefined) {
  return raw === '1'
}

export type LinkedPromoStatus = 'validating' | 'applied' | 'failed'

// Оформление по ссылке открываем, только когда судьба промокода из ссылки известна:
// применён — с ним, отклонён — без него; пока проверка идёт — ждём.
export function canAutoOpenCheckout(input: { hasLinkedPromo: boolean; promoStatus: LinkedPromoStatus }) {
  return !input.hasLinkedPromo || input.promoStatus !== 'validating'
}
