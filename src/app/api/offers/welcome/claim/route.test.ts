import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  rateLimit: vi.fn(),
  grantWelcomeTrial: vi.fn(),
  notifyWelcomeTrialReady: vi.fn(),
  prisma: {
    welcomeBonusSetting: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}))

vi.mock('@/lib/auth/guard', () => ({
  requireAuth: mocks.requireAuth,
  withAuth: (handler: (req: Request) => Promise<Response>) => handler,
}))
vi.mock('@/lib/rate-limit', () => ({ rateLimit: mocks.rateLimit }))
vi.mock('@/lib/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/bonus-box', () => ({ getBonusBoxConfig: () => ({ attemptTtlDays: 0 }) }))
vi.mock('@/lib/feature-flags', () => ({ isFeatureEnabled: vi.fn(async () => true) }))
vi.mock('@/lib/welcome-trial', async () => {
  const actual = await vi.importActual<typeof import('@/lib/welcome-trial')>('@/lib/welcome-trial')
  return { ...actual, grantWelcomeTrial: mocks.grantWelcomeTrial, notifyWelcomeTrialReady: mocks.notifyWelcomeTrialReady }
})

import { POST } from './route'

const setting = {
  id: 'default',
  enabled: true,
  type: 'NONE',
  trialEnabled: true,
  trialPlanId: 'plan-trial',
  bonusAttemptsEnabled: false,
  bonusAttempts: 0,
  promoCodeEnabled: false,
  promoCodeId: null,
  promoCode: null,
}

const user = {
  id: 'user-1',
  email: 'person@example.com',
  emailVerifiedAt: new Date('2026-12-01T00:00:00.000Z'),
  telegramId: null,
  remnawaveId: null,
  remnawaveUuid: null,
  remnawaveUsername: null,
  subscriptions: [],
  payments: [],
  trialPlanRedemptions: [],
  welcomeBonusRedemptions: [],
}

function claim() {
  return POST(new Request('https://cabinet.example/api/offers/welcome/claim', {
    method: 'POST',
    body: JSON.stringify({ type: 'TRIAL_PLAN' }),
  }))
}

describe('POST /api/offers/welcome/claim trial', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.requireAuth.mockResolvedValue({ uid: 'user-1' })
    mocks.rateLimit.mockResolvedValue({ ok: true })
    mocks.prisma.welcomeBonusSetting.findUnique.mockResolvedValue(setting)
    mocks.prisma.user.findUnique.mockResolvedValue(user)
    mocks.notifyWelcomeTrialReady.mockResolvedValue(undefined)
  })

  it('grants the trial through the shared grant on the web channel', async () => {
    mocks.grantWelcomeTrial.mockResolvedValue({ status: 'granted', paymentId: 'payment-1', planName: 'Пробный', durationDays: 3 })

    const response = await claim()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      type: 'TRIAL_PLAN',
      redirectUrl: '/dashboard/subscription?activated=1',
      message: 'Пробный период активирован',
    })
    expect(mocks.grantWelcomeTrial).toHaveBeenCalledWith({ userId: 'user-1', channel: 'WEB' })
    // Общее «Пробный тариф активирован» для welcome_trial не шлётся — сообщает «VPN готов».
    expect(mocks.notifyWelcomeTrialReady).toHaveBeenCalledWith('user-1', {
      status: 'granted', paymentId: 'payment-1', planName: 'Пробный', durationDays: 3,
    })
  })

  it('answers even when the «VPN готов» notice fails', async () => {
    mocks.grantWelcomeTrial.mockResolvedValue({ status: 'granted', paymentId: 'payment-1', planName: 'Пробный', durationDays: 3 })
    mocks.notifyWelcomeTrialReady.mockRejectedValue(new Error('mail down'))

    const response = await claim()

    expect(response.status).toBe(200)
  })

  it('reports pending provisioning as accepted', async () => {
    mocks.grantWelcomeTrial.mockResolvedValue({ status: 'provisioning', paymentId: 'payment-1' })

    const response = await claim()

    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({ redirectUrl: '/dashboard/billing?paid=1&payment=payment-1' })
    expect(mocks.notifyWelcomeTrialReady).toHaveBeenCalledWith('user-1', { status: 'provisioning', paymentId: 'payment-1' })
  })

  it('keeps the previous refusal texts', async () => {
    const cases: Array<[string, number, string]> = [
      ['already_used', 409, 'Вы уже получили пробный период'],
      ['not_configured', 409, 'Пробный тариф для бонуса не настроен'],
      ['existing_customer', 409, 'Приветственный бонус доступен только новым пользователям'],
      ['check_failed', 503, 'Не удалось проверить подписку в Telegram. Попробуйте позже.'],
    ]

    for (const [reason, status, error] of cases) {
      mocks.grantWelcomeTrial.mockResolvedValueOnce({ status: 'ineligible', reason })
      const response = await claim()
      expect(response.status).toBe(status)
      expect(await response.json()).toEqual({ error })
    }
  })
})
