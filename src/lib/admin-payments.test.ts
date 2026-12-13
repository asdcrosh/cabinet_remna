import { describe, expect, it } from 'vitest'
import {
  buildAdminPaymentsExportHref,
  buildAdminPaymentsHref,
  buildAdminPaymentsWhere,
  extractPromoCodeFromSnapshot,
  hasActiveAdminPaymentsFilters,
  parseAdminPaymentsFilters,
  resolvePaymentItemSummary,
} from './admin-payments'

describe('admin-payments helpers', () => {
  it('parses filters including legacy 7D and needsProvisioning', () => {
    const parsed = parseAdminPaymentsFilters({
      q: '  @ivan ',
      status: 'PENDING',
      provider: 'TELEGRAM_STARS',
      needsProvisioning: 'true',
      purchaseType: 'WHITELIST_ADDON',
      channel: 'MINIAPP',
      origin: 'AUTO_RENEWAL',
      range: '7D',
    })

    expect(parsed).toEqual({
      q: '@ivan',
      status: 'PENDING',
      provider: 'TELEGRAM_STARS',
      delivery: 'RETRY',
      purchaseType: 'WHITELIST_ADDON',
      channel: 'MINIAPP',
      origin: 'AUTO_RENEWAL',
      range: 'WEEK',
      from: '',
      to: '',
    })
    expect(hasActiveAdminPaymentsFilters(parsed)).toBe(true)
  })

  it('builds Prisma where with delivery REMNASHOP_RETRY and omits status/delivery for summary', () => {
    const filters = parseAdminPaymentsFilters({
      q: '123456',
      status: 'SUCCEEDED',
      provider: 'YOOKASSA',
      delivery: 'REMNASHOP_RETRY',
      purchaseType: 'SUBSCRIPTION',
      channel: 'WEB',
      origin: 'MANUAL',
      range: '30D',
    })

    const fullWhere = buildAdminPaymentsWhere(filters, { now: new Date('2026-12-13T12:00:00Z') })
    expect(fullWhere).toMatchObject({
      status: 'SUCCEEDED',
      provider: 'YOOKASSA',
      subscriptionProvisionedAt: { not: null },
      remnashopSyncedAt: null,
      purchaseType: 'SUBSCRIPTION',
      purchaseChannel: 'WEB',
      origin: 'MANUAL',
    })
    expect(fullWhere.OR).toBeDefined()

    const summaryWhere = buildAdminPaymentsWhere(filters, {
      omitStatusAndDelivery: true,
      now: new Date('2026-12-13T12:00:00Z'),
    })
    expect(summaryWhere.status).toBeUndefined()
    expect(summaryWhere.subscriptionProvisionedAt).toBeUndefined()
    expect(summaryWhere.remnashopSyncedAt).toBeUndefined()
    expect(summaryWhere.provider).toBe('YOOKASSA')
    expect(summaryWhere.purchaseChannel).toBe('WEB')
  })

  it('preserves active filters in KPI links and CSV export links', () => {
    const filters = parseAdminPaymentsFilters({
      q: 'ivan',
      provider: 'PLATEGA',
      range: '30D',
      channel: 'BOT',
    })

    const href = buildAdminPaymentsHref(filters, { status: 'PENDING' }, '/dashboard/admin/support?ticket=t1')
    const url = new URL(`https://example.test${href}`)
    expect(url.searchParams.get('q')).toBe('ivan')
    expect(url.searchParams.get('provider')).toBe('PLATEGA')
    expect(url.searchParams.get('range')).toBe('30D')
    expect(url.searchParams.get('channel')).toBe('BOT')
    expect(url.searchParams.get('status')).toBe('PENDING')
    expect(url.searchParams.get('returnTo')).toBe('/dashboard/admin/support?ticket=t1')

    const csvHref = buildAdminPaymentsExportHref(filters)
    expect(csvHref).toContain('format=csv')
    expect(csvHref).toContain('provider=PLATEGA')
    expect(csvHref).toContain('channel=BOT')
  })

  it('resolves item summary for subscriptions, addons, switches, and promo codes', () => {
    expect(
      resolvePaymentItemSummary({
        purchaseType: 'WHITELIST_ADDON',
        plan: { name: 'Базовый', durationDays: 30, deviceLimit: 3 },
        deviceLimit: null,
        planSnapshot: null,
        addonSnapshot: {
          type: 'WHITELIST_ADDON',
          name: 'Доступ к серверам с белыми списками',
          planId: 'p1',
          subscriptionId: 's1',
          subscriptionExpireAt: '2026-12-31T00:00:00.000Z',
          priceKopecks: 15000,
          internalSquads: ['wl'],
        },
      })
    ).toEqual({
      title: 'Доступ к серверам с белыми списками',
      subtitle: 'Для тарифа Базовый',
      switchFromPlanName: null,
      bundledWhitelistAddon: false,
    })

    expect(
      resolvePaymentItemSummary({
        purchaseType: 'DEVICE_LIMIT_ADDON',
        plan: { name: 'Базовый', durationDays: 30, deviceLimit: 3 },
        deviceLimit: null,
        planSnapshot: null,
        addonSnapshot: {
          type: 'DEVICE_LIMIT_ADDON',
          subscriptionId: 's1',
          fromLimit: 3,
          toLimit: 5,
          additionalDevices: 2,
          remainingDays: 14,
          priceKopecks: 10000,
        },
      })
    ).toEqual({
      title: 'Дополнительные устройства',
      subtitle: '+2 (3 → 5) · ост. 14 дн.',
      switchFromPlanName: null,
      bundledWhitelistAddon: false,
    })

    expect(
      resolvePaymentItemSummary({
        purchaseType: 'SUBSCRIPTION',
        plan: { name: 'Продвинутый', durationDays: 30, deviceLimit: 3, unlimitedDevices: false },
        deviceLimit: 5,
        planSnapshot: {
          version: 1,
          id: 'p2',
          remnashopPlanId: null,
          name: 'Продвинутый',
          durationDays: 30,
          unlimitedDuration: false,
          trafficLimitGb: null,
          unlimitedDevices: false,
          baseDeviceLimit: 3,
          maxDeviceLimit: 10,
          selectedDeviceLimit: 5,
          extraDevicePriceKopecks: 5000,
          extraDeviceCount: 2,
          extraDeviceAmountKopecks: 10000,
          basePriceKopecks: 19900,
          originalAmountKopecks: 29900,
          activeInternalSquads: [],
          deviceLimitSelectionConfirmed: true,
          switchFromPlan: { id: 'p1', name: 'Базовый' },
        },
        addonSnapshot: {
          type: 'WHITELIST_ADDON_BUNDLE',
          name: 'Белые списки',
          planId: 'p2',
          priceKopecks: 5000,
          internalSquads: ['wl'],
        },
      })
    ).toEqual({
      title: 'Продвинутый',
      subtitle: '30 дн. · 5 устр.',
      switchFromPlanName: 'Базовый',
      bundledWhitelistAddon: true,
    })

    expect(extractPromoCodeFromSnapshot({ code: ' VIP20 ', discountPercent: 20 })).toEqual({
      code: 'VIP20',
      discountPercent: 20,
    })
  })
})
