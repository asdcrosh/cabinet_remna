import { describe, expect, it } from 'vitest'
import { buildBroadcastAudiencePreview, canUseBroadcastChannel } from './broadcast-audience'

describe('buildBroadcastAudiencePreview', () => {
  it('counts unique recipients and respects channel and broadcast preferences', () => {
    const users = [
      audienceUser({ emailVerifiedAt: new Date(), telegramId: 101n }),
      audienceUser({
        email: 'disabled@example.com',
        emailVerifiedAt: new Date(),
        telegramId: 102n,
        notificationPreference: preferences({ broadcastsEnabled: false }),
      }),
      audienceUser({
        email: 'telegram@example.com',
        telegramId: 103n,
        notificationPreference: preferences({ inAppEnabled: false, emailEnabled: false }),
      }),
      audienceUser({ email: 'pending@pending.invalid', emailVerifiedAt: new Date() }),
    ]

    expect(buildBroadcastAudiencePreview(users, new Set(['IN_APP', 'EMAIL', 'TELEGRAM']))).toEqual({
      recipients: 3,
      channels: { inApp: 2, telegram: 2, email: 1 },
      telegramBlocked: 0,
    })
  })

  it('returns zero for channels that were not selected', () => {
    const users = [audienceUser({ emailVerifiedAt: new Date(), telegramId: 101n })]
    expect(buildBroadcastAudiencePreview(users, new Set(['EMAIL']))).toEqual({
      recipients: 1,
      channels: { inApp: 0, telegram: 0, email: 1 },
      telegramBlocked: 0,
    })
  })

  it('excludes telegram-only users who blocked the bot and counts them', () => {
    const users = [audienceUser({ telegramId: 101n, telegramBlockedAt: new Date() })]
    expect(buildBroadcastAudiencePreview(users, new Set(['TELEGRAM']))).toEqual({
      recipients: 0,
      channels: { inApp: 0, telegram: 0, email: 0 },
      telegramBlocked: 1,
    })
  })

  it('keeps a user who blocked the bot when in-app is selected', () => {
    const users = [audienceUser({ telegramId: 101n, telegramBlockedAt: new Date() })]
    expect(buildBroadcastAudiencePreview(users, new Set(['IN_APP']))).toEqual({
      recipients: 1,
      channels: { inApp: 1, telegram: 0, email: 0 },
      telegramBlocked: 0,
    })
  })

  it('does not count blocked users whose telegram notifications are off', () => {
    const users = [audienceUser({
      telegramId: 101n,
      telegramBlockedAt: new Date(),
      notificationPreference: preferences({ telegramEnabled: false }),
    })]
    expect(buildBroadcastAudiencePreview(users, new Set(['TELEGRAM'])).telegramBlocked).toBe(0)
  })
})

describe('canUseBroadcastChannel', () => {
  it('blocks telegram only when the bot was blocked', () => {
    const blocked = audienceUser({ telegramId: 1n, telegramBlockedAt: new Date() })
    expect(canUseBroadcastChannel(blocked, 'TELEGRAM')).toBe(false)
    expect(canUseBroadcastChannel(blocked, 'IN_APP')).toBe(true)
    expect(canUseBroadcastChannel(audienceUser({ telegramId: 1n }), 'TELEGRAM')).toBe(true)
  })
})

function audienceUser(overrides: Partial<{
  email: string
  emailVerifiedAt: Date | null
  telegramId: bigint | null
  telegramBlockedAt: Date | null
  notificationPreference: ReturnType<typeof preferences> | null
}> = {}) {
  return {
    email: 'user@example.com',
    emailVerifiedAt: null,
    telegramId: null,
    telegramBlockedAt: null,
    notificationPreference: null,
    ...overrides,
  }
}

function preferences(overrides: Partial<{
  broadcastsEnabled: boolean
  inAppEnabled: boolean
  telegramEnabled: boolean
  emailEnabled: boolean
}> = {}) {
  return {
    broadcastsEnabled: true,
    inAppEnabled: true,
    telegramEnabled: true,
    emailEnabled: true,
    ...overrides,
  }
}
