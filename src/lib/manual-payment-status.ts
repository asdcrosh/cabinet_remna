// Без prisma: модуль можно импортировать из клиентских компонентов.
export type ManualPaymentMethod = 'TRANSFER' | 'CASH' | 'OTHER'

export const MANUAL_PROVIDER_STATUS: Record<ManualPaymentMethod, string> = {
  TRANSFER: 'manual_transfer',
  CASH: 'manual_cash',
  OTHER: 'manual_other',
}

export const MANUAL_CANCELED_STATUS = 'manual_canceled'

export function isEditableManualPayment(payment: {
  provider: string
  providerStatus: string | null
  status: string
}): boolean {
  return payment.provider === 'LOCAL'
    && payment.status === 'SUCCEEDED'
    && Boolean(payment.providerStatus?.startsWith('manual_'))
}

export function manualPaymentMethodFromStatus(providerStatus: string | null): ManualPaymentMethod | null {
  const entry = (Object.entries(MANUAL_PROVIDER_STATUS) as [ManualPaymentMethod, string][])
    .find(([, status]) => status === providerStatus)
  return entry ? entry[0] : null
}
