import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyEmailToken: vi.fn(),
  syncVerifiedIdentity: vi.fn(),
  grantWelcomeTrial: vi.fn(),
  notifyWelcomeTrialReady: vi.fn(),
  logWarn: vi.fn(),
}))

vi.mock('@/lib/email-verification', () => ({ verifyEmailToken: mocks.verifyEmailToken }))
vi.mock('@/lib/verified-identity-sync', () => ({ syncVerifiedIdentity: mocks.syncVerifiedIdentity }))
vi.mock('@/lib/logger', () => ({ logWarn: mocks.logWarn }))
vi.mock('@/lib/welcome-trial', () => ({
  AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS: 7,
  grantWelcomeTrial: mocks.grantWelcomeTrial,
  notifyWelcomeTrialReady: mocks.notifyWelcomeTrialReady,
}))

import { GET } from './route'

function verify(query = 'token=token-1') {
  return GET(new Request(`https://cabinet.example/api/auth/verify-email?${query}`))
}

function locationPath(response: Response) {
  const url = new URL(response.headers.get('location') as string)
  return `${url.pathname}${url.search}`
}

describe('GET /api/auth/verify-email', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.verifyEmailToken.mockResolvedValue({ ok: true, userId: 'user-1' })
    mocks.syncVerifiedIdentity.mockResolvedValue(undefined)
    mocks.notifyWelcomeTrialReady.mockResolvedValue(undefined)
  })

  it('grants a welcome trial to a new account and sends it to the subscription page', async () => {
    const trial = { status: 'granted', paymentId: 'payment-1', planName: 'Пробный', durationDays: 3 }
    mocks.grantWelcomeTrial.mockResolvedValue(trial)

    const response = await verify()

    expect(mocks.grantWelcomeTrial).toHaveBeenCalledWith({ userId: 'user-1', channel: 'WEB', maxAccountAgeDays: 7 })
    expect(mocks.notifyWelcomeTrialReady).toHaveBeenCalledWith('user-1', trial)
    expect(locationPath(response)).toBe('/login?verified=1&next=%2Fdashboard%2Fsubscription')
  })

  it('keeps an explicit next path after granting a trial', async () => {
    mocks.grantWelcomeTrial.mockResolvedValue({ status: 'provisioning', paymentId: 'payment-1' })

    const response = await verify('token=token-1&next=%2Fdashboard%2Fplans')

    expect(mocks.notifyWelcomeTrialReady).toHaveBeenCalledWith('user-1', { status: 'provisioning', paymentId: 'payment-1' })
    expect(locationPath(response)).toBe('/login?verified=1&next=%2Fdashboard%2Fplans')
  })

  it('logs in normally when the user is not eligible', async () => {
    mocks.grantWelcomeTrial.mockResolvedValue({ status: 'ineligible', reason: 'existing_customer' })

    const response = await verify()

    expect(mocks.notifyWelcomeTrialReady).not.toHaveBeenCalled()
    expect(locationPath(response)).toBe('/login?verified=1')
  })

  it('does not break verification when the trial grant fails', async () => {
    mocks.grantWelcomeTrial.mockRejectedValue(new Error('database unavailable'))

    const response = await verify()

    expect(locationPath(response)).toBe('/login?verified=1')
    expect(mocks.logWarn).toHaveBeenCalledWith('auth.verify_email.welcome_trial_failed', {
      userId: 'user-1',
      message: 'database unavailable',
    })
  })

  it('does not grant a trial for an invalid token', async () => {
    mocks.verifyEmailToken.mockResolvedValue({ ok: false })

    const response = await verify()

    expect(mocks.grantWelcomeTrial).not.toHaveBeenCalled()
    expect(locationPath(response)).toBe('/login?verified=invalid')
  })
})
