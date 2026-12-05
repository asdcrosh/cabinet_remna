// Параметры ссылки «оплатить заново»: число устройств и признак «сразу открыть оформление».

export function parseRequestedDevices(
  raw: string | null | undefined,
  range: { min: number; max: number; adjustable: boolean }
): number | undefined {
  if (!range.adjustable || !raw || !/^\d{1,4}$/.test(raw)) return undefined
  const value = Number(raw)
  return value >= range.min && value <= range.max ? value : undefined
}

// Параметр devices ссылки «докупить устройство»: берём его, только если это один из предложенных лимитов,
// иначе предвыбираем первый вариант.
export function parseRequestedAddonLimit(
  raw: string | null | undefined,
  options: ReadonlyArray<{ targetLimit: number }>
): number | undefined {
  if (options.length === 0) return undefined
  if (raw && /^\d{1,4}$/.test(raw)) {
    const value = Number(raw)
    if (options.some(option => option.targetLimit === value)) return value
  }
  return options[0]!.targetLimit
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
