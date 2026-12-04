import { isFeatureEnabled } from '@/lib/feature-flags'
import { logWarn } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { normalizeReferralCode } from '@/lib/referrals'

export type ReferralChannel = 'bot' | 'site'

const REFERRAL_CODE_PATTERN = /^[A-Z0-9]{6,8}$/

function validCode(code: unknown) {
  if (typeof code !== 'string') return null
  const normalized = normalizeReferralCode(code)
  return normalized && REFERRAL_CODE_PATTERN.test(normalized) ? normalized : null
}

// Пригласивший по коду для нового аккаунта. null — кода нет, он неверный, функция выключена,
// это сам новый пользователь (тот же id или тот же Telegram) или сбой поиска.
// Никогда не бросает: приглашение не должно мешать созданию аккаунта и входу.
export async function resolveReferrer(
  code: unknown,
  newUser: { id?: string; telegramId?: bigint | null }
): Promise<{ id: string; name: string } | null> {
  try {
    const normalized = validCode(code)
    if (!normalized) return null
    if (!(await isFeatureEnabled('referrals'))) return null
    const referrer = await prisma.user.findUnique({
      where: { referralCode: normalized },
      select: { id: true, name: true, telegramId: true, telegramUsername: true },
    })
    if (!referrer) return null
    if (newUser.id && referrer.id === newUser.id) return null
    if (newUser.telegramId != null && referrer.telegramId === newUser.telegramId) return null
    return { id: referrer.id, name: referrer.name?.trim() || referrer.telegramUsername?.trim() || 'друг' }
  } catch (error) {
    logWarn('referral.resolve_referrer_failed', { message: error instanceof Error ? error.message : 'unknown error' })
    return null
  }
}

// Учёт перехода по реферальной ссылке. Никогда не бросает: учёт не должен ломать вход.
export async function recordReferralVisit(input: {
  code: unknown
  channel: ReferralChannel
  referredUserId?: string | null
}): Promise<void> {
  try {
    const normalized = validCode(input.code)
    if (!normalized) return
    if (!(await isFeatureEnabled('referrals'))) return
    const referrer = await prisma.user.findUnique({ where: { referralCode: normalized }, select: { id: true } })
    if (!referrer) return
    await prisma.referralLinkVisit.create({
      data: { referrerId: referrer.id, channel: input.channel, referredUserId: input.referredUserId ?? null },
    })
  } catch (error) {
    logWarn('referral.visit_record_failed', {
      channel: input.channel,
      message: error instanceof Error ? error.message : 'unknown error',
    })
  }
}
