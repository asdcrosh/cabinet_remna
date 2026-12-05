import { writeFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { prisma } from '../src/lib/prisma'
import { notifyTrafficLimit } from '../src/lib/notifications'
import { reconcileSubscriptionExpiryNotifications } from '../src/lib/subscription-expiry-notifications'
import { reconcileAbandonedCheckoutReminders } from '../src/lib/abandoned-checkout'
import { reconcileOnboardingNotifications } from '../src/lib/onboarding-notifications'
import { sendWeeklyBonusBoxReminders } from '../src/lib/bonus-box-reminders'
import { reconcilePromoExpiryReminders } from '../src/lib/promo-expiry-reminders'
import { syncPaymentProvisioning } from '../src/lib/payment-sync'
import { provisionPaymentSubscription } from '../src/lib/provisioning'
import { syncCabinetPaymentToRemnashopBestEffort } from '../src/lib/remnashop-reverse-sync'
import { retryDueRemnashopSyncEvents } from '../src/lib/remnashop-retry'
import { maybeSyncRemnashopCatalog } from '../src/lib/remnashop-sync'
import { syncRemnashopUsersToCabinet } from '../src/lib/remnashop-users'
import { recordPaymentWorkerHeartbeat } from '../src/lib/worker-health'
import { logError, logInfo } from '../src/lib/logger'
import { reconcileSubscriptionHealthBatch } from '../src/lib/subscription-health'
import { processAdminTelegramDeliveries } from '../src/lib/admin-telegram-notifications'
import { processDueAutoRenewals } from '../src/lib/auto-renewal'
import { resumeDuePausedSubscriptions } from '../src/lib/subscription-retention'
import {
  reconcileAvailableSubscriptionWhitelistAddons,
  reconcileExpiredWhitelistAddons,
  reconcileUnavailableSubscriptionWhitelistAddons,
} from '../src/lib/whitelist-addon'
import { reconcileRewardDeviceSlots } from '../src/lib/reward-device-reconcile'
import { reconcileDeviceLimitOffers } from '../src/lib/device-limit-offers'
import { reconcileWhitelistAddonExpiryNotifications } from '../src/lib/whitelist-addon-expiry-notifications'
import { checkReleaseNotifications } from '../src/lib/release-notifications'
import { reconcileSubscriptionGracePeriods } from '../src/lib/subscription-grace'
import { syncVpnConnections } from '../src/lib/vpn-connection-sync'

const intervalMs = readPositiveInt('PAYMENT_RECONCILE_INTERVAL_SECONDS', 60) * 1000
const batchSize = readPositiveInt('PAYMENT_RECONCILE_BATCH_SIZE', 25)
const minAgeMs = readPositiveInt('PAYMENT_RECONCILE_MIN_AGE_SECONDS', 30) * 1000
const cancelPendingAfterMs = readPositiveInt('PAYMENT_CANCEL_PENDING_AFTER_SECONDS', 600) * 1000
const provisioningRetryBatchSize = readPositiveInt('PROVISIONING_RETRY_BATCH_SIZE', 10)
const notificationBatchSize = readPositiveInt('NOTIFICATION_RECONCILE_BATCH_SIZE', 100)
const remnashopUsersSyncIntervalMs = readNonNegativeInt('REMNASHOP_USERS_SYNC_INTERVAL_SECONDS', 300) * 1000
const remnashopReverseSyncBatchSize = readPositiveInt('REMNASHOP_REVERSE_SYNC_BATCH_SIZE', 25)
const remnashopReverseSyncLookbackDays = readPositiveInt('REMNASHOP_REVERSE_SYNC_LOOKBACK_DAYS', 14)
const remnashopSyncRetryBatchSize = readPositiveInt('REMNASHOP_SYNC_RETRY_BATCH_SIZE', 50)
const subscriptionHealthIntervalMs = readPositiveInt('SUBSCRIPTION_HEALTH_INTERVAL_SECONDS', 600) * 1000
const subscriptionHealthBatchSize = readPositiveInt('SUBSCRIPTION_HEALTH_BATCH_SIZE', 10)
const deviceLimitOffersIntervalMs = 6 * 60 * 60 * 1000
const bonusBoxRemindersIntervalMs = 30 * 60 * 1000
const vpnConnectionSyncIntervalMs = readPositiveInt('VPN_CONNECTION_SYNC_INTERVAL_SECONDS', 900) * 1000
const adminTelegramBatchSize = readPositiveInt('ADMIN_TELEGRAM_NOTIFICATION_BATCH_SIZE', 20)
const autoRenewalBatchSize = readPositiveInt('AUTO_RENEWAL_BATCH_SIZE', 20)
const releaseCheckIntervalMs = readPositiveInt('RELEASE_CHECK_INTERVAL_SECONDS', 300) * 1000
const promoExpiryRemindersEnabled = ['1', 'true', 'yes', 'on'].includes(
  process.env.PROMO_EXPIRY_REMINDERS_ENABLED?.trim().toLowerCase() ?? '',
)

let stopped = false
let wakeSleep: (() => void) | null = null
let lastRemnashopUsersSyncAt = 0
let lastSubscriptionHealthAt = 0
let lastVpnConnectionSyncAt = 0
let lastDeviceLimitOffersAt = 0
let lastBonusBoxRemindersAt = 0
let deviceLimitOffersAfterId: string | null = null
let lastReleaseCheckAt = 0
let promoReminderRun: Promise<void> | undefined

async function main() {
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
  logInfo('payment_reconciler.started', {
    intervalSeconds: intervalMs / 1000,
    batchSize,
    minAgeSeconds: minAgeMs / 1000,
    cancelPendingAfterSeconds: cancelPendingAfterMs / 1000,
  })

  while (!stopped) {
    await updateHeartbeat()
    await runOnce().catch((error) => {
      logError('payment_reconciler.batch_failed', error)
    })
    await updateHeartbeat()
    await sleep(intervalMs)
  }

  await promoReminderRun
  await prisma.$disconnect()
  logInfo('payment_reconciler.stopped')
}

async function runOnce() {
  await runPriorityPaymentQueues()

  await runTask('remnashop_sync.background_failed', maybeSyncRemnashopCatalog)
  await runTask('remnashop_users_sync.batch_failed', syncRemnashopUsersIfDue)
  await runTask('subscription_health.batch_failed', syncSubscriptionHealthIfDue)
  await runTask('vpn_connection_sync.batch_failed', syncVpnConnectionsIfDue)
  await runTask('device_limit_offers.batch_failed', reconcileDeviceLimitOffersIfDue)
  await runTask('bonus_box_reminders.batch_failed', sendWeeklyBonusBoxRemindersIfDue)
  await runTask('release_notifications.batch_failed', checkReleasesIfDue)
  const gracePeriods = await runTask(
    'subscription_grace.batch_failed',
    () => reconcileSubscriptionGracePeriods({ limit: notificationBatchSize }),
    { checked: 0, started: 0, expired: 0, failed: 0 }
  )
  if (gracePeriods.started > 0 || gracePeriods.expired > 0) {
    logInfo('subscription_grace.reconciled', gracePeriods)
  }
  const pausedWhitelistAddons = await runTask(
    'whitelist_addon.pause_batch_failed',
    () => reconcileUnavailableSubscriptionWhitelistAddons({
      limit: notificationBatchSize,
      shouldStop: () => stopped,
    }),
    { checked: 0, paused: 0, exhausted: 0, failed: 0 }
  )
  if (pausedWhitelistAddons.checked > 0) {
    logInfo('whitelist_addon.pause_batch_finished', pausedWhitelistAddons)
  }
  const resumedWhitelistAddons = await runTask(
    'whitelist_addon.resume_batch_failed',
    () => reconcileAvailableSubscriptionWhitelistAddons({
      limit: notificationBatchSize,
      shouldStop: () => stopped,
    }),
    { checked: 0, resumed: 0, failed: 0 }
  )
  if (resumedWhitelistAddons.checked > 0) {
    logInfo('whitelist_addon.resume_batch_finished', resumedWhitelistAddons)
  }
  await runTask('whitelist_addon.notification_batch_failed', () => reconcileWhitelistAddonExpiryNotifications({
    batchSize: notificationBatchSize,
    shouldStop: () => stopped,
  }))
  const expiredWhitelistAddons = await runTask(
    'whitelist_addon.expiry_batch_failed',
    () => reconcileExpiredWhitelistAddons({
      limit: notificationBatchSize,
      shouldStop: () => stopped,
    }),
    { checked: 0, revoked: 0, failed: 0 }
  )
  if (expiredWhitelistAddons.checked > 0) {
    logInfo('whitelist_addon.expiry_batch_finished', expiredWhitelistAddons)
  }
  const rewardDevices = await runTask(
    'reward_device_slots.batch_failed',
    () => reconcileRewardDeviceSlots({ batchSize: notificationBatchSize }),
    { warned: 0, ended: 0 }
  )
  if (rewardDevices.warned > 0 || rewardDevices.ended > 0) {
    logInfo('reward_device_slots.batch_finished', rewardDevices)
  }
  const autoRenewals = await runTask(
    'auto_renewal.batch_failed',
    () => processDueAutoRenewals({
      limit: autoRenewalBatchSize,
      shouldStop: () => stopped,
    }),
    { checked: 0, created: 0, failed: 0 }
  )
  if (autoRenewals.checked > 0) {
    logInfo('auto_renewal.batch_finished', autoRenewals)
  }
  const resumedSubscriptions = await runTask(
    'subscription_retention.resume_batch_failed',
    () => resumeDuePausedSubscriptions({
      limit: autoRenewalBatchSize,
      shouldStop: () => stopped,
    }),
    { checked: 0, resumed: 0, failed: 0 }
  )
  if (resumedSubscriptions.checked > 0) {
    logInfo('subscription_retention.resume_finished', resumedSubscriptions)
  }

  await runTask('remnashop_sync.retry_batch_failed', retryRemnashopSyncEvents)
  await runTask('remnashop_reverse_sync.batch_failed', retryRemnashopReverseSync)
  await runTask('admin_telegram.batch_failed', deliverAdminTelegramNotifications)
  await runTask('subscription_expiry.batch_failed', () => reconcileSubscriptionExpiryNotifications({
    batchSize: notificationBatchSize,
    shouldStop: () => stopped,
  }))
  await runTask('onboarding.batch_failed', async () => {
    const result = await reconcileOnboardingNotifications({ batchSize: notificationBatchSize, shouldStop: () => stopped })
    if (result.connectReminders + result.trialEnding + result.trialDiscounts > 0) logInfo('onboarding.batch_finished', result)
  })
  await runTask('abandoned_checkout.batch_failed', async () => {
    const result = await reconcileAbandonedCheckoutReminders({ batchSize: notificationBatchSize, shouldStop: () => stopped })
    if (result.sent > 0) logInfo('abandoned_checkout.batch_finished', result)
  })
  if (!stopped && !promoReminderRun && promoExpiryRemindersEnabled) {
    promoReminderRun = runTask('promo_expiry.batch_failed', async () => {
      const result = await reconcilePromoExpiryReminders({ batchSize: notificationBatchSize, shouldStop: () => stopped })
      if (result.checked > 0) logInfo('promo_expiry.batch_finished', result)
    }).finally(() => { promoReminderRun = undefined })
  }
  await runTask('traffic_threshold.batch_failed', notifyTrafficThresholds)
}

export async function runPriorityPaymentQueues() {
  await runTask('payment_reconciler.unprovisioned_batch_failed', reconcileUnprovisionedPayments)
  await runTask('payment_reconciler.provisioning_retry_batch_failed', retryProvisioningJobs)
  await runTask('payment_reconciler.pending_batch_failed', reconcilePendingPayments)
}

async function reconcileUnprovisionedPayments() {
  const now = new Date()
  const staleLockCutoff = new Date(now.getTime() - 15 * 60_000)
  const payments = await prisma.payment.findMany({
    where: {
      status: 'SUCCEEDED',
      subscriptionProvisionedAt: null,
      OR: [
        { provisioningJob: null },
        { provisioningJob: { status: 'PENDING', OR: [{ nextRetryAt: null }, { nextRetryAt: { lte: now } }] } },
        { provisioningJob: { status: 'RUNNING', lockedAt: { lt: staleLockCutoff } } },
      ],
    },
    orderBy: { createdAt: 'asc' },
    take: batchSize,
    select: { id: true, status: true, provider: true, yookassaId: true },
  })

  await processPayments(payments, 'unprovisioned')
}

async function reconcilePendingPayments() {
  const cutoff = new Date(Date.now() - minAgeMs)
  const payments = await prisma.payment.findMany({
    where: {
      createdAt: { lte: cutoff },
      status: 'PENDING',
      provider: { in: ['YOOKASSA', 'PLATEGA'] },
    },
    orderBy: { updatedAt: 'asc' },
    take: batchSize,
    select: { id: true, status: true, provider: true, yookassaId: true },
  })
  await processPayments(payments, 'pending')
}

async function processPayments(
  payments: Array<{ id: string; status: string; provider: string; yookassaId: string | null }>,
  queue: 'pending' | 'unprovisioned'
) {
  if (payments.length === 0) return
  logInfo('payment_reconciler.payments_check_started', { count: payments.length, queue })
  for (const payment of payments) {
    if (stopped) break
    try {
      const result = await syncPaymentProvisioning({
        paymentId: payment.id,
        cancelPendingOlderThanMs: cancelPendingAfterMs,
      })
      logInfo('payment_reconciler.payment_checked', {
        paymentId: payment.id,
        status: result.status,
        provisioned: result.provisioned,
        queue,
      })
    } catch (error) {
      logError('payment_reconciler.payment_failed', error, { paymentId: payment.id, queue })
    }
  }
}

async function runTask<T>(event: string, task: () => Promise<T>): Promise<T | undefined>
async function runTask<T>(event: string, task: () => Promise<T>, fallback: T): Promise<T>
async function runTask<T>(event: string, task: () => Promise<T>, fallback?: T) {
  try {
    return await task()
  } catch (error) {
    logError(event, error)
    return fallback
  }
}

async function deliverAdminTelegramNotifications() {
  try {
    const result = await processAdminTelegramDeliveries({
      batchSize: adminTelegramBatchSize,
      shouldStop: () => stopped,
    })
    if (result.attempted > 0) logInfo('admin_telegram.batch_completed', result)
  } catch (error) {
    logError('admin_telegram.batch_failed', error)
  }
}

async function checkReleasesIfDue() {
  if (Date.now() - lastReleaseCheckAt < releaseCheckIntervalMs) return
  lastReleaseCheckAt = Date.now()
  try {
    const result = await checkReleaseNotifications()
    logInfo('release_notifications.checked', result)
  } catch (error) {
    logError('release_notifications.failed', error)
  }
}

async function syncSubscriptionHealthIfDue() {
  if (Date.now() - lastSubscriptionHealthAt < subscriptionHealthIntervalMs) return
  lastSubscriptionHealthAt = Date.now()
  try {
    const result = await reconcileSubscriptionHealthBatch({
      mode: 'AUTO',
      limit: subscriptionHealthBatchSize,
      shouldStop: () => stopped,
    })
    if (result.checked > 0) logInfo('subscription_health.completed', result)
  } catch (error) {
    logError('subscription_health.failed', error)
  }
}

async function syncVpnConnectionsIfDue() {
  if (Date.now() - lastVpnConnectionSyncAt < vpnConnectionSyncIntervalMs) return
  lastVpnConnectionSyncAt = Date.now()
  const result = await syncVpnConnections({ shouldStop: () => stopped })
  if (result.updated > 0) logInfo('vpn_connection_sync.completed', result)
}

async function reconcileDeviceLimitOffersIfDue() {
  if (Date.now() - lastDeviceLimitOffersAt < deviceLimitOffersIntervalMs) return
  lastDeviceLimitOffersAt = Date.now()
  const result = await reconcileDeviceLimitOffers({ afterId: deviceLimitOffersAfterId, shouldStop: () => stopped })
  deviceLimitOffersAfterId = result.nextAfterId
  if (result.offered > 0 || result.failed > 0) logInfo('device_limit_offers.completed', result)
}

async function sendWeeklyBonusBoxRemindersIfDue() {
  if (Date.now() - lastBonusBoxRemindersAt < bonusBoxRemindersIntervalMs) return
  lastBonusBoxRemindersAt = Date.now()
  const result = await sendWeeklyBonusBoxReminders({ batchSize: notificationBatchSize, shouldStop: () => stopped })
  if (result.sent > 0) logInfo('bonus_box_reminders.completed', result)
}

async function retryRemnashopSyncEvents() {
  try {
    const result = await retryDueRemnashopSyncEvents({
      batchSize: remnashopSyncRetryBatchSize,
      shouldStop: () => stopped,
    })
    if (result.attempted > 0) {
      logInfo('remnashop_sync.retry_completed', result)
    }
  } catch (error) {
    logError('remnashop_sync.retry_failed', error)
  }
}

async function updateHeartbeat() {
  await Promise.allSettled([
    recordPaymentWorkerHeartbeat(),
    writeFile('/tmp/payment-reconciler-heartbeat', new Date().toISOString(), 'utf8'),
  ])
}

async function retryProvisioningJobs() {
  const jobs = await prisma.provisioningJob.findMany({
    where: {
      status: 'FAILED',
      OR: [
        { nextRetryAt: null },
        { nextRetryAt: { lte: new Date() } },
      ],
    },
    orderBy: [
      { nextRetryAt: 'asc' },
      { updatedAt: 'asc' },
    ],
    take: provisioningRetryBatchSize,
    include: {
      payment: {
        include: {
          user: { select: { id: true, email: true } },
          plan: {
            select: {
              id: true,
              name: true,
              durationDays: true,
              unlimitedDuration: true,
              trafficLimitGb: true,
              deviceLimit: true,
              unlimitedDevices: true,
              activeInternalSquads: true,
            },
          },
        },
      },
    },
  })

  if (jobs.length === 0) return
  logInfo('payment_reconciler.provisioning_retry_started', { count: jobs.length })

  for (const job of jobs) {
    if (stopped) break
    const payment = job.payment

    if (payment.status !== 'SUCCEEDED') {
      logInfo('payment_reconciler.provisioning_retry_skipped', {
        paymentId: payment.id,
        status: payment.status,
      })
      continue
    }

    try {
      await provisionPaymentSubscription({
        userId: payment.user.id,
        email: payment.user.email,
        paymentId: payment.id,
        plan: payment.plan,
      })
      logInfo('payment_reconciler.provisioning_retry_succeeded', {
        paymentId: payment.id,
        jobId: job.id,
      })
    } catch (error) {
      logError('payment_reconciler.provisioning_retry_failed', error, {
        paymentId: payment.id,
        jobId: job.id,
      })
    }
  }
}

async function syncRemnashopUsersIfDue() {
  if (!process.env.REMNASHOP_DATABASE_URL) return
  if (remnashopUsersSyncIntervalMs <= 0) return

  const now = Date.now()
  if (now - lastRemnashopUsersSyncAt < remnashopUsersSyncIntervalMs) return
  lastRemnashopUsersSyncAt = now

  try {
    const result = await syncRemnashopUsersToCabinet()
    logInfo('remnashop_users_sync.completed', result)
  } catch (error) {
    logError('remnashop_users_sync.failed', error)
  }
}

async function retryRemnashopReverseSync() {
  if (!process.env.REMNASHOP_DATABASE_URL) return

  const payments = await prisma.payment.findMany({
    where: {
      status: 'SUCCEEDED',
      purchaseType: 'SUBSCRIPTION',
      subscriptionProvisionedAt: { not: null },
      OR: [
        { remnashopSyncedAt: null },
        { remnashopSyncError: { not: null } },
      ],
      updatedAt: {
        gte: new Date(Date.now() - remnashopReverseSyncLookbackDays * 24 * 60 * 60 * 1000),
      },
    },
    orderBy: { updatedAt: 'desc' },
    take: remnashopReverseSyncBatchSize,
    select: { id: true },
  })
  const retryablePaymentIds = await filterRetryableRemnashopPaymentIds(payments.map((payment) => payment.id))

  for (const paymentId of retryablePaymentIds) {
    if (stopped) break
    const result = await syncCabinetPaymentToRemnashopBestEffort(paymentId)
    if (!result.ok) {
      const reason = 'error' in result ? result.error : result.skipped
      logError('remnashop_reverse_sync.payment_failed', reason, { paymentId })
    }
  }
}

async function filterRetryableRemnashopPaymentIds(paymentIds: string[]) {
  if (paymentIds.length === 0) return []
  const now = new Date()
  const delayed = await prisma.syncEvent.findMany({
    where: {
      direction: 'CABINET_TO_REMNASHOP',
      entityType: 'payment',
      entityId: { in: paymentIds },
      operation: 'upsert',
      status: 'FAILED',
      nextRetryAt: { gt: now },
    },
    select: { entityId: true },
  })
  const delayedIds = new Set(delayed.map((event) => event.entityId))
  return paymentIds.filter((paymentId) => !delayedIds.has(paymentId))
}

async function notifyTrafficThresholds() {
  const subscriptions = await prisma.subscription.findMany({
    where: {
      status: { in: ['ACTIVE', 'LIMITED'] },
      trafficLimitBytes: { not: null },
      trafficUsedBytes: { gt: 0 },
    },
    orderBy: { updatedAt: 'desc' },
    take: notificationBatchSize,
    select: {
      id: true,
      userId: true,
      trafficUsedBytes: true,
      trafficLimitBytes: true,
    },
  })

  for (const subscription of subscriptions) {
    if (stopped) break
    const limit = subscription.trafficLimitBytes
    if (!limit || limit <= 0n) continue

    const percent = (subscription.trafficUsedBytes * 100n) / limit
    const stage = percent >= 100n ? '100' : percent >= 95n ? '95' : percent >= 80n ? '80' : null
    if (!stage) continue

    await notifyTrafficLimit({
      userId: subscription.userId,
      subscriptionId: subscription.id,
      stage,
      usedBytes: subscription.trafficUsedBytes,
      limitBytes: limit,
    })
  }
}

function stop() {
  stopped = true
  wakeSleep?.()
}

function sleep(ms: number) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      wakeSleep = null
      resolve(undefined)
    }, ms)
    wakeSleep = () => {
      clearTimeout(timer)
      wakeSleep = null
      resolve(undefined)
    }
  })
}

function readPositiveInt(name: string, fallback: number) {
  const raw = process.env[name]
  if (!raw) return fallback
  const value = Number(raw)
  return Number.isInteger(value) && value > 0 ? value : fallback
}

function readNonNegativeInt(name: string, fallback: number) {
  const raw = process.env[name]
  if (!raw) return fallback
  const value = Number(raw)
  return Number.isInteger(value) && value >= 0 ? value : fallback
}

async function start() {
  if (process.env.OPS_STARTUP_CHECK === 'true') {
    logInfo('payment_reconciler.startup_check_passed')
    await prisma.$disconnect()
    return
  }
  await main()
}

const isMainModule = typeof require !== 'undefined' && typeof module !== 'undefined'
  ? require.main === module
  : Boolean(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)

if (isMainModule) {
  start().catch(async (error) => {
    logError('payment_reconciler.fatal', error)
    await prisma.$disconnect()
    process.exit(1)
  })
}
