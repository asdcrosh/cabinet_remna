import type { Prisma } from '@prisma/client'
import { isAdminRole } from '@/lib/auth/roles'
import { adminReport, reportStart } from '@/lib/admin-daily-report'
import { adminTelegramConfigured } from '@/lib/admin-telegram-notifications'
import { logError } from '@/lib/logger'
import { paymentProviderLabel } from '@/lib/payment-provider-label'
import { prisma } from '@/lib/prisma'
import { rateLimitKey } from '@/lib/rate-limit'
import { escapeTelegramHtml as escape } from '@/lib/telegram-format'
import { getWatchConfig } from '@/lib/watch-config'
import { amount, canSync, clientLabel, confirmAction, identity, orderStatus, paymentFields, prepareAction } from './admin-actions'
import { clearBotDialogState, setBotDialogState } from './bot-dialog'
import { cb, row, table } from './rich-screens'

const button = (label: string, command: string) => cb(label, `ops:${command}`)
const line = (label: string, command: string) => row(button(label, command))
const page = (title: string, ...content: string[]) =>
  [`<p><b>${escape(title)}</b></p>`, ...content, row(cb('‹ Управление', 'admin'))].join('')
const client = (id: string) => line('Карточка клиента', `user:${id}`)
const search = line('🔎 Найти клиента', 'search')
const date = (d: Date) => d.toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short' })
const unavailable = () => page('Данные изменились. Откройте карточку заново.', search)

async function findClient(actorId: string, text: string) {
  const name = text.trim().replace(/^@/, '')
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(name)) {
    return page('Введите Telegram ID или логин без пробелов')
  }
  const exact = { equals: name, mode: 'insensitive' as const }
  const users = await prisma.user.findMany({ where: { OR: [
    ...(/^\d{1,18}$/.test(name) ? [{ telegramId: BigInt(name) }] : []),
    { telegramUsername: exact }, { remnawaveUsername: exact },
  ] }, select: identity, take: 8 })
  if (!users.length) return page('Клиент не найден', '<p>Проверьте ID или логин и отправьте ещё раз.</p>')
  await clearBotDialogState(actorId)
  if (users.length === 1 && users[0]) return clientCard(users[0].id)
  return page('Выберите клиента', ...users.map(user => line(clientLabel(user), `user:${user.id}`)), search)
}

async function clientCard(id: string) {
  const user = await prisma.user.findUnique({ where: { id }, select: { ...identity, vpnLastOnlineAt: true,
    subscriptions: { orderBy: { expireAt: 'desc' }, take: 1, select: { status: true, expireAt: true,
      deviceLimit: true, plan: { select: { name: true, unlimitedDuration: true, unlimitedDevices: true, deviceLimit: true } } } },
    _count: { select: { devices: { where: { blockedAt: null } } } },
    devices: { where: { blockedAt: null }, orderBy: { lastSeenAt: 'desc' }, take: 3, select: { platform: true, displayName: true } },
    payments: { orderBy: { createdAt: 'desc' }, take: 4, select: paymentFields },
    supportTickets: { where: { status: { not: 'CLOSED' } }, take: 2, orderBy: { updatedAt: 'desc' }, select: { id: true, subject: true } },
  } })
  if (!user) return unavailable()
  const sub = user.subscriptions[0]
  const active = sub?.status === 'ACTIVE' && sub.expireAt > new Date()
  const limit = sub?.plan?.unlimitedDevices ? '∞' : sub?.deviceLimit ?? sub?.plan?.deviceLimit ?? '—'
  const states = { ACTIVE: active ? 'Активна' : 'Истекла', PAUSED: 'Пауза', EXPIRED: 'Истекла', LIMITED: 'Лимит', DISABLED: 'Отключена' }
  const devices = user.devices.map(d => (d.displayName || d.platform || 'Устройство').slice(0, 20))
  return page(clientLabel(user), table([
    ['Тариф', sub?.plan?.name ?? '—'],
    ['Подписка', sub ? states[sub.status] : 'Нет'],
    ...(sub ? [['Срок · МСК', sub.plan?.unlimitedDuration ? 'Без ограничения' : date(sub.expireAt)]] : []),
    ['Устройства', `${user._count.devices} / ${limit}`],
    ...(devices.length ? [['Последние', devices.join(', ')]] : []),
    ['Был в сети · МСК', user.vpnLastOnlineAt ? date(user.vpnLastOnlineAt) : '—'],
  ]),
  row(...(active && sub.plan && !sub.plan.unlimitedDuration ? [button('Добавить дни', `days:${id}`)] : []),
    button('Выдать промокод', `promo:${id}`)),
  ...user.supportTickets.map(t => row(cb(`🛟 ${t.subject.slice(0, 32)}`, `admt:${t.id}`))),
  user.payments.length ? '<p><b>Последние заказы</b></p>' : '<p>Заказов пока нет</p>',
  ...user.payments.map(p => line(`${date(p.createdAt).slice(0, 5)} · ${amount(p)} · ${orderStatus(p)}`, `order:${p.id}`)),
  row(button('Обновить', `user:${id}`), button('Другой клиент', 'search')))
}

async function issues(pending: boolean, offset: number) {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000)
  const filter: Prisma.PaymentWhereInput = pending
    ? { status: 'PENDING', createdAt: { lte: ago(15), gte: ago(7 * 1440) } }
    : { status: 'SUCCEEDED', subscriptionProvisionedAt: null, OR: [{ provisioningError: { not: null } },
      { paidAt: { lte: ago(2) } }, { paidAt: null, createdAt: { lte: ago(2) } }] }
  const items = await prisma.payment.findMany({ where: filter, take: 7, skip: offset,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: { ...paymentFields,
      provisioningError: true, user: { select: identity } } })
  const tab = pending ? 'pending' : 'issues'
  return page(pending ? 'Ждут оплаты от 15 минут до 7 дней' : 'Оплачены без выдачи · от 2 минут или с ошибкой',
    row(button('Без выдачи', 'issues'), button('Ждут оплаты', 'pending')),
    ...items.slice(0, 6).map(p => line(`${p.provisioningError ? '⚠ ' : ''}${clientLabel(p.user).slice(0, 18)} · ${amount(p)} · ${date(p.createdAt).slice(0, 5)}`, `order:${p.id}`)),
    items.length ? '' : '<p>Здесь нет заказов.</p>',
    row(...(offset ? [button('‹ Назад', `${tab}:${offset - 6}`)] : []), button('Обновить', `${tab}:${offset}`),
      ...(items.length > 6 ? [button('Далее ›', `${tab}:${offset + 6}`)] : [])))
}

async function order(id: string) {
  const p = await prisma.payment.findUnique({ where: { id }, select: { ...paymentFields,
    provisioningError: true, user: { select: identity }, plan: { select: { name: true } }, purchaseType: true } })
  if (!p) return unavailable()
  const types = { SUBSCRIPTION: 'Подписка', DEVICE_LIMIT_ADDON: 'Устройства', WHITELIST_ADDON: 'Трафик' }
  return page(`Заказ …${id.slice(-8)}`, table([
    ['Клиент', clientLabel(p.user)], [types[p.purchaseType], p.plan.name], ['Создан · МСК', date(p.createdAt)],
    [paymentProviderLabel(p.provider, p.providerStatus), amount(p)], ['Статус', orderStatus(p)],
  ]), p.provisioningError && !p.subscriptionProvisionedAt ? '<p>Ошибка выдачи. Подробности в журнале платежа.</p>' : '',
  canSync(p) ? line(p.status === 'PENDING' ? 'Проверить у провайдера' : 'Повторить выдачу', `sync:${id}`)
    : p.status === 'PENDING' ? '<p>Ждём подтверждения от платёжной системы.</p>' : '',
  row(button('Обновить', `order:${id}`), button('Клиент', `user:${p.user.id}`)), line('Проблемы с оплатой', 'issues'))
}

async function watch() {
  const config = getWatchConfig()
  const [nodes, incidents] = await Promise.all([
    prisma.watchNodeState.findMany({ where: { isDisabled: false }, select: { status: true, lastCheckedAt: true } }),
    prisma.watchIncident.findMany({ where: { status: 'OPEN' }, orderBy: { openedAt: 'desc' }, take: 10,
      select: { title: true, openedAt: true } }),
  ])
  const recent = nodes.filter(n => n.lastCheckedAt && Date.now() - n.lastCheckedAt.getTime() < config.intervalSeconds * 3000)
  return page('Состояние серверов', table([
    ['Мониторинг', config.enabled ? 'Включён' : 'Выключен'],
    ['Свежие проверки', `${recent.length} из ${nodes.length}`],
    ['Исправны', String(recent.filter(n => n.status === 'HEALTHY').length)],
    ['Оповещения в Telegram', config.telegramChatId && process.env.TELEGRAM_BOT_TOKEN ? 'Настроены' : 'Не настроены'],
  ]), !recent.length || recent.length < nodes.length ? '<p>Есть пробелы в данных мониторинга.</p>' : '',
  incidents.length ? table(incidents.map(i => [date(i.openedAt), i.title.slice(0, 90)])) : '<p>Открытых инцидентов нет.</p>',
  line('Обновить', 'watch'))
}

export async function adminScreen(telegramId: number, command: string, text?: string): Promise<string> {
  try {
    const actor = await prisma.user.findUnique({ where: { telegramId: BigInt(telegramId) }, select: { id: true, role: true } })
    if (!actor || !isAdminRole(actor.role)) return row(cb('На главную', 'home'))
    if (!(await rateLimitKey(`bot-admin:${actor.id}`, 60, 60_000)).ok) return page('Слишком много запросов. Попробуйте через минуту.')
    if (command === 'find' && text !== undefined) return await findClient(actor.id, text)
    if (command.startsWith('ok:')) {
      const result = await confirmAction(actor.id, telegramId, command.slice(3))
      return page(result.message, result.userId ? client(result.userId) : search)
    }
    await clearBotDialogState(actor.id)
    if (command === 'cancel') return page('Действие отменено', search)
    if (command === 'search') {
      await setBotDialogState(actor.id, 'admin:search')
      return page('Найти клиента', '<p>Отправьте Telegram ID, @username или логин Remnawave.</p>')
    }
    if (command === 'watch') return await watch()
    if (command === 'report' || command === 'yesterday') {
      const report = await adminReport(reportStart(new Date(), command === 'yesterday'))
      return page(report.title, table(report.rows), row(button('Сегодня', 'report'), button('Вчера', 'yesterday')),
        adminTelegramConfigured() ? '<p>В 09:00 МСК отчёт за вчера поступает в чат администраторов.</p>'
          : '<p>Для ежедневного отчёта настройте чат администраторов.</p>')
    }
    const [type, id = ''] = command.split(':')
    if (/^(pending|issues)(:\d{1,5})?$/.test(command)) return await issues(type === 'pending', Math.floor(Number(id) / 6) * 6)
    if (!/^[a-zA-Z0-9_-]{1,40}$/.test(id)) return unavailable()
    if (type === 'user') return await clientCard(id)
    if (type === 'order') return await order(id)
    if (type === 'days') return page('Сколько дней добавить?', row(...[1, 3, 7].map(n => button(`+${n} дн.`, `days${n}:${id}`))), client(id))
    if (type === 'promo') return page('Скидка на одну покупку', row(...[10, 20].map(n => button(`${n}%`, `promo${n}:${id}`))), client(id))
    const action = await prepareAction(actor.id, command)
    if (!action) return unavailable()
    return page('Подтвердите действие', `<p>${escape(action.client)}</p><p>${escape(action.description)}</p><p>Действует 5 минут.</p>`,
      row(cb('Подтвердить', `ops:ok:${action.nonce}`, 'success'), button('Отмена', `user:${action.userId}`)))
  } catch (error) {
    logError('bot.admin_action_failed', error)
    return page('Не удалось получить результат', '<p>Проверьте состояние заказа или промокода перед повтором.</p>', search)
  }
}
