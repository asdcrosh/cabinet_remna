import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  botCall: vi.fn(), findUser: vi.fn(), findFirstUser: vi.fn(), updateManyUser: vi.fn(), deleteDialogs: vi.fn(),
  gate: vi.fn(async () => null as { channelUrl: string; claimable: boolean } | null), claimReward: vi.fn(),
  findReferral: vi.fn(async () => null as { claimedAt: Date | null } | null),
  upsertTelegramUser: vi.fn(), grantWelcomeTrialOnLogin: vi.fn(), logWarn: vi.fn(),
  recordVisit: vi.fn(async () => {}),
}))

vi.mock('./bot-api', () => ({ miniAppBotCall: mocks.botCall, downloadTelegramFile: vi.fn() }))
vi.mock('./config', () => ({ miniAppUrl: () => 'https://cabinet.example.test/miniapp' }))
vi.mock('./stars', () => ({ starsEnabled: () => false }))
vi.mock('./stars-payments', () => ({ answerStarsPreCheckout: vi.fn(), isOurStarsPayload: vi.fn(),
  refundStarsPayment: vi.fn(), settleStarsPayment: vi.fn() }))
vi.mock('./bot-screens', () => ({ getBotScreen: vi.fn(async () => '<h3>🏠 Главная</h3>'),
  getBotScreenInput: vi.fn(async () => ({ screen: 'home', overview: null, appUrl: 'https://cabinet.example.test/miniapp' })),
  getBotPaymentScreen: vi.fn(), getBotPlansPromoScreen: vi.fn(), getBotAdminThreadScreen: vi.fn(),
  getBotAdminTicketsScreen: vi.fn(), getBotBroadcastThemesScreen: vi.fn(), getBotSupportThreadScreen: vi.fn(),
  validateBotPromoCode: vi.fn() }))
vi.mock('./rich-screens', () => ({ botScreens: [], buildWhatsNewScreen: vi.fn(() => '<h3>Что нового</h3>'),
  buildChannelGateScreen: vi.fn((url: string, notice?: string) => `<h3>📢 Подписка</h3>${url}${notice ?? ''}`) }))
vi.mock('./channel-referrals', () => ({ claimChannelReward: mocks.claimReward, channelGate: mocks.gate }))
vi.mock('@/lib/prisma', () => ({ prisma: {
  user: { findUnique: mocks.findUser, findFirst: mocks.findFirstUser, updateMany: mocks.updateManyUser },
  telegramBotDialog: { deleteMany: mocks.deleteDialogs },
  telegramChannelReferral: { findUnique: mocks.findReferral },
} }))
vi.mock('@/lib/plan-catalog', () => ({ buildPlanCatalog: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({ rateLimitKey: vi.fn(async () => ({ ok: true })) }))
vi.mock('@/lib/distributed-lock', () => ({ withDistributedLock: vi.fn() }))
vi.mock('@/lib/payment-checkout', () => ({ createPaymentForUser: vi.fn() }))
vi.mock('@/lib/telegram-miniapp-login', () => ({ upsertTelegramUser: mocks.upsertTelegramUser }))
vi.mock('@/lib/logger', () => ({ logWarn: mocks.logWarn, logInfo: vi.fn(), logError: vi.fn() }))
vi.mock('@/lib/referral-attribution', () => ({ recordReferralVisit: mocks.recordVisit }))
vi.mock('@/lib/welcome-trial', () => ({ grantWelcomeTrialOnLogin: mocks.grantWelcomeTrialOnLogin }))

import { handleMiniAppUpdate } from './bot'
import { getBotScreen, getBotScreenInput } from './bot-screens'

describe('Telegram widget in the chat', () => {
  afterEach(() => vi.unstubAllEnvs())
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('TELEGRAM_WIDGETS_ENABLED', 'true')
    vi.stubEnv('TELEGRAM_RICH_MESSAGES_ENABLED', 'true')
    mocks.botCall.mockImplementation(async (method: string) => method === 'sendWidget' ? { message_id: 902 } : true)
    mocks.findUser.mockResolvedValue({ id: 'account-1', role: 'USER' })
    mocks.grantWelcomeTrialOnLogin.mockResolvedValue(null)
  })

  it('sends the supplied interactive design after /start with live chat data', async () => {
    await handleMiniAppUpdate({ update_id: 1, message: { message_id: 10, from: { id: 123 },
      chat: { id: 123, type: 'private' }, text: '/start' } })
    const sent = mocks.botCall.mock.calls.find(([method]) => method === 'sendWidget')?.[1]
    expect(sent).toMatchObject({ chat_id: 123, allow_queries: true })
    expect(sent.html).toContain('id="connect"')
    expect(JSON.parse(sent.chat_data).brand).toBe('AlekseevVP')
    expect(getBotScreenInput).toHaveBeenCalledWith(123, 'devices', undefined, undefined)
    expect(mocks.botCall.mock.calls.some(([method]) => method === 'sendRichMessage')).toBe(false)
  })

  it('answers widget requests and keeps section actions inside the chat', async () => {
    await handleMiniAppUpdate({ update_id: 2, widget_query: { id: 'query-1', data: 'renew', from: { id: 123 },
      chat: { id: 123, type: 'private' }, message_id: 902 } })
    expect(mocks.botCall).toHaveBeenCalledWith('answerWidgetQuery', { widget_query_id: 'query-1', data: 'Раздел открыт ниже в чате' })
    expect(getBotScreen).toHaveBeenCalledWith(123, 'plans')
    expect(mocks.botCall).toHaveBeenCalledWith('sendRichMessage', expect.objectContaining({ chat_id: 123 }))
  })

  it('refreshes the existing widget without sending another message', async () => {
    await handleMiniAppUpdate({ update_id: 4, widget_query: { id: 'query-refresh', data: 'refresh', from: { id: 123 },
      chat: { id: 123, type: 'private' }, message_id: 902 } })
    expect(mocks.botCall).toHaveBeenCalledWith('editMessageWidgetData', expect.objectContaining({
      chat_id: 123, message_id: 902, chat_data: expect.any(String),
    }))
    expect(mocks.botCall.mock.calls.some(([method]) => method === 'sendRichMessage')).toBe(false)
  })

  it('does not execute actions from another chat', async () => {
    await handleMiniAppUpdate({ update_id: 3, widget_query: { id: 'query-2', data: 'renew', from: { id: 123 },
      chat: { id: 999, type: 'private' }, message_id: 902 } })
    expect(getBotScreen).not.toHaveBeenCalled()
    expect(mocks.botCall.mock.calls.some(([method]) => method === 'sendRichMessage')).toBe(false)
  })
})

describe('Telegram /start в едином окне', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.TELEGRAM_RICH_MESSAGES_ENABLED = 'true'
    mocks.botCall.mockImplementation(async (method: string) => method === 'sendRichMessage' || method === 'sendMessage' ? { message_id: 901 } : true)
    mocks.findUser.mockResolvedValue({ id: 'account-1', role: 'USER' })
    mocks.findFirstUser.mockResolvedValue(null) // якоря ещё нет
    mocks.updateManyUser.mockResolvedValue({ count: 1 })
    mocks.deleteDialogs.mockResolvedValue({ count: 0 })
    mocks.grantWelcomeTrialOnLogin.mockResolvedValue(null)
  })

  it('/start удаляет команду и показывает экран новым сообщением', async () => {
    await handleMiniAppUpdate({ update_id: 1, message: { message_id: 10, from: { id: 123 },
      chat: { id: 123, type: 'private' }, text: '/start' } })

    const methods = mocks.botCall.mock.calls.map(([method]) => method)
    expect(methods).toContain('deleteMessage')
    expect(methods).toContain('sendRichMessage')
    const send = mocks.botCall.mock.calls.find(([method]) => method === 'sendRichMessage')
    expect(send?.[1]).toEqual(expect.objectContaining({ chat_id: 123, rich_message: { html: '<h3>🏠 Главная</h3>' } }))
    // Экран запоминается якорем единого окна.
    expect(mocks.updateManyUser).toHaveBeenCalledWith(expect.objectContaining({ data: { botScreenMessageId: 901 } }))
  })

  it('с якорем /start правит существующее окно, новое сообщение не шлётся', async () => {
    mocks.findFirstUser.mockResolvedValue({ botScreenMessageId: 555 })
    await handleMiniAppUpdate({ update_id: 2, message: { message_id: 11, from: { id: 123 },
      chat: { id: 123, type: 'private' }, text: '/start' } })

    expect(mocks.botCall).toHaveBeenCalledWith('editMessageText', expect.objectContaining({
      chat_id: 123, message_id: 555, rich_message: { html: '<h3>🏠 Главная</h3>' } }))
    expect(mocks.botCall.mock.calls.some(([method]) => method === 'sendRichMessage')).toBe(false)
  })

  it('окно, уехавшее вверх по истории, удаляется — экран показывается свежим внизу', async () => {
    mocks.findFirstUser.mockResolvedValue({ botScreenMessageId: 5 }) // давно похоронено под другими сообщениями
    await handleMiniAppUpdate({ update_id: 3, message: { message_id: 100, from: { id: 123 },
      chat: { id: 123, type: 'private' }, text: '/start' } })

    expect(mocks.botCall).toHaveBeenCalledWith('deleteMessage', { chat_id: 123, message_id: 5 })
    expect(mocks.botCall.mock.calls.some(([method]) => method === 'editMessageText')).toBe(false)
    expect(mocks.botCall.mock.calls.some(([method]) => method === 'sendRichMessage')).toBe(true)
    expect(mocks.updateManyUser).toHaveBeenCalledWith(expect.objectContaining({ data: { botScreenMessageId: 901 } }))
  })
})

describe('Обязательная подписка на канал для приглашённых', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.TELEGRAM_RICH_MESSAGES_ENABLED = 'true'
    mocks.botCall.mockImplementation(async (method: string) => method === 'sendRichMessage' || method === 'sendMessage' ? { message_id: 901 } : true)
    mocks.findUser.mockResolvedValue({ id: 'account-1', role: 'USER' })
    mocks.findFirstUser.mockResolvedValue(null)
    mocks.updateManyUser.mockResolvedValue({ count: 1 })
    mocks.deleteDialogs.mockResolvedValue({ count: 0 })
    mocks.gate.mockResolvedValue(null)
    mocks.claimReward.mockResolvedValue({ claimed: true, alreadyClaimed: false })
    mocks.findReferral.mockResolvedValue(null)
  })

  it('без подписки любое сообщение заменяется экраном подписки', async () => {
    mocks.gate.mockResolvedValue({ channelUrl: 'https://t.me/alekseevVP_Official', claimable: true })
    await handleMiniAppUpdate({ update_id: 10, message: { message_id: 50, from: { id: 123 },
      chat: { id: 123, type: 'private' }, text: '/start' } })

    expect(mocks.botCall.mock.calls.some(([method]) => method === 'deleteMessage')).toBe(true)
    const send = mocks.botCall.mock.calls.find(([method]) => method === 'sendRichMessage')
    expect(send?.[1]?.rich_message?.html).toContain('https://t.me/alekseevVP_Official')
    // Обычный экран («Главная») при этом не показывается.
    expect(mocks.botCall.mock.calls.some(([, payload]) => JSON.stringify(payload).includes('Главная'))).toBe(false)
  })

  it('кнопки экранов под гейтом ведут на экран подписки', async () => {
    mocks.gate.mockResolvedValue({ channelUrl: 'https://t.me/alekseevVP_Official', claimable: true })
    await handleMiniAppUpdate({ update_id: 11, callback_query: { id: 'cb1', from: { id: 123 },
      message: { message_id: 900, chat: { id: 123, type: 'private' } }, data: 'avp:plans' } })

    const edit = mocks.botCall.mock.calls.find(([method]) => method === 'editMessageText')
    expect(edit?.[1]).toEqual(expect.objectContaining({ chat_id: 123, message_id: 900 }))
    expect(edit?.[1]?.rich_message?.html).toContain('https://t.me/alekseevVP_Official')
  })

  it('«Я подписался» без вступления показывает предупреждение, гейт остаётся', async () => {
    mocks.gate.mockResolvedValue({ channelUrl: 'https://t.me/alekseevVP_Official', claimable: true })
    await handleMiniAppUpdate({ update_id: 12, callback_query: { id: 'cb2', from: { id: 123 },
      message: { message_id: 900, chat: { id: 123, type: 'private' } }, data: 'avp:chan:check' } })

    expect(mocks.gate).toHaveBeenCalledWith(123, { fresh: true })
    expect(mocks.claimReward).not.toHaveBeenCalled()
    const edit = mocks.botCall.mock.calls.find(([method]) => method === 'editMessageText')
    expect(edit?.[1]?.rich_message?.html).toContain('Подписка пока не найдена')
  })

  it('после вступления приглашённому бонус начисляется, открывается главный экран', async () => {
    mocks.findReferral.mockResolvedValue({ claimedAt: null })
    await handleMiniAppUpdate({ update_id: 13, callback_query: { id: 'cb3', from: { id: 123 },
      message: { message_id: 900, chat: { id: 123, type: 'private' } }, data: 'avp:chan:check' } })

    expect(mocks.claimReward).toHaveBeenCalledWith('account-1')
    const edit = mocks.botCall.mock.calls.find(([method]) => method === 'editMessageText')
    expect(edit?.[1]?.rich_message?.html).toContain('Главная')
  })

  it('обычный пользователь после вступления просто возвращается в бот без бонуса', async () => {
    await handleMiniAppUpdate({ update_id: 15, callback_query: { id: 'cb5', from: { id: 123 },
      message: { message_id: 900, chat: { id: 123, type: 'private' } }, data: 'avp:chan:check' } })

    expect(mocks.claimReward).not.toHaveBeenCalled()
    const edit = mocks.botCall.mock.calls.find(([method]) => method === 'editMessageText')
    expect(edit?.[1]?.rich_message?.html).toContain('Главная')
  })

  it('если бонус недоступен без активной подписки — причина показывается на главном экране', async () => {
    mocks.findReferral.mockResolvedValue({ claimedAt: null })
    mocks.claimReward.mockRejectedValue(new Error('Бонусные дни добавляются к активной подписке — сначала оформите тариф, затем вернитесь за бонусом'))
    await handleMiniAppUpdate({ update_id: 14, callback_query: { id: 'cb4', from: { id: 123 },
      message: { message_id: 900, chat: { id: 123, type: 'private' } }, data: 'avp:chan:check' } })

    const edit = mocks.botCall.mock.calls.find(([method]) => method === 'editMessageText')
    expect(edit?.[1]?.rich_message?.html).toContain('Главная')
  })
})

describe('Пробный период на первом /start', () => {
  const granted = { notice: 'VPN готов на 3 дня. Подключите за минуту: установите приложение, добавьте подписку и включите VPN.' }
  const start = (text: string, from: Record<string, unknown> = { id: 123 }) => handleMiniAppUpdate({ update_id: 20,
    message: { message_id: 60, from: from as { id: number }, chat: { id: 123, type: 'private' }, text } })

  beforeEach(() => {
    vi.clearAllMocks()
    process.env.TELEGRAM_RICH_MESSAGES_ENABLED = 'true'
    mocks.botCall.mockImplementation(async (method: string) => method === 'sendRichMessage' || method === 'sendMessage' ? { message_id: 901 } : true)
    mocks.findUser.mockResolvedValue(null) // аккаунта ещё нет
    mocks.findFirstUser.mockResolvedValue(null)
    mocks.updateManyUser.mockResolvedValue({ count: 1 })
    mocks.deleteDialogs.mockResolvedValue({ count: 0 })
    mocks.gate.mockResolvedValue(null)
    mocks.upsertTelegramUser.mockResolvedValue({ id: 'account-new' })
    mocks.grantWelcomeTrialOnLogin.mockResolvedValue(granted)
  })

  it('новому пользователю создаёт аккаунт, выдаёт пробный и открывает «Подключение»', async () => {
    await start('/start ref_ABC123', { id: 123, username: 'newbie', first_name: 'Иван', last_name: 'Петров' })

    expect(mocks.upsertTelegramUser).toHaveBeenCalledWith({ id: 123n, username: 'newbie', name: 'Иван Петров' },
      { isolatedBot: true, referralCode: 'ABC123' })
    expect(mocks.grantWelcomeTrialOnLogin).toHaveBeenCalledWith('account-new', 'BOT', 'bot.start.welcome_trial_failed')
    expect(getBotScreen).toHaveBeenCalledWith(123, 'connect', expect.stringContaining('VPN готов на 3 дня'), 'ABC123')
    // Отдельное Telegram-сообщение не шлётся — экран уже показан.
    expect(mocks.botCall.mock.calls.filter(([method]) => method === 'sendRichMessage')).toHaveLength(1)
  })

  it('/start ref_КОД новому пользователю пишет переход с id созданного аккаунта', async () => {
    await start('/start ref_ABC123')

    expect(mocks.recordVisit).toHaveBeenCalledTimes(1)
    expect(mocks.recordVisit).toHaveBeenCalledWith({ code: 'ABC123', channel: 'bot', referredUserId: 'account-new' })
  })

  it('/start ref_КОД существующему пользователю пишет переход без привязки и не создаёт аккаунт', async () => {
    mocks.findUser.mockResolvedValue({ id: 'account-1' })
    mocks.grantWelcomeTrialOnLogin.mockResolvedValue(null)
    await start('/start ref_ABC123')

    expect(mocks.upsertTelegramUser).not.toHaveBeenCalled()
    expect(mocks.recordVisit).toHaveBeenCalledWith({ code: 'ABC123', channel: 'bot', referredUserId: null })
  })

  it('/start без кода переход не пишет', async () => {
    await start('/start')

    expect(mocks.recordVisit).not.toHaveBeenCalled()
  })

  it('«печатает…» показывается до создания аккаунта и выдачи пробного', async () => {
    const order: string[] = []
    mocks.botCall.mockImplementation(async (method: string) => {
      order.push(method)
      return method === 'sendRichMessage' || method === 'sendMessage' ? { message_id: 901 } : true
    })
    mocks.upsertTelegramUser.mockImplementation(async () => { order.push('upsert'); return { id: 'account-new' } })
    mocks.grantWelcomeTrialOnLogin.mockImplementation(async () => { order.push('grant'); return granted })

    await start('/start')

    expect(order.slice(0, 4)).toEqual(['deleteMessage', 'sendChatAction', 'upsert', 'grant'])
    expect(order.filter((method) => method === 'sendChatAction')).toHaveLength(1)
    expect(order).toContain('sendRichMessage')
  })

  it('диплинк на раздел после выдачи тоже открывает «Подключение»', async () => {
    await start('/start plans')

    expect(getBotScreen).toHaveBeenCalledWith(123, 'connect', expect.stringContaining('VPN готов на 3 дня'), undefined)
    expect(getBotScreen).not.toHaveBeenCalledWith(123, 'plans', undefined, undefined)
  })

  it('существующий аккаунт не пересоздаётся, пробный проверяется для него', async () => {
    mocks.findUser.mockResolvedValue({ id: 'account-1' })
    mocks.grantWelcomeTrialOnLogin.mockResolvedValue(null)
    await start('/start')

    expect(mocks.upsertTelegramUser).not.toHaveBeenCalled()
    expect(mocks.grantWelcomeTrialOnLogin).toHaveBeenCalledWith('account-1', 'BOT', 'bot.start.welcome_trial_failed')
    expect(getBotScreen).toHaveBeenCalledWith(123, 'home', undefined, undefined)
  })

  it('без пробного показывается обычный главный экран', async () => {
    mocks.grantWelcomeTrialOnLogin.mockResolvedValue(null)
    await start('/start')

    expect(getBotScreen).toHaveBeenCalledWith(123, 'home', undefined, undefined)
  })

  it('/start update и /start admt_… пробный не выдают', async () => {
    await start('/start update')
    await start('/start admt_ticket1')

    expect(mocks.upsertTelegramUser).not.toHaveBeenCalled()
    expect(mocks.grantWelcomeTrialOnLogin).not.toHaveBeenCalled()
  })

  it('другие команды пробный не выдают', async () => {
    await start('/plans')

    expect(mocks.grantWelcomeTrialOnLogin).not.toHaveBeenCalled()
    expect(getBotScreen).toHaveBeenCalledWith(123, 'plans', undefined, undefined)
  })

  it('сбой создания аккаунта не мешает боту ответить', async () => {
    mocks.upsertTelegramUser.mockRejectedValue(new Error('db down'))
    await start('/start')

    expect(mocks.logWarn).toHaveBeenCalledWith('bot.start.welcome_trial_failed', expect.objectContaining({ message: 'db down' }))
    expect(getBotScreen).toHaveBeenCalledWith(123, 'home', undefined, undefined)
    expect(mocks.botCall.mock.calls.some(([method]) => method === 'sendRichMessage')).toBe(true)
  })

  it('без rich-сообщений после выдачи шлёт обычное приветствие с текстом о пробном', async () => {
    process.env.TELEGRAM_RICH_MESSAGES_ENABLED = 'false'
    await start('/start')

    const send = mocks.botCall.mock.calls.find(([method]) => method === 'sendMessage')
    expect(send?.[1]?.text).toMatch(/^VPN готов на 3 дня\./)
    expect(JSON.stringify(send?.[1]?.reply_markup)).toContain('tab=connect')
  })
})
