import { logError } from './logger'
import { prisma } from './prisma'

// Telegram отвечает 403, когда пользователь заблокировал бота, и 400 «chat not found», когда чата нет.
export function isTelegramUnreachableStatus(status: number | undefined, message: string) {
  return status === 403 || (status === 400 && /chat not found/i.test(message))
}

export async function markTelegramBlocked(userId: string, now = new Date()) {
  try {
    await prisma.user.updateMany({
      where: { id: userId, telegramBlockedAt: null },
      data: { telegramBlockedAt: now },
    })
  } catch (error) {
    logError('telegram_blocked.mark_failed', error, { userId })
  }
}

export async function clearTelegramBlocked(telegramId: bigint) {
  try {
    await prisma.user.updateMany({
      where: { telegramId, telegramBlockedAt: { not: null } },
      data: { telegramBlockedAt: null },
    })
  } catch (error) {
    logError('telegram_blocked.clear_failed', error)
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? value as Record<string, unknown> : null
}

// Id пользователя, который сам написал боту в личном чате. Группы и платёжные запросы не считаются.
export function extractTelegramActorId(update: unknown): number | null {
  const root = asRecord(update)
  if (!root) return null
  const callback = asRecord(root.callback_query)
  const message = asRecord(callback ? callback.message : root.message)
  const from = asRecord(callback ? callback.from : message?.from)
  const chat = asRecord(message?.chat)
  const id = from?.id
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return null
  if (!chat || chat.type !== 'private' || chat.id !== id) return null
  return id
}
