import type { NotificationChannel, NotificationType, Prisma } from '@prisma/client'
import { getAppUrl } from './app-url'
import { getBrandName } from './branding'
import { renderActionEmail } from './email-template'
import { prisma } from './prisma'
import { isFeatureEnabled } from './feature-flags'
import { getEffectiveReferralSettings } from './referral-settings'
import { createAdminNotification } from './admin-notifications'
import { logError, logWarn } from './logger'
import { remnawave } from './remnawave'
import { readPlanPurchaseSnapshot, resolveEffectiveDeviceLimit } from './plan-purchase'
import {
  buildAdminPaymentStuckTelegramText,
  buildAdminPaymentTelegramText,
  buildAdminWhitelistAddonTelegramText,
} from './admin-telegram-notifications'
import { formatPrice } from './format'
import { rewardDeviceEndingDedupeKey } from './reward-device-slots'
import { deviceLimitOfferDedupeKey } from './device-limit-offers'
import { escapeTelegramHtml } from './telegram-format'
import { paymentProviderLabel } from './payment-provider-label'
import { readWhitelistAddonSnapshot } from './whitelist-addon'
import { isWhitelistAddonPaused } from './whitelist-addon-policy'
import { readDeviceLimitAddonSnapshot } from './device-limit-addon'
import { sendPushToUser } from './push'
import { sendSupportReplyBotMessage } from './miniapp/support-notify'
import { sendBroadcastBotMessage } from './miniapp/broadcast-notify'
import { botPaymentReturnUrl } from './miniapp/ruble-payments'
import { isTelegramUnreachableStatus, markTelegramBlocked } from './telegram-blocked'
import {
  ABANDON_REASON_CODES,
  buildRetryUrls,
  isAbandonableCheckout,
  resolveRetryOrder,
} from './abandoned-checkout'

const RENEW_PATH = '/dashboard/plans?intent=renew'
const SUBSCRIPTION_PATH = '/dashboard/subscription'
const DELIVERY_TIMEOUT_MS = 15_000

type NotifyUserInput = {
  userId: string
  type: NotificationType
  dedupeKey: string
  title: string
  body: string
  actionHref?: string
  actionLabel?: string
  telegramText?: string
  telegramImageUrl?: string
  telegramActionUrl?: string
  telegramActionLabel?: string
  telegramActionOpenInTelegram?: boolean
  telegramBotButton?: { label: string; data?: string; url?: string }
  // Несколько кнопок, каждая отдельной строкой; приоритетнее telegramBotButton.
  telegramBotButtons?: Array<{ label: string; data?: string; url?: string }>
  telegramImageFileId?: string
  emailSubject?: string
  emailText?: string
  emailHtml?: string
  emailDeliveryMode?: 'always' | 'fallback'
  inApp?: boolean
  reportExistingDeliveryAsSent?: boolean
}

export type NotifyResult = 'sent' | 'duplicate' | 'skipped' | 'failed' | 'unknown'

export async function notifyUser(input: NotifyUserInput) {
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: {
      id: true,
      email: true,
      emailVerifiedAt: true,
      name: true,
      telegramId: true,
      telegramBlockedAt: true,
      notificationPreference: {
        select: {
          inAppEnabled: true,
          telegramEnabled: true,
          emailEnabled: true,
          broadcastsEnabled: true,
        },
      },
    },
  })

  if (!user) {
    return { telegram: 'skipped' as NotifyResult, email: 'skipped' as NotifyResult }
  }

  const preferences = user.notificationPreference
  const broadcastsAllowed = input.type !== 'BROADCAST' || preferences?.broadcastsEnabled !== false

  if (broadcastsAllowed && input.inApp !== false && preferences?.inAppEnabled !== false) {
    await createInAppNotification({
      userId: user.id,
      type: input.type,
      dedupeKey: input.dedupeKey,
      title: input.title,
      body: input.body,
      actionHref: input.actionHref,
      actionLabel: input.actionLabel,
    })
  }

  const telegram = broadcastsAllowed && preferences?.telegramEnabled !== false && !user.telegramBlockedAt && user.telegramId && input.telegramText && process.env.TELEGRAM_BOT_TOKEN?.trim()
    ? await sendWithDedupe({
        userId: user.id,
        type: input.type,
        channel: 'TELEGRAM',
        dedupeKey: input.dedupeKey,
        reportExistingAsSent: input.reportExistingDeliveryAsSent,
        send: async () => {
          // Кампания с кнопкой в раздел бота уходит rich-сообщением; при сбое
          // или выключенном миниапп-боте откатываемся на обычную отправку.
          const botButtons = input.telegramBotButtons?.length
            ? input.telegramBotButtons
            : input.telegramBotButton ? [input.telegramBotButton] : []
          if (botButtons.length) {
            const viaBot = await sendBroadcastBotMessage(Number(user.telegramId), {
              text: input.telegramText!,
              imageUrl: input.telegramImageUrl,
              imageFileId: input.telegramImageFileId,
              buttons: botButtons,
            })
            if (viaBot) return
          }
          // Обычный бот умеет одну url-кнопку: берём первую ссылку из списка.
          const fallbackUrlButton = botButtons.find((button) => button.url)
          try {
            await sendTelegramMessage({
              chatId: user.telegramId!,
              text: input.telegramText!,
              // sendPhoto принимает и file_id, поэтому фото из бота сохраняется и в откате.
              imageUrl: input.telegramImageUrl ?? input.telegramImageFileId,
              actionUrl: input.telegramActionUrl ?? fallbackUrlButton?.url,
              actionLabel: input.telegramActionUrl ? input.telegramActionLabel : fallbackUrlButton?.label ?? input.telegramActionLabel,
              actionOpenInTelegram: input.telegramActionOpenInTelegram,
            })
          } catch (error) {
            if (error instanceof DefinitiveDeliveryError && isTelegramUnreachableStatus(error.status, error.message)) {
              await markTelegramBlocked(user.id)
            }
            throw error
          }
        },
      })
    : 'skipped' as NotifyResult

  const emailAllowed =
    broadcastsAllowed &&
    preferences?.emailEnabled !== false &&
    user.emailVerifiedAt &&
    isRealEmail(user.email) &&
    input.emailSubject &&
    input.emailText &&
    input.emailHtml &&
    process.env.EMAIL_VERIFICATION_WEBHOOK_URL?.trim()
  const emailMode = input.emailDeliveryMode ?? 'always'
  const shouldSendEmail = Boolean(emailAllowed) && (
    emailMode === 'always' || telegram === 'skipped' || telegram === 'failed' || telegram === 'unknown'
  )

  const email = shouldSendEmail
    ? await sendWithDedupe({
        userId: user.id,
        type: input.type,
        channel: 'EMAIL',
        dedupeKey: input.dedupeKey,
        reportExistingAsSent: input.reportExistingDeliveryAsSent,
        send: () =>
          sendEmail({
            to: user.email,
            subject: input.emailSubject!,
            text: input.emailText!,
            html: input.emailHtml!,
          }),
      })
    : 'skipped' as NotifyResult

  return { telegram, email }
}

export async function notifyPaymentSucceeded(paymentId: string) {
  const { recordPaymentEvent } = await import('./payment-events')
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          telegramUsername: true,
          remnawaveUsername: true,
        },
      },
      plan: {
        select: {
          name: true,
          durationDays: true,
          unlimitedDuration: true,
          trafficLimitGb: true,
          deviceLimit: true,
          unlimitedDevices: true,
        },
      },
      subscription: {
        select: {
          startAt: true,
          expireAt: true,
          deviceLimit: true,
          whitelistAddonExpireAt: true,
          whitelistAddonActive: true,
          whitelistAddonRemainingSeconds: true,
        },
      },
    },
  })
  if (!payment) return

  if (payment.purchaseType === 'DEVICE_LIMIT_ADDON') {
    const snapshot = readDeviceLimitAddonSnapshot(payment.addonSnapshot)
    const amount = formatRubles(payment.amountKopecks)
    const deviceLimit = payment.subscription?.deviceLimit ?? snapshot?.toLimit ?? payment.deviceLimit
    const body = `Доплата ${amount} прошла успешно. Теперь доступно до ${deviceLimit ?? 'выбранного количества'} устройств до конца текущей подписки.`
    await notifyUser({
      userId: payment.user.id,
      type: 'PAYMENT_SUCCESS',
      dedupeKey: `payment-success:${payment.id}`,
      title: 'Дополнительные устройства подключены',
      body,
      actionHref: '/dashboard/devices',
      actionLabel: 'Открыть устройства',
      telegramText: `<b>Дополнительные устройства подключены</b>\n\nОплата: <b>${amount}</b>\nЛимит: <b>до ${deviceLimit ?? '—'} устройств</b>`,
      telegramActionUrl: `${getAppUrl()}/dashboard/devices`,
      telegramActionLabel: 'Открыть устройства',
      telegramActionOpenInTelegram: true,
      emailSubject: `Дополнительные устройства подключены в ${getBrandName()}`,
      emailText: body,
      emailHtml: renderNotificationEmail({
        eyebrow: 'Оплата прошла',
        title: 'Дополнительные устройства подключены',
        lead: body,
        ctaUrl: `${getAppUrl()}/dashboard/devices`,
        ctaLabel: 'Открыть устройства',
        greetingName: payment.user.name,
      }),
    })
    await createAdminNotification({
      type: 'payment',
      severity: 'SUCCESS',
      dedupeKey: `admin:payment-success:${payment.id}`,
      title: 'Докуплены устройства',
      body: `${payment.user.name || 'Пользователь'} оплатил ${amount}. Новый лимит: ${deviceLimit ?? '—'}.`,
      entityType: 'payment',
      entityId: payment.id,
      actionHref: '/dashboard/admin/payments',
      actionLabel: 'Открыть платежи',
      telegram: {
        text: `<b>Докуплены устройства</b>\n\nПользователь: ${payment.user.name || payment.user.email}\nОплата: <b>${amount}</b>\nНовый лимит: <b>${deviceLimit ?? '—'}</b>`,
        actionHref: '/dashboard/admin/payments',
        actionLabel: 'Открыть платежи',
      },
    })
    await recordPaymentEvent({
      paymentId: payment.id,
      stage: 'NOTIFICATION',
      status: 'SUCCESS',
      source: 'notifications',
      message: 'Уведомление о дополнительных устройствах обработано',
      dedupeKey: 'notification-payment-success',
    })
    return
  }

  if (payment.purchaseType === 'WHITELIST_ADDON') {
    const snapshot = readWhitelistAddonSnapshot(payment.addonSnapshot)
    const amount = formatRubles(payment.amountKopecks)
    const expireAt = payment.subscription?.whitelistAddonExpireAt ?? null
    const expireText = expireAt ? ` до ${formatDate(expireAt)}` : ''
    const paused = Boolean(payment.subscription && isWhitelistAddonPaused(payment.subscription))
    const title = paused ? 'Белые списки оплачены' : 'Белые списки подключены'
    const body = paused
      ? `Оплата ${amount} получена. Оплаченные дни сохранены до возобновления основной VPN-подписки.`
      : `Доплата ${amount} прошла успешно. Дополнительные серверы доступны${expireText}.`
    const botUsername = process.env.TELEGRAM_BOT_USERNAME?.trim().replace(/^@/, '')
    const botUrl = snapshot?.channel === 'TELEGRAM_BOT' && botUsername
      ? `https://t.me/${botUsername}?start=whitelist` : null
    await notifyUser({
      userId: payment.user.id,
      type: 'PAYMENT_SUCCESS',
      dedupeKey: `payment-success:${payment.id}`,
      title,
      body,
      actionHref: SUBSCRIPTION_PATH,
      actionLabel: 'Открыть подписку',
      telegramText: [
        `<b>${title}</b>`,
        '',
        `Оплата: <b>${amount}</b>`,
        snapshot?.name ? `Дополнение: ${snapshot.name}` : null,
        paused ? 'Дни сохранены до возобновления основной подписки.' : expireAt ? `Доступ: до ${formatDate(expireAt)}` : null,
        !paused ? 'Обновите подписку в приложении INCY.' : null,
      ].filter(Boolean).join('\n'),
      telegramActionUrl: botUrl ?? `${getAppUrl()}${SUBSCRIPTION_PATH}`,
      telegramActionLabel: botUrl ? 'Вернуться в бот' : 'Открыть подписку',
      telegramActionOpenInTelegram: !botUrl,
      emailSubject: `${title} в ${getBrandName()}`,
      emailText: body,
      emailHtml: renderNotificationEmail({
        eyebrow: 'Оплата прошла',
        title,
        lead: body,
        ctaUrl: `${getAppUrl()}${SUBSCRIPTION_PATH}`,
        ctaLabel: 'Открыть подписку',
        greetingName: payment.user.name,
      }),
    })
    await createAdminNotification({
      type: 'payment',
      severity: 'SUCCESS',
      dedupeKey: `admin:payment-success:${payment.id}`,
      title: 'Куплены БС',
      body: `${payment.user.name || 'Пользователь'} оплатил ${amount} за расширенный доступ.${expireAt ? ` БС подключены до ${formatDate(expireAt)}.` : ''}`,
      entityType: 'payment',
      entityId: payment.id,
      actionHref: '/dashboard/admin/payments',
      actionLabel: 'Открыть платежи',
      telegram: {
        text: buildAdminWhitelistAddonTelegramText({
          amount,
          expireAt,
        }),
        actionHref: '/dashboard/admin/payments',
        actionLabel: 'Открыть платежи',
      },
    })
    await recordPaymentEvent({
      paymentId: payment.id,
      stage: 'NOTIFICATION',
      status: 'SUCCESS',
      source: 'notifications',
      message: 'Уведомление об активации дополнения обработано',
      dedupeKey: 'notification-payment-success',
    })
    return
  }

  const previousSucceededPayments = await prisma.payment.count({
    where: {
      userId: payment.userId,
      id: { not: payment.id },
      status: 'SUCCEEDED',
      subscriptionProvisionedAt: { not: null },
      createdAt: { lt: payment.createdAt },
    },
  })

  const appUrl = getAppUrl()
  const amount = formatRubles(payment.amountKopecks)
  const purchaseSnapshot = readPlanPurchaseSnapshot(payment.planSnapshot)
  const planName = purchaseSnapshot?.name ?? payment.plan?.name ?? 'тариф'
  const unlimitedDuration = purchaseSnapshot?.unlimitedDuration
    ?? payment.plan?.unlimitedDuration
    ?? false
  const unlimitedDevices = purchaseSnapshot?.unlimitedDevices
    ?? payment.plan?.unlimitedDevices
    ?? false
  const durationDays = unlimitedDuration
    ? null
    : purchaseSnapshot?.durationDays ?? payment.plan?.durationDays ?? null
  const trafficLimitGb = purchaseSnapshot?.trafficLimitGb ?? payment.plan?.trafficLimitGb ?? null
  // Автовыдачу пробного пользователю сообщает «VPN готов на N дней» (welcome-trial),
  // общее «… активирован» не шлём; админу — как обычно.
  const welcomeTrial = isWelcomeTrialSnapshot(payment.promoCodeSnapshot)
  const subscriptionUrl = welcomeTrial ? null : await getSubscriptionUrl(payment.user.remnawaveUsername)
  const dashboardSubscriptionUrl = `${appUrl}${SUBSCRIPTION_PATH}`
  const qrUrl = subscriptionUrl ? `${appUrl}/api/qr?text=${encodeURIComponent(subscriptionUrl)}` : null
  const isPaid = payment.amountKopecks > 0
  const isRenewal = isPaid && previousSucceededPayments > 0
  const deviceLimit = unlimitedDevices
    ? null
    : payment.plan
    ? resolveEffectiveDeviceLimit({
        snapshot: payment.planSnapshot,
        paymentDeviceLimit: payment.deviceLimit,
        subscriptionDeviceLimit: payment.subscription?.deviceLimit,
        planDeviceLimit: payment.plan.deviceLimit,
      })
    : payment.deviceLimit ?? payment.subscription?.deviceLimit ?? null
  const visibleExpireAt = unlimitedDuration ? null : payment.subscription?.expireAt ?? null
  const expireText = unlimitedDuration
    ? 'бессрочно'
    : visibleExpireAt
      ? `до ${formatDate(visibleExpireAt)}`
      : null
  const bonusDays = payment.providerStatus === 'CHANNEL_REWARD' || payment.providerStatus === 'ADMIN_BONUS'
  const title = isPaid ? (isRenewal ? 'Подписка продлена' : 'Подписка оплачена') : bonusDays ? 'Бонусные дни начислены' : 'Пробный тариф активирован'
  const body = [
    isPaid
      ? `${isRenewal ? 'Продление' : 'Оплата'} ${amount} за ${planName} прошло успешно.`
      : bonusDays ? `Срок действия тарифа «${planName}» продлён.` : `Тариф ${planName} активирован.`,
    expireText ? `Подписка действует ${expireText}.` : 'Подписка уже доступна в кабинете.',
  ].join(' ')
  const inviteLine = isPaid ? await getPaymentInviteLine() : null
  const telegramText = buildPaymentSuccessTelegramText({
    title,
    inviteLine,
    userName: payment.user.name,
    planName,
    amount,
    durationDays,
    trafficLimitGb,
    deviceLimit,
    expireAt: visibleExpireAt,
    paidAt: payment.paidAt ?? payment.subscriptionProvisionedAt ?? payment.updatedAt,
    bonusDays,
    isPaid,
    isRenewal,
  })
  const botReturnUrl = payment.purchaseChannel === 'BOT' ? botPaymentReturnUrl() : null

  if (!welcomeTrial) await notifyUser({
    userId: payment.user.id,
    type: 'PAYMENT_SUCCESS',
    dedupeKey: `payment-success:${payment.id}`,
    title,
    body,
    actionHref: SUBSCRIPTION_PATH,
    actionLabel: 'Открыть подписку',
    telegramText,
    telegramActionUrl: botReturnUrl ?? `${appUrl}${SUBSCRIPTION_PATH}`,
    telegramActionLabel: botReturnUrl ? 'Вернуться в бот' : 'Открыть подписку',
    telegramActionOpenInTelegram: !botReturnUrl,
    ...(inviteLine || botReturnUrl ? {
      telegramBotButtons: [
        { label: '🔑 Открыть подписку', data: 'avp:subscription' },
        ...(inviteLine ? [{ label: '🤝 Пригласить друга', data: 'avp:referrals' }] : []),
      ],
    } : {}),
    emailSubject: `${title} в ${getBrandName()}`,
    emailText: buildPaymentSuccessEmailText({
      title,
      body,
      planName,
      amount,
      durationDays,
      trafficLimitGb,
      deviceLimit,
      expireAt: visibleExpireAt,
      subscriptionUrl,
      dashboardSubscriptionUrl,
      qrUrl,
      appUrl,
    }),
    emailHtml: renderPaymentSuccessEmail({
      title,
      lead: body,
      greetingName: payment.user.name,
      planName,
      amount,
      durationDays,
      trafficLimitGb,
      deviceLimit,
      expireAt: visibleExpireAt,
      subscriptionUrl,
      dashboardSubscriptionUrl,
      qrUrl,
      appUrl,
    }),
    emailDeliveryMode: 'fallback',
  })

  await createAdminNotification({
    type: 'payment',
    severity: 'SUCCESS',
    dedupeKey: `admin:payment-success:${payment.id}`,
    title: 'Оплата прошла',
    body: `${payment.user.name || 'Пользователь'} оплатил ${amount} за ${planName}.`,
    entityType: 'payment',
    entityId: payment.id,
    actionHref: '/dashboard/admin/payments',
    actionLabel: 'Открыть платежи',
    telegram: {
      text: buildAdminPaymentTelegramText({
        amount,
        planName,
        durationDays,
        customerName: payment.user.name,
        customerEmail: payment.user.email,
        telegramUsername: payment.user.telegramUsername,
        provider: paymentProviderLabel(payment.provider, payment.providerStatus),
        expireAt: visibleExpireAt,
        isPaid,
        isRenewal,
      }),
      actionHref: `/dashboard/admin/payments?q=${encodeURIComponent(payment.externalPaymentId ?? payment.id)}`,
      actionLabel: 'Открыть платёж',
    },
  })
  await recordPaymentEvent({
    paymentId,
    stage: 'NOTIFICATION',
    status: 'SUCCESS',
    source: 'notifications',
    message: 'Уведомления об успешной оплате обработаны',
    dedupeKey: 'notification-payment-success',
  })
}

export async function notifyPaymentCanceled(paymentId: string, reason = 'Платёж отменён или не был завершён вовремя.') {
  const { recordPaymentEvent } = await import('./payment-events')
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      user: { select: { id: true, name: true } },
      plan: { select: { name: true } },
    },
  })
  if (!payment) return

  if (isAbandonableCheckout(payment) && !(await hasLaterSuccessfulPlanPayment(payment))) {
    // Момент брошенной оплаты фиксируем один раз: напоминание и аналитика считают от него.
    await prisma.payment.updateMany({
      where: { id: payment.id, abandonedAt: null },
      data: { abandonedAt: new Date() },
    })
    await notifyAbandonedCheckout(payment)
  } else {
    await notifyPlainPaymentCanceled(payment, reason)
  }

  await createAdminNotification({
    type: 'payment',
    severity: 'WARNING',
    dedupeKey: `admin:payment-canceled:${payment.id}`,
    title: 'Платёж не завершён',
    body: `${payment.user.name || 'Пользователь'} не завершил оплату тарифа ${payment.plan?.name ?? 'без названия'}.`,
    entityType: 'payment',
    entityId: payment.id,
    actionHref: '/dashboard/admin/payments',
    actionLabel: 'Открыть платежи',
  })
  await recordPaymentEvent({
    paymentId,
    stage: 'NOTIFICATION',
    status: 'SUCCESS',
    source: 'notifications',
    message: 'Уведомления об отмене платежа обработаны',
    dedupeKey: 'notification-payment-canceled',
  })
}

// Пользователь уже оплатил тариф позже этого заказа: отмена не означает брошенную оплату.
async function hasLaterSuccessfulPlanPayment(payment: { userId: string; createdAt: Date }) {
  const later = await prisma.payment.findFirst({
    where: {
      userId: payment.userId,
      status: 'SUCCEEDED',
      purchaseType: 'SUBSCRIPTION',
      amountKopecks: { gt: 0 },
      OR: [
        { paidAt: { gte: payment.createdAt } },
        { paidAt: null, createdAt: { gte: payment.createdAt } },
      ],
    },
    select: { id: true },
  })
  return Boolean(later)
}

export type CanceledPayment = {
  id: string
  userId: string
  planId: string
  deviceLimit: number | null
  promoCodeId: string | null
  promoCodeSnapshot: Prisma.JsonValue | null
  addonSnapshot: Prisma.JsonValue | null
  user: { id: string; name: string | null }
  plan: { name: string } | null
}

function pluralDevices(n: number) {
  const mod10 = n % 10
  const mod100 = n % 100
  if (mod10 === 1 && mod100 !== 11) return `${n} устройство`
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return `${n} устройства`
  return `${n} устройств`
}

const ABANDON_REASON_BUTTONS: Array<{ reason: keyof typeof ABANDON_REASON_CODES; label: string }> = [
  { reason: 'EXPENSIVE', label: 'Дорого' },
  { reason: 'NO_METHOD', label: 'Нет подходящего способа оплаты' },
  { reason: 'PAYMENT_ERROR', label: 'Ошибка при оплате' },
  { reason: 'CHANGED_MIND', label: 'Передумал' },
]

async function resolveRetryLink(payment: CanceledPayment) {
  const retryUrl = buildRetryUrls(await resolveRetryOrder(payment)).web
  const appUrl = getAppUrl()
  return { retryUrl, retryPath: retryUrl.startsWith(appUrl) ? retryUrl.slice(appUrl.length) : retryUrl }
}

// Одно напоминание через сутки: тот же заказ, без вопроса «Что помешало?» и без скидок.
export async function notifyAbandonedCheckoutReminder(payment: CanceledPayment) {
  const { retryUrl, retryPath } = await resolveRetryLink(payment)
  const title = 'Заказ ещё ждёт вас'
  const body = `Тариф «${payment.plan?.name ?? 'выбранный тариф'}» сохранён — оплатить можно в один шаг.`
  return notifyUser({
    userId: payment.user.id,
    type: 'PAYMENT_FAILED',
    dedupeKey: `abandoned-reminder:${payment.id}`,
    title,
    body,
    actionHref: retryPath,
    actionLabel: 'Оплатить заново',
    telegramText: [`<b>${title}</b>`, escapeTelegram(body)].join('\n'),
    telegramActionUrl: retryUrl,
    telegramActionLabel: 'Оплатить заново',
    telegramActionOpenInTelegram: true,
    telegramBotButtons: [
      { label: '💳 Оплатить заново', data: `avp:retry:${payment.id}` },
      { label: 'Передумал', data: `avp:why:${payment.id}:${ABANDON_REASON_CODES.CHANGED_MIND}` },
    ],
    emailSubject: `${title} — ${getBrandName()}`,
    emailText: `${body}\n\nОплатить заново: ${retryUrl}`,
    emailHtml: renderActionEmail({
      eyebrow: 'Оплата',
      title,
      lead: body,
      greetingName: payment.user.name,
      body,
      ctaLabel: 'Оплатить заново',
      ctaUrl: retryUrl,
      expiry: 'Уведомление отправлено автоматически.',
      securityNote: 'Если вопрос уже решён, дополнительных действий не требуется.',
    }),
  })
}

async function notifyAbandonedCheckout(payment: CanceledPayment) {
  const { retryUrl, retryPath } = await resolveRetryLink(payment)
  const appUrl = getAppUrl()
  const title = 'Оплата не завершена'
  const devices = payment.deviceLimit != null ? `, ${pluralDevices(payment.deviceLimit)}` : ''
  // В кабинете ответить на «Что помешало?» нечем — вопрос только в Telegram и письме.
  const inAppBody = `Заказ «${payment.plan?.name ?? 'выбранный тариф'}»${devices} сохранён — можно оплатить в один шаг.`
  const body = `${inAppBody} Что помешало?`
  const reasonLinks = ABANDON_REASON_BUTTONS.map(({ reason, label }) => ({
    label,
    url: `${appUrl}/dashboard/payments/feedback?payment=${encodeURIComponent(payment.id)}&reason=${ABANDON_REASON_CODES[reason]}`,
  }))

  await notifyUser({
    userId: payment.user.id,
    type: 'PAYMENT_FAILED',
    dedupeKey: `payment-canceled:${payment.id}`,
    title,
    body: inAppBody,
    actionHref: retryPath,
    actionLabel: 'Оплатить заново',
    telegramText: [`<b>${title}</b>`, escapeTelegram(body)].join('\n'),
    telegramActionUrl: retryUrl,
    telegramActionLabel: 'Оплатить заново',
    telegramActionOpenInTelegram: true,
    telegramBotButtons: [
      { label: '💳 Оплатить заново', data: `avp:retry:${payment.id}` },
      ...ABANDON_REASON_BUTTONS.map(({ reason, label }) => ({
        label,
        data: `avp:why:${payment.id}:${ABANDON_REASON_CODES[reason]}`,
      })),
    ],
    emailSubject: `${title} — ${getBrandName()}`,
    emailText: [
      body,
      `Оплатить заново: ${retryUrl}`,
      'Что помешало:',
      ...reasonLinks.map((link) => `${link.label}: ${link.url}`),
    ].join('\n\n'),
    emailHtml: renderActionEmail({
      eyebrow: 'Оплата',
      title,
      lead: body,
      greetingName: payment.user.name,
      body,
      ctaLabel: 'Оплатить заново',
      ctaUrl: retryUrl,
      links: reasonLinks,
      linksTitle: 'Что помешало?',
      expiry: 'Уведомление отправлено автоматически.',
      securityNote: 'Если вопрос уже решён, дополнительных действий не требуется.',
    }),
  })
}

async function notifyPlainPaymentCanceled(payment: CanceledPayment, reason: string) {
  const body = `${reason} Тариф ${payment.plan?.name ?? 'выбранный тариф'} можно оплатить заново в кабинете.`
  await notifyUser({
    userId: payment.user.id,
    type: 'PAYMENT_FAILED',
    dedupeKey: `payment-canceled:${payment.id}`,
    title: 'Платёж не завершён',
    body,
    actionHref: RENEW_PATH,
    actionLabel: 'Оплатить заново',
    telegramText: [`<b>Платёж не завершён</b>`, escapeTelegram(body)].join('\n'),
    telegramActionUrl: `${getAppUrl()}${RENEW_PATH}`,
    telegramActionLabel: 'Оплатить заново',
    telegramActionOpenInTelegram: true,
    emailSubject: `Платёж не завершён — ${getBrandName()}`,
    emailText: `${body}\n\nОткрыть тарифы: ${getAppUrl()}${RENEW_PATH}`,
    emailHtml: renderNotificationEmail({
      eyebrow: 'Платёж',
      title: 'Платёж не завершён',
      lead: body,
      ctaLabel: 'Оплатить заново',
      ctaUrl: `${getAppUrl()}${RENEW_PATH}`,
      greetingName: payment.user.name,
    }),
  })
}

export async function notifyAdminCanceledPayment(paymentId: string, reason?: string | null) {
  const { recordPaymentEvent } = await import('./payment-events')
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    include: {
      user: { select: { id: true, name: true } },
      plan: { select: { name: true } },
    },
  })
  if (!payment) return

  const trimmedReason = reason?.trim()
  const message = trimmedReason
    ? `Заказ отменён администратором: ${trimmedReason}.`
    : 'Заказ отменён администратором.'

  await notifyPlainPaymentCanceled(payment, message)
  await recordPaymentEvent({
    paymentId: payment.id,
    stage: 'NOTIFICATION',
    status: 'INFO',
    source: 'admin-payment-cancel',
    message: 'Пользователю отправлено уведомление об отмене заказа',
    dedupeKey: 'notification-admin-payment-canceled',
  })
}

export async function notifyPaymentStuck(paymentId: string, reason = 'Платёж требует проверки.') {
  const { recordPaymentEvent } = await import('./payment-events')
  const payment = await prisma.payment.findUnique({
    where: { id: paymentId },
    select: {
      id: true,
      userId: true,
      amountKopecks: true,
      provider: true,
      providerStatus: true,
      externalPaymentId: true,
      plan: { select: { name: true } },
      user: {
        select: {
          name: true,
          email: true,
          telegramUsername: true,
        },
      },
    },
  })
  if (!payment) return

  const body = `${reason} Если доступ не появился, напишите в поддержку.`
  await notifyUser({
    userId: payment.userId,
    type: 'PAYMENT_STUCK',
    dedupeKey: `payment-stuck:${payment.id}`,
    title: 'Платёж в проверке',
    body,
    actionHref: '/dashboard/support',
    actionLabel: 'Написать в поддержку',
    telegramText: [`<b>Платёж в проверке</b>`, escapeTelegram(body)].join('\n'),
    telegramBotButtons: [
      { label: '💳 Проверить платежи', data: 'avp:billing' },
      { label: '🛟 Написать в поддержку', data: 'avp:sup:new' },
    ],
    emailSubject: `Платёж в проверке — ${getBrandName()}`,
    emailText: `${body}\n\nПоддержка: ${getAppUrl()}/dashboard/support`,
    emailHtml: renderNotificationEmail({
      eyebrow: 'Платёж',
      title: 'Платёж в проверке',
      lead: body,
      ctaLabel: 'Написать в поддержку',
      ctaUrl: `${getAppUrl()}/dashboard/support`,
      greetingName: payment.user.name,
    }),
  })

  await createAdminNotification({
    type: 'payment',
    severity: 'ERROR',
    dedupeKey: `admin:payment-stuck:${payment.id}`,
    title: 'Платёж требует проверки',
    body: `${payment.plan?.name ?? 'Тариф'}: ${reason}`,
    entityType: 'payment',
    entityId: payment.id,
    actionHref: '/dashboard/admin/payments',
    actionLabel: 'Проверить',
    telegram: {
      text: buildAdminPaymentStuckTelegramText({
        amount: formatRubles(payment.amountKopecks),
        planName: payment.plan?.name ?? 'Тариф',
        customerName: payment.user.name,
        customerEmail: payment.user.email,
        telegramUsername: payment.user.telegramUsername,
        provider: paymentProviderLabel(payment.provider, payment.providerStatus),
        reason,
      }),
      actionHref: `/dashboard/admin/payments?q=${encodeURIComponent(payment.externalPaymentId ?? payment.id)}`,
      actionLabel: 'Проверить платёж',
    },
  })
  await recordPaymentEvent({
    paymentId,
    stage: 'NOTIFICATION',
    status: 'WARNING',
    source: 'notifications',
    message: 'Пользователь и администратор уведомлены о задержке выдачи',
    details: { reason },
    dedupeKey: 'notification-payment-stuck',
  })
}

export async function notifySupportReply(input: { ticketId: string; messageId: string }) {
  const ticket = await prisma.supportTicket.findUnique({
    where: { id: input.ticketId },
    select: {
      id: true,
      subject: true,
      userId: true,
      user: {
        select: {
          name: true,
          telegramId: true,
          notificationPreference: { select: { telegramEnabled: true } },
        },
      },
    },
  })
  if (!ticket) return
  const reply = await prisma.supportMessage.findUnique({
    where: { id: input.messageId },
    select: { body: true },
  })
  const excerpt = reply?.body.trim() ? reply.body.trim().slice(0, 350) : null

  const body = `В обращении «${ticket.subject}» появился новый ответ.`
  // Ссылка на само обращение: кабинет и приложение StealthNet открывают сразу переписку.
  const ticketPath = `/dashboard/support?ticket=${encodeURIComponent(ticket.id)}`
  // Бот доставляет ответ сразу с текстом и кнопками; иначе — обычное уведомление.
  const botSent = Boolean(excerpt) && ticket.user.telegramId != null && ticket.user.notificationPreference?.telegramEnabled !== false
    ? await sendSupportReplyBotMessage(Number(ticket.user.telegramId), { ticketId: ticket.id, subject: ticket.subject, excerpt: excerpt! })
    : false
  await notifyUser({
    userId: ticket.userId,
    type: 'SUPPORT_REPLY',
    dedupeKey: `support-reply:${input.messageId}`,
    title: 'Ответ поддержки',
    body,
    actionHref: ticketPath,
    actionLabel: 'Открыть чат',
    telegramText: botSent
      ? undefined
      : [`<b>Ответ поддержки</b>`, escapeTelegram(body), ...(excerpt ? [escapeTelegram(excerpt)] : [])].join('\n'),
    emailSubject: `Ответ поддержки — ${getBrandName()}`,
    emailText: `${body}${excerpt ? `\n\n${excerpt}` : ''}\n\nОткрыть поддержку: ${getAppUrl()}${ticketPath}`,
    emailHtml: renderNotificationEmail({
      eyebrow: 'Поддержка',
      title: 'Ответ поддержки',
      lead: excerpt ? `${body}\n\n«${excerpt}»` : body,
      ctaLabel: 'Открыть чат',
      ctaUrl: `${getAppUrl()}${ticketPath}`,
      greetingName: ticket.user.name,
    }),
  })
}

export async function notifyMobileLoginFromNewDevice(input: {
  userId: string
  sessionId: string
  deviceLabel: string
}) {
  const body = `Выполнен вход в приложение ${getBrandName()} с нового устройства: ${input.deviceLabel}. Если это были не вы, завершите этот сеанс и смените пароль.`
  const href = '/dashboard/settings'
  await notifyUser({
    userId: input.userId,
    type: 'ACCOUNT_SECURITY',
    dedupeKey: `mobile-login:${input.sessionId}`,
    title: 'Вход с нового устройства',
    body,
    actionHref: href,
    actionLabel: 'Открыть настройки',
    telegramText: [`<b>Вход с нового устройства</b>`, escapeTelegram(body)].join('\n'),
    emailSubject: `Вход с нового устройства — ${getBrandName()}`,
    emailText: `${body}\n\nНастройки: ${getAppUrl()}${href}`,
    emailHtml: renderNotificationEmail({
      eyebrow: 'Безопасность',
      title: 'Вход с нового устройства',
      lead: body,
      ctaLabel: 'Открыть настройки',
      ctaUrl: `${getAppUrl()}${href}`,
    }),
    emailDeliveryMode: 'fallback',
  })
}

export async function notifyBonusGranted(input: { userId: string; attemptsCount: number }) {
  void input
  return { telegram: 'skipped' as NotifyResult, email: 'skipped' as NotifyResult }
}

export async function notifyBonusGrantedInAppBulk(input: {
  userIds: string[]
  attemptsCount: number
  operationId: string
}) {
  void input
}

export async function notifySubscriptionExpiring(input: {
  userId: string
  subscriptionId: string
  expireAt: Date
  stage: '3d' | '1d' | 'grace_1d' | 'expired'
  planId?: string | null
  planName?: string | null
}) {
  const plan = input.planName ? ` «${input.planName}»` : ''
  const expired = input.stage === 'expired'
  const graceEnding = input.stage === 'grace_1d'
  const title = graceEnding
    ? 'Льготный период закончится через сутки'
    : expired ? 'Подписка закончилась' : 'Подписка скоро закончится'
  const body = graceEnding
    ? `Льготный доступ для подписки${plan} закончится ${formatDate(input.expireAt)}. Продлите тариф, чтобы сохранить устройства и настройки.`
    : expired
    ? `Подписка${plan} закончилась ${formatDate(input.expireAt)}. Продлите её, чтобы вернуть доступ.`
    : `Подписка${plan} закончится ${input.stage === '3d' ? 'через 3 дня' : 'через сутки'}, ${formatDate(input.expireAt)}.`
  const expiryKey = input.expireAt.toISOString()
  const payAction = input.planId ? `avp:pay:${input.planId}` : null
  await notifyUser({
    userId: input.userId,
    type: 'SUBSCRIPTION_EXPIRING',
    dedupeKey: `subscription-expiring:${input.subscriptionId}:${expiryKey}:${input.stage}`,
    title,
    body,
    actionHref: RENEW_PATH,
    actionLabel: 'Продлить',
    telegramText: [`<b>${title}</b>`, escapeTelegram(body)].join('\n'),
    telegramBotButtons: [
      { label: '💎 Продлить подписку', data: payAction && payAction.length <= 64 ? payAction : 'avp:plans' },
      { label: '🛟 Нужна помощь', data: 'avp:sup:new' },
    ],
    telegramActionUrl: `${getAppUrl()}${RENEW_PATH}`,
    telegramActionLabel: 'Продлить',
    telegramActionOpenInTelegram: true,
    emailSubject: `${title} — ${getBrandName()}`,
    emailText: `${body}\n\nПродлить: ${getAppUrl()}${RENEW_PATH}`,
    emailHtml: renderNotificationEmail({
      eyebrow: graceEnding ? 'Льготный период' : 'Подписка',
      title,
      lead: body,
      ctaLabel: 'Продлить подписку',
      ctaUrl: `${getAppUrl()}${RENEW_PATH}`,
    }),
  })
}

export async function notifyWhitelistAddonExpiring(input: {
  userId: string
  subscriptionId: string
  expireAt: Date
}) {
  const title = 'Расширенный доступ скоро закончится'
  const body = `БС действуют до ${formatDate(input.expireAt)}. Продлите их, чтобы не потерять доступ к безграничному интернету в приложении INCY.`
  const actionHref = '/dashboard?whitelistAddon=renew'
  await notifyUser({
    userId: input.userId,
    type: 'WHITELIST_ADDON_EXPIRING',
    dedupeKey: `whitelist-addon-expiring:${input.subscriptionId}:${input.expireAt.toISOString()}:3d`,
    title,
    body,
    actionHref,
    actionLabel: 'Продлить БС',
    telegramText: [`<b>${title}</b>`, escapeTelegram(body)].join('\n'),
    telegramActionUrl: `${getAppUrl()}${actionHref}`,
    telegramActionLabel: 'Продлить БС',
    telegramActionOpenInTelegram: true,
  })
}

const KEEP_DEVICE_BUTTON = { label: '📱 Оставить устройство', data: 'avp:devices' }

// Кнопка «Оставить устройство» только когда есть цена: без неё купить нечего.
function keepDeviceAction(priceKopecks: number | null) {
  if (priceKopecks == null) return {}
  return {
    actionHref: '/dashboard',
    actionLabel: 'Оставить устройство',
    telegramBotButtons: [KEEP_DEVICE_BUTTON],
  }
}

// Устройство из рулетки: за 2 дня до конца. Цена — за оставшийся срок подписки, null — без предложения.
export async function notifyRewardDeviceEnding(input: {
  userId: string
  subscriptionId: string
  rewardExpireAt: Date
  priceKopecks: number | null
  hasExtraDevices: boolean
}) {
  // Без числа дней: устройство могло быть выдано меньше чем на 2 дня, точный срок — в тексте.
  const title = 'Дополнительное устройство скоро отключится'
  const body = [
    `Устройство из рулетки работает до ${formatDate(input.rewardExpireAt)}.`,
    input.priceKopecks != null ? `Оставить его — ${formatPrice(input.priceKopecks)} до конца подписки.` : null,
    input.hasExtraDevices ? 'Если не оставить, лишнее устройство отключится.' : null,
  ].filter(Boolean).join(' ')
  await notifyUser({
    userId: input.userId,
    type: 'BONUS_GRANTED',
    dedupeKey: rewardDeviceEndingDedupeKey(input.subscriptionId, input.rewardExpireAt),
    title,
    body,
    ...keepDeviceAction(input.priceKopecks),
    telegramText: [`<b>${escapeTelegramHtml(title)}</b>`, escapeTelegramHtml(body)].join('\n'),
  })
}

export async function notifyRewardDeviceEnded(input: {
  userId: string
  subscriptionId: string
  rewardExpireAt: Date
  priceKopecks: number | null
}) {
  const title = 'Дополнительное устройство отключено'
  const body = [
    'Срок устройства из рулетки закончился.',
    input.priceKopecks != null ? `Вернуть его можно за ${formatPrice(input.priceKopecks)} до конца подписки.` : null,
  ].filter(Boolean).join(' ')
  await notifyUser({
    userId: input.userId,
    type: 'BONUS_GRANTED',
    dedupeKey: `reward-device:ended:${input.subscriptionId}:${input.rewardExpireAt.toISOString()}`,
    title,
    body,
    ...keepDeviceAction(input.priceKopecks),
    telegramText: [`<b>${escapeTelegramHtml(title)}</b>`, escapeTelegramHtml(body)].join('\n'),
  })
}

// Все оплаченные места заняты: предложение докупить одно устройство, раз за оплаченный период.
export async function notifyDeviceLimitReached(input: {
  userId: string
  subscriptionId: string
  expireAt: Date
  deviceCount: number
  deviceLimit: number
  priceKopecks: number
}) {
  const title = 'Заняты все устройства'
  const addonUrl = `${getAppUrl()}/dashboard#device-addon`
  const body = `Занято ${input.deviceCount} из ${input.deviceLimit} устройств. Добавить ещё одно — ${formatPrice(input.priceKopecks)} до конца подписки.`
  await notifyUser({
    userId: input.userId,
    type: 'DEVICE_LIMIT_REACHED',
    dedupeKey: deviceLimitOfferDedupeKey(input.subscriptionId, input.expireAt),
    title,
    body,
    actionHref: '/dashboard#device-addon',
    actionLabel: 'Добавить устройство',
    telegramText: [`<b>${escapeTelegramHtml(title)}</b>`, escapeTelegramHtml(body)].join('\n'),
    telegramBotButtons: [{ label: '➕ Добавить устройство', data: 'avp:addev' }],
    telegramActionUrl: addonUrl,
    telegramActionLabel: 'Добавить устройство',
    telegramActionOpenInTelegram: true,
    emailSubject: `${title} — ${getBrandName()}`,
    emailText: `${body}\n\nДобавить устройство: ${addonUrl}`,
    emailHtml: renderNotificationEmail({
      eyebrow: 'Устройства',
      title,
      lead: body,
      ctaUrl: addonUrl,
      ctaLabel: 'Добавить устройство',
    }),
    emailDeliveryMode: 'fallback',
  })
}

export async function notifyWhitelistRewardEnded(input: {
  userId: string
  subscriptionId: string
  expireAt: Date
}) {
  const title = 'Белые списки закончились'
  const body = 'Подключить их снова можно в подписке.'
  await notifyUser({
    userId: input.userId,
    type: 'BONUS_GRANTED',
    dedupeKey: `whitelist-reward:ended:${input.subscriptionId}:${input.expireAt.toISOString()}`,
    title,
    body,
    actionHref: '/dashboard?whitelistAddon=renew',
    actionLabel: 'Открыть подписку',
    telegramText: [`<b>${escapeTelegramHtml(title)}</b>`, escapeTelegramHtml(body)].join('\n'),
    telegramBotButtons: [{ label: '🔑 Открыть подписку', data: 'avp:subscription' }],
  })
}

export async function notifySubscriptionTerminated(input: {
  userId: string
  source: 'USER_REQUEST' | 'ADMIN_REQUEST' | 'YOOKASSA_REFUND' | 'PLATEGA_CHARGEBACK' | 'REMNASHOP_REFUND'
  dedupeId: string
}) {
  const adminRemoval = input.source === 'ADMIN_REQUEST'
  const userRemoval = input.source === 'USER_REQUEST'
  const title = adminRemoval
    ? 'Подписка отключена администратором'
    : userRemoval
      ? 'Подписка отключена'
      : 'Подписка отключена после возврата'
  const body = adminRemoval
    ? 'Доступ остановлен на всех устройствах. Профиль сохранён, его можно активировать снова. Если это произошло неожиданно, напишите в поддержку.'
    : userRemoval
      ? 'Доступ остановлен на всех устройствах. Профиль сохранён, новый тариф можно выбрать снова.'
      : input.source === 'PLATEGA_CHARGEBACK'
        ? 'Платёж был возвращён или оспорен, поэтому доступ остановлен. Профиль подключения сохранён.'
        : 'Возврат платежа подтверждён, поэтому доступ остановлен. Профиль подключения сохранён.'
  const actionHref = adminRemoval ? '/dashboard/support' : RENEW_PATH
  const actionLabel = adminRemoval ? 'Написать в поддержку' : 'Выбрать тариф'
  const actionUrl = `${getAppUrl()}${actionHref}`

  await notifyUser({
    userId: input.userId,
    type: 'SUBSCRIPTION_TERMINATED',
    dedupeKey: `subscription-terminated:${input.dedupeId}`,
    title,
    body,
    actionHref,
    actionLabel,
    telegramText: [`<b>${escapeTelegram(title)}</b>`, escapeTelegram(body)].join('\n'),
    telegramBotButtons: adminRemoval
      ? [{ label: '🛟 Написать в поддержку', data: 'avp:sup:new' }]
      : [{ label: '💎 Выбрать тариф', data: 'avp:plans' },
        { label: '🛟 Нужна помощь', data: 'avp:sup:new' }],
    telegramActionUrl: actionUrl,
    telegramActionLabel: actionLabel,
    telegramActionOpenInTelegram: true,
    emailSubject: `${title} — ${getBrandName()}`,
    emailText: `${body}\n\n${actionLabel}: ${actionUrl}`,
    emailHtml: renderNotificationEmail({
      eyebrow: 'Подписка',
      title,
      lead: body,
      ctaLabel: actionLabel,
      ctaUrl: actionUrl,
    }),
  })
}

export async function notifyTrafficLimit(input: {
  userId: string
  subscriptionId: string
  stage: '80' | '95' | '100'
  usedBytes: bigint
  limitBytes: bigint
}) {
  const body =
    input.stage === '100'
      ? `Трафик по подписке израсходован: ${formatBytes(input.usedBytes)} из ${formatBytes(input.limitBytes)}.`
      : `Использовано ${input.stage}% трафика: ${formatBytes(input.usedBytes)} из ${formatBytes(input.limitBytes)}.`

  await notifyUser({
    userId: input.userId,
    type: 'TRAFFIC_LIMIT',
    dedupeKey: `traffic-limit:${input.subscriptionId}:${input.stage}`,
    title: 'Трафик подходит к лимиту',
    body,
    actionHref: '/dashboard/subscription',
    actionLabel: 'Открыть подписку',
    telegramText: [`<b>Трафик подходит к лимиту</b>`, escapeTelegram(body)].join('\n'),
    telegramBotButtons: [
      { label: '📊 Моя подписка', data: 'avp:subscription' },
      { label: '💎 Посмотреть тарифы', data: 'avp:plans' },
    ],
    emailSubject: `Трафик подходит к лимиту — ${getBrandName()}`,
    emailText: `${body}\n\nОткрыть подписку: ${getAppUrl()}/dashboard/subscription`,
    emailHtml: renderNotificationEmail({
      eyebrow: 'Трафик',
      title: 'Трафик подходит к лимиту',
      lead: body,
      ctaLabel: 'Открыть подписку',
      ctaUrl: `${getAppUrl()}/dashboard/subscription`,
    }),
  })
}

async function createInAppNotification(input: {
  userId: string
  type: NotificationType
  dedupeKey: string
  title: string
  body: string
  actionHref?: string
  actionLabel?: string
}) {
  const created = await prisma.userNotification.createMany({
    data: {
      userId: input.userId,
      type: input.type,
      dedupeKey: `${input.type}:${input.dedupeKey}`,
      title: input.title,
      body: input.body,
      actionHref: input.actionHref,
      actionLabel: input.actionLabel,
    },
    skipDuplicates: true,
  })
  // То же уведомление — push в приложение StealthNet. Только новое (не повтор по dedupeKey)
  // и без ожидания: доставка push не должна задерживать оплату, поддержку и рассылки.
  if (created.count > 0) {
    void sendPushToUser({
      userId: input.userId,
      type: input.type,
      title: input.title,
      body: input.body,
      actionHref: input.actionHref,
    })
  }
}

async function sendWithDedupe(input: {
  userId: string
  type: NotificationType
  channel: NotificationChannel
  dedupeKey: string
  reportExistingAsSent?: boolean
  send: () => Promise<void>
}): Promise<NotifyResult> {
  const dedupeKey = `${input.type}:${input.dedupeKey}`
  const created = await prisma.notificationLog.createMany({
    data: {
      userId: input.userId,
      type: input.type,
      channel: input.channel,
      dedupeKey,
    },
    skipDuplicates: true,
  })

  if (created.count === 0) {
    const existing = await prisma.notificationLog.findUnique({
      where: { channel_dedupeKey: { channel: input.channel, dedupeKey } },
      select: { status: true },
    })
    if (!existing) return 'unknown'
    if (existing.status === 'SENT') return input.reportExistingAsSent ? 'sent' : 'duplicate'
    if (existing.status === 'UNKNOWN' || existing.status === 'PENDING') {
      if (existing.status === 'PENDING') {
        await prisma.notificationLog.updateMany({
          where: { channel: input.channel, dedupeKey, status: 'PENDING' },
          data: { status: 'UNKNOWN', error: 'Предыдущая попытка доставки завершилась без подтверждения' },
        })
      }
      return 'unknown'
    }

    const claimed = await prisma.notificationLog.updateMany({
      where: { channel: input.channel, dedupeKey, status: 'FAILED' },
      data: {
        status: 'PENDING',
        attempts: { increment: 1 },
        lastAttemptAt: new Date(),
        error: null,
      },
    })
    if (claimed.count !== 1) return 'unknown'
  } else {
    await prisma.notificationLog.updateMany({
      where: { channel: input.channel, dedupeKey, status: 'PENDING' },
      data: { attempts: { increment: 1 }, lastAttemptAt: new Date() },
    })
  }

  try {
    await input.send()
    await prisma.notificationLog.updateMany({
      where: { channel: input.channel, dedupeKey, status: { in: ['PENDING', 'UNKNOWN'] } },
      data: { status: 'SENT', sentAt: new Date(), error: null },
    })
    return 'sent'
  } catch (error) {
    const message = error instanceof Error ? error.message : 'notification delivery failed'
    const status = error instanceof DefinitiveDeliveryError ? 'FAILED' : 'UNKNOWN'
    await prisma.notificationLog.updateMany({
      where: { channel: input.channel, dedupeKey },
      data: { status, error: message.slice(0, 1000) },
    })
    logError('notifications.delivery_failed', undefined, {
      userId: input.userId,
      type: input.type,
      channel: input.channel,
      message,
    })
    return status === 'FAILED' ? 'failed' : 'unknown'
  }
}

class DefinitiveDeliveryError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
  }
}

export async function sendPromoReminderExternal(
  recipient: { channel: 'TELEGRAM'; telegramId: bigint } | { channel: 'EMAIL'; email: string },
  reminder: { title: string; body: string; actionHref: string; actionLabel: string },
): Promise<'sent' | 'retry' | 'unavailable' | 'unknown'> {
  const actionUrl = `${getAppUrl()}${reminder.actionHref}`
  try {
    if (recipient.channel === 'TELEGRAM') {
      await sendTelegramMessage({
        chatId: recipient.telegramId,
        text: `<b>${escapeTelegram(reminder.title)}</b>\n${escapeTelegram(reminder.body)}`,
        actionUrl,
        actionLabel: reminder.actionLabel,
      })
    } else {
      await sendEmail({
        to: recipient.email,
        subject: `${reminder.title} — ${getBrandName()}`,
        text: `${reminder.body}\n\n${reminder.actionLabel}: ${actionUrl}`,
        html: renderNotificationEmail({
          eyebrow: 'Промокод',
          title: reminder.title,
          lead: reminder.body,
          ctaLabel: reminder.actionLabel,
          ctaUrl: actionUrl,
        }),
      })
    }
    return 'sent'
  } catch (error) {
    if (!(error instanceof DefinitiveDeliveryError) || error.status == null || error.status >= 500) return 'unknown'
    if (error.status === 429) return 'retry'
    if (recipient.channel === 'TELEGRAM') {
      return isTelegramUnreachableStatus(error.status, error.message) ? 'unavailable' : 'unknown'
    }
    return 'unavailable'
  }
}

async function sendTelegramMessage(input: {
  chatId: bigint
  text: string
  imageUrl?: string
  actionUrl?: string
  actionLabel?: string
  actionOpenInTelegram?: boolean
}) {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim()
  if (!token) return

  const replyMarkup = input.actionUrl && input.actionLabel
    ? {
        inline_keyboard: [[
          input.actionOpenInTelegram
            ? { text: input.actionLabel, web_app: { url: input.actionUrl } }
            : { text: input.actionLabel, url: input.actionUrl },
        ]],
      }
    : undefined
  const method = input.imageUrl ? 'sendPhoto' : 'sendMessage'
  const payload = input.imageUrl
    ? {
        chat_id: input.chatId.toString(),
        photo: input.imageUrl,
        caption: input.text.slice(0, 1000),
        parse_mode: 'HTML',
        show_caption_above_media: false,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }
    : {
        chat_id: input.chatId.toString(),
        text: input.text,
        parse_mode: 'HTML',
        disable_web_page_preview: true,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }

  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
  })

  if (!response.ok) {
    const details = await response.text().catch(() => '')
    throw new DefinitiveDeliveryError(`Telegram failed: ${response.status} ${details}`.slice(0, 1000), response.status)
  }
}

async function sendEmail(input: { to: string; subject: string; text: string; html: string }) {
  const webhookUrl = process.env.EMAIL_VERIFICATION_WEBHOOK_URL?.trim()
  if (!webhookUrl) return

  const response = await fetch(webhookUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(process.env.EMAIL_VERIFICATION_WEBHOOK_SECRET
        ? { Authorization: `Bearer ${process.env.EMAIL_VERIFICATION_WEBHOOK_SECRET}` }
        : {}),
    },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
  })

  if (!response.ok) {
    const details = await response.text().catch(() => '')
    throw new DefinitiveDeliveryError(`Email failed: ${response.status} ${details}`.slice(0, 1000), response.status)
  }
}

function renderNotificationEmail(input: {
  eyebrow: string
  title: string
  lead: string
  ctaLabel: string
  ctaUrl: string
  greetingName?: string | null
}) {
  return renderActionEmail({
    eyebrow: input.eyebrow,
    title: input.title,
    lead: input.lead,
    greetingName: input.greetingName,
    body: input.lead,
    ctaLabel: input.ctaLabel,
    ctaUrl: input.ctaUrl,
    expiry: 'Уведомление отправлено автоматически.',
    securityNote: 'Если вопрос уже решён, дополнительных действий не требуется.',
  })
}

function renderPaymentSuccessEmail(input: {
  title: string
  lead: string
  greetingName?: string | null
  planName: string
  amount: string
  durationDays: number | null
  trafficLimitGb: number | null
  deviceLimit: number | null
  expireAt: Date | null
  subscriptionUrl: string | null
  dashboardSubscriptionUrl: string
  qrUrl: string | null
  appUrl: string
}) {
  const primaryUrl = input.subscriptionUrl ?? input.dashboardSubscriptionUrl
  const primaryLabel = input.subscriptionUrl ? 'Подключить VPN' : 'Открыть подписку'
  const rows: Array<[string, string]> = [
    ['Тариф', input.planName],
    ['Срок', input.durationDays ? formatDurationDays(input.durationDays) : 'активен'],
    ['Трафик', input.trafficLimitGb ? `${input.trafficLimitGb} ГБ` : 'без лимита'],
    ['Устройства', input.deviceLimit ? `до ${input.deviceLimit}` : 'по тарифу'],
    ['Оплачено', input.amount],
    ['Действует до', input.expireAt ? formatDate(input.expireAt) : 'уже доступна в кабинете'],
  ]
  const links = [
    `Подписка в кабинете: ${input.dashboardSubscriptionUrl}`,
    input.subscriptionUrl ? `Прямая ссылка подписки: ${input.subscriptionUrl}` : null,
    input.qrUrl ? `QR-код: ${input.qrUrl}` : null,
    `Устройства: ${input.appUrl}/dashboard/devices`,
    `Помощь с подключением: ${input.appUrl}/dashboard/support`,
  ].filter((item): item is string => Boolean(item))

  return renderActionEmail({
    eyebrow: 'Оплата прошла',
    title: input.title,
    lead: input.lead,
    greetingName: input.greetingName,
    body: [
      'Подписка активна. Ниже данные тарифа и ссылки для подключения.',
      '',
      ...rows.map(([label, value]) => `${label}: ${value}`),
      '',
      'Быстрые ссылки:',
      ...links.map((link) => `- ${link}`),
    ].join('\n'),
    ctaLabel: primaryLabel,
    ctaUrl: primaryUrl,
    expiry: input.expireAt
      ? `Подписка действует до ${formatDate(input.expireAt)}.`
      : 'Подписка уже доступна в личном кабинете.',
    securityNote: input.subscriptionUrl
      ? 'Ссылка подписки даёт доступ к подключению. Не пересылайте это письмо посторонним.'
      : 'Ссылка подписки появится в кабинете сразу после обновления данных Remnawave.',
  })
}

function buildPaymentSuccessEmailText(input: {
  title: string
  body: string
  planName: string
  amount: string
  durationDays: number | null
  trafficLimitGb: number | null
  deviceLimit: number | null
  expireAt: Date | null
  subscriptionUrl: string | null
  dashboardSubscriptionUrl: string
  qrUrl: string | null
  appUrl: string
}) {
  return [
    input.title,
    '',
    input.body,
    '',
    `Тариф: ${input.planName}`,
    `Срок: ${input.durationDays ? formatDurationDays(input.durationDays) : 'активен'}`,
    `Трафик: ${input.trafficLimitGb ? `${input.trafficLimitGb} ГБ` : 'без лимита'}`,
    `Устройства: ${input.deviceLimit ? `до ${input.deviceLimit}` : 'по тарифу'}`,
    `Оплачено: ${input.amount}`,
    `Действует до: ${input.expireAt ? formatDate(input.expireAt) : 'уже доступна в кабинете'}`,
    '',
    `Подписка в кабинете: ${input.dashboardSubscriptionUrl}`,
    input.subscriptionUrl ? `Прямая ссылка подписки: ${input.subscriptionUrl}` : null,
    input.qrUrl ? `QR-код: ${input.qrUrl}` : null,
    `Устройства: ${input.appUrl}/dashboard/devices`,
    `Помощь с подключением: ${input.appUrl}/dashboard/support`,
  ].filter((line): line is string => line !== null).join('\n')
}

function isWelcomeTrialSnapshot(snapshot: unknown) {
  return Boolean(
    snapshot
    && typeof snapshot === 'object'
    && !Array.isArray(snapshot)
    && (snapshot as { type?: unknown }).type === 'welcome_trial'
  )
}

async function getSubscriptionUrl(remnawaveUsername: string | null) {
  if (!remnawaveUsername) return null

  try {
    const data = await remnawave.getSubscriptionByUsername(remnawaveUsername)
    return data.response.subscriptionUrl || null
  } catch (error) {
    logWarn('notifications.payment_success_subscription_url_failed', {
      remnawaveUsername,
      message: error instanceof Error ? error.message : 'unknown error',
    })
    return null
  }
}

function isRealEmail(email: string) {
  return !email.endsWith('@pending.invalid') && !email.endsWith('@pending.invalid.local')
}

function formatRubles(kopecks: number) {
  return `${(kopecks / 100).toLocaleString('ru-RU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} ₽`
}

// Строка «пригласите друга» после оплаты тарифа; сбой настроек не должен ломать уведомление об оплате.
async function getPaymentInviteLine() {
  try {
    if (!await isFeatureEnabled('referrals')) return null
    // Динамически: welcome-trial сам импортирует этот модуль.
    const { pluralDays } = await import('./welcome-trial')
    const { referrerBonusDays } = await getEffectiveReferralSettings()
    if (referrerBonusDays <= 0) return null
    return `Пригласите друга — получите ${pluralDays(referrerBonusDays)}.`
  } catch (error) {
    logError('notifications.payment_invite_line', error)
    return null
  }
}

function buildPaymentSuccessTelegramText(input: {
  title: string
  inviteLine?: string | null
  userName?: string | null
  planName: string
  amount: string
  durationDays: number | null
  trafficLimitGb: number | null
  deviceLimit: number | null
  expireAt: Date | null
  paidAt: Date
  isPaid: boolean
  bonusDays?: boolean
  isRenewal: boolean
}) {
  const greeting = input.userName?.trim()
    ? `${input.userName.trim()}, всё готово.`
    : 'Всё готово.'
  const action = input.isPaid
    ? input.isRenewal
      ? 'Продление подписки успешно применено.'
      : 'Оплата прошла успешно, подписка активна.'
    : input.bonusDays ? 'Срок подписки увеличен.' : 'Пробный тариф активирован, подписка уже доступна.'
  const rawDetails: Array<[string, string | null]> = [
    ['Тариф', input.planName],
    ['Срок', input.durationDays ? formatDurationDays(input.durationDays) : null],
    ['Трафик', input.trafficLimitGb ? `${input.trafficLimitGb} ГБ` : 'без лимита'],
    ['Устройства', input.deviceLimit ? `до ${input.deviceLimit}` : null],
    [input.isPaid ? 'Оплачено' : 'Стоимость', input.isPaid ? input.amount : 'бесплатно'],
    ['Действует до', input.expireAt ? formatDate(input.expireAt) : null],
    ['Дата операции', formatDate(input.paidAt)],
  ]
  const details = rawDetails.flatMap(([label, value]) =>
    value ? [`<b>${escapeTelegram(label)}:</b> ${escapeTelegram(value)}`] : []
  )

  return [
    `<b>${escapeTelegram(input.title)}</b>`,
    '',
    escapeTelegram(greeting),
    escapeTelegram(action),
    '',
    ...details,
    '',
    'Ключи и QR-код доступны в кабинете.',
    ...(input.inviteLine ? ['', escapeTelegram(input.inviteLine)] : []),
  ].join('\n')
}

function formatDurationDays(days: number) {
  const mod10 = days % 10
  const mod100 = days % 100
  const suffix = mod10 === 1 && mod100 !== 11
    ? 'день'
    : mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)
      ? 'дня'
      : 'дней'
  return `${days} ${suffix}`
}

function formatDate(date: Date) {
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

function formatBytes(bytes: bigint) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return '0 Б'
  const units = ['Б', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size.toLocaleString('ru-RU', { maximumFractionDigits: unit === 0 ? 0 : 2 })} ${units[unit]}`
}

function escapeTelegram(value: string) {
  return value.replace(/[&<>"]/g, (char) => {
    switch (char) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      default:
        return char
    }
  })
}
