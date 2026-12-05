import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: { user: { updateMany: vi.fn() } },
  logError: vi.fn(),
}))
vi.mock('./prisma', () => ({ prisma: mocks.prisma }))
vi.mock('./logger', () => ({ logError: mocks.logError }))

import {
  clearTelegramBlocked,
  extractTelegramActorId,
  isTelegramUnreachableStatus,
  markTelegramBlocked,
} from './telegram-blocked'

describe('isTelegramUnreachableStatus', () => {
  it('treats 403 and "chat not found" as unreachable', () => {
    expect(isTelegramUnreachableStatus(403, 'Forbidden: bot was blocked by the user')).toBe(true)
    expect(isTelegramUnreachableStatus(400, 'Bad Request: chat not found')).toBe(true)
  })

  it('ignores other failures', () => {
    expect(isTelegramUnreachableStatus(400, 'Bad Request: message is too long')).toBe(false)
    expect(isTelegramUnreachableStatus(500, '')).toBe(false)
    expect(isTelegramUnreachableStatus(undefined, 'fetch failed')).toBe(false)
  })
})

describe('markTelegramBlocked / clearTelegramBlocked', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.prisma.user.updateMany.mockResolvedValue({ count: 1 })
  })

  it('marks only users who are not marked yet', async () => {
    const now = new Date('2026-12-07T10:00:00Z')
    await markTelegramBlocked('user-1', now)
    expect(mocks.prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'user-1', telegramBlockedAt: null },
      data: { telegramBlockedAt: now },
    })
  })

  it('clears the mark by telegram id', async () => {
    await clearTelegramBlocked(42n)
    expect(mocks.prisma.user.updateMany).toHaveBeenCalledWith({
      where: { telegramId: 42n, telegramBlockedAt: { not: null } },
      data: { telegramBlockedAt: null },
    })
  })

  it('logs database errors and does not throw', async () => {
    mocks.prisma.user.updateMany.mockRejectedValue(new Error('db down'))
    await expect(markTelegramBlocked('user-1')).resolves.toBeUndefined()
    await expect(clearTelegramBlocked(42n)).resolves.toBeUndefined()
    expect(mocks.logError).toHaveBeenCalledTimes(2)
  })
})

describe('extractTelegramActorId', () => {
  it('reads the sender of a private message', () => {
    expect(extractTelegramActorId({ message: { from: { id: 42 }, chat: { id: 42, type: 'private' } } })).toBe(42)
  })

  it('reads the sender of a callback query', () => {
    expect(extractTelegramActorId({
      callback_query: { from: { id: 7 }, message: { chat: { id: 7, type: 'private' } } },
    })).toBe(7)
  })

  it('returns null for group chats and other update kinds', () => {
    expect(extractTelegramActorId({ message: { from: { id: 42 }, chat: { id: -100, type: 'supergroup' } } })).toBeNull()
    expect(extractTelegramActorId({ message: { from: { id: 42 }, chat: { id: 99, type: 'private' } } })).toBeNull()
    expect(extractTelegramActorId({ pre_checkout_query: { from: { id: 42 }, invoice_payload: 'x' } })).toBeNull()
    expect(extractTelegramActorId(null)).toBeNull()
    expect(extractTelegramActorId('x')).toBeNull()
  })
})
