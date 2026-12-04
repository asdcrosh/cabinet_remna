import { resolveReferrer } from '@/lib/referral-attribution'
import { captureChannelReferral } from '@/lib/miniapp/channel-referrals'
import { jsonResponse } from '@/lib/json-response'
import { Prisma, type User } from '@prisma/client'
import { randomBytes } from 'node:crypto'
import { hash } from 'bcryptjs'
import { prisma } from '@/lib/prisma'
import { assertSameOrigin } from '@/lib/security'
import { rateLimit } from '@/lib/rate-limit'
import { verifyTelegramMiniAppInitData } from '@/lib/telegram-auth'
import { setSessionCookieOnResponse } from '@/lib/auth/cookies'
import { generateUniqueReferralCode } from '@/lib/referrals'
import { findRemnashopUserByTelegramId, syncLinkedTelegramUser } from '@/lib/telegram-link-sync'
import { ensureRemnashopTelegramUser } from '@/lib/remnashop-api'
import { logError, logInfo, logWarn } from '@/lib/logger'
import { findCanonicalTelegramSessionUser } from '@/lib/telegram-session'
import { mergeTechnicalTelegramAccount, TelegramAccountMergeError } from '@/lib/telegram-account-merge'
import { createAdminNotification } from '@/lib/admin-notifications'
import { resolveTelegramIdentity } from '@/lib/identity-resolver'
import { writeAuditLog } from '@/lib/audit-log'
import { recordIdentityConflict } from '@/lib/identity-conflicts'
import { grantWelcomeTrialOnLogin } from '@/lib/welcome-trial'

export async function authenticateTelegramMiniApp(req: Request, options: { botToken?: string; isolatedBot?: boolean } = {}) {
  try {
    assertSameOrigin(req)
  } catch {
    return jsonResponse({ error: 'Invalid request origin' }, { status: 403 })
  }

  const limited = await rateLimit(req, 'telegram-miniapp-auth', 20, 60_000)
  if (!limited.ok) {
    return jsonResponse({ error: 'Слишком много попыток. Попробуйте позже.' }, { status: 429 })
  }

  const body = (await req.json().catch(() => null)) as { initData?: unknown; referralCode?: unknown } | null
  if (typeof body?.initData !== 'string') {
    return jsonResponse({ error: 'Telegram data is required' }, { status: 400 })
  }

  let telegram
  try {
    telegram = verifyTelegramMiniAppInitData(body.initData, options.botToken)
  } catch (error) {
    logWarn('auth.telegram_miniapp.invalid_init_data', {
      message: error instanceof Error ? error.message : 'unknown error',
    })
    return jsonResponse(
      { error: error instanceof Error ? error.message : 'Telegram authentication failed' },
      { status: 401 }
    )
  }
  logInfo('auth.telegram_miniapp.verified', { telegramId: telegram.id })

  try {
    if (!options.isolatedBot) await ensureRemnashopTelegramUser(body.initData)
  } catch (error) {
    logWarn('auth.telegram_miniapp.remnashop_registration_deferred', {
      telegramId: telegram.id.toString(),
      message: error instanceof Error ? error.message : 'unknown error',
    })
  }

  const user = await upsertTelegramUser(telegram, {
    isolatedBot: Boolean(options.isolatedBot),
    referralCode: body.referralCode,
    request: req,
  })

  try {
    await syncLinkedTelegramUser({ localUserId: user.id, telegramId: telegram.id })
  } catch (error) {
    logWarn('auth.telegram_miniapp.background_sync_failed', {
      userId: user.id,
      message: error instanceof Error ? error.message : 'unknown error',
    })
  }

  const sessionUser = await findCanonicalTelegramSessionUser({
    telegramId: telegram.id,
    fallbackUserId: user.id,
  })
  if (!sessionUser) {
    logError('auth.telegram_miniapp.session_user_missing', new Error('Telegram user disappeared during sync'), {
      userId: user.id,
      telegramId: telegram.id,
    })
    return jsonResponse(
      { error: 'Не удалось завершить вход. Откройте кабинет заново.' },
      { status: 409 }
    )
  }

  // Пробный выдаёт только мини-приложение нашего бота, не вход через кабинет старого бота.
  const trial = options.isolatedBot
    ? await grantWelcomeTrialOnLogin(sessionUser.id, 'MINIAPP', 'auth.telegram_miniapp.welcome_trial_failed')
    : null
  const response = jsonResponse({
    ok: true,
    emailConfigured: Boolean(sessionUser.emailVerifiedAt),
    trialGranted: Boolean(trial),
    ...(trial?.notice ? { trialNotice: trial.notice } : {}),
  })
  logInfo('auth.telegram_miniapp.session_set', {
    userId: sessionUser.id,
    initialUserId: user.id,
    emailConfigured: Boolean(sessionUser.emailVerifiedAt),
  })
  return setSessionCookieOnResponse(response, {
    uid: sessionUser.id,
    email: sessionUser.email,
    role: sessionUser.role,
    stage: 'FULL',
    telegramMiniApp: true,
  })
}

// Поиск или создание пользователя по Telegram: связь с Remnashop, реферал, уведомление админу, аудит.
// Общий для входа в мини-приложение и первого /start в боте.
export async function upsertTelegramUser(
  telegram: { id: bigint; username: string | null; name: string | null },
  options: { isolatedBot: boolean; referralCode?: unknown; request?: Request }
): Promise<User> {
  let remnashopUser = await findTelegramRemnashopUser(telegram.id)
  const remnashopEmail = remnashopUser?.email?.trim().toLowerCase() || null
  let user: User | null | undefined
  try {
    const identity = await resolveTelegramIdentity({
      telegramId: telegram.id,
      remnashopUserId: remnashopUser?.id ?? null,
      remnashopEmail,
    })

    if (identity.action === 'merge_technical_into_email' || identity.action === 'merge_technical_into_remnashop_owner') {
      if (options.isolatedBot || !isMiniAppAutoMergeEnabled()) {
        logWarn('auth.telegram_miniapp.merge_requires_step_up', {
          targetUserId: identity.target.id,
          sourceUserId: identity.source.id,
          remnashopUserId: remnashopUser?.id ?? null,
          reason: identity.action,
        })
        remnashopUser = null
        user = await prisma.user.findUnique({ where: { id: identity.source.id } })
      } else {
        try {
          await mergeTechnicalTelegramAccount({
            targetUserId: identity.target.id,
            telegramId: telegram.id,
            telegramUsername: telegram.username,
            telegramName: telegram.name,
          })
          await writeAuditLog({
            targetId: identity.target.id,
            action: 'ADMIN_PROFILE_UPDATED',
            message: 'Telegram Mini App объединил технический профиль с основным аккаунтом',
            metadata: {
              sourceUserId: identity.source.id,
              telegramId: telegram.id.toString(),
              remnashopUserId: remnashopUser?.id ?? null,
              reason: identity.action,
            },
            request: options.request,
          })
          user = await prisma.user.findUnique({ where: { id: identity.target.id } })
        } catch (error) {
          if (!(error instanceof TelegramAccountMergeError)) throw error
          await recordIdentityConflict({
            targetUserId: identity.target.id,
            sourceUserId: identity.source.id,
            telegramId: telegram.id,
            code: error.code,
            request: options.request,
          })
          logWarn('auth.telegram_miniapp.merge_deferred', {
            targetUserId: identity.target.id,
            sourceUserId: identity.source.id,
            remnashopUserId: remnashopUser?.id ?? null,
            code: error.code,
          })
          if (identity.action === 'merge_technical_into_remnashop_owner') {
            remnashopUser = null
          }
        }
      }
    }
    if (!user && identity.action === 'use_existing') {
      user = await prisma.user.findUnique({ where: { id: identity.user.id } })
    }
    const updateExisting = async (existing: User) => {
      const updated = await prisma.user.update({
        where: { id: existing.id },
        data: {
          telegramId: telegram.id,
          telegramUsername: telegram.username,
          telegramLinkedAt: existing.telegramId === telegram.id ? existing.telegramLinkedAt ?? new Date() : new Date(),
          name: existing.name ?? telegram.name,
          lastLoginAt: new Date(),
          remnashopUserId: existing.remnashopUserId ?? remnashopUser?.id,
          remnashopSyncedAt: remnashopUser ? new Date() : existing.remnashopSyncedAt,
          emailVerifiedAt: existing.emailVerifiedAt ?? (remnashopUser?.is_email_verified ? new Date() : null),
          ...(remnashopUser?.user_remna_id && !existing.remnawaveUuid
            ? { remnawaveUuid: remnashopUser.user_remna_id }
            : {}),
        },
      })
      logInfo('auth.telegram_miniapp.user_updated', {
        userId: updated.id,
        telegramId: telegram.id,
      })
      return updated
    }
    if (!user) {
      const pendingEmail = `telegram-${telegram.id.toString()}@pending.invalid`
      const remnashopEmailAvailable = remnashopEmail
        ? !(await prisma.user.findUnique({ where: { email: remnashopEmail }, select: { id: true } }))
        : false
      const emailForNewUser = remnashopEmailAvailable && remnashopEmail ? remnashopEmail : pendingEmail
      // Приглашённым считается только новый аккаунт: существующие пользователи не меняются,
      // и клиент старого Remnashop (уже с VPN) тоже не становится приглашённым.
      const referrer = remnashopUser ? null : await resolveReferrer(options.referralCode, { telegramId: telegram.id })
      try {
        user = await prisma.user.create({
          data: {
            email: emailForNewUser,
            passwordHash: await hash(randomBytes(48).toString('base64url'), 12),
            name: telegram.name,
            role: 'USER',
            referralCode: await generateUniqueReferralCode(),
            ...(referrer ? { referredById: referrer.id } : {}),
            telegramId: telegram.id,
            telegramUsername: telegram.username,
            telegramLinkedAt: new Date(),
            lastLoginAt: new Date(),
            remnashopUserId: remnashopUser?.id,
            remnashopSyncedAt: remnashopUser ? new Date() : null,
            emailVerifiedAt: remnashopEmailAvailable && remnashopUser?.is_email_verified ? new Date() : null,
            ...(remnashopUser?.user_remna_id ? { remnawaveUuid: remnashopUser.user_remna_id } : {}),
          },
        })
      } catch (error) {
        // Первый /start в боте и открытие мини-приложения могут создавать аккаунт одновременно:
        // проигравший берёт уже созданного пользователя и обновляет его.
        const raced = isTelegramIdConflict(error)
          ? await prisma.user.findUnique({ where: { telegramId: telegram.id } })
          : null
        if (!raced) throw error
        logInfo('auth.telegram_miniapp.user_create_raced', { userId: raced.id, telegramId: telegram.id })
        return await updateExisting(raced)
      }
      if (options.isolatedBot) {
        await captureChannelReferral(user.id, telegram.id, options.referralCode).catch(() => {
          logWarn('auth.telegram_miniapp.referral_capture_failed', { telegramId: telegram.id.toString() })
        })
      }
      logInfo('auth.telegram_miniapp.user_created', {
        userId: user.id,
        telegramId: telegram.id,
      })
      await createAdminNotification({
        type: 'registration',
        severity: 'INFO',
        dedupeKey: `admin:registration:${user.id}`,
        title: 'Новая Telegram-регистрация',
        body: `${telegram.name || 'Пользователь'} вошёл через Telegram${telegram.username ? ` (@${telegram.username})` : ''}.`,
        entityType: 'user',
        entityId: user.id,
        actionHref: '/dashboard/admin/users',
        actionLabel: 'Открыть пользователей',
      })
      await writeAuditLog({
        targetId: user.id,
        action: 'ADMIN_PROFILE_UPDATED',
        message: 'Создан пользователь через Telegram Mini App',
        metadata: {
          telegramId: telegram.id.toString(),
          remnashopUserId: remnashopUser?.id ?? null,
          email: user.email,
        },
        request: options.request,
      })
    } else {
      user = await updateExisting(user)
    }
  } catch (error) {
    logError('auth.telegram_miniapp.user_upsert_failed', error, {
      telegramId: telegram.id,
    })
    throw error
  }

  return user
}

async function findTelegramRemnashopUser(telegramId: bigint) {
  try {
    return await findRemnashopUserByTelegramId(telegramId)
  } catch (error) {
    logWarn('auth.telegram_miniapp.remnashop_lookup_deferred', {
      telegramId: telegramId.toString(),
      message: error instanceof Error ? error.message : 'unknown error',
    })
    return null
  }
}

function isTelegramIdConflict(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') return false
  return Array.isArray(error.meta?.target) && error.meta.target.map(String).includes('telegramId')
}

function isMiniAppAutoMergeEnabled() {
  return ['1', 'true', 'yes', 'on'].includes((process.env.TELEGRAM_MINIAPP_AUTO_MERGE_TECHNICAL || '').toLowerCase())
}
