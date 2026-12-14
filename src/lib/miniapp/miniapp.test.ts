import { describe, expect, it, vi } from 'vitest'
import { buildAdminAssignScreen, buildAdminTemplatesScreen, buildAdminTicketsScreen, buildAutoRenewalOffConfirm, buildDeviceDeleteConfirm, buildDeviceScreen, buildRichConnectionCheck, buildRichConnectionGuide, buildRichPaymentScreen, buildRichScreen, buildSbpInvoiceScreen, buildSpinResultScreen, buildSupportCategoryScreen, buildSupportPromptScreen, buildSupportThreadScreen, toBotSpinResult } from './rich-screens'
import { channelCampaign, isChannelMember, isChannelReference } from './channel-referrals'
import { miniAppDemo } from './model'
import { isMiniAppOwnedUpdate, isPaymentUpdate, isUnsupportedPaymentUpdate, isUnsupportedCallback, telegramUpdateSchema, validWebhookSecret } from './bot'
import { starsForKopecks } from './stars'
import { quoteBotPayment } from './bot-screens'
import { autoRenewalTermsLine } from '@/lib/checkout-actions'
import { formatPrice } from '@/lib/format'

describe('Telegram Mini App boundaries', () => {
  it('requires the webhook secret and never acknowledges legacy payments', () => {
    const secret = 'a'.repeat(48)
    expect(validWebhookSecret(secret, secret)).toBe(true)
    expect(validWebhookSecret('b'.repeat(48), secret)).toBe(false)
    expect(isPaymentUpdate({ pre_checkout_query: { id: 'q' } })).toBe(true)
    expect(isPaymentUpdate({ message: { successful_payment: { invoice_payload: 'legacy' } } })).toBe(true)
    expect(isUnsupportedPaymentUpdate({ message: { successful_payment: { invoice_payload: 'legacy' } } })).toBe(true)
    expect(isUnsupportedPaymentUpdate({ message: { successful_payment: { invoice_payload: 'avp:ck12345678901234567890' } } })).toBe(false)
    expect(isPaymentUpdate({ message: { text: '/start' } })).toBe(false)
    expect(isUnsupportedCallback({ callback_query: { data: 'buy_subscription' } })).toBe(true)
    expect(isUnsupportedCallback({ callback_query: { data: 'avp:devices' } })).toBe(false)
    expect(isMiniAppOwnedUpdate({ callback_query: { data: 'buy_subscription' } })).toBe(false)
    expect(isMiniAppOwnedUpdate({ callback_query: { data: 'avp:devices' } })).toBe(true)
    expect(isMiniAppOwnedUpdate({ message: { text: '/start legacy_campaign' } })).toBe(false)
    expect(isMiniAppOwnedUpdate({ message: { text: '/start ref_ABC123' } })).toBe(true)
    expect(isMiniAppOwnedUpdate({ message: { text: '/start update' } })).toBe(true)
    expect(isMiniAppOwnedUpdate({ message: { text: '/support' } })).toBe(true)
    expect(telegramUpdateSchema.safeParse({ update_id: 1, message: { message_id: 10, chat: { id: 123, type: 'private' }, from: { id: 123 }, text: '/start' } }).success).toBe(true)
    expect(telegramUpdateSchema.safeParse({ update_id: 2, message: { message_id: 11, chat: { id: 123, type: 'private' }, from: { id: 123 },
      caption: 'Текст рассылки', photo: [{ file_id: 'file-1', width: 90, height: 90 }, { file_id: 'file-2', width: 800, height: 800 }] } }).success).toBe(true)
  })
  it('accepts only current channel members', () => {
    expect(isChannelMember({ status: 'member' })).toBe(true)
    expect(isChannelMember({ status: 'restricted', is_member: true })).toBe(true)
    expect(isChannelMember({ status: 'restricted', is_member: false })).toBe(false)
    expect(isChannelMember({ status: 'left' })).toBe(false)
  })
  it('accepts the configured public channel username and matching link', () => {
    expect(isChannelReference('@alekseevVP_Official')).toBe(true)
    expect(isChannelReference('https://t.me/alekseevVP_Official')).toBe(false)
    vi.stubEnv('TELEGRAM_CHANNEL_REWARDS_ENABLED', 'true')
    vi.stubEnv('TELEGRAM_REWARD_CHANNEL_ID', '@alekseevVP_Official')
    vi.stubEnv('TELEGRAM_REWARD_CHANNEL_URL', 'https://t.me/alekseevVP_Official')
    vi.stubEnv('TELEGRAM_REWARD_PLAN_ID', 'plan-1')
    vi.stubEnv('TELEGRAM_REWARD_REFERRER_DAYS', '7')
    vi.stubEnv('TELEGRAM_REWARD_REFERRED_DAYS', '7')
    vi.stubEnv('TELEGRAM_REWARD_MAX_PER_REFERRER', '20')
    try {
      expect(channelCampaign()?.channelId).toBe('@alekseevVP_Official')
      vi.stubEnv('TELEGRAM_REWARD_CHANNEL_URL', 'https://t.me/other_channel')
      expect(channelCampaign).toThrow('Channel rewards configuration is incomplete')
    } finally { vi.unstubAllEnvs() }
  })
  it('escapes dynamic chat content and keeps subscription keys outside the chat', () => {
    const html = buildRichScreen({ screen: 'devices', overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp', devices: [{ id: 'dev-1', title: '<script>alert(1)</script>', platform: 'iOS' }] })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).not.toContain('subscriptionUrl')
    expect(html).toContain('avp:dev:dev-1')
  })
  it('referrals screen offers share and copy buttons, then the channel block', () => {
    const invite = { url: 'https://t.me/bot?start=ref_ABC123', shareUrl: 'https://t.me/share/url?url=x&text=y', headline: 'Пригласите друга — получите месяц', condition: 'Условие.', invited: 3, paid: 1, bonusDays: 30 }
    const html = buildRichScreen({ screen: 'referrals', overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp', invite,
      referral: { url: invite.url, condition: 'Канал.', invited: 0, claimed: 0, channelUrl: 'https://t.me/chan', eligible: false, ownClaimed: false } })
    expect(html).toContain('🤝 Пригласите друга — получите месяц')
    expect(html).toContain('type="url"')
    expect(html).toContain('url="https://t.me/share/url?url=x&amp;text=y"')
    expect(html).toContain('📤 Поделиться')
    expect(html).toContain('type="copy_text" text="https://t.me/bot?start=ref_ABC123"')
    expect(html).toContain('Приглашено')
    expect(html).toContain('Начислено дней')
    expect(html.indexOf('Начислено дней')).toBeLessThan(html.indexOf('📢 Вступить в канал'))
  })
  it('shows Cabinet tariff terms with Stars checkout when enabled', () => {
    const overview = { ...miniAppDemo, plans: [{ ...miniAppDemo.plans[0]!, isPlanSwitch: true,
      current: false, trafficLimitGb: 100 }] }
    const html = buildRichScreen({ screen: 'plans', overview, appUrl: 'https://cabinet.example.test/miniapp' })
    expect(html).toContain('100 ГБ')
    expect(html).toContain('<b>299 ₽</b>')
    expect(html).toContain('avp:pay:demo')
    expect(html).toContain('остаток прежнего не переносится')
  })
  it('offers browser checkout by default, signed bot checkout when enabled, and Stars', () => {
    const overview = { ...miniAppDemo, plans: [{ ...miniAppDemo.plans[0]!, priceKopecks: 40_000 }] }
    const input = { screen: 'plans' as const, overview, appUrl: 'https://cabinet.example.test/miniapp' }
    const quote = quoteBotPayment(overview, 'demo')
    const html = buildRichPaymentScreen(input, 'demo', 'signed-grant', null, quote)
    expect(html).toContain('type="web_app"')
    expect(html).toContain('https://cabinet.example.test/miniapp?tab=plans&amp;plan=demo')
    expect(html).toContain('avp:buy:demo')
    expect(html).toContain('botCheckout=signed-grant')
    expect(html).toContain('400 ₽')
    expect(html).toContain('⭐ Оплатить 134 Stars')
    expect(html.indexOf('⭐ Оплатить 134 Stars')).toBeLessThan(html.indexOf('💳 Выбрать способ оплаты'))
    expect(buildRichPaymentScreen(input, 'demo', 'signed-grant', null, { amountKopecks: 40_000, starsAmount: null }))
      .not.toContain('avp:buy:demo')
    const defaultCheckout = buildRichPaymentScreen(input, 'demo', null, null, quote)
    expect(defaultCheckout).toContain('browserCheckout=1')
    expect(defaultCheckout).not.toContain('botCheckout=')
    expect(buildRichPaymentScreen(input, 'unknown', 'signed-grant')).not.toContain('plan=demo')
    const rublesOnly = buildRichPaymentScreen({ ...input, overview: { ...overview, starsEnabled: false } }, 'demo', null)
    expect(rublesOnly).toContain('400 ₽')
    expect(rublesOnly).not.toContain('avp:buy:demo')
  })
  it('offers direct SBP on the selected tariff and keeps the amount visible', () => {
    const input = { screen: 'plans' as const, overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp' }
    const html = buildRichPaymentScreen(input, 'demo', 'grant', null, { amountKopecks: 29_900, starsAmount: 100 },
      { cardAvailable: false, sbpAvailable: true, personalDiscountPercent: 0 })
    expect(html).toContain('avp:sbp:demo')
    expect(html).toContain('🏦 СБП · 299 ₽')
    expect(html).toContain('avp:buy:demo')
    expect(html).not.toContain('Выбрать способ оплаты')
    const promo = buildRichPaymentScreen(input, 'demo', 'grant', { code: 'SALE10', discountPercent: 10 },
      { amountKopecks: 26_910, starsAmount: 90 },
      { cardAvailable: false, sbpAvailable: true, personalDiscountPercent: 0 })
    expect(promo).toContain('avp:sbpp:demo:SALE10')
    expect(promo).toContain('🏦 СБП · 269,10 ₽')
    const invoice = buildSbpInvoiceScreen({ planName: 'Демо', durationLabel: '30 дней',
      amountKopecks: 26_910, confirmationUrl: 'https://yoomoney.ru/checkout/123', promoCode: 'SALE10' })
    expect(invoice).toContain('url="https://yoomoney.ru/checkout/123"')
    expect(invoice).toContain('269,10 ₽')
    expect(invoice).toContain('avp:subscription')
  })
  it('offers two payment buttons with auto-renewal terms when a card is available', () => {
    const overview = { ...miniAppDemo, plans: [{ ...miniAppDemo.plans[0]!, priceKopecks: 40_000,
      initialDevices: 7, maxDevices: 10, extraDevicePriceKopecks: 7500, deviceAddonEnabled: true }] }
    const input = { screen: 'plans' as const, overview, appUrl: 'https://cabinet.example.test/miniapp' }
    const html = buildRichPaymentScreen(input, 'demo', 'signed-grant', null, null, { cardAvailable: true, personalDiscountPercent: 10 })
    expect(html).toContain('style="success" url="https://cabinet.example.test/miniapp?tab=plans&amp;plan=demo&amp;botCheckout=signed-grant">🔁 Оплатить с автопродлением')
    expect(html).toContain('renew=0')
    expect(html).toContain('💳 Оплатить один раз')
    expect(html.match(/style="success"/g)).toHaveLength(1)
    // 400 ₽ + 2 доп. устройства по 75 ₽ − 10% от тарифа = 510 ₽
    expect(html).toContain(autoRenewalTermsLine(formatPrice(51_000), 30))
    const oneTime = html.match(/<tg-button type="web_app" url="([^"]+)">💳 Оплатить один раз/)
    expect(oneTime?.[1]).toContain('renew=0')
  })
  it('keeps a single payment button without a card, grant, or for unlimited plans', () => {
    const input = { screen: 'plans' as const, overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp' }
    const renewal = { cardAvailable: true, personalDiscountPercent: 0 }
    for (const html of [
      buildRichPaymentScreen(input, 'demo', 'signed-grant', null, null, { ...renewal, cardAvailable: false }),
      buildRichPaymentScreen(input, 'demo', null, null, null, renewal),
      buildRichPaymentScreen({ ...input, overview: { ...miniAppDemo, plans: [{ ...miniAppDemo.plans[0]!, unlimited: true }] } },
        'demo', 'signed-grant', null, null, renewal),
      buildRichPaymentScreen(input, 'demo', 'signed-grant'),
    ]) {
      expect(html).not.toContain('автопродлением')
      expect(html).not.toContain('renew=0')
    }
  })
  it('quotes the default devices and best available discount in both currencies', () => {
    const overview = { ...miniAppDemo, plans: [{ ...miniAppDemo.plans[0]!, priceKopecks: 40_000,
      initialDevices: 7, maxDevices: 10, extraDevicePriceKopecks: 7500, deviceAddonEnabled: true }] }
    const promo = { code: 'SALE10', discountPercent: 10 }
    const quote = quoteBotPayment(overview, 'demo', promo, { personalDiscountPercent: 15, nextPurchaseDiscountPercent: 0 })
    const html = buildRichPaymentScreen({ screen: 'plans', overview, appUrl: 'https://cabinet.example.test/miniapp',
    }, 'demo', null, promo, quote)
    expect(html).toContain('490 ₽')
    expect(html).toContain('⭐ Оплатить 164 Stars')
  })
  it('uses a safe brand banner only on the bot home screen', () => {
    const input = { screen: 'home' as const, overview: miniAppDemo,
      appUrl: 'https://cabinet.example.test/miniapp', bannerUrl: 'https://cabinet.example.test/miniapp/banner.png' }
    expect(buildRichScreen(input)).toContain('<img src="https://cabinet.example.test/miniapp/banner.png">')
    expect(buildRichPaymentScreen(input, 'demo', 'signed-grant')).not.toContain('<img')
    expect(buildRichScreen({ ...input, screen: 'plans' })).not.toContain('<img')
    expect(buildRichScreen({ ...input, bannerUrl: 'http://insecure.example/banner.png' })).not.toContain('<img')
  })
  it('rounds the configured ruble price up to whole Stars', () => {
    expect(starsForKopecks(30_000, 300)).toBe(100)
    expect(starsForKopecks(30_001, 300)).toBe(101)
    expect(() => starsForKopecks(0, 300)).toThrow()
  })
  it('owns the section slash commands and renders their screens', () => {
    for (const command of ['/billing', '/bonus', '/notifications', '/settings', '/admin']) {
      expect(isMiniAppOwnedUpdate({ message: { text: command } })).toBe(true)
    }
    const billing = buildRichScreen({ screen: 'billing', overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp',
      autoRenewal: 'включено · MIR **1234', autoRenewalActive: true,
      payments: [{ title: 'AlekseevVP', amount: '299 ₽', status: 'Оплачен', date: '01.11.2026' }] })
    expect(billing).toContain('Автопродление: включено · MIR **1234')
    expect(billing).toContain('299 ₽ · Оплачен')
    expect(billing).toContain('avp:renew:off')
    expect(billing).not.toContain('type="web_app"')
    const bonus = buildRichScreen({ screen: 'bonus', overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp',
      bonus: { enabled: true, attempts: 2 } })
    expect(bonus).toContain('Доступно попыток: <b>2</b>')
    expect(buildRichScreen({ screen: 'bonus', overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp',
      bonus: { enabled: false, attempts: 0 } })).toContain('сейчас отключена')
    const inbox = buildRichScreen({ screen: 'notifications', overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp',
      inbox: { unread: 1, items: [{ title: 'Подписка продлена', date: '01.11.2026', fresh: true }] } })
    expect(inbox).toContain('Непрочитанных: 1')
    expect(inbox).toContain('Подписка продлена · новое')
    const prefs = buildRichScreen({ screen: 'settings', overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp',
      prefs: { telegram: true, email: false, broadcasts: true } })
    expect(prefs).toContain('Включены')
    expect(prefs).toContain('Выключены')
    expect(prefs).toContain('avp:set:telegram')
    expect(prefs).toContain('avp:set:email')
    expect(prefs).toContain('avp:set:broadcasts')
    expect(prefs).not.toContain('type="web_app"')
  })
  it('runs support, settings and connection flows without leaving the chat', () => {
    const appUrl = 'https://cabinet.example.test/miniapp'
    const support = buildRichScreen({ screen: 'support', overview: miniAppDemo, appUrl,
      tickets: [{ id: 'ticket-1', subject: 'Проблема с подключением', status: 'Есть ответ' }] })
    expect(support).toContain('avp:sup:new')
    expect(support).toContain('avp:supt:ticket-1')
    expect(support).not.toContain('type="web_app"')
    const categories = buildSupportCategoryScreen({ screen: 'support', overview: miniAppDemo, appUrl },
      [{ value: 'payment', label: 'Оплата', description: 'Платёж' }])
    expect(categories).toContain('avp:supcat:payment')
    const prompt = buildSupportPromptScreen({ screen: 'support', overview: miniAppDemo, appUrl },
      { title: 'Оплата', hint: 'Опишите вопрос' })
    expect(prompt).toContain('следующее сообщение')
    expect(prompt).toContain('avp:sup:cancel')
    const thread = buildSupportThreadScreen({ screen: 'support', overview: miniAppDemo, appUrl },
      { id: 'ticket-1', subject: 'Проблема с подключением', status: 'Есть ответ',
        messages: [{ from: 'admin', body: 'Попробуйте переподключиться', date: '01.11.2026' }] })
    expect(thread).toContain('🛟 Поддержка')
    expect(thread).toContain('Пишите ответ прямо в чат')
    expect(thread).toContain('avp:supc:ticket-1')
    const closed = buildSupportThreadScreen({ screen: 'support', overview: miniAppDemo, appUrl },
      { id: 'ticket-1', subject: 'Проблема с подключением', status: 'Закрыто',
        messages: [{ from: 'admin', body: 'Попробуйте переподключиться', date: '01.11.2026' }] })
    expect(closed).toContain('avp:rate:up:ticket-1')
    expect(closed).toContain('avp:rate:down:ticket-1')
    const rated = buildSupportThreadScreen({ screen: 'support', overview: miniAppDemo, appUrl },
      { id: 'ticket-1', subject: 'Проблема с подключением', status: 'Закрыто', rating: 'up',
        messages: [{ from: 'admin', body: 'Попробуйте переподключиться', date: '01.11.2026' }] })
    expect(rated).toContain('Ваша оценка')
    expect(rated).not.toContain('avp:rate:up:ticket-1')
    const connect = buildRichScreen({ screen: 'connect', overview: miniAppDemo, appUrl,
      connectUrl: 'https://panel.example.test/sub/abc123' })
    expect(connect).toContain('type="copy_text"')
    expect(connect).toContain('https://panel.example.test/sub/abc123')
    expect(connect).not.toContain('type="web_app"')
    expect(connect).toContain('avp:conn:ios')
    expect(connect).toContain('avp:conn:android')
    const guide = buildRichConnectionGuide({ screen: 'connect', overview: miniAppDemo, appUrl,
      connectUrl: 'https://panel.example.test/sub/abc123' }, 'android')
    expect(guide).toContain('Установить INCY')
    expect(guide).toContain('type="copy_text"')
    expect(guide).toContain('/open-app?url=incy%3A%2F%2Fimport%2F')
    expect(guide).toContain('avp:conn:check:android')
    expect(buildRichConnectionGuide({ screen: 'connect', overview: miniAppDemo, appUrl,
      connectUrl: 'https://panel.example.test/sub/abc123' }, 'ios')).toContain('Установить Rabbit Hole')
    expect(buildRichConnectionCheck({ screen: 'connect', overview: miniAppDemo, appUrl }, 'android', false))
      .toContain('Подключение пока не подтверждено')
    expect(buildRichConnectionCheck({ screen: 'connect', overview: miniAppDemo, appUrl }, 'android', true))
      .toContain('Первое подключение подтверждено')
    const connectNoKey = buildRichScreen({ screen: 'connect', overview: { ...miniAppDemo, subscription: null }, appUrl })
    expect(connectNoKey).toContain('avp:plans')
    const confirm = buildAutoRenewalOffConfirm({ screen: 'billing', overview: miniAppDemo, appUrl })
    expect(confirm).toContain('avp:renew:offyes')
    const promo = buildRichScreen({ screen: 'bonus', overview: miniAppDemo, appUrl,
      bonus: { enabled: true, attempts: 0 }, promoCodes: [{ code: 'SALE10', discountPercent: 10, expiresAt: null }] })
    expect(promo).toContain('SALE10')
    // Промокод применяется нажатием: открываются тарифы уже со скидкой.
    expect(promo).toContain('avp:promo:SALE10')
    expect(promo).not.toContain('type="copy_text"')
    // Кнопка перехода к полному списку промокодов.
    expect(promo).toContain('avp:promos')
    const promos = buildRichScreen({ screen: 'promos', overview: miniAppDemo, appUrl,
      promoCodes: [{ code: 'SALE10', discountPercent: 10, expiresAt: null }, { code: 'VIP25', discountPercent: 25, expiresAt: null }] })
    expect(promos).toContain('VIP25')
    expect(promos).toContain('avp:promo:VIP25')
    expect(promos).toContain('avp:bonus')
    const plans = buildRichScreen({ screen: 'plans', overview: miniAppDemo, appUrl })
    expect(plans).not.toContain('type="web_app"')
    const promoPlans = buildRichScreen({ screen: 'plans', overview: miniAppDemo, appUrl,
      activePromo: { code: 'SALE10', discountPercent: 10 } })
    expect(promoPlans).toContain('Промокод <b>SALE10</b> применён')
    expect(promoPlans).toContain('avp:payp:')
    expect(promoPlans).toContain('avp:plans')
    const paymentPromoCode = { code: 'SALE10', discountPercent: 10 }
    const paymentPromo = buildRichPaymentScreen({ screen: 'plans', overview: miniAppDemo, appUrl }, 'demo', 'signed-grant',
      paymentPromoCode, quoteBotPayment(miniAppDemo, 'demo', paymentPromoCode))
    expect(paymentPromo).toContain('promo=SALE10')
    expect(paymentPromo).toContain('avp:buyp:demo:SALE10')
    expect(paymentPromo).toContain('⭐ Оплатить 90 Stars')
  })
  it('gives admins a native ticket queue in the bot', () => {
    const appUrl = 'https://cabinet.example.test/miniapp'
    const admin = buildRichScreen({ screen: 'admin', overview: miniAppDemo, appUrl, admin: true,
      adminStats: { users: 10, activeSubscriptions: 5, paymentsToday: 1, openTickets: 2 } })
    expect(admin).toContain('avp:admt')
    const list = buildAdminTicketsScreen({ screen: 'admin', overview: miniAppDemo, appUrl },
      [{ id: 'ticket-1', subject: 'Проблема с подключением', status: 'Ждёт ответа', userLabel: '@ivan', date: '01.11.2026', fresh: true }])
    expect(list).toContain('avp:admt:ticket-1')
    expect(list).toContain('@ivan')
    expect(list).toContain('🔴')
    const thread = buildSupportThreadScreen({ screen: 'admin', overview: miniAppDemo, appUrl },
      { id: 'ticket-1', subject: 'Проблема с подключением', status: 'Ждёт ответа', userLabel: '@ivan',
        messages: [{ from: 'user', body: 'Не подключается', date: '01.11.2026' }] }, { viewer: 'admin' })
    expect(thread).toContain('👤 Пользователь')
    expect(thread).toContain('@ivan')
    expect(thread).toContain('Пишите ответ прямо в чат')
    expect(thread).toContain('avp:admq:ticket-1')
    expect(thread).toContain('avp:adma:ticket-1')
    expect(thread).toContain('avp:admn:ticket-1')
    expect(thread).toContain('avp:admc:ticket-1')
    const assign = buildAdminAssignScreen({ screen: 'admin', overview: miniAppDemo, appUrl },
      { id: 'ticket-1', subject: 'Проблема с подключением' },
      [{ id: 'admin-1', label: '@ivan', current: true }])
    expect(assign).toContain('avp:admas:ticket-1:admin-1')
    expect(assign).toContain('✅ @ivan')
    expect(assign).toContain('avp:admt:ticket-1')
    const templates = buildAdminTemplatesScreen({ screen: 'admin', overview: miniAppDemo, appUrl },
      { id: 'ticket-1', subject: 'Проблема с подключением' },
      [{ label: '🔄 Переподключение', text: 'Добавьте подписку заново.' }])
    expect(templates).toContain('avp:admqs:ticket-1:0')
    expect(templates).toContain('🔄 Переподключение')
    expect(templates).toContain('avp:admt:ticket-1')
    expect(buildAdminTicketsScreen({ screen: 'admin', overview: miniAppDemo, appUrl }, [])).toContain('Открытых обращений нет')
  })
  it('shows service stats only to admins', () => {
    const html = buildRichScreen({ screen: 'admin', overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp',
      admin: true, adminAccess: true, adminStats: { users: 120, activeSubscriptions: 87, paymentsToday: 5, openTickets: 2 } })
    expect(html).toContain('Активные подписки')
    expect(html).toContain('tab=admin')
    expect(buildRichScreen({ screen: 'admin', overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp' })).not.toContain('Пользователи')
    expect(buildRichScreen({ screen: 'home', overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp' })).not.toContain('Админка')
  })
  it('gives moderators the ticket queue but not stats, broadcasts or the admin panel', () => {
    const html = buildRichScreen({ screen: 'admin', overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp',
      admin: true, adminAccess: false, adminStats: { users: 120, activeSubscriptions: 87, paymentsToday: 5, openTickets: 2 } })
    expect(html).toContain('avp:admt')
    expect(html).not.toContain('avp:bc:new')
    expect(html).not.toContain('avp:ops:')
    expect(html).not.toContain('Активные подписки')
    expect(html).not.toContain('tab=admin')
    const adminHtml = buildRichScreen({ screen: 'admin', overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp',
      admin: true, adminAccess: true })
    expect(adminHtml).toContain('avp:bc:new')
    for (const action of ['search', 'issues', 'report', 'watch']) expect(adminHtml).toContain(`avp:ops:${action}`)
    expect(adminHtml).toContain('tab=admin')
  })
  it('runs in-chat actions: device removal, wheel spin and mark-all-read', () => {
    const input = { screen: 'devices' as const, overview: miniAppDemo, appUrl: 'https://cabinet.example.test/miniapp' }
    const devices = buildRichScreen({ ...input, devices: [{ id: 'dev-1', title: 'iPhone', platform: 'iOS' }, { id: 'dev-2', title: 'MacBook', platform: 'macOS' }] })
    expect(devices).toContain('avp:dev:dev-1')
    expect(devices).toContain('avp:dev:dev-2')
    expect(devices).not.toContain('avp:devdel:dev-1')
    const card = buildDeviceScreen(input, { id: 'dev-1', title: 'iPhone', platform: 'iOS' })
    expect(card).toContain('📱 iPhone')
    expect(card).toContain('avp:devdel:dev-1')
    expect(card).toContain('avp:devices')
    const confirm = buildDeviceDeleteConfirm(input, { id: 'dev-1', title: 'iPhone', platform: 'iOS' })
    expect(confirm).toContain('Удалить устройство?')
    expect(confirm).toContain('avp:devyes:dev-1')
    expect(confirm).toContain('avp:devices')
    const spin = buildSpinResultScreen({ ...input, screen: 'bonus' }, { prizeTitle: '7 дней подписки', prizeDescription: null,
      promoCode: 'BONUS-7', promoCodeExpiresAt: '2026-12-01T00:00:00Z', remainingAttempts: 1 })
    expect(spin).toContain('🎉 7 дней подписки')
    expect(spin).toContain('BONUS-7')
    expect(spin).toContain('type="copy_text"')
    expect(spin).toContain('avp:spin')
    expect(spin).not.toContain('Скидка')
    const rewardOverview = { ...miniAppDemo, deviceCount: 4, subscription: { ...miniAppDemo.subscription!, deviceLimit: 4, rewardDeviceLine: '+1 устройство из рулетки до 08.12.2026' } }
    for (const screen of ['home', 'devices'] as const) {
      const html = buildRichScreen({ ...input, screen, overview: rewardOverview })
      expect(html).toMatch(/4\s*(<\/b>)?\s*(из|\/)\s*4/)
      expect(html).toContain('+1 устройство из рулетки до 08.12.2026')
    }
    expect(buildRichScreen({ ...input, screen: 'home' })).not.toContain('из рулетки')
    const discountSpin = buildSpinResultScreen({ ...input, screen: 'bonus' }, toBotSpinResult({
      prize: { title: 'Скидка 15% на продление', description: null },
      promoCode: null, promoCodeExpiresAt: null, remainingAttempts: 0,
      activeDiscount: { percent: 20, expiresAt: '2027-02-01T00:00:00Z', text: 'Скидка 20% на следующее продление до 01.02.2027 <b>' },
    }))
    expect(discountSpin).toContain('🎉 Скидка 15% на продление')
    expect(discountSpin).toContain('Скидка 20% на следующее продление до 01.02.2027 &lt;b&gt;')
    const bonus = buildRichScreen({ ...input, screen: 'bonus', bonus: { enabled: true, attempts: 2 } })
    expect(bonus).toContain('Крутить колесо · 2')
    const inbox = buildRichScreen({ ...input, screen: 'notifications', inbox: { unread: 3, items: [{ title: 'Подписка продлена', date: '01.11.2026', fresh: true }] } })
    expect(inbox).toContain('avp:readall')
    expect(inbox).toContain('Прочитать все')
    const billing = buildRichScreen({ ...input, screen: 'billing' })
    expect(billing).toContain('avp:pay:demo')
    expect(billing).toContain('Продлить')
  })
  it('does not render an empty rich button row when optional features are off', () => {
    const overview = { ...miniAppDemo, support: false, referrals: false }
    const html = buildRichScreen({ screen: 'home', overview, appUrl: 'https://cabinet.example.test/miniapp' })
    expect(html).not.toContain('<tg-button-row></tg-button-row>')
  })
})
