import { describe, expect, it } from 'vitest'
import { deflateSync } from 'node:zlib'
import { widgetHtml } from './widget-html'
import { widgetChatData } from './widget-state'
import { miniAppDemo } from './model'

describe('Telegram chat widget', () => {
  it('fits the Bot API limits and binds its interactive controls', () => {
    expect(Buffer.byteLength(widgetHtml)).toBeLessThanOrEqual(32768)
    expect(deflateSync(widgetHtml, { level: 9 }).byteLength).toBeLessThanOrEqual(4096)
    for (const action of ['connect', 'renew', 'invite', 'add', 'support', 'spin']) {
      expect(widgetHtml).toContain(`id="${action}"`)
    }
    expect(widgetHtml).toMatch(/\.request\(["']refresh["']\)/)
  })

  it('uses subscription and device data from the cabinet', () => {
    const data = JSON.parse(widgetChatData({ screen: 'devices', overview: miniAppDemo,
      appUrl: 'https://cabinet.example.test/miniapp', brandName: 'AlekseevVP',
      devices: [{ id: 'one', title: '<iPhone>', platform: 'iOS' }] }))
    expect(data).toMatchObject({ brand: 'AlekseevVP', active: true, days: 24, devices: 2, limit: 5,
      traffic: 'Безлимит', list: [['<iPhone>', 'iOS']] })
    expect(Buffer.byteLength(JSON.stringify(data))).toBeLessThanOrEqual(1024)
  })
})
