import { describe, expect, it } from 'vitest'
import { buildDeviceAddonScreen, buildRichScreen } from './rich-screens'
import { miniAppDemo } from './model'

const appUrl = 'https://cabinet.example.test/miniapp'
const deviceAddon = {
  planId: 'plan-1', subscriptionId: 'sub-1', currentLimit: 2, maxLimit: 5, expireAt: '2027-01-01T00:00:00.000Z',
  options: [{ targetLimit: 3, priceKopecks: 5000 }, { targetLimit: 4, priceKopecks: 10000 }],
}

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
    expect(html).toContain('url="https://cabinet.example.test/dashboard#device-addon"')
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
