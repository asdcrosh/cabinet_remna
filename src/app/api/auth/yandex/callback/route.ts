import { randomBytes } from 'node:crypto'
import { hash } from 'bcryptjs'
import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { prisma } from '@/lib/prisma'
import { setSessionCookieOnResponse } from '@/lib/auth/cookies'
import { getAppUrlOrRequestOrigin } from '@/lib/app-url'
import { checkRemnawaveProfileOnLogin } from '@/lib/remnawave-profile-check'
import { logWarn } from '@/lib/logger'
import { generateUniqueReferralCode, normalizeReferralCode } from '@/lib/referrals'
import { isFeatureEnabled } from '@/lib/feature-flags'
import {
  exchangeYandexCode,
  fetchYandexProfile,
  sanitizeOAuthNext,
  YANDEX_OAUTH_LEGAL_COOKIE,
  YANDEX_OAUTH_NEXT_COOKIE,
  YANDEX_OAUTH_REF_COOKIE,
  YANDEX_OAUTH_STATE_COOKIE,
  type YandexProfile,
} from '@/lib/yandex-oauth'
import { createAdminNotification } from '@/lib/admin-notifications'
import { PERSONAL_DATA_CONSENT_VERSION, TERMS_VERSION } from '@/lib/legal'
import { grantReferralRewardForRegistration } from '@/lib/referral-rewards'
import { AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS, grantWelcomeTrial, notifyWelcomeTrialReady } from '@/lib/welcome-trial'

export const runtime = 'nodejs'

const YANDEX_PROVIDER = 'yandex'

export async function GET(req: Request) {
  const requestUrl = new URL(req.url)
  const baseUrl = getAppUrlOrRequestOrigin(req)
  const cookieStore = await cookies()
  const next = sanitizeOAuthNext(cookieStore.get(YANDEX_OAUTH_NEXT_COOKIE)?.value)
  const successUrl = new URL(next, baseUrl)
  const errorUrl = new URL('/login', baseUrl)
  if (next !== '/dashboard') errorUrl.searchParams.set('next', next)

  const providerError = requestUrl.searchParams.get('error')
  if (providerError) {
    errorUrl.searchParams.set('yandex_error', providerError)
    return clearYandexCookies(NextResponse.redirect(errorUrl))
  }

  const code = requestUrl.searchParams.get('code')
  const state = requestUrl.searchParams.get('state')
  const expectedState = cookieStore.get(YANDEX_OAUTH_STATE_COOKIE)?.value

  if (!code || !state || !expectedState || state !== expectedState) {
    errorUrl.searchParams.set('yandex_error', 'invalid_state')
    return clearYandexCookies(NextResponse.redirect(errorUrl))
  }

  try {
    const tokenResponse = await exchangeYandexCode(code)
    const profile = await fetchYandexProfile(tokenResponse.accessToken)
    const referralCode = await isFeatureEnabled('referrals')
      ? normalizeReferralCode(cookieStore.get(YANDEX_OAUTH_REF_COOKIE)?.value)
      : null
    const allowCreate = cookieStore.get(YANDEX_OAUTH_LEGAL_COOKIE)?.value === '1'
    const { user, created } = await findOrCreateYandexUser(profile, referralCode, allowCreate)

    await prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    })

    await checkRemnawaveProfileOnLogin({
      id: user.id,
      remnawaveId: user.remnawaveId,
      remnawaveUuid: user.remnawaveUuid,
      remnawaveUsername: user.remnawaveUsername,
    })

    const trialGranted = created && await grantYandexWelcomeTrial(user.id)
    const response = NextResponse.redirect(
      trialGranted && next === '/dashboard' ? new URL('/dashboard/subscription', baseUrl) : successUrl
    )
    await setSessionCookieOnResponse(response, {
      uid: user.id,
      email: user.email,
      role: user.role,
    })
    return clearYandexCookies(response)
  } catch (error) {
    logWarn('auth.yandex.callback_failed', {
      message: error instanceof Error ? error.message : 'unknown error',
    })
    errorUrl.searchParams.set(
      'yandex_error',
      error instanceof Error && error.message === 'yandex_legal_consent_required'
        ? 'legal_required'
        : 'yandex_auth_failed'
    )
    return clearYandexCookies(NextResponse.redirect(errorUrl))
  }
}

async function findOrCreateYandexUser(
  profile: YandexProfile,
  referralCode: string | null,
  allowCreate: boolean
) {
  if (!profile.emailVerified) {
    throw new Error('yandex_email_not_verified')
  }

  const existingAccount = await prisma.oAuthAccount.findUnique({
    where: {
      provider_providerUserId: {
        provider: YANDEX_PROVIDER,
        providerUserId: profile.providerUserId,
      },
    },
    include: { user: true },
  })

  if (existingAccount) {
    const user = existingAccount.user
    const emailMatches = user.email.toLowerCase() === profile.email.toLowerCase()

    await prisma.oAuthAccount.update({
      where: { id: existingAccount.id },
      data: {
        email: profile.email,
        emailVerified: profile.emailVerified,
        name: profile.name,
        picture: profile.picture,
      },
    })

    if (emailMatches) {
      const updated = await prisma.user.update({
        where: { id: user.id },
        data: {
          emailVerifiedAt: user.emailVerifiedAt ?? (profile.emailVerified ? new Date() : undefined),
          name: user.name ?? profile.name,
        },
      })
      return { user: updated, created: false }
    }

    await notifyYandexEmailConflict({
      userId: user.id,
      localEmail: user.email,
      providerEmail: profile.email,
    })
    return { user, created: false }
  }

  const existingUser = await prisma.user.findUnique({ where: { email: profile.email } })
  if (existingUser) {
    if (!canLinkYandexToExistingEmailUser(existingUser, profile)) {
      throw new Error('yandex_existing_email_requires_step_up')
    }
    const linked = await prisma.user.update({
      where: { id: existingUser.id },
      data: {
        emailVerifiedAt: existingUser.emailVerifiedAt ?? new Date(),
        name: existingUser.name ?? profile.name,
        oauthAccounts: {
          create: {
            provider: YANDEX_PROVIDER,
            providerUserId: profile.providerUserId,
            email: profile.email,
            emailVerified: profile.emailVerified,
            name: profile.name,
            picture: profile.picture,
          },
        },
      },
    })
    return { user: linked, created: false }
  }

  assertCanCreateYandexUser(allowCreate)
  const newUser = await createYandexUser(profile, { createOAuthAccount: true, referralCode })
  return { user: newUser, created: true }
}

// Новый пользователь Яндекса уже с подтверждённым email: выдаём пробный сразу.
// Сбой выдачи не должен мешать входу.
async function grantYandexWelcomeTrial(userId: string) {
  let granted = false
  try {
    const trial = await grantWelcomeTrial({
      userId,
      channel: 'WEB',
      maxAccountAgeDays: AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS,
    })
    if (trial.status === 'ineligible') return false
    granted = true
    await notifyWelcomeTrialReady(userId, trial)
  } catch (error) {
    logWarn('auth.yandex.welcome_trial_failed', {
      userId,
      message: error instanceof Error ? error.message : 'unknown error',
    })
  }
  return granted
}

function assertCanCreateYandexUser(allowCreate: boolean) {
  if (!allowCreate) throw new Error('yandex_legal_consent_required')
}

function canLinkYandexToExistingEmailUser(
  user: { emailVerifiedAt: Date | null; role: string },
  profile: YandexProfile
) {
  return user.role === 'USER' && profile.emailVerified && Boolean(user.emailVerifiedAt)
}

async function notifyYandexEmailConflict(input: {
  userId: string
  localEmail: string
  providerEmail: string
}) {
  try {
    await createAdminNotification({
      type: 'identity_conflict',
      severity: 'WARNING',
      dedupeKey: `admin:yandex-email-conflict:${input.userId}:${input.providerEmail}`,
      title: 'Email Яндекс-аккаунта изменился',
      body: `${input.localEmail} → ${input.providerEmail}. OAuth-привязка оставлена у исходного кабинета.`,
      entityType: 'user',
      entityId: input.userId,
      actionHref: `/dashboard/admin/users?q=${encodeURIComponent(input.userId)}`,
      actionLabel: 'Проверить аккаунт',
    })
  } catch (error) {
    logWarn('auth.yandex.email_conflict_notification_failed', {
      userId: input.userId,
      message: error instanceof Error ? error.message : 'unknown error',
    })
  }
}

async function createYandexUser(
  profile: YandexProfile,
  options: { createOAuthAccount: boolean; referralCode: string | null }
) {
  const referrer = options.referralCode
    ? await prisma.user.findUnique({ where: { referralCode: options.referralCode }, select: { id: true } })
    : null

  const user = await prisma.user.create({
    data: {
      email: profile.email,
      passwordHash: await hash(randomBytes(48).toString('base64url'), 12),
      name: profile.name,
      role: 'USER',
      referralCode: await generateUniqueReferralCode(),
      referredById: referrer?.id,
      agreedToTermsAt: new Date(),
      agreedToTermsVersion: TERMS_VERSION,
      personalDataConsentAt: new Date(),
      personalDataConsentVersion: PERSONAL_DATA_CONSENT_VERSION,
      emailVerifiedAt: new Date(),
      oauthAccounts: options.createOAuthAccount
        ? {
            create: {
              provider: YANDEX_PROVIDER,
              providerUserId: profile.providerUserId,
              email: profile.email,
              emailVerified: profile.emailVerified,
              name: profile.name,
              picture: profile.picture,
            },
          }
        : undefined,
    },
  })
  if (referrer) {
    await grantReferralRewardForRegistration(user.id).catch((error) => {
      logWarn('auth.yandex.referral_reward_deferred', {
        userId: user.id,
        message: error instanceof Error ? error.message : 'unknown error',
      })
    })
  }
  await createAdminNotification({
    type: 'registration',
    severity: 'INFO',
    dedupeKey: `admin:registration:${user.id}`,
    title: 'Новая регистрация через Яндекс',
    body: `${user.email}${user.name ? `, ${user.name}` : ''}`,
    entityType: 'user',
    entityId: user.id,
    actionHref: '/dashboard/admin/users',
    actionLabel: 'Открыть пользователей',
  })
  return user
}

function clearYandexCookies(response: NextResponse) {
  response.cookies.delete(YANDEX_OAUTH_STATE_COOKIE)
  response.cookies.delete(YANDEX_OAUTH_NEXT_COOKIE)
  response.cookies.delete(YANDEX_OAUTH_REF_COOKIE)
  response.cookies.delete(YANDEX_OAUTH_LEGAL_COOKIE)
  return response
}
