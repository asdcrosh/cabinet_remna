export type BroadcastAudienceChannel = 'IN_APP' | 'EMAIL' | 'TELEGRAM'

type BroadcastAudienceUser = {
  email: string
  emailVerifiedAt: Date | null
  telegramId: bigint | null
  telegramBlockedAt: Date | null
  notificationPreference: {
    broadcastsEnabled: boolean
    inAppEnabled: boolean
    telegramEnabled: boolean
    emailEnabled: boolean
  } | null
}

export function canUseBroadcastChannel(user: BroadcastAudienceUser, channel: BroadcastAudienceChannel) {
  const preferences = user.notificationPreference
  if (preferences?.broadcastsEnabled === false) return false
  if (channel === 'IN_APP') return preferences?.inAppEnabled !== false
  if (channel === 'TELEGRAM') {
    return Boolean(user.telegramId) && !user.telegramBlockedAt && preferences?.telegramEnabled !== false
  }
  return Boolean(user.emailVerifiedAt)
    && isDeliverableBroadcastEmail(user.email)
    && preferences?.emailEnabled !== false
}

export function buildBroadcastAudiencePreview(
  users: BroadcastAudienceUser[],
  channels: Set<BroadcastAudienceChannel>
) {
  // Заблокировавшие бота: Telegram им доступен по настройкам, но недоступен из-за пометки.
  const telegramBlocked = channels.has('TELEGRAM')
    ? users.filter((user) => Boolean(user.telegramBlockedAt)
      && canUseBroadcastChannel({ ...user, telegramBlockedAt: null }, 'TELEGRAM')).length
    : 0

  return {
    recipients: users.filter((user) => Array.from(channels).some((channel) => canUseBroadcastChannel(user, channel))).length,
    channels: {
      inApp: channels.has('IN_APP') ? users.filter((user) => canUseBroadcastChannel(user, 'IN_APP')).length : 0,
      telegram: channels.has('TELEGRAM') ? users.filter((user) => canUseBroadcastChannel(user, 'TELEGRAM')).length : 0,
      email: channels.has('EMAIL') ? users.filter((user) => canUseBroadcastChannel(user, 'EMAIL')).length : 0,
    },
    telegramBlocked,
  }
}

export function isDeliverableBroadcastEmail(email: string) {
  return !email.endsWith('@pending.invalid') && !email.endsWith('@pending.invalid.local')
}
