import type { PaymentProvider } from '@prisma/client'

// Ручные оплаты из админки — LOCAL с providerStatus manual_* (см. src/lib/manual-payment.ts).
const MANUAL_PROVIDER_STATUS_PREFIX = 'manual_'

export function paymentProviderLabel(provider: PaymentProvider, providerStatus?: string | null) {
  if (provider === 'LOCAL' && providerStatus === 'manual_canceled') return 'Вручную · отменено'
  if (provider === 'LOCAL' && providerStatus?.startsWith(MANUAL_PROVIDER_STATUS_PREFIX)) return 'Вручную'
  const labels: Record<PaymentProvider, string> = {
    YOOKASSA: 'ЮKassa',
    PAYANYWAY: 'PayAnyWay',
    PLATEGA: 'Platega',
    TELEGRAM_STARS: 'Telegram Stars',
    LOCAL: 'Без оплаты',
  }
  return labels[provider]
}
