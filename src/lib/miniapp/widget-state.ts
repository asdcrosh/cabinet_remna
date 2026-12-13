import type { RichScreenInput } from './rich-screens'

export function widgetChatData(input: RichScreenInput) {
  const sub = input.overview?.subscription
  const plan = input.overview?.plans.find(item => item.current && !item.isPromo)
  const data = {
    brand: (input.brandName || 'AlekseevVP').slice(0, 40),
    active: Boolean(sub?.usable),
    days: sub?.daysLeft ?? null,
    until: sub?.expiresAt ? `До ${new Date(sub.expiresAt).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/Moscow' })}` : 'Выберите тариф',
    devices: input.overview?.deviceCount ?? 0,
    limit: sub ? sub.deviceLimit ?? '∞' : '—',
    traffic: plan ? plan.trafficLimitGb == null ? 'Безлимит' : `${plan.trafficLimitGb} ГБ` : '—',
    list: (input.devices ?? []).slice(0, 2).map(device => [device.title.slice(0, 28), device.platform.slice(0, 20)]),
  }
  const json = JSON.stringify(data)
  if (Buffer.byteLength(json) > 1024) throw new Error('Widget chat data exceeds Telegram limit')
  return json
}
