import type { DeviceAddonQuote } from '@/lib/device-addon-quote'

export type TelegramRubleMethod = 'bank_card' | 'sbp'

export type MiniAppOverview = {
  sitePaymentAvailable?: boolean
  rublePaymentMethods?: TelegramRubleMethod[]
  botCheckout?: { planId: string; methods: TelegramRubleMethod[] }
  // Докупка устройства до конца оплаченного периода; null, если недоступна.
  deviceAddon?: DeviceAddonQuote | null
  name: string
  subscription: null | { title: string; description: string; usable: boolean; daysLeft: number | null;
    expiresAt: string | null; planName: string; deviceLimit: number | null; pending: boolean
    // Лимит выше уже включает временное устройство из рулетки; строка говорит, до какого числа.
    rewardDeviceLine?: string | null }
  deviceCount: number
  support: boolean
  referrals: boolean
  admin: boolean
  starsEnabled: boolean
  starsRateKopecks: number | null
  warning: string | null
  personalDiscountPercent: number
  plans: Array<{ id: string; name: string; description: string | null; days: number; unlimited: boolean;
    trafficLimitGb: number | null; devices: number; unlimitedDevices: boolean; maxDevices: number;
    initialDevices: number; deviceAddonEnabled: boolean; extraDevicePriceKopecks: number;
    priceKopecks: number; isPromo: boolean; current: boolean;
    isPlanSwitch: boolean; currentPlanName: string | null;
    // Автопродление уже включено для этого тарифа на актуальных условиях (как autoRenewalEnabled на сайте).
    autoRenewalOn: boolean
    // Витрина: метка «Выгодно», цена за месяц и экономия по линейке (как на сайте).
    popular: boolean; monthlyHint: string | null; savingsPercent: number }>
}

export const miniAppDemo: MiniAppOverview = {
  name: 'Артём', subscription: { title: 'Подписка активна', description: 'Доступ работает. Можно подключать устройства.',
    usable: true, daysLeft: 24, expiresAt: '2026-12-05T12:00:00Z', planName: 'VPN Cabinet', deviceLimit: 5, pending: false },
  deviceCount: 2, support: true, referrals: true, admin: false, starsEnabled: true, starsRateKopecks: 300, warning: null, personalDiscountPercent: 0,
  plans: [{ id: 'demo', name: 'VPN Cabinet', description: 'Спокойный доступ каждый день', days: 30,
    unlimited: false, trafficLimitGb: null, devices: 5, unlimitedDevices: false, maxDevices: 5,
    initialDevices: 5, deviceAddonEnabled: false, extraDevicePriceKopecks: 0, priceKopecks: 29900,
    isPromo: false, current: true, isPlanSwitch: false,
    currentPlanName: 'VPN Cabinet', autoRenewalOn: false,
    popular: false, monthlyHint: null, savingsPercent: 0 }],
}
