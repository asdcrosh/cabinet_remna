// Данные «Пригласить друга» для бота и мини-приложения: готовая ссылка, текст для пересылки и счётчики.
import { prisma } from '@/lib/prisma'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { ensureUserReferralCode } from '@/lib/referrals'
import { getEffectiveReferralSettings } from '@/lib/referral-settings'
import { referralQualifyingPaymentWhere } from '@/lib/referral-rewards'
import { pluralDays } from '@/lib/welcome-trial'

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
