import type {
  CheckoutAbandonReason,
  PaymentOrigin,
  PaymentProvider,
  PaymentPurchaseType,
  PaymentStatus,
  PurchaseChannel,
  UserDiscountType,
} from '@prisma/client'

export type AdminPaymentStatusFilter = 'ALL' | PaymentStatus
export type AdminPaymentProviderFilter = 'ALL' | PaymentProvider
export type AdminPaymentDeliveryFilter = 'ALL' | 'DELIVERED' | 'RETRY' | 'REMNASHOP_RETRY'
export type AdminPaymentPurchaseTypeFilter = 'ALL' | PaymentPurchaseType
export type AdminPaymentChannelFilter = 'ALL' | PurchaseChannel
export type AdminPaymentOriginFilter = 'ALL' | PaymentOrigin
export type AdminPaymentRangeFilter = 'ALL' | 'TODAY' | 'WEEK' | '30D' | 'CUSTOM'

export interface AdminPaymentsFilters {
  q: string
  status: AdminPaymentStatusFilter
  provider: AdminPaymentProviderFilter
  delivery: AdminPaymentDeliveryFilter
  purchaseType: AdminPaymentPurchaseTypeFilter
  channel: AdminPaymentChannelFilter
  origin: AdminPaymentOriginFilter
  range: AdminPaymentRangeFilter
  from: string
  to: string
}

export interface PaymentItemSummary {
  title: string
  subtitle: string | null
  switchFromPlanName: string | null
  bundledWhitelistAddon: boolean
}

export function purchaseTypeLabel(type: PaymentPurchaseType): string {
  switch (type) {
    case 'WHITELIST_ADDON':
      return 'Белые списки'
    case 'DEVICE_LIMIT_ADDON':
      return 'Доп. устройства'
    default:
      return 'Подписка'
  }
}

export function purchaseChannelLabel(channel: PurchaseChannel | null | undefined): string {
  if (!channel) return 'Не указан'
  const labels: Record<PurchaseChannel, string> = {
    WEB: 'Сайт',
    MOBILE_APP: 'Приложение',
    MINIAPP: 'Mini App',
    BOT: 'Telegram-бот',
    ADMIN: 'Админка',
  }
  return labels[channel]
}

export function paymentOriginLabel(origin: PaymentOrigin): string {
  return origin === 'AUTO_RENEWAL' ? 'Автопродление' : 'Обычный заказ'
}

export function userDiscountTypeLabel(type: UserDiscountType | null | undefined): string | null {
  if (!type) return null
  return type === 'PERSONAL' ? 'Персональная скидка' : 'Скидка на покупку'
}

export function abandonReasonLabel(reason: CheckoutAbandonReason | null | undefined): string | null {
  if (!reason) return null
  const labels: Record<CheckoutAbandonReason, string> = {
    EXPENSIVE: 'Дорого',
    NO_METHOD: 'Нет подходящего способа',
    PAYMENT_ERROR: 'Ошибка при оплате',
    CHANGED_MIND: 'Передумал',
  }
  return labels[reason]
}

export function providerPaymentMethodLabel(method: string | null | undefined): string {
  if (!method) return 'Не передан'
  const labels: Record<string, string> = {
    bank_card: 'Банковская карта',
    sbp: 'СБП',
    sberbank: 'SberPay',
    tinkoff_bank: 'T-Pay',
    yoo_money: 'ЮMoney',
    alfabank: 'Альфа-Клик',
    mobile_balance: 'Баланс телефона',
    cash: 'Наличные',
    b2b_sberbank: 'СберБизнес',
    apple_pay: 'Apple Pay',
    google_pay: 'Google Pay',
    mir_pay: 'Mir Pay',
  }
  return labels[method] ?? method
}

export function providerStatusLabel(provider: PaymentProvider, providerStatus: string | null | undefined): string {
  if (!providerStatus) return '—'
  if (providerStatus === 'admin_canceled') return 'Отменён администратором'
  if (providerStatus === 'manual_canceled') return 'Ручная оплата отменена'
  if (providerStatus === 'manual_provisioning_failed') return 'Ошибка выдачи ручной оплаты'
  if (providerStatus === 'manual_transfer') return 'Перевод'
  if (providerStatus === 'manual_cash') return 'Наличные'
  if (providerStatus === 'manual_other') return 'Другое'
  if (providerStatus === 'MISSING_EXTERNAL_ID') return 'Нет внешнего ID'
  if (provider === 'TELEGRAM_STARS' && providerStatus === 'paid') return 'Оплачено Stars'
  if (providerStatus === 'waiting_for_capture') return 'Ожидает подтверждения'
  if (providerStatus === 'pending' || providerStatus === 'PENDING') return 'Ожидает'
  if (providerStatus === 'succeeded' || providerStatus === 'CONFIRMED' || providerStatus === 'PAID') return 'Подтверждён'
  if (providerStatus === 'canceled' || providerStatus === 'CANCELED') return 'Отменён'
  if (providerStatus === 'CHARGEBACKED') return 'Чарджбэк'
  return providerStatus
}

export function extractPromoCodeFromSnapshot(snapshot: unknown): {
  code: string
  discountPercent?: number
  discountAmountKopecks?: number
} | null {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null
  const record = snapshot as Record<string, unknown>
  if (typeof record.code !== 'string' || !record.code.trim()) return null
  return {
    code: record.code.trim(),
    ...(typeof record.discountPercent === 'number' ? { discountPercent: record.discountPercent } : {}),
    ...(typeof record.discountAmountKopecks === 'number' ? { discountAmountKopecks: record.discountAmountKopecks } : {}),
  }
}
