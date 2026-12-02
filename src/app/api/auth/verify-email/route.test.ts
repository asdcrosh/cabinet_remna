import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  verifyEmailToken: vi.fn(),
  syncVerifiedIdentity: vi.fn(),
  grantWelcomeTrialOnLogin: vi.fn(),
  logWarn: vi.fn(),
}))

vi.mock('@/lib/email-verification', () => ({ verifyEmailToken: mocks.verifyEmailToken }))
vi.mock('@/lib/verified-identity-sync', () => ({ syncVerifiedIdentity: mocks.syncVerifiedIdentity }))
vi.mock('@/lib/logger', () => ({ logWarn: mocks.logWarn }))
vi.mock('@/lib/welcome-trial', () => ({ grantWelcomeTrialOnLogin: mocks.grantWelcomeTrialOnLogin }))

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
  })

  it('grants a welcome trial to a new account and sends it to the subscription page', async () => {
    mocks.grantWelcomeTrialOnLogin.mockResolvedValue({ notice: 'VPN готов' })

    const response = await verify()

    expect(mocks.grantWelcomeTrialOnLogin).toHaveBeenCalledWith('user-1', 'WEB', 'auth.verify_email.welcome_trial_failed')
    expect(locationPath(response)).toBe('/login?verified=1&next=%2Fdashboard%2Fsubscription')
  })

  it('keeps an explicit next path after granting a trial', async () => {
    mocks.grantWelcomeTrialOnLogin.mockResolvedValue({ notice: 'VPN готов' })

    const response = await verify('token=token-1&next=%2Fdashboard%2Fplans')

    expect(locationPath(response)).toBe('/login?verified=1&next=%2Fdashboard%2Fplans')
  })

  it('logs in normally when no trial was granted', async () => {
    mocks.grantWelcomeTrialOnLogin.mockResolvedValue(null)

    const response = await verify()

    expect(locationPath(response)).toBe('/login?verified=1')
  })

  it('does not grant a trial for an invalid token', async () => {
    mocks.verifyEmailToken.mockResolvedValue({ ok: false })

    const response = await verify()

    expect(mocks.grantWelcomeTrialOnLogin).not.toHaveBeenCalled()
    expect(locationPath(response)).toBe('/login?verified=invalid')
  })
})
