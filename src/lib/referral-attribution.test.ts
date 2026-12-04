import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  findUser: vi.fn(), createVisit: vi.fn(), enabled: vi.fn(), logWarn: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({ prisma: {
  user: { findUnique: mocks.findUser }, referralLinkVisit: { create: mocks.createVisit },
} }))
vi.mock('@/lib/feature-flags', () => ({ isFeatureEnabled: mocks.enabled }))
vi.mock('@/lib/logger', () => ({ logWarn: mocks.logWarn, logInfo: vi.fn(), logError: vi.fn() }))

import { recordReferralVisit, resolveReferrer } from './referral-attribution'

const referrer = { id: 'ref-1', name: 'Анна', telegramId: 111n, telegramUsername: 'anna' }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.enabled.mockResolvedValue(true)
  mocks.findUser.mockResolvedValue(referrer)
  mocks.createVisit.mockResolvedValue({})
})

describe('resolveReferrer', () => {
  it('находит пригласившего по коду в любом регистре', async () => {
    expect(await resolveReferrer(' abc123 ', { telegramId: 222n })).toEqual({ id: 'ref-1', name: 'Анна' })
    expect(mocks.findUser).toHaveBeenCalledWith(expect.objectContaining({ where: { referralCode: 'ABC123' } }))
  })

  it('имя: name, затем telegramUsername, затем «друг»', async () => {
    mocks.findUser.mockResolvedValue({ ...referrer, name: null })
    expect((await resolveReferrer('ABC123', {}))?.name).toBe('anna')
    mocks.findUser.mockResolvedValue({ ...referrer, name: ' ', telegramUsername: null })
    expect((await resolveReferrer('ABC123', {}))?.name).toBe('друг')
  })

  it.each([undefined, null, 42, '', 'ab', 'ABC-123', 'ABCDEFGHI'])('мусор %s даёт null без запроса', async (code) => {
    expect(await resolveReferrer(code, {})).toBeNull()
    expect(mocks.findUser).not.toHaveBeenCalled()
  })

  it('несуществующий код даёт null', async () => {
    mocks.findUser.mockResolvedValue(null)
    expect(await resolveReferrer('ABC123', {})).toBeNull()
  })

  it('собственный код и тот же Telegram дают null', async () => {
    expect(await resolveReferrer('ABC123', { id: 'ref-1' })).toBeNull()
    expect(await resolveReferrer('ABC123', { telegramId: 111n })).toBeNull()
  })

  it('при выключенной функции даёт null', async () => {
    mocks.enabled.mockResolvedValue(false)
    expect(await resolveReferrer('ABC123', {})).toBeNull()
  })
})

describe('resolveReferrer: сбои', () => {
  it('сбой БД не бросает, а логируется и даёт null', async () => {
    mocks.findUser.mockRejectedValue(new Error('db down'))
    await expect(resolveReferrer('ABC123', {})).resolves.toBeNull()
    expect(mocks.logWarn).toHaveBeenCalledWith('referral.resolve_referrer_failed', expect.objectContaining({ message: 'db down' }))
  })

  it('сбой чтения флага не бросает', async () => {
    mocks.enabled.mockRejectedValue(new Error('flags down'))
    await expect(resolveReferrer('ABC123', {})).resolves.toBeNull()
    expect(mocks.logWarn).toHaveBeenCalled()
  })
})

describe('recordReferralVisit', () => {
  it('пишет переход', async () => {
    await recordReferralVisit({ code: 'abc123', channel: 'bot', referredUserId: 'u-1' })
    expect(mocks.createVisit).toHaveBeenCalledWith({ data: { referrerId: 'ref-1', channel: 'bot', referredUserId: 'u-1' } })
  })

  it('не пишет при мусоре, неизвестном коде и выключенной функции', async () => {
    await recordReferralVisit({ code: 'x', channel: 'site' })
    mocks.findUser.mockResolvedValueOnce(null)
    await recordReferralVisit({ code: 'ABC123', channel: 'site' })
    mocks.enabled.mockResolvedValue(false)
    await recordReferralVisit({ code: 'ABC123', channel: 'site' })
    expect(mocks.createVisit).not.toHaveBeenCalled()
  })

  it('при сбое БД не бросает, а логирует', async () => {
    mocks.createVisit.mockRejectedValue(new Error('db down'))
    await expect(recordReferralVisit({ code: 'ABC123', channel: 'site' })).resolves.toBeUndefined()
    expect(mocks.logWarn).toHaveBeenCalledWith('referral.visit_record_failed', expect.objectContaining({ channel: 'site' }))
  })
})
