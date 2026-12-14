import { escapeTelegramHtml as escape } from '@/lib/telegram-format'
import type { MiniAppOverview } from './model'
import type { ReferralInvite } from '@/lib/referral-invite'
import { formatPrice } from '@/lib/format'
import type { ActiveDiscountView } from '@/lib/bonus-box-overview'
import { autoRenewalTermsLine, getCheckoutActions } from '@/lib/checkout-actions'
import { formatMonthlyHint, planMonthlyPriceKopecks, showsMonthlyPrice } from '@/lib/plan-showcase'
import { calculateRenewalPricing } from '@/lib/renewal-pricing'
import { buildRabbitHoleLink } from '@/lib/rabbit-hole'
import { VPN_APP_INSTALL_URLS } from '@/lib/vpn-app-links'

export { cb, row, table }

export type BotScreen = 'home' | 'more' | 'subscription' | 'plans' | 'billing' | 'devices' | 'bonus' | 'promos' | 'notifications' | 'referrals' | 'support' | 'connect' | 'settings' | 'admin'
export type BotConnectPlatform = 'ios' | 'android' | 'windows' | 'macos'
export const botScreens: BotScreen[] = ['home', 'more', 'subscription', 'plans', 'billing', 'devices', 'bonus', 'promos', 'notifications', 'referrals', 'support', 'connect', 'settings', 'admin']
export type BotDevice = { id: string; title: string; platform: string }
export type BotSpinResult = { prizeTitle: string; prizeDescription: string | null; promoCode: string | null; promoCodeExpiresAt: string | null; remainingAttempts: number; discountText?: string | null }

// Результат открытия бокса для экрана бота; фактическая скидка может отличаться от выигранной.
export function toBotSpinResult(spin: {
  prize: { title: string; description: string | null }
  promoCode: string | null
  promoCodeExpiresAt: string | null
  remainingAttempts: number
  activeDiscount?: ActiveDiscountView | null
}): BotSpinResult {
  return {
    prizeTitle: spin.prize.title,
    prizeDescription: spin.prize.description,
    promoCode: spin.promoCode,
    promoCodeExpiresAt: spin.promoCodeExpiresAt,
    remainingAttempts: spin.remainingAttempts,
    discountText: spin.activeDiscount?.text ?? null,
  }
}
export type BotTicket = { id: string; subject: string; status: string }
export type BotThreadMessage = { from: 'user' | 'admin'; body: string; date: string; attachments?: Array<{ fileName: string; imageUrl?: string | null }> }
export type BotPromoCode = { code: string; discountPercent: number; expiresAt: string | null }
export type BotPaymentQuote = { amountKopecks: number; starsAmount: number | null }
export type RichScreenInput = {
  screen: BotScreen
  /** Полный доступ администратора: статистика, рассылки, панель. Модератору — только обращения. */
  adminAccess?: boolean
  overview: MiniAppOverview | null
  appUrl: string
  bannerUrl?: string
  brandName?: string
  invite?: ReferralInvite | null
  referral?: { url: string; condition: string; invited: number; claimed: number; channelUrl: string | null; eligible: boolean; ownClaimed: boolean }
  devices?: BotDevice[]
  tickets?: BotTicket[]
  payments?: Array<{ title: string; amount: string; status: string; date: string }>
  autoRenewal?: string | null
  autoRenewalActive?: boolean
  bonus?: { enabled: boolean; attempts: number }
  promoCodes?: BotPromoCode[]
  /// Промокод, применённый к экрану тарифов и оплаты (выбран нажатием в боте)
  activePromo?: { code: string; discountPercent: number } | null
  connectUrl?: string | null
  inbox?: { unread: number; items: Array<{ title: string; date: string; fresh: boolean }> }
  prefs?: { telegram: boolean; email: boolean; broadcasts: boolean }
  adminStats?: { users: number; activeSubscriptions: number; paymentsToday: number; openTickets: number }
  admin?: boolean
  notice?: string
}
const titles: Record<BotScreen, string> = {
  home: 'Главная', more: 'Все функции', subscription: 'Моя подписка', plans: 'Тарифы', billing: 'Платежи', devices: 'Устройства',
  bonus: '🎁 Бонусы', promos: '🏷 Промокоды', notifications: '🔔 Уведомления', referrals: '🤝 Пригласить друга', support: '🛟 Поддержка',
  connect: '🔌 Подключение', settings: '⚙️ Настройки', admin: '🛠 Управление сервисом',
}
const cb = (label: string, screen: string, style = 'primary') => `<tg-button type="callback_data" style="${style}" data="avp:${escape(screen)}">${escape(label)}</tg-button>`
const row = (...buttons: string[]) => `<tg-button-row>${buttons.join('')}</tg-button-row>`
const copyBtn = (label: string, text: string) => `<tg-button type="copy_text" text="${escape(text)}">${escape(label)}</tg-button>`
const urlBtn = (label: string, url: string) => `<tg-button type="url" style="primary" url="${escape(url)}">${escape(label)}</tg-button>`
const table = (rows: string[][]) => `<table bordered compact>${rows.map(cells => `<tr>${cells.map(cell => `<td>${escape(cell)}</td>`).join('')}</tr>`).join('')}</table>`
const brandHeader = (bannerUrl?: string, brandName = 'Личный кабинет', hero = false) =>
  hero && bannerUrl && /^https:\/\//.test(bannerUrl)
    ? `<img src="${escape(bannerUrl)}">`
    : `<p><b>${escape(brandName)}</b></p>`
const deviceEmoji = (platform: string) => {
  const value = platform.toLowerCase()
  if (value.includes('tv')) return '📺'
  if (value.includes('mac') || value.includes('windows') || value.includes('linux') || value.includes('pc')) return '💻'
  if (value.includes('ios') || value.includes('iphone') || value.includes('android')) return '📱'
  return '📟'
}
const statusDot = (sub: MiniAppOverview['subscription'] | null | undefined) => !sub ? '⚪' : sub.usable ? '🟢' : '🔴'
const footer = (screen: BotScreen) => screen === 'home' ? '' : `<hr>${row(cb('← Главная', 'home'),
  ...(['subscription', 'billing', 'devices', 'notifications', 'support'].includes(screen) ? [cb('Обновить', screen)] : []))}`

// Pure renderer: no personal key, password, initData or panel token can enter its DTO.
export function buildRichScreen(input: RichScreenInput) {
  const app = (label: string, tab: string) => {
    const url = new URL(input.appUrl); url.searchParams.set('tab', tab)
    return `<tg-button type="web_app" style="success" url="${escape(url.toString())}">${escape(label)}</tg-button>`
  }
  const homeBanner = input.bannerUrl ?? (input.brandName?.toLowerCase() === 'alekseevvp'
    ? new URL('/miniapp/avp-bot-header.png', input.appUrl).toString() : undefined)
  const parts = [brandHeader(input.screen === 'home' ? homeBanner : undefined, input.brandName, input.screen === 'home')]
  if (input.screen !== 'home') parts.push(`<p><b>${titles[input.screen]}</b></p>`)
  if (input.notice) parts.push(`<blockquote>💬 ${escape(input.notice)}</blockquote>`)
  const data = input.overview
  if (!data) {
    parts.push('<p>👋 Подписка, устройства и обращения — в одном месте.</p><p>Войдите через Telegram, чтобы открыть свой кабинет.</p>', row(app('🚀 Открыть кабинет', 'home')))
    return parts.join('')
  }
  if (data.warning) parts.push(`<p>⚠️ ${escape(data.warning)}</p>`)
  const sub = data.subscription
  const currentPlan = data.plans.find(plan => plan.current && !plan.isPromo) ?? null
  switch (input.screen) {
    case 'home':
    case 'subscription':
      parts.push(`<p><b>${escape(sub?.usable ? 'Доступ активен' : sub?.title || 'Выберите тариф')}</b></p>`)
      if (sub) parts.push(`<p>${escape(sub.planName)} · ${sub.daysLeft == null ? 'без ограничения срока' : `ещё ${Math.max(0, sub.daysLeft)} дн.`}<br>${data.deviceCount}${sub.deviceLimit ? ` из ${sub.deviceLimit}` : ''} устройств${sub.expiresAt && sub.daysLeft != null ? ` · до ${new Date(sub.expiresAt).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' })}` : ''}</p>`)
      if (sub?.rewardDeviceLine) parts.push(`<p>🎁 ${escape(sub.rewardDeviceLine)}</p>`)
      if (!sub) parts.push('<p>Оформите подписку, чтобы получить персональную ссылку для подключения.</p>')
      parts.push(row(cb(sub?.usable ? 'Подключить VPN  →' : 'Выбрать тариф  →', sub?.usable ? 'connect' : 'plans')))
      if (input.screen === 'home') parts.push(
        row(cb(sub?.usable ? 'Тарифы и продление' : 'Как подключиться', sub?.usable ? 'plans' : 'connect', 'link'),
          cb('Мои устройства', 'devices', 'link')),
        row(cb('История оплат', 'billing', 'link'),
          ...(data.support ? [cb('Поддержка', 'support', 'link')] : [cb('Все функции', 'more', 'link')])),
        ...(data.support ? [row(cb('Все функции  →', 'more', 'link'))] : []))
      break
    case 'more':
      parts.push(row(cb('Моя подписка', 'subscription', 'link'), cb('Уведомления', 'notifications', 'link')),
        row(cb('Бонусы', 'bonus', 'link'), cb('Промокоды', 'promos', 'link')),
        ...(data.referrals || data.support ? [row(...(data.referrals ? [cb('Пригласить друга', 'referrals', 'link')] : []),
          ...(data.support ? [cb('Поддержка', 'support', 'link')] : []))] : []),
        row(cb('Настройки', 'settings', 'link'), ...(input.admin ? [cb('Управление', 'admin', 'link')] : [])))
      break
    case 'plans': {
      const promo = input.activePromo ?? null
      if (promo) parts.push(`<p>🏷 Промокод <b>${escape(promo.code)}</b> применён: скидка ${promo.discountPercent}% уже учтена в ценах ниже.</p>`)
      if (!data.plans.length) parts.push('<p>Для вашего аккаунта сейчас нет доступных тарифов.</p>')
      for (const plan of data.plans) {
        const discounted = promo && !plan.isPromo ? Math.round(plan.priceKopecks * (100 - promo.discountPercent) / 100) : null
        const monthlyHint = discounted != null
          ? showsMonthlyPrice({ priceKopecks: discounted, durationDays: plan.days, unlimitedDuration: plan.unlimited, isPromo: plan.isPromo })
            ? formatMonthlyHint(planMonthlyPriceKopecks(discounted, plan.days), plan.savingsPercent) : null
          : plan.monthlyHint
        const priceLine = plan.isPromo ? '<b>Бесплатно</b>'
          : `${discounted != null ? `<s>${escape(formatPrice(plan.priceKopecks))}</s> <b>${escape(formatPrice(discounted))}</b>` : `<b>${escape(formatPrice(plan.priceKopecks))}</b>`}${monthlyHint ? ` · ${escape(monthlyHint)}` : ''}`
        const action = plan.isPromo ? cb('Получить доступ', `buy:${plan.id}`)
          : promo ? cb(plan.current ? `Продлить · −${promo.discountPercent}%` : `Выбрать · −${promo.discountPercent}%`, `payp:${plan.id}:${promo.code}`)
          : cb(plan.current ? 'Продлить тариф' : 'Выбрать тариф', `pay:${plan.id}`)
        parts.push('<hr>', `<p><b>${plan.current ? 'Ваш тариф · ' : ''}${escape(plan.name)}${plan.popular ? ' · Выгодно' : ''}</b></p>`,
          `<p>${plan.unlimited ? 'Без срока' : `${plan.days} дней`} · ${plan.unlimitedDevices ? 'безлимит устройств' : plan.deviceAddonEnabled ? `${plan.devices}–${plan.maxDevices} устройств` : `${plan.initialDevices} устройств`}${plan.trafficLimitGb == null ? ' · безлимит трафика' : ` · ${plan.trafficLimitGb} ГБ`}</p>`,
          `<p>${priceLine}</p>`, row(action))
      }
      if (promo) parts.push(row(cb('✖️ Убрать промокод', 'plans')))
      parts.push('<hr><p>Продление того же тарифа добавляет дни. При смене тарифа начинается новый срок: остаток прежнего не переносится.</p>')
      break
    }
    case 'billing': {
      parts.push(`<p><b>${statusDot(sub)} ${escape(sub?.title || 'Подписка пока не оформлена')}</b></p>`)
      if (input.autoRenewal) parts.push(`<p>🔁 Автопродление: ${escape(input.autoRenewal)}</p>`)
      if (currentPlan) parts.push(row(cb(`Продлить · ${formatPrice(currentPlan.priceKopecks)}`, `pay:${currentPlan.id}`)))
      if (input.autoRenewalActive) parts.push(row(cb('⏸ Отключить автопродление', 'renew:off')))
      if (!input.payments?.length) parts.push('<p>Оплат пока не было. История появится после первой покупки.</p>')
      if (input.payments?.length) {
        parts.push('<p><b>Последние операции</b></p>')
        for (const payment of input.payments.slice(0, 5)) parts.push(`<p>${escape(payment.date)} · ${escape(payment.title)}<br><b>${escape(payment.amount)} · ${escape(payment.status)}</b></p>`)
      }
      break
    }
    case 'devices': {
      parts.push(`<p>Подключено устройств: <b>${data.deviceCount}</b>${sub?.deviceLimit ? ` из ${sub.deviceLimit}` : ''}. Список синхронизирован с кабинетом.</p>`)
      if (sub?.rewardDeviceLine) parts.push(`<p>🎁 ${escape(sub.rewardDeviceLine)}</p>`)
      if (!input.devices?.length) parts.push('<p>Подключённых устройств пока нет. Откройте инструкцию и добавьте первое.</p>')
      if (input.devices?.length) {
        parts.push('<p>Выберите устройство, чтобы открыть управление.</p>')
        for (const device of input.devices.slice(0, 8)) {
          parts.push(row(cb(`${deviceEmoji(device.platform)} ${device.title.slice(0, 20)}`, `dev:${device.id}`)))
        }
      }
      const addonOption = data.deviceAddon?.options[0]
      if (addonOption) parts.push(row(cb(`➕ Добавить устройство — ${formatPrice(addonOption.priceKopecks)}`, 'addev')))
      parts.push(row(cb('📲 Подключить устройство', 'connect')))
      break
    }
    case 'connect': {
      if (!sub?.usable) {
        parts.push('<p>Сначала оформите подписку — после этого появится ключ для подключения.</p>',
          row(cb('💎 Выбрать тариф', 'plans', 'success')))
        break
      }
      parts.push('<p>На каком устройстве хотите включить VPN?</p>',
        row(cb('📱 iPhone / iPad', 'conn:ios'), cb('🤖 Android', 'conn:android')),
        row(cb('💻 Windows', 'conn:windows'), cb('🖥 Mac', 'conn:macos')))
      if (input.connectUrl) parts.push(row(copyBtn('📋 Просто скопировать ключ', input.connectUrl)),
        '<p>Ключ персональный — не пересылайте его другим.</p>')
      else parts.push('<p>Ключ пока недоступен. Обновите экран или напишите в поддержку.</p>',
        row(cb('🔄 Обновить', 'connect'), cb('🛟 Поддержка', 'sup:new')))
      break
    }
    case 'bonus': {
      if (input.bonus && !input.bonus.enabled) {
        parts.push('<p>Бонусная программа сейчас отключена. Загляните позже.</p>')
        break
      }
      const attempts = input.bonus?.attempts ?? 0
      parts.push('<p><b>🎡 Колесо подарков</b></p>', attempts > 0
        ? `<p>Доступно попыток: <b>${attempts}</b></p><blockquote>Приз начисляется сразу, не закрывая чат.</blockquote>`
        : '<blockquote>Новые попытки появляются за задания, покупки и приглашения друзей.</blockquote>')
      if (attempts > 0) parts.push(row(cb(`🎡 Крутить колесо · ${attempts}`, 'spin', 'success')))
      if (input.promoCodes?.length) {
        const top = input.promoCodes.slice(0, 3)
        parts.push('<hr><p><b>🏷 Ваши промокоды</b></p>',
          table(top.map(promo => [`${promo.code} · −${promo.discountPercent}%`,
            promo.expiresAt ? `до ${new Date(promo.expiresAt).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' })}` : 'без срока'])),
          '<blockquote>Нажмите на промокод — тарифы откроются уже со скидкой.</blockquote>')
        for (const promo of top) {
          parts.push(row(cb(`🏷 Применить ${promo.code} · −${promo.discountPercent}%`, `promo:${promo.code}`, 'success')))
        }
        parts.push(row(input.promoCodes.length > 3
          ? cb(`📋 Все промокоды · ${input.promoCodes.length}`, 'promos')
          : cb('📋 Все промокоды', 'promos')))
      }
      if (data.referrals) parts.push(row(cb('🤝 Пригласить друга', 'referrals')))
      break
    }
    case 'promos': {
      const promos = input.promoCodes ?? []
      if (!promos.length) {
        parts.push('<p>Активных промокодов пока нет.</p>',
          '<blockquote>Промокоды появляются за колесо подарков, приветственные бонусы и объединение кодов.</blockquote>',
          row(cb('🎁 К бонусам', 'bonus', 'success')))
        break
      }
      parts.push(`<p>Активных промокодов: <b>${promos.length}</b></p>`,
        table(promos.map(promo => [`${promo.code} · −${promo.discountPercent}%`,
          promo.expiresAt ? `до ${new Date(promo.expiresAt).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' })}` : 'без срока'])),
        '<blockquote>Нажмите на промокод — тарифы откроются уже со скидкой.</blockquote>')
      for (const promo of promos.slice(0, 10)) {
        parts.push(row(cb(`🏷 Применить ${promo.code} · −${promo.discountPercent}%`, `promo:${promo.code}`, 'success')))
      }
      parts.push(row(cb('🎁 К бонусам', 'bonus')))
      break
    }
    case 'notifications': {
      const unread = input.inbox?.unread ?? 0
      parts.push(unread > 0 ? `<p><b>📬 Непрочитанных: ${unread}</b></p>` : '<p>✅ Все уведомления прочитаны.</p>')
      if (input.inbox?.items.length) parts.push(table(input.inbox.items.map(item => [item.date, item.fresh ? `${item.title} · новое` : item.title])))
      if (input.inbox && !input.inbox.items.length) parts.push('<p>Здесь появятся важные события подписки и сообщения сервиса.</p>')
      if (unread > 0) parts.push(row(cb('✅ Прочитать все', 'readall', 'success')))
      break
    }
    case 'referrals': {
      const r = input.referral
      const inv = input.invite
      if (inv) {
        parts.push(`<p><b>🤝 ${escape(inv.headline)}</b></p>`, `<p>${escape(inv.condition)}</p>`,
          table([['👥 Приглашено', String(inv.invited)], ['💳 Оплатили', String(inv.paid)], ['🎁 Начислено дней', String(inv.bonusDays)]]),
          row(urlBtn('📤 Поделиться', inv.shareUrl), copyBtn('📋 Скопировать ссылку', inv.url)))
      }
      if (!inv) parts.push('<p><b>🤝 Бонус за друга</b></p>', `<p>${escape(r?.condition || 'Программа бонусов за вступление в канал готовится.')}</p>`)
      if (r) {
        if (inv) parts.push('<p><b>📢 Бонус за вступление в канал</b></p>', `<p>${escape(r.condition)}</p>`)
        parts.push(table(inv ? [['👥 Позвали в канал', String(r.invited)], ['✅ Вступили в канал', String(r.claimed)]]
          : [['👥 Приглашено', String(r.invited)], ['🎁 Бонусов подтверждено', String(r.claimed)]]))
        if (!inv) parts.push(row(copyBtn('📋 Скопировать ссылку', r.url)))
        if (r.channelUrl) parts.push(row(urlBtn('📢 Вступить в канал', r.channelUrl)))
        if (r.eligible && !r.ownClaimed) parts.push(row(cb('✅ Я вступил, проверить', 'claim', 'success')))
        if (r.ownClaimed) parts.push('<p>Бонус подтверждён. Начисление выполняется через общую очередь кабинета.</p>')
      }
      break
    }
    case 'support': {
      parts.push('<p>Отвечаем прямо здесь, в чате. История обращений сохраняется и в кабинете.</p>')
      if (!input.tickets?.length) parts.push('<p>Открытых обращений нет.</p>')
      if (input.tickets?.length) {
        parts.push('<p><b>📨 Открытые обращения</b></p>', table(input.tickets.map(ticket => [ticket.subject, ticket.status])))
        for (const ticket of input.tickets.slice(0, 5)) {
          parts.push(row(cb(`💬 ${ticket.subject.slice(0, 22)} · ${ticket.status}`, `supt:${ticket.id}`)))
        }
      }
      parts.push(row(cb('✍️ Написать в поддержку', 'sup:new', 'success')),
        '<p>По вопросам оплаты укажите номер заказа.</p>')
      break
    }
    case 'settings': {
      parts.push('<p>Каналы уведомлений. Нажмите, чтобы переключить — настройка сразу действует и в кабинете.</p>')
      if (input.prefs) {
        const toggle = (label: string, key: string, enabled: boolean) => cb(`${enabled ? '✅' : '⛔️'} ${label}`, `set:${key}`, enabled ? 'success' : 'primary')
        parts.push(table([
          ['✈️ Telegram', input.prefs.telegram ? 'Включены' : 'Выключены'],
          ['📧 Email', input.prefs.email ? 'Включены' : 'Выключены'],
          ['📢 Рассылки', input.prefs.broadcasts ? 'Включены' : 'Выключены'],
        ]),
        row(toggle('Telegram', 'telegram', input.prefs.telegram), toggle('Email', 'email', input.prefs.email)),
        row(toggle('Рассылки', 'broadcasts', input.prefs.broadcasts)))
      }
      break
    }
    case 'admin':
      if (input.admin) {
        if (input.adminAccess && input.adminStats) parts.push(table([
          ['👥 Пользователи', String(input.adminStats.users)],
          ['📡 Активные подписки', String(input.adminStats.activeSubscriptions)],
          ['💳 Оплаты сегодня', String(input.adminStats.paymentsToday)],
          ['🛟 Открытые тикеты', String(input.adminStats.openTickets)],
        ]))
        if (input.adminAccess) {
          parts.push(row(cb('🔎 Найти клиента', 'ops:search', 'success')),
            row(cb('🛟 Обращения', 'admt'), cb('💳 Проблемы с оплатой', 'ops:issues')),
            row(cb('📊 Отчёт', 'ops:report'), cb('📡 Серверы', 'ops:watch')),
            row(cb('📢 Рассылка', 'bc:new'), app('🛠 Панель', 'admin')))
        } else {
          parts.push(row(cb('🛟 Обращения пользователей', 'admt', 'success')))
        }
      }
      break
  }
  parts.push(footer(input.screen))
  return parts.join('')
}

// Экран «что нового» для переходов по ссылке /start update из анонса в канале.
export function buildWhatsNewScreen(input: RichScreenInput) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>⚡️ Обновление: всё главное — прямо в боте</b></p>',
    '<p>Больше не нужно заходить в кабинет за каждой мелочью. Самое нужное делается прямо в чате — быстро и в пару тапов:</p>',
    table([
      ['💳 Оплата', 'Stars и СБП прямо из бота'],
      ['🛟 Поддержка', 'Обращение и переписка — как обычный чат'],
      ['🔌 Подключение', 'Инструкция по устройству и проверка первого подключения'],
      ['⚙️ Настройки', 'Каналы уведомлений переключаются кнопками'],
      ['💰 Биллинг и бонусы', 'Автопродление и промокоды под рукой'],
    ]),
    row(cb('🔌 Подключить VPN', 'connect', 'success'), cb('💎 Тарифы', 'plans')),
    row(cb('💳 Платежи', 'billing'), cb('🎁 Бонусы', 'bonus')),
    row(cb('🛟 Поддержка', 'support'), cb('⚙️ Настройки', 'settings'))]
  if (input.overview) {
    parts.push(row(cb('🏠 На главную', 'home')))
  } else {
    parts.push('<p>Войдите через Telegram, чтобы бот показал вашу подписку.</p>',
      row(cb('🏠 На главную', 'home', 'success')))
  }
  return parts.join('')
}

export function buildRichConnectionGuide(input: RichScreenInput, platform: BotConnectPlatform) {
  const sub = input.overview?.subscription
  if (!sub?.usable) return buildRichScreen({ ...input, screen: 'connect' })
  const details = {
    ios: { device: 'iPhone / iPad', app: 'Rabbit Hole', installUrl: VPN_APP_INSTALL_URLS.rabbitHole,
      step: 'В Rabbit Hole откройте Configs, нажмите «+» и добавьте подписку. Затем выберите сервер и включите VPN.' },
    android: { device: 'Android', app: 'INCY', installUrl: VPN_APP_INSTALL_URLS.incy,
      step: 'В INCY добавьте подписку из буфера обмена, выберите сервер и включите VPN.' },
    windows: { device: 'Windows', app: 'HAPP', installUrl: VPN_APP_INSTALL_URLS.happ,
      step: 'В HAPP добавьте подписку из буфера обмена, выберите сервер и включите VPN.' },
    macos: { device: 'Mac', app: 'Rabbit Hole', installUrl: VPN_APP_INSTALL_URLS.rabbitHole,
      step: 'В Rabbit Hole откройте Configs, нажмите «+» и добавьте подписку. Затем выберите сервер и включите VPN.' },
  }[platform]
  const parts = [brandHeader(input.bannerUrl, input.brandName),
    `<p><b>🔌 Подключение · ${details.device}</b></p>`,
    `<p><b>1. Установите ${details.app}</b></p>`, row(urlBtn(`⬇️ Установить ${details.app}`, details.installUrl))]
  if (!input.connectUrl) {
    parts.push('<p>Ключ пока недоступен. Обновите экран или напишите в поддержку.</p>',
      row(cb('🔄 Обновить', `conn:${platform}`), cb('🛟 Поддержка', 'sup:new')),
      row(cb('← Другое устройство', 'connect')))
    return parts.join('')
  }
  const target = platform === 'android' ? `incy://import/${input.connectUrl}`
    : platform === 'windows' ? `happ://add/${input.connectUrl}`
    : buildRabbitHoleLink(input.connectUrl)
  const bridge = new URL('/open-app', input.appUrl)
  bridge.searchParams.set('url', target)
  bridge.searchParams.set('app', details.app)
  parts.push('<p><b>2. Добавьте подписку</b></p>',
    row(urlBtn(`↗️ Добавить в ${details.app}`, bridge.toString())),
    row(copyBtn('📋 Скопировать ключ', input.connectUrl)),
    '<p>Если приложение не открылось автоматически, скопируйте ключ и добавьте его вручную. Не пересылайте ключ другим.</p>',
    '<p><b>3. Включите VPN</b></p>', `<p>${details.step}</p>`,
    row(cb('✅ Проверить первое подключение', `conn:check:${platform}`, 'success')),
    row(cb('🛟 Не получилось', 'sup:new'), cb('← Другое устройство', 'connect')))
  return parts.join('')
}

export function buildRichConnectionCheck(input: RichScreenInput, platform: BotConnectPlatform, connected: boolean, limited = false) {
  const parts = [brandHeader(input.bannerUrl, input.brandName),
    connected ? '<p><b>✅ Первое подключение подтверждено</b></p>'
      : limited ? '<p><b>⏳ Повторите проверку через минуту</b></p>'
        : '<p><b>⏳ Подключение пока не подтверждено</b></p>',
    connected
      ? '<p>Панель зафиксировала подключение VPN. Это не проверка текущей скорости или доступности сети.</p>'
      : limited ? '<p>Вы уже несколько раз проверили подключение. Подождите минуту и попробуйте снова.</p>'
        : '<p>Включите VPN в приложении и попробуйте ещё раз через минуту. Если не выходит — напишите в поддержку.</p>',
    row(connected ? cb('📱 Мои устройства', 'devices', 'success')
      : cb('🔄 Проверить ещё раз', `conn:check:${platform}`, 'success')),
    row(cb('← К инструкции', `conn:${platform}`), cb('🛟 Поддержка', 'sup:new'))]
  return parts.join('')
}

// Карточка устройства: понятно, чем управляешь, прежде чем удалять.
export function buildDeviceScreen(input: RichScreenInput, device: BotDevice) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>📱 Устройство</b></p>',
    `<p><b>${deviceEmoji(device.platform)} ${escape(device.title)}</b></p>`,
    table([['Платформа', device.platform]]),
    '<p>Удаление освобождает место в лимите: устройство сразу отключится от VPN, но сможет подключиться снова, пока есть свободные места.</p>',
    row(cb('🗑 Удалить устройство', `devdel:${device.id}`)),
    row(cb('◀️ К списку устройств', 'devices'))]
  return parts.join('')
}

// Подтверждение отвязки устройства — до необратимого действия всегда один шаг.
export function buildDeviceDeleteConfirm(input: RichScreenInput, device: BotDevice) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>🗑 Удалить устройство?</b></p>',
    `<p><b>${deviceEmoji(device.platform)} ${escape(device.title)}</b></p>`,
    table([['Платформа', device.platform]]),
    '<p>Место в лимите освободится сразу. Вход в приложение на этом устройстве завершится. Устройство сможет подключиться снова, пока есть свободные места.</p>',
    row(cb('✅ Да, удалить', `devyes:${device.id}`, 'success')),
    row(cb('◀️ Отмена', 'devices'))]
  return parts.join('')
}

// Результат розыгрыша колеса подарков прямо в чате.
export function buildSpinResultScreen(input: RichScreenInput, spin: BotSpinResult) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>🎡 Колесо подарков</b></p>',
    `<p><b>🎉 ${escape(spin.prizeTitle)}</b></p>`]
  if (spin.prizeDescription) parts.push(`<p>${escape(spin.prizeDescription)}</p>`)
  if (spin.discountText) parts.push(`<p>${escape(spin.discountText)}</p>`)
  if (spin.promoCode) {
    parts.push(table([['Промокод', spin.promoCode], ...(spin.promoCodeExpiresAt ? [['Действует до', new Date(spin.promoCodeExpiresAt).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' })]] as string[][] : [])]),
      row(cb(`🏷 Применить ${spin.promoCode}`, `promo:${spin.promoCode}`, 'success'), copyBtn('📋 Скопировать', spin.promoCode)))
  }
  parts.push(`<p>Осталось попыток: <b>${spin.remainingAttempts}</b>.</p>`)
  if (spin.remainingAttempts > 0) parts.push(row(cb(`🎡 Крутить ещё · ${spin.remainingAttempts}`, 'spin', 'success')))
  parts.push(row(cb('🎁 К бонусам', 'bonus')), footer('bonus'))
  return parts.join('')
}

// Выбор темы обращения перед вводом текста.
export function buildSupportCategoryScreen(input: RichScreenInput, categories: Array<{ value: string; label: string; description: string }>) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>🛟 Новое обращение</b></p>',
    '<p>Выберите тему — так обращение быстрее попадёт к нужному специалисту.</p>']
  for (const category of categories) {
    parts.push(row(cb(category.label, `supcat:${category.value}`)))
  }
  parts.push(row(cb('◀️ Отмена', 'support')))
  return parts.join('')
}

// Ожидание текста обращения: следующее сообщение пользователя уйдёт в поддержку.
export function buildSupportPromptScreen(input: RichScreenInput, prompt: { title: string; hint: string }) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), `<p><b>✍️ ${escape(prompt.title)}</b></p>`,
    `<p>${escape(prompt.hint)}</p>`,
    '<p>Просто отправьте следующее сообщение в этот чат — оно попадёт в поддержку и в ваш кабинет. Можно приложить фото или файл (JPG, PNG, WEBP, PDF до 5 МБ).</p>',
    row(cb('◀️ Отмена', 'sup:cancel'))]
  return parts.join('')
}

// Диалог с поддержкой внутри бота: последние сообщения и действия с тикетом.
// viewer 'admin' меняет подписи сторон и набор кнопок на административные.
export function buildSupportThreadScreen(input: RichScreenInput, thread: { id: string; subject: string; status: string; clientId?: string; userLabel?: string; assigneeLabel?: string | null; rating?: 'up' | 'down' | null; messages: BotThreadMessage[] }, opts?: { viewer?: 'user' | 'admin' }) {
  const viewer = opts?.viewer ?? 'user'
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>🛟 Обращение</b></p>',
    `<p><b>${escape(thread.subject)}</b></p>`,
    table([
      ...(thread.userLabel ? [['👤 Пользователь', thread.userLabel]] : []),
      ...(viewer === 'admin' && thread.assigneeLabel ? [['🛠 Исполнитель', thread.assigneeLabel]] : []),
      ['Статус', thread.status],
      ...(thread.rating ? [[viewer === 'admin' ? 'Оценка пользователя' : 'Ваша оценка', thread.rating === 'up' ? '👍' : '👎']] : []),
    ])]
  if (viewer === 'admin' && input.adminAccess && thread.clientId) parts.push(row(cb('Карточка клиента', `ops:user:${thread.clientId}`)))
  if (input.notice) parts.push(`<blockquote>💬 ${escape(input.notice)}</blockquote>`)
  if (!thread.messages.length) parts.push('<p>Сообщений пока нет.</p>')
  if (thread.messages.length) {
    parts.push('<p><b>💬 Переписка</b></p>')
    for (const message of thread.messages) {
      const author = message.from === 'admin' ? (viewer === 'admin' ? 'Вы' : '🛟 Поддержка') : (viewer === 'admin' ? '👤 Пользователь' : 'Вы')
      const files = message.attachments && message.attachments.length > 0
        ? `<br>📎 ${escape(message.attachments.map(file => file.fileName).join(', '))}`
        : ''
      // Каждое сообщение — отдельный блок с автором: переписка не сливается в ленту.
      parts.push(`<p><b>${author}</b> · ${escape(message.date)}</p><blockquote>${escape(message.body)}${files}</blockquote>`)
      // Фото из вложений показываем прямо в окне по подписанной ссылке.
      for (const file of message.attachments ?? []) {
        if (file.imageUrl) parts.push(`<img src="${escape(file.imageUrl)}">`)
      }
    }
  }
  if (thread.status !== 'Закрыто') {
    parts.push('<p>✍️ Пишите ответ прямо в чат — следующее сообщение попадёт в обращение и появится здесь. Ваш текст после отправки убирается, переписка остаётся в этом окне. Можно приложить фото или файл.</p>')
    if (viewer === 'admin') {
      parts.push(row(cb('⚡ Быстрые ответы', `admq:${thread.id}`), cb('👤 Назначить', `adma:${thread.id}`)),
        row(cb('📝 Заметка', `admn:${thread.id}`)))
    }
    parts.push(row(cb('✅ Закрыть обращение', `${viewer === 'admin' ? 'admc' : 'supc'}:${thread.id}`)))
  } else if (viewer === 'user' && !thread.rating && thread.messages.some(message => message.from === 'admin')) {
    // Закрытое обращение с ответом поддержки: просим оценить работу.
    parts.push('<p>Как вам ответ поддержки? Одно нажатие — и мы станем лучше.</p>',
      row(cb('👍 Отлично', `rate:up:${thread.id}`, 'success'), cb('👎 Плохо', `rate:down:${thread.id}`, 'danger')))
  }
  parts.push(row(cb('◀️ К обращениям', viewer === 'admin' ? 'admt' : 'support')))
  return parts.join('')
}

// Шаблонные ответы администратора: нажатие сразу отправляет текст пользователю.
export function buildAdminTemplatesScreen(input: RichScreenInput,
  thread: { id: string; subject: string },
  templates: Array<{ label: string; text: string }>) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>⚡ Быстрые ответы</b></p>',
    `<p><b>${escape(thread.subject)}</b></p>`,
    '<p>Нажмите на шаблон — он сразу уйдёт пользователю в этот чат и в кабинет.</p>']
  templates.forEach((template, index) => {
    parts.push(row(cb(template.label, `admqs:${thread.id}:${index}`)),
      `<p>${escape(template.text.length > 120 ? `${template.text.slice(0, 120)}…` : template.text)}</p>`)
  })
  parts.push(row(cb('◀️ К обращению', `admt:${thread.id}`)))
  return parts.join('')
}

// Выбор исполнителя обращения администратором.
export function buildAdminAssignScreen(input: RichScreenInput,
  thread: { id: string; subject: string },
  admins: Array<{ id: string; label: string; current: boolean }>) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>👤 Назначить исполнителя</b></p>',
    `<p><b>${escape(thread.subject)}</b></p>`,
    '<p>Исполнитель виден команде в кабинете и в этом окне.</p>']
  for (const admin of admins) {
    parts.push(row(cb(`${admin.current ? '✅ ' : ''}${admin.label}`, `admas:${thread.id}:${admin.id}`)))
  }
  parts.push(row(cb('◀️ К обращению', `admt:${thread.id}`)))
  return parts.join('')
}

export type BotAdminTicket = { id: string; subject: string; status: string; userLabel: string; date: string; fresh: boolean }

// Очередь обращений для администратора — ответить можно прямо из бота.
export function buildAdminTicketsScreen(input: RichScreenInput, tickets: BotAdminTicket[]) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>🛟 Обращения пользователей</b></p>']
  if (input.notice) parts.push(`<blockquote>💬 ${escape(input.notice)}</blockquote>`)
  if (!tickets.length) parts.push('<p>✅ Открытых обращений нет.</p>')
  if (tickets.length) {
    parts.push(table(tickets.map(ticket => [`${ticket.fresh ? '🔴 ' : ''}${ticket.userLabel}`, `${ticket.subject} · ${ticket.status}`])),
      '<p>Нажмите на обращение, чтобы открыть переписку и ответить.</p>')
    for (const ticket of tickets.slice(0, 8)) {
      parts.push(row(cb(`💬 ${ticket.subject.slice(0, 18)} · ${ticket.userLabel.slice(0, 12)}`, `admt:${ticket.id}`)))
    }
  }
  parts.push(row(cb('◀️ В управление', 'admin')))
  return parts.join('')
}

export type BotBroadcastThemeView = { key: string; label: string; segmentLabel: string; buttonLabel: string | null; hint: string }

// Выбор темы рассылки: кнопка действия и аудитория подставятся автоматически.
export function buildBroadcastThemesScreen(input: RichScreenInput, themes: BotBroadcastThemeView[]) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>📢 Новая рассылка</b></p>']
  if (input.notice) parts.push(`<blockquote>💬 ${escape(input.notice)}</blockquote>`)
  parts.push('<p>Выберите тему — к сообщению сама добавится кнопка, которая открывает нужный раздел бота.</p>',
    table(themes.map(theme => [theme.label, `${theme.segmentLabel}${theme.buttonLabel ? ` · кнопка «${theme.buttonLabel}»` : ''}`])))
  for (const theme of themes) {
    parts.push(row(cb(theme.label, `bct:${theme.key}`)))
  }
  parts.push(row(cb('◀️ В управление', 'admin')))
  return parts.join('')
}

// Ожидание текста рассылки: следующее сообщение администратора — черновик.
export function buildBroadcastPromptScreen(input: RichScreenInput, theme: BotBroadcastThemeView) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), `<p><b>📢 ${escape(theme.label)}</b></p>`]
  if (input.notice) parts.push(`<blockquote>💬 ${escape(input.notice)}</blockquote>`)
  parts.push(table([['👥 Аудитория', theme.segmentLabel], ['🔘 Кнопка в сообщении', theme.buttonLabel ?? 'Без кнопки']]),
    `<p>${escape(theme.hint)}</p>`,
    `<p>Отправьте текст рассылки одним сообщением (до 1200 символов). Можно использовать переменные: {name}, {plan}, {days_left}.</p>`,
    '<p>Нужна картинка — просто отправьте фото, а текст укажите в подписи к нему.</p>',
    '<p>Своя кнопка — последней строкой: «Кнопка: Текст | plans» (раздел бота), «Кнопка: Текст | https://t.me/…» (ссылка) или «Кнопка: Текст | promo:КОД» (промокод). Она заменит кнопку темы.</p>',
    '<p>Рассылка уйдёт пользователям в бот и продублируется постом в канал.</p>',
    row(cb('◀️ Отмена', 'bc:cancel')))
  return parts.join('')
}

// Превью перед отправкой: администратор видит ровно то, что уйдёт пользователям.
export function buildBroadcastPreviewScreen(input: RichScreenInput, draft: { themeLabel: string; segmentLabel: string;
  buttonLabel: string | null; buttonTarget?: string | null; text: string; withImage?: boolean }) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>📢 Проверьте рассылку</b></p>']
  if (input.notice) parts.push(`<blockquote>💬 ${escape(input.notice)}</blockquote>`)
  parts.push(table([['Тема', draft.themeLabel], ['👥 Аудитория', draft.segmentLabel], ['🔘 Кнопка', draft.buttonLabel ?? 'Без кнопки'],
    ...(draft.buttonTarget ? [['🔗 Куда ведёт', draft.buttonTarget]] : []),
    ['🖼 Картинка', draft.withImage ? 'Приложена' : 'Нет'], ['📣 Канал', 'Продублируется постом']]),
    '<hr><p><b>Текст сообщения</b></p>',
    `<p>${escape(draft.text).replace(/\n{2,}/g, '<br><br>').replace(/\n/g, '<br>')}</p>`)
  if (draft.buttonLabel) parts.push(`<p>Кнопка «${escape(draft.buttonLabel)}» появится под сообщением: в боте — как действие, в канале — как ссылка.</p>`)
  parts.push(row(cb('🚀 Отправить', 'bc:send', 'success')),
    row(cb('✍️ Изменить текст', 'bc:edit'), cb('◀️ Отмена', 'bc:cancel')))
  return parts.join('')
}

// Рассылка поставлена в очередь.
export function buildBroadcastSentScreen(input: RichScreenInput, stats: { themeLabel: string; recipients: number;
  limited: boolean; channelPosted?: boolean; frequencySkipped?: number }) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>🚀 Рассылка в очереди</b></p>',
    table([['Тема', stats.themeLabel], ['👥 Получателей', String(stats.recipients)],
      ...(stats.frequencySkipped && stats.frequencySkipped > 0 ? [['⏸ Пропущено по лимиту', String(stats.frequencySkipped)]] : []),
      ['📣 Канал', stats.channelPosted ? 'Отправлено' : 'Не отправлено']])]
  if (stats.limited) parts.push('<p>⚠️ Достигнут лимит в 5000 получателей — часть аудитории не вошла.</p>')
  if (stats.channelPosted === false) parts.push('<p>⚠️ Пост в канал не ушёл — проверьте, что бот администратор канала с правом публикации.</p>')
  parts.push('<p>Сообщения доставляются в фоне. Статистика появится в панели управления, в разделе рассылок.</p>',
    row(cb('📢 Новая рассылка', 'bc:new', 'success')),
    row(cb('◀️ В управление', 'admin')))
  return parts.join('')
}

// Подтверждение отключения автопродления.
export function buildAutoRenewalOffConfirm(input: RichScreenInput) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>⏸ Отключить автопродление?</b></p>',
    '<p>Автоматическое списание прекратится. Подписка будет действовать до конца оплаченного срока — продлить её можно в любой момент вручную.</p>',
    row(cb('✅ Да, отключить', 'renew:offyes', 'success')),
    row(cb('◀️ Отмена', 'billing'))]
  return parts.join('')
}

export function buildRichPaymentScreen(input: RichScreenInput, planId: string, botCheckoutGrant: string | null,
  promo?: Pick<BotPromoCode, 'code' | 'discountPercent'> | null, quote?: BotPaymentQuote | null,
  renewal?: { cardAvailable: boolean; sbpAvailable?: boolean; personalDiscountPercent: number }, devices?: number | null, retry = false) {
  const plan = input.overview?.plans.find(item => item.id === planId && !item.isPromo)
  if (!plan) return `${brandHeader(input.bannerUrl, input.brandName)}<p><b>💳 Тариф недоступен</b></p><p>Откройте актуальный список тарифов.</p>${row(cb('💎 К тарифам', 'plans'))}`
  const checkoutUrl = new URL(input.appUrl)
  checkoutUrl.searchParams.set('tab', 'plans')
  checkoutUrl.searchParams.set('plan', plan.id)
  if (promo) checkoutUrl.searchParams.set('promo', promo.code)
  if (devices != null) checkoutUrl.searchParams.set('devices', String(devices))
  const parts = [
    `${brandHeader(input.bannerUrl, input.brandName)}<p><b>Оплата подписки</b></p>`,
    `<p><b>💎 ${escape(plan.name)}</b></p>`,
    table([
      ['⏳ Срок', plan.unlimited ? 'Бессрочно' : `${plan.days} дней`],
      ...(promo ? [['🏷 Промокод', `${promo.code} · −${promo.discountPercent}%`]] : []),
      ['💰 Стоимость', formatPrice(quote?.amountKopecks ?? plan.priceKopecks)],
    ]),
    '<p>Проверьте тариф и выберите способ оплаты.</p>',
  ]
  // Повтор старого заказа с другим лимитом или промокодом не должен продавать иной состав тарифа.
  const starsSellsSameOrder = !retry || (!promo && (devices == null || devices === plan.initialDevices))
  const starsAvailable = Boolean(starsSellsSameOrder && input.overview?.starsEnabled && quote?.starsAmount != null)
  if (starsAvailable && quote?.starsAmount != null) {
    parts.push(row(cb(`⭐ Оплатить ${quote.starsAmount.toLocaleString('ru-RU')} Stars`,
      promo ? `buyp:${plan.id}:${promo.code}` : `buy:${plan.id}`, 'success')))
  }
  const sbpAction = promo ? `sbpp:${plan.id}:${promo.code}` : `sbp:${plan.id}`
  const sbpSellsSameOrder = !retry || (devices == null || devices === plan.initialDevices)
  const sbpAvailable = Boolean(renewal?.sbpAvailable && sbpSellsSameOrder && `avp:${sbpAction}`.length <= 64)
  if (sbpAvailable) {
    parts.push(row(cb(`🏦 СБП · ${formatPrice(quote?.amountKopecks ?? plan.priceKopecks)}`, sbpAction,
      starsAvailable ? 'primary' : 'success')))
  }
  if (botCheckoutGrant) checkoutUrl.searchParams.set('botCheckout', botCheckoutGrant)
  else checkoutUrl.searchParams.set('browserCheckout', '1')
  const autoRenewal = botCheckoutGrant && renewal?.cardAvailable
    ? getCheckoutActions({ provider: 'YOOKASSA', paymentMethodType: 'bank_card', unlimitedDuration: plan.unlimited,
      autoRenewalActiveForPlan: plan.autoRenewalOn }).actions.some(action => action.kind === 'AUTO_RENEWAL')
    : false
  if (autoRenewal) {
    const oneTimeUrl = new URL(checkoutUrl)
    oneTimeUrl.searchParams.set('renew', '0')
    const nextPrice = calculateRenewalPricing({ priceKopecks: plan.priceKopecks, deviceLimit: plan.devices,
      maxDeviceLimit: plan.maxDevices, extraDevicePriceKopecks: plan.extraDevicePriceKopecks },
      plan.initialDevices, renewal!.personalDiscountPercent).totalAmountKopecks
    parts.push(row(`<tg-button type="web_app" style="${starsAvailable ? 'primary' : 'success'}" url="${escape(checkoutUrl.toString())}">🔁 Оплатить с автопродлением</tg-button>`),
      row(`<tg-button type="web_app" url="${escape(oneTimeUrl.toString())}">💳 Оплатить один раз</tg-button>`),
      `<p>${escape(autoRenewalTermsLine(formatPrice(nextPrice), plan.days))} <a href="${escape(new URL('/offer', input.appUrl).toString())}">Условия автоплатежа</a></p>`)
  } else {
    if (!sbpAvailable || renewal?.cardAvailable) {
      parts.push(row(`<tg-button type="web_app" style="${starsAvailable || sbpAvailable ? 'primary' : 'success'}" url="${escape(checkoutUrl.toString())}">${botCheckoutGrant ? '💳 Выбрать способ оплаты' : '🌐 Оплата на сайте'}</tg-button>`))
    }
  }
  parts.push('<hr><p>Бот и кабинет используют один аккаунт: оплата из любого места продлит ту же подписку.</p>', row(cb('💎 К тарифам', 'plans')))
  return parts.join('')
}

// Докупка устройства: оплата открывается в мини-приложении на вкладке устройств с выбранным лимитом.
export function buildDeviceAddonScreen(input: RichScreenInput, botCheckoutGrant: string | null) {
  const header = `${brandHeader(input.bannerUrl, input.brandName)}<p><b>➕ Добавить устройство</b></p>`
  const back = row(cb('◀️ К устройствам', 'devices'))
  const addon = input.overview?.deviceAddon
  const option = addon?.options[0]
  if (!addon || !option) {
    return `${header}<p>Сейчас докупить устройство нельзя: тариф не поддерживает доп или достигнут максимум.</p>${back}`
  }
  const parts = [header, `<p>Ещё одно устройство — ${escape(formatPrice(option.priceKopecks))} до конца подписки. Новый лимит: ${option.targetLimit}.</p>`]
  if (botCheckoutGrant) {
    const checkoutUrl = new URL(input.appUrl)
    checkoutUrl.searchParams.set('deviceAddon', '1')
    checkoutUrl.searchParams.set('plan', addon.planId)
    checkoutUrl.searchParams.set('botCheckout', botCheckoutGrant)
    checkoutUrl.searchParams.set('devices', String(option.targetLimit))
    parts.push(row(`<tg-button type="web_app" style="success" url="${escape(checkoutUrl.toString())}">💳 Выбрать способ оплаты</tg-button>`))
  } else {
    const siteUrl = new URL('/dashboard', input.appUrl)
    siteUrl.searchParams.set('deviceAddon', '1')
    siteUrl.searchParams.set('devices', String(option.targetLimit))
    siteUrl.hash = 'device-addon'
    parts.push(row(urlBtn('🌐 Оплата на сайте', siteUrl.toString())))
  }
  parts.push(back)
  return parts.join('')
}

// Ответ на «Что помешало?» и экран оплаты на сайте: короткий текст и кнопки (callback или ссылка).
export function buildAbandonReplyScreen(input: RichScreenInput, reply: { text: string; buttons: Array<{ label: string; callback?: string; url?: string }> }) {
  const parts = [brandHeader(input.bannerUrl, input.brandName), '<p><b>💳 Оплата</b></p>', `<p>${escape(reply.text)}</p>`]
  for (const button of reply.buttons) {
    parts.push(row(button.url ? urlBtn(button.label, button.url) : cb(button.label, button.callback ?? 'plans')))
  }
  return parts.join('')
}

// Экран обязательной подписки на канал: видят приглашённые пользователи до вступления.
export function buildChannelGateScreen(channelUrl: string, notice?: string) {
  const parts = [brandHeader(), '<p><b>📢 Подписка на канал</b></p>']
  if (notice) parts.push(`<blockquote>💬 ${escape(notice)}</blockquote>`)
  parts.push(
    '<p>Чтобы пользоваться ботом, подпишитесь на наш канал — там новости сервиса, промокоды и розыгрыши.</p>',
    '<p>После вступления вернитесь сюда и нажмите «Проверить подписку» — бот сразу откроется.</p>',
    row(urlBtn('📢 Подписаться на канал', channelUrl)),
    row(cb('✅ Я подписался — проверить', 'chan:check', 'success')),
  )
  return parts.join('')
}

export function buildSbpInvoiceScreen(input: { planName: string; durationLabel: string;
  amountKopecks: number; confirmationUrl: string; promoCode?: string | null }) {
  return [
    brandHeader(),
    '<p><b>🏦 Счёт СБП готов</b></p>',
    table([
      ['💎 Тариф', input.planName],
      ['📅 Срок', input.durationLabel],
      ...(input.promoCode ? [['🏷 Промокод', input.promoCode]] : []),
      ['💰 К оплате', formatPrice(input.amountKopecks)],
    ]),
    '<p>Откройте счёт, выберите банк и подтвердите платёж. После подтверждения подписка обновится автоматически.</p>',
    row(urlBtn('🏦 Оплатить через СБП', input.confirmationUrl)),
    row(cb('✅ Проверить подписку', 'subscription'), cb('💳 История платежей', 'billing')),
  ].join('')
}

// Экран выставленного счёта Stars: живёт в едином окне, сам инвойс — под ним.
export function buildStarsInvoiceScreen(input: { planName: string; durationLabel: string;
  starsAmount: number; promoCode?: string | null }) {
  const parts = [brandHeader(), '<p><b>⭐ Счёт на оплату</b></p>']
  parts.push(table([
    ['💎 Тариф', input.planName],
    ['📅 Срок', input.durationLabel],
    ...(input.promoCode ? [['🏷 Промокод', input.promoCode]] : []),
    ['⭐ К оплате', `${input.starsAmount} Stars`],
  ]))
  parts.push('<p>Счёт отправлен сообщением ниже — нажмите <b>«Оплатить»</b> в нём.</p>',
    '<p>После оплаты это окно обновится автоматически, а счёт исчезнет.</p>',
    row(cb('💎 К тарифам', 'plans'), cb('🏠 На главную', 'home')))
  return parts.join('')
}
