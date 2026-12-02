import { NextResponse } from 'next/server'
import { verifyEmailToken } from '@/lib/email-verification'
import { getAppUrlOrRequestOrigin } from '@/lib/app-url'
import { syncVerifiedIdentity } from '@/lib/verified-identity-sync'
import { logWarn } from '@/lib/logger'
import { sanitizeInternalNext } from '@/lib/auth/next-path'
import { AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS, grantWelcomeTrial, notifyWelcomeTrialReady } from '@/lib/welcome-trial'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const url = new URL(req.url)
  const token = url.searchParams.get('token')
  const next = sanitizeInternalNext(url.searchParams.get('next'))
  const appUrl = getAppUrlOrRequestOrigin(req)

  if (!token) {
    const loginUrl = new URL('/login', appUrl)
    loginUrl.searchParams.set('verified', 'missing')
    if (next !== '/dashboard') loginUrl.searchParams.set('next', next)
    return NextResponse.redirect(loginUrl)
  }

  const result = await verifyEmailToken(token)
  if (!result.ok) {
    const loginUrl = new URL('/login', appUrl)
    loginUrl.searchParams.set('verified', 'invalid')
    if (next !== '/dashboard') loginUrl.searchParams.set('next', next)
    return NextResponse.redirect(loginUrl)
  }

  try {
    await syncVerifiedIdentity(result.userId)
  } catch (error) {
    logWarn('auth.verify_email.identity_sync_deferred', {
      userId: result.userId,
      message: error instanceof Error ? error.message : 'unknown error',
    })
  }

  let trialGranted = false
  try {
    const trial = await grantWelcomeTrial({
      userId: result.userId,
      channel: 'WEB',
      maxAccountAgeDays: AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS,
    })
    if (trial.status !== 'ineligible') {
      trialGranted = true
      await notifyWelcomeTrialReady(result.userId, trial)
    }
  } catch (error) {
    logWarn('auth.verify_email.welcome_trial_failed', {
      userId: result.userId,
      message: error instanceof Error ? error.message : 'unknown error',
    })
  }

  const loginUrl = new URL('/login', appUrl)
  loginUrl.searchParams.set('verified', '1')
  if (next !== '/dashboard') loginUrl.searchParams.set('next', next)
  else if (trialGranted) loginUrl.searchParams.set('next', '/dashboard/subscription')
  return NextResponse.redirect(loginUrl)
}
