// Данные «Пригласить друга» для бота и мини-приложения: готовая ссылка, текст для пересылки и счётчики.
import { prisma } from '@/lib/prisma'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { ensureUserReferralCode } from '@/lib/referrals'
import { getEffectiveReferralSettings } from '@/lib/referral-settings'
import { referralQualifyingPaymentWhere } from '@/lib/referral-rewards'
import { pluralDays } from '@/lib/welcome-trial'
import { notifyUser } from '@/lib/notifications'
import { escapeTelegramHtml } from '@/lib/telegram-format'

export type ReferralInvite = {
  url: string
  shareUrl: string
  condition: string
  invited: number
  paid: number
  bonusDays: number
}

export async function getReferralInvite(userId: string): Promise<ReferralInvite | null> {
  if (!await isFeatureEnabled('referrals')) return null
  const bot = process.env.TELEGRAM_MINIAPP_BOT_USERNAME || process.env.TELEGRAM_BOT_USERNAME || ''
  if (!/^[a-zA-Z0-9_]{5,32}$/.test(bot)) throw new Error('Invalid bot username')
  const [settings, code] = await Promise.all([getEffectiveReferralSettings(), ensureUserReferralCode(userId)])
  const [invited, paid, applied] = await Promise.all([
    prisma.user.count({ where: { referredById: userId } }),
    prisma.user.count({
      where: { referredById: userId, payments: { some: referralQualifyingPaymentWhere(settings.minimumPaymentKopecks) } },
    }),
    prisma.referralReward.aggregate({ where: { referrerId: userId, status: 'APPLIED' }, _sum: { bonusDays: true } }),
  ])
  const url = `https://t.me/${bot}?start=ref_${code}`
  const offer = `${pluralDays(settings.referredTrialDays)} бесплатно и −${settings.referredDiscountPercent}% на первую покупку`
  const text = `Попробуйте VPN: ${offer}`
  return {
    url,
    shareUrl: `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`,
    condition: `Друг получает ${offer}, вы — ${pluralDays(settings.referrerBonusDays)} после его первой оплаты.`,
    invited,
    paid,
    bonusDays: applied._sum.bonusDays ?? 0,
  }
}

const CONNECTED_INVITE_WINDOW_MS = 48 * 60 * 60 * 1000

// Предложение пригласить друга в момент «VPN заработал»: только для свежего первого подключения
// и только тем, кто платил или имеет действующую подписку. Повтор не шлёт второй раз (dedupeKey).
export async function notifyReferralInviteAfterConnection(
  userId: string,
  firstConnectedAt: Date,
  now: Date = new Date(),
): Promise<void> {
  if (now.getTime() - firstConnectedAt.getTime() > CONNECTED_INVITE_WINDOW_MS) return
  if (!await isFeatureEnabled('referrals')) return
  const [paidPayments, activeSubscriptions] = await Promise.all([
    prisma.payment.count({ where: { userId, status: 'SUCCEEDED', amountKopecks: { gt: 0 } } }),
    prisma.subscription.count({ where: { userId, status: { in: ['ACTIVE', 'LIMITED'] }, expireAt: { gt: now } } }),
  ])
  if (paidPayments === 0 && activeSubscriptions === 0) return
  const invite = await getReferralInvite(userId)
  if (!invite) return
  const title = 'VPN работает — пригласите друга'
  await notifyUser({
    userId,
    type: 'BONUS_GRANTED',
    dedupeKey: `referral-invite:connected:${userId}`,
    title,
    body: invite.condition,
    actionHref: '/dashboard/referrals',
    actionLabel: 'Пригласить друга',
    telegramText: `<b>${title}</b>\n\n${escapeTelegramHtml(invite.condition)}`,
    telegramBotButtons: [
      { label: '📤 Поделиться', url: invite.shareUrl },
      { label: '🤝 Пригласить друга', data: 'avp:referrals' },
    ],
  })
}
