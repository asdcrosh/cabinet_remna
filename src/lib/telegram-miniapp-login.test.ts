import { Prisma } from '@prisma/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(), createUser: vi.fn(), updateUser: vi.fn(),
  verifyInitData: vi.fn(), findRemnashopUser: vi.fn(), syncLinked: vi.fn(),
  resolveIdentity: vi.fn(), findSessionUser: vi.fn(), captureReferral: vi.fn(),
  adminNotify: vi.fn(), audit: vi.fn(), logWarn: vi.fn(),
  grantWelcomeTrialOnLogin: vi.fn(), resolveReferrer: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: {
  user: { findUnique: mocks.findUser, create: mocks.createUser, update: mocks.updateUser },
} }))
vi.mock('@/lib/security', () => ({ assertSameOrigin: vi.fn() }))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: vi.fn(async () => ({ ok: true })) }))
vi.mock('@/lib/telegram-auth', () => ({ verifyTelegramMiniAppInitData: mocks.verifyInitData }))
vi.mock('@/lib/auth/cookies', () => ({ setSessionCookieOnResponse: vi.fn(async (res: Response) => res) }))
vi.mock('@/lib/referrals', () => ({ generateUniqueReferralCode: vi.fn(async () => 'REF001') }))
vi.mock('@/lib/telegram-link-sync', () => ({
  findRemnashopUserByTelegramId: mocks.findRemnashopUser, syncLinkedTelegramUser: mocks.syncLinked,
}))
vi.mock('@/lib/remnashop-api', () => ({ ensureRemnashopTelegramUser: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logError: vi.fn(), logInfo: vi.fn(), logWarn: mocks.logWarn }))
vi.mock('@/lib/telegram-session', () => ({ findCanonicalTelegramSessionUser: mocks.findSessionUser }))
vi.mock('@/lib/telegram-account-merge', () => ({
  mergeTechnicalTelegramAccount: vi.fn(), TelegramAccountMergeError: class extends Error {},
}))
vi.mock('@/lib/admin-notifications', () => ({ createAdminNotification: mocks.adminNotify }))
vi.mock('@/lib/identity-resolver', () => ({ resolveTelegramIdentity: mocks.resolveIdentity }))
vi.mock('@/lib/audit-log', () => ({ writeAuditLog: mocks.audit }))
vi.mock('@/lib/identity-conflicts', () => ({ recordIdentityConflict: vi.fn() }))
vi.mock('@/lib/miniapp/channel-referrals', () => ({ captureChannelReferral: mocks.captureReferral }))
vi.mock('@/lib/referral-attribution', () => ({ resolveReferrer: mocks.resolveReferrer }))
vi.mock('bcryptjs', () => ({ hash: vi.fn(async () => 'hashed') }))
vi.mock('@/lib/welcome-trial', () => ({ grantWelcomeTrialOnLogin: mocks.grantWelcomeTrialOnLogin }))

import { authenticateTelegramMiniApp, upsertTelegramUser } from './telegram-miniapp-login'

const telegram = { id: 777n, username: 'newbie', name: 'Новый Пользователь' }
const createdUser = { id: 'user-1', email: 'telegram-777@pending.invalid', role: 'USER', telegramId: 777n,
  telegramLinkedAt: new Date(), name: 'Новый Пользователь', remnashopUserId: 55, remnashopSyncedAt: new Date(),
  emailVerifiedAt: null, remnawaveUuid: null }

function loginRequest() {
  return new Request('https://cabinet.example.test/api/miniapp/auth', {
    method: 'POST', body: JSON.stringify({ initData: 'signed', referralCode: 'ABC123' }),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.findRemnashopUser.mockResolvedValue(null)
  mocks.resolveIdentity.mockResolvedValue({ action: 'create' })
  mocks.findUser.mockResolvedValue(null)
  mocks.createUser.mockImplementation(async ({ data }) => ({ ...createdUser, ...data, id: 'user-1' }))
  mocks.updateUser.mockImplementation(async ({ data }) => ({ ...createdUser, ...data }))
  mocks.captureReferral.mockResolvedValue(undefined)
  mocks.verifyInitData.mockReturnValue(telegram)
  mocks.syncLinked.mockResolvedValue(undefined)
  mocks.findSessionUser.mockResolvedValue(createdUser)
  mocks.grantWelcomeTrialOnLogin.mockResolvedValue(null)
  mocks.resolveReferrer.mockResolvedValue(null)
})

describe('upsertTelegramUser', () => {
  it('создаёт пользователя по Telegram с привязкой к найденному Remnashop', async () => {
    mocks.findRemnashopUser.mockResolvedValue({ id: 55, email: null, is_email_verified: false, user_remna_id: null })

    const user = await upsertTelegramUser(telegram, { isolatedBot: true, referralCode: 'ABC123' })

    expect(mocks.createUser).toHaveBeenCalledTimes(1)
    expect(mocks.createUser).toHaveBeenCalledWith({ data: expect.objectContaining({
      telegramId: 777n, telegramUsername: 'newbie', name: 'Новый Пользователь', role: 'USER',
      email: 'telegram-777@pending.invalid', remnashopUserId: 55,
    }) })
    expect(mocks.captureReferral).toHaveBeenCalledWith('user-1', 777n, 'ABC123')
    expect(mocks.adminNotify).toHaveBeenCalledWith(expect.objectContaining({ dedupeKey: 'admin:registration:user-1' }))
    expect(mocks.updateUser).not.toHaveBeenCalled()
    expect(user.id).toBe('user-1')
  })

  it('повторный вызов обновляет найденного пользователя, а не создаёт нового', async () => {
    mocks.resolveIdentity.mockResolvedValue({ action: 'use_existing', user: { id: 'user-1' } })
    mocks.findUser.mockResolvedValue(createdUser)

    const user = await upsertTelegramUser(telegram, { isolatedBot: true })

    expect(mocks.createUser).not.toHaveBeenCalled()
    expect(mocks.updateUser).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'user-1' } }))
    expect(user.id).toBe('user-1')
  })

  it('при одновременном создании из бота и мини-приложения берёт уже созданного пользователя', async () => {
    mocks.createUser.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Unique constraint failed',
      { code: 'P2002', clientVersion: 'test', meta: { target: ['telegramId'] } }))
    mocks.findUser.mockImplementation(async ({ where }) => where.telegramId === 777n ? createdUser : null)

    const user = await upsertTelegramUser(telegram, { isolatedBot: true, referralCode: 'ABC123' })

    expect(mocks.findUser).toHaveBeenCalledWith({ where: { telegramId: 777n } })
    expect(mocks.updateUser).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'user-1' } }))
    expect(mocks.captureReferral).not.toHaveBeenCalled()
    expect(mocks.adminNotify).not.toHaveBeenCalled()
    expect(user.id).toBe('user-1')
  })

  it('другие ошибки создания не скрываются', async () => {
    mocks.createUser.mockRejectedValue(new Prisma.PrismaClientKnownRequestError('Unique constraint failed',
      { code: 'P2002', clientVersion: 'test', meta: { target: ['referralCode'] } }))

    await expect(upsertTelegramUser(telegram, { isolatedBot: true })).rejects.toThrow('Unique constraint failed')
    expect(mocks.updateUser).not.toHaveBeenCalled()
  })
})

describe('upsertTelegramUser: пригласивший', () => {
  it('новый аккаунт с валидным кодом получает referredById в том же create', async () => {
    mocks.resolveReferrer.mockResolvedValue({ id: 'ref-1', name: 'Анна' })

    await upsertTelegramUser(telegram, { isolatedBot: false, referralCode: 'ABC123' })

    expect(mocks.resolveReferrer).toHaveBeenCalledWith('ABC123', { telegramId: 777n })
    expect(mocks.createUser).toHaveBeenCalledWith({ data: expect.objectContaining({ referredById: 'ref-1' }) })
  })

  it('без пригласившего referredById не задаётся', async () => {
    await upsertTelegramUser(telegram, { isolatedBot: true, referralCode: 'BAD' })

    expect(mocks.createUser.mock.calls[0]?.[0].data).not.toHaveProperty('referredById')
  })

  it('клиент старого Remnashop приглашённым не становится', async () => {
    mocks.findRemnashopUser.mockResolvedValue({ id: 55, email: null, is_email_verified: false, user_remna_id: null })
    mocks.resolveReferrer.mockResolvedValue({ id: 'ref-1', name: 'Анна' })

    await upsertTelegramUser(telegram, { isolatedBot: false, referralCode: 'ABC123' })

    expect(mocks.resolveReferrer).not.toHaveBeenCalled()
    expect(mocks.createUser.mock.calls[0]?.[0].data).not.toHaveProperty('referredById')
  })

  it('существующий пользователь с кодом не меняется', async () => {
    mocks.resolveIdentity.mockResolvedValue({ action: 'use_existing', user: { id: 'user-1' } })
    mocks.findUser.mockResolvedValue(createdUser)
    mocks.resolveReferrer.mockResolvedValue({ id: 'ref-1', name: 'Анна' })

    await upsertTelegramUser(telegram, { isolatedBot: true, referralCode: 'ABC123' })

    expect(mocks.resolveReferrer).not.toHaveBeenCalled()
    expect(mocks.createUser).not.toHaveBeenCalled()
    expect(mocks.updateUser.mock.calls[0]?.[0].data).not.toHaveProperty('referredById')
  })
})

describe('вход в мини-приложение', () => {
  it('выдаёт пробный новому пользователю и сообщает об этом в ответе', async () => {
    mocks.grantWelcomeTrialOnLogin.mockResolvedValue({ notice: 'VPN готов на 3 дня. Подключите за минуту.' })

    const response = await authenticateTelegramMiniApp(loginRequest(), { botToken: 'token', isolatedBot: true })
    const body = await response.json()

    expect(mocks.grantWelcomeTrialOnLogin).toHaveBeenCalledWith('user-1', 'MINIAPP', 'auth.telegram_miniapp.welcome_trial_failed')
    expect(body).toEqual(expect.objectContaining({ ok: true, trialGranted: true,
      trialNotice: 'VPN готов на 3 дня. Подключите за минуту.' }))
  })

  it('без пробного вход проходит как раньше', async () => {
    const response = await authenticateTelegramMiniApp(loginRequest(), { botToken: 'token', isolatedBot: true })
    const body = await response.json()

    expect(body).toEqual(expect.objectContaining({ ok: true, trialGranted: false }))
    expect(body.trialNotice).toBeUndefined()
  })

  it('вход через кабинет старого бота пробный не выдаёт', async () => {
    const response = await authenticateTelegramMiniApp(loginRequest())
    const body = await response.json()

    expect(mocks.grantWelcomeTrialOnLogin).not.toHaveBeenCalled()
    expect(body).toEqual(expect.objectContaining({ ok: true, trialGranted: false }))
  })
})
