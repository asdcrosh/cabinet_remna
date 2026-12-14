import { describe, expect, it } from 'vitest'
import { buildDeviceAddonScreen, buildRichScreen } from './rich-screens'
import { miniAppDemo } from './model'
import { formatPrice } from '@/lib/format'

const appUrl = 'https://cabinet.example.test/miniapp'
const deviceAddon = {
  planId: 'plan-1', subscriptionId: 'sub-1', currentLimit: 2, maxLimit: 5, expireAt: '2027-01-01T00:00:00.000Z',
  options: [{ targetLimit: 3, priceKopecks: 5000 }, { targetLimit: 4, priceKopecks: 10000 }],
}

describe('chat home', () => {
  it('shows a compact status and keeps secondary actions reachable', () => {
    const home = buildRichScreen({ screen: 'home', overview: miniAppDemo, appUrl })
    expect(home).toContain('Доступ активен')
    expect(home).toContain('avp:connect')
    expect(home).toContain('avp:more')
    expect(home).toContain('data="avp:plans">Тарифы и продление</tg-button>')
    expect(home).toContain('data="avp:devices">Мои устройства</tg-button>')
    expect(home).toContain('data="avp:billing">История оплат</tg-button>')
    expect(home).toContain('data="avp:support">Поддержка</tg-button>')
    expect(home).toContain('data="avp:more">Все функции  →</tg-button>')
    expect(home).not.toContain('<table')
    expect(home).not.toContain('avp:admin')
    const more = buildRichScreen({ screen: 'more', overview: miniAppDemo, appUrl })
    expect(more).toContain('avp:notifications')
    expect(more).toContain('avp:settings')
    expect(more).toContain('avp:referrals')
    expect(more).toContain('avp:bonus')
    expect(more).toContain('avp:support')
    expect(more).toContain('<p><b>Все функции</b></p>')
    const noSubscription = buildRichScreen({ screen: 'home', overview: { ...miniAppDemo, subscription: null }, appUrl })
    expect(noSubscription).toContain('data="avp:plans">Выбрать тариф  →</tg-button>')
    expect(noSubscription).toContain('data="avp:connect">Как подключиться</tg-button>')
    const noSupport = buildRichScreen({ screen: 'home', overview: { ...miniAppDemo, support: false }, appUrl })
    expect(noSupport).not.toContain('avp:support')
    expect(noSupport).toContain('data="avp:more">Все функции</tg-button>')
  })

  it('uses the AlekseevVP header and a single filled action', () => {
    const home = buildRichScreen({ screen: 'home', overview: miniAppDemo, appUrl, brandName: 'AlekseevVP' })
    expect(home).toContain('<img src="https://cabinet.example.test/miniapp/avp-bot-header.png">')
    expect(home).not.toContain('<h2>')
    expect(home).not.toContain('<h3>')
    expect((home.match(/style="primary"/g) ?? [])).toHaveLength(1)
    expect(home).toContain('style="link" data="avp:plans"')
    expect(home).not.toContain('avp:bonus')
    const unlimited = buildRichScreen({ screen: 'home', overview: {
      ...miniAppDemo, subscription: { ...miniAppDemo.subscription!, daysLeft: null, expiresAt: '2100-03-21T00:00:00Z' },
    }, appUrl, brandName: 'AlekseevVP' })
    expect(unlimited).not.toContain('21.03.2100')
  })
})

describe('devices screen', () => {
  it('offers the add-on purchase with the +1 device price and renames the connect button', () => {
    const html = buildRichScreen({ screen: 'devices', overview: { ...miniAppDemo, deviceAddon }, appUrl })
    expect(html).toContain('data="avp:addev">➕ Добавить устройство — 50 ₽</tg-button>')
    expect(html).toContain('data="avp:connect">📲 Подключить устройство</tg-button>')
    expect(html).not.toContain('>➕ Добавить устройство</tg-button>')
  })

  it('has no purchase button without an add-on', () => {
    for (const deviceAddonValue of [undefined, null]) {
      const html = buildRichScreen({ screen: 'devices', overview: { ...miniAppDemo, deviceAddon: deviceAddonValue }, appUrl })
      expect(html).not.toContain('avp:addev')
      expect(html).toContain('📲 Подключить устройство')
    }
  })
})

describe('device add-on screen', () => {
  const overview = { ...miniAppDemo, deviceAddon }

  it('hands off to the mini-app with the grant and the target limit', () => {
    const html = buildDeviceAddonScreen({ screen: 'devices', overview, appUrl }, 'grant-1')
    expect(html).toContain('Ещё одно устройство — 50 ₽ до конца подписки. Новый лимит: 3.')
    const url = new URL(/type="web_app"[^>]*url="([^"]+)"/.exec(html)![1]!.replaceAll('&amp;', '&'))
    expect(url.origin + url.pathname).toBe(appUrl)
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ deviceAddon: '1', plan: 'plan-1', botCheckout: 'grant-1', devices: '3' })
    expect(html).toContain('💳 Выбрать способ оплаты')
    expect(html).toContain('data="avp:devices">◀️ К устройствам</tg-button>')
  })

  it('falls back to the site payment without a grant', () => {
    const html = buildDeviceAddonScreen({ screen: 'devices', overview, appUrl }, null)
    expect(html).toContain('🌐 Оплата на сайте')
    expect(html).toContain('url="https://cabinet.example.test/dashboard?deviceAddon=1&amp;devices=3#device-addon"')
    expect(html).not.toContain('botCheckout')
    expect(html).not.toContain('Выбрать способ оплаты')
  })

  it('explains why the purchase is unavailable', () => {
    for (const deviceAddonValue of [undefined, null]) {
      const html = buildDeviceAddonScreen({ screen: 'devices', overview: { ...miniAppDemo, deviceAddon: deviceAddonValue }, appUrl }, 'grant-1')
      expect(html).toContain('Сейчас докупить устройство нельзя: тариф не поддерживает доп или достигнут максимум.')
      expect(html).toContain('data="avp:devices">◀️ К устройствам</tg-button>')
      expect(html).not.toContain('web_app')
      expect(html).not.toContain('grant-1')
    }
  })
})

describe('plans screen showcase', () => {
  const base = miniAppDemo.plans[0]!
  const plan30 = { ...base, id: 'p30', name: 'Доступ 30 дн.', days: 30, priceKopecks: 40000, current: false, popular: false, monthlyHint: '400 ₽/мес', savingsPercent: 0 }
  const plan90 = { ...base, id: 'p90', name: 'Доступ 90 дн.', days: 90, priceKopecks: 100000, current: false, popular: true, monthlyHint: '333 ₽/мес · −17%', savingsPercent: 17 }
  const plansScreen = (plans: typeof miniAppDemo.plans, activePromo?: { code: string; discountPercent: number }) =>
    buildRichScreen({ screen: 'plans', overview: { ...miniAppDemo, plans }, appUrl, activePromo })

  it('shows the label and the monthly hint', () => {
    const html = plansScreen([plan90, plan30])
    expect(html).toContain('<p><b>Доступ 90 дн. · Выгодно</b></p>')
    expect(html).toContain(`<b>${formatPrice(100000)}</b> · 333 ₽/мес · −17%`)
    expect(html).toContain('<p><b>Доступ 30 дн.</b></p>')
    expect(html).toContain(`<b>${formatPrice(40000)}</b> · 400 ₽/мес`)
  })

  it('computes the hint from the discounted price with a promo code', () => {
    const html = plansScreen([plan90], { code: 'SALE', discountPercent: 20 })
    expect(html).toContain(`<s>${formatPrice(100000)}</s> <b>${formatPrice(80000)}</b> · 267 ₽/мес · −17%`)
  })

  it('puts the label after the current-plan mark', () => {
    const html = plansScreen([{ ...plan90, current: true }])
    expect(html).toContain('<p><b>Ваш тариф · Доступ 90 дн. · Выгодно</b></p>')
  })
})
