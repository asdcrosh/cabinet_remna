import type { CheckoutAbandonReason } from '@prisma/client'
import { prisma } from './prisma'
import { getEffectiveReferralSettings } from './referral-settings'
import { referralQualifyingPaymentWhere } from './referral-rewards'

const DAY_MS = 24 * 60 * 60 * 1000

export async function getProductAnalytics(periodDays = 30) {
  const days = Math.min(Math.max(Math.trunc(periodDays), 7), 365)
  const now = new Date()
  const start = new Date(now.getTime() - days * DAY_MS)
  const cohortStart = new Date(now.getTime() - 8 * 7 * DAY_MS)

  const [
    registered,
    verified,
    linked,
    paid,
    active,
    paymentStats,
    refundStats,
    repeatRows,
    firstPaymentRows,
    autoRenewalRows,
    retentionReasons,
    planRevenue,
    cohorts,
  ] = await Promise.all([
    prisma.user.count({ where: { role: 'USER', createdAt: { gte: start } } }),
    prisma.user.count({ where: { role: 'USER', createdAt: { gte: start }, emailVerifiedAt: { not: null } } }),
    prisma.user.count({
      where: {
        role: 'USER',
        createdAt: { gte: start },
        OR: [{ remnawaveUsername: { not: null } }, { telegramLinkedAt: { not: null } }],
      },
    }),
    prisma.user.count({
      where: { role: 'USER', createdAt: { gte: start }, payments: { some: { status: 'SUCCEEDED' } } },
    }),
    prisma.user.count({
      where: {
        role: 'USER',
        createdAt: { gte: start },
        subscriptions: { some: { status: { in: ['ACTIVE', 'LIMITED'] }, expireAt: { gt: now } } },
      },
    }),
    prisma.payment.aggregate({
      where: {
        status: { in: ['SUCCEEDED', 'REFUNDED'] },
        OR: [{ paidAt: { gte: start } }, { paidAt: null, createdAt: { gte: start } }],
      },
      _count: true,
      _sum: { amountKopecks: true },
      _avg: { amountKopecks: true },
    }),
    prisma.paymentRefund.aggregate({
      where: { createdAt: { gte: start } },
      _sum: { amountKopecks: true },
    }),
    prisma.$queryRaw<Array<{ count: bigint }>>`
      SELECT COUNT(*)::bigint AS count
      FROM (
        SELECT p."userId"
        FROM "Payment" p
        WHERE p.status = 'SUCCEEDED'
          AND COALESCE(p."paidAt", p."createdAt") >= ${start}
        GROUP BY p."userId"
        HAVING COUNT(*) >= 2
      ) buyers
    `,
    prisma.$queryRaw<Array<{ paid_24h: bigint; paid_7d: bigint; median_hours: number | null }>>`
      WITH first_payments AS (
        SELECT u.id,
               u."createdAt",
               MIN(COALESCE(p."paidAt", p."createdAt")) AS paid_at
        FROM "User" u
        LEFT JOIN "Payment" p ON p."userId" = u.id AND p.status = 'SUCCEEDED'
        WHERE u.role = 'USER' AND u."createdAt" >= ${start}
        GROUP BY u.id, u."createdAt"
      )
      SELECT
        COUNT(*) FILTER (WHERE paid_at <= "createdAt" + interval '24 hours')::bigint AS paid_24h,
        COUNT(*) FILTER (WHERE paid_at <= "createdAt" + interval '7 days')::bigint AS paid_7d,
        percentile_cont(0.5) WITHIN GROUP (
          ORDER BY EXTRACT(EPOCH FROM (paid_at - "createdAt")) / 3600
        ) FILTER (WHERE paid_at IS NOT NULL)::double precision AS median_hours
      FROM first_payments
    `,
    prisma.autoRenewal.groupBy({ by: ['status'], _count: { _all: true } }),
    prisma.subscriptionRetention.groupBy({
      by: ['reason'],
      where: { createdAt: { gte: start }, action: 'AUTO_RENEWAL_DISABLED' },
      _count: { _all: true },
      orderBy: { _count: { reason: 'desc' } },
    }),
    prisma.payment.groupBy({
      by: ['planId'],
      where: {
        status: 'SUCCEEDED',
        OR: [{ paidAt: { gte: start } }, { paidAt: null, createdAt: { gte: start } }],
      },
      _count: { _all: true },
      _sum: { amountKopecks: true },
      orderBy: { _sum: { amountKopecks: 'desc' } },
      take: 6,
    }),
    prisma.$queryRaw<Array<{
      week: Date
      registered: bigint
      paid_7d: bigint
      paid_ever: bigint
      active_now: bigint
    }>>`
      WITH cohort_users AS (
        SELECT
          u.id,
          u."createdAt",
          date_trunc('week', u."createdAt")::date AS week,
          MIN(COALESCE(p."paidAt", p."createdAt")) FILTER (WHERE p.status = 'SUCCEEDED') AS first_paid_at,
          EXISTS (
            SELECT 1 FROM "Subscription" s
            WHERE s."userId" = u.id
              AND s.status IN ('ACTIVE', 'LIMITED')
              AND s."expireAt" > ${now}
          ) AS active_now
        FROM "User" u
        LEFT JOIN "Payment" p ON p."userId" = u.id
        WHERE u.role = 'USER' AND u."createdAt" >= ${cohortStart}
        GROUP BY u.id, u."createdAt"
      )
      SELECT
        week,
        COUNT(*)::bigint AS registered,
        COUNT(*) FILTER (WHERE first_paid_at <= "createdAt" + interval '7 days')::bigint AS paid_7d,
        COUNT(*) FILTER (WHERE first_paid_at IS NOT NULL)::bigint AS paid_ever,
        COUNT(*) FILTER (WHERE active_now)::bigint AS active_now
      FROM cohort_users
      GROUP BY week
      ORDER BY week DESC
    `,
  ])

  const planIds = planRevenue.map((row) => row.planId)
  const plans = planIds.length > 0
    ? await prisma.plan.findMany({ where: { id: { in: planIds } }, select: { id: true, name: true } })
    : []
  const planNames = new Map(plans.map((plan) => [plan.id, plan.name]))
  const firstPayment = firstPaymentRows[0]
  const repeatBuyers = Number(repeatRows[0]?.count ?? 0)

  return {
    periodDays: days,
    start,
    generatedAt: now,
    funnel: [
      { key: 'registered', label: 'Зарегистрировались', value: registered },
      { key: 'verified', label: 'Подтвердили email', value: verified },
      { key: 'linked', label: 'Есть профиль или Telegram', value: linked },
      { key: 'paid', label: 'Оплатили', value: paid },
      { key: 'active', label: 'Есть активная подписка', value: active },
    ],
    payments: {
      count: paymentStats._count,
      grossKopecks: paymentStats._sum.amountKopecks ?? 0,
      refundsKopecks: refundStats._sum.amountKopecks ?? 0,
      netKopecks: Math.max(0, (paymentStats._sum.amountKopecks ?? 0) - (refundStats._sum.amountKopecks ?? 0)),
      averageKopecks: Math.round(paymentStats._avg.amountKopecks ?? 0),
      repeatBuyers,
      paidWithin24h: Number(firstPayment?.paid_24h ?? 0),
      paidWithin7d: Number(firstPayment?.paid_7d ?? 0),
      medianHoursToPayment: firstPayment?.median_hours == null ? null : Math.round(firstPayment.median_hours * 10) / 10,
    },
    autoRenewal: autoRenewalRows.map((row) => ({ status: row.status, count: row._count._all })),
    retentionReasons: retentionReasons.map((row) => ({ reason: row.reason, count: row._count._all })),
    planRevenue: planRevenue.map((row) => ({
      planId: row.planId,
      name: planNames.get(row.planId) ?? 'Удалённый тариф',
      payments: row._count._all,
      revenueKopecks: row._sum?.amountKopecks ?? 0,
    })),
    cohorts: cohorts.map((row) => ({
      week: row.week,
      registered: Number(row.registered),
      paidWithin7d: Number(row.paid_7d),
      paidEver: Number(row.paid_ever),
      activeNow: Number(row.active_now),
    })),
  }
}

export function conversionPercent(value: number, total: number) {
  return total > 0 ? Math.round((value / total) * 1000) / 10 : 0
}

type AutoRenewalShareRow = { key: string; total: number; withConsent: number; saved: number }

export async function getAutoRenewalCheckoutShare(since: Date) {
  const payments = await prisma.payment.findMany({
    where: {
      status: 'SUCCEEDED',
      origin: 'MANUAL',
      purchaseType: 'SUBSCRIPTION',
      provider: 'YOOKASSA',
      amountKopecks: { gt: 0 },
      paidAt: { gte: since },
    },
    select: {
      providerPaymentMethodType: true,
      purchaseChannel: true,
      autoRenewalConsentAcceptedAt: true,
      providerPaymentMethodSaved: true,
    },
  })

  const byMethod = new Map<string, AutoRenewalShareRow>()
  const byChannel = new Map<string, AutoRenewalShareRow>()
  let withConsent = 0
  let saved = 0

  const add = (rows: Map<string, AutoRenewalShareRow>, key: string, hasConsent: boolean, isSaved: boolean) => {
    const row = rows.get(key) ?? { key, total: 0, withConsent: 0, saved: 0 }
    row.total += 1
    if (hasConsent) row.withConsent += 1
    if (isSaved) row.saved += 1
    rows.set(key, row)
  }

  for (const payment of payments) {
    const hasConsent = payment.autoRenewalConsentAcceptedAt != null
    const isSaved = payment.providerPaymentMethodSaved === true
    if (hasConsent) withConsent += 1
    if (isSaved) saved += 1
    add(byMethod, payment.providerPaymentMethodType ?? 'unknown', hasConsent, isSaved)
    add(byChannel, payment.purchaseChannel ?? 'unknown', hasConsent, isSaved)
  }

  const sorted = (rows: Map<string, AutoRenewalShareRow>) => [...rows.values()].sort((a, b) => b.total - a.total)

  return { total: payments.length, withConsent, saved, byMethod: sorted(byMethod), byChannel: sorted(byChannel) }
}

const moscowDayKey = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Moscow',
})

export type OnboardingFunnelRow = { day: string; registered: number; trial: number; connected: number; paid: number }

export async function getOnboardingFunnel(since: Date, now = new Date()): Promise<OnboardingFunnelRow[]> {
  const users = await prisma.user.findMany({
    where: { role: 'USER', createdAt: { gte: since, lte: now } },
    select: {
      createdAt: true,
      vpnFirstConnectedAt: true,
      trialPlanRedemptions: { take: 1, select: { id: true } },
      payments: { where: { status: 'SUCCEEDED', amountKopecks: { gt: 0 } }, take: 1, select: { id: true } },
    },
  })

  const byDay = new Map<string, OnboardingFunnelRow>()
  for (const user of users) {
    const day = moscowDayKey.format(user.createdAt)
    const row = byDay.get(day) ?? { day, registered: 0, trial: 0, connected: 0, paid: 0 }
    row.registered += 1
    if (user.trialPlanRedemptions.length > 0) row.trial += 1
    if (user.vpnFirstConnectedAt) row.connected += 1
    if (user.payments.length > 0) row.paid += 1
    byDay.set(day, row)
  }
  return [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day))
}

const ABANDON_REASON_ORDER: CheckoutAbandonReason[] = ['EXPENSIVE', 'NO_METHOD', 'PAYMENT_ERROR', 'CHANGED_MIND']

export type AbandonedCheckoutSummary = {
  abandoned: number
  answered: number
  reasons: Array<{ reason: CheckoutAbandonReason; count: number }>
  recovered: number
}

// Брошенная оплата считается по abandonedAt (момент отправки сообщения о брошенной оплате),
// а не по updatedAt: ответ на вопрос тоже меняет updatedAt.
export async function getAbandonedCheckoutSummary(since: Date, now = new Date()): Promise<AbandonedCheckoutSummary> {
  const abandonedPayments = await prisma.payment.findMany({
    where: {
      status: 'CANCELED',
      purchaseType: 'SUBSCRIPTION',
      origin: 'MANUAL',
      amountKopecks: { gt: 0 },
      abandonedAt: { gte: since, lt: now },
    },
    select: { id: true, userId: true, abandonedAt: true, abandonReason: true },
  })

  const counts = new Map<CheckoutAbandonReason, number>(ABANDON_REASON_ORDER.map((reason) => [reason, 0]))
  let answered = 0
  let earliest: Date | null = null
  for (const payment of abandonedPayments) {
    if (payment.abandonReason) {
      answered += 1
      counts.set(payment.abandonReason, (counts.get(payment.abandonReason) ?? 0) + 1)
    }
    if (payment.abandonedAt && (!earliest || payment.abandonedAt < earliest)) earliest = payment.abandonedAt
  }

  let recovered = 0
  if (earliest) {
    const succeeded = await prisma.payment.findMany({
      where: {
        status: 'SUCCEEDED',
        purchaseType: 'SUBSCRIPTION',
        amountKopecks: { gt: 0 },
        userId: { in: [...new Set(abandonedPayments.map((payment) => payment.userId))] },
        OR: [{ paidAt: { gt: earliest } }, { paidAt: null, createdAt: { gt: earliest } }],
      },
      select: { userId: true, paidAt: true, createdAt: true },
    })
    const paidTimesByUser = new Map<string, number[]>()
    for (const payment of succeeded) {
      const times = paidTimesByUser.get(payment.userId) ?? []
      times.push((payment.paidAt ?? payment.createdAt).getTime())
      paidTimesByUser.set(payment.userId, times)
    }
    for (const payment of abandonedPayments) {
      const abandonedAt = payment.abandonedAt?.getTime()
      if (abandonedAt == null) continue
      if ((paidTimesByUser.get(payment.userId) ?? []).some((time) => time > abandonedAt)) recovered += 1
    }
  }

  return {
    abandoned: abandonedPayments.length,
    answered,
    reasons: ABANDON_REASON_ORDER.map((reason) => ({ reason, count: counts.get(reason) ?? 0 })),
    recovered,
  }
}

export type ReferralFunnel = {
  visits: number
  registered: number
  trials: number
  paid: number
  rewards: number
  rewardDays: number
}

// Пробные и оплаты считаются внутри когорты приглашённых за период; награды — по дате начисления.
export async function getReferralFunnel(since: Date, now = new Date()): Promise<ReferralFunnel> {
  const settings = await getEffectiveReferralSettings()
  const minimumPaymentKopecks = Math.max(1, settings.minimumPaymentKopecks)
  const period = { gte: since, lte: now }
  const cohort = { referredById: { not: null }, createdAt: period }

  const [visits, registered, trials, paid, rewards] = await Promise.all([
    prisma.referralLinkVisit.count({ where: { createdAt: period } }),
    prisma.user.count({ where: cohort }),
    prisma.user.count({ where: { ...cohort, trialPlanRedemptions: { some: {} } } }),
    prisma.user.count({ where: { ...cohort, payments: { some: referralQualifyingPaymentWhere(minimumPaymentKopecks) } } }),
    prisma.referralReward.aggregate({
      where: { status: 'APPLIED', appliedAt: period },
      _count: { _all: true },
      _sum: { bonusDays: true },
    }),
  ])

  return {
    visits,
    registered,
    trials,
    paid,
    rewards: rewards._count._all,
    rewardDays: rewards._sum.bonusDays ?? 0,
  }
}

export type DeviceUpsellFunnel = {
  offersSent: number
  purchasesAfterOffer: number
  revenueKopecks: number
  purchasesTotal: number
}

const DEVICE_UPSELL_KEY_PREFIX = 'DEVICE_LIMIT_REACHED:device-full:'
const DEVICE_UPSELL_WINDOW_MS = 14 * DAY_MS

// Предложение лежит в двух таблицах и в нескольких строках по каналам: считаем пару (пользователь, ключ) один раз
// по самому раннему времени. Покупка засчитывается один раз, если она в окне 14 дней после любого предложения.
export async function getDeviceUpsellFunnel(since: Date, now = new Date()): Promise<DeviceUpsellFunnel> {
  const offerWhere = { dedupeKey: { startsWith: DEVICE_UPSELL_KEY_PREFIX }, createdAt: { gte: since } }
  const offerSelect = { userId: true, dedupeKey: true, createdAt: true } as const

  const [notifications, logs, purchases] = await Promise.all([
    prisma.userNotification.findMany({ where: offerWhere, select: offerSelect }),
    prisma.notificationLog.findMany({ where: offerWhere, select: offerSelect }),
    prisma.payment.findMany({
      where: { purchaseType: 'DEVICE_LIMIT_ADDON', status: 'SUCCEEDED', createdAt: { gte: since, lte: now } },
      select: { userId: true, amountKopecks: true, createdAt: true },
    }),
  ])

  const offers = new Map<string, { userId: string; at: number }>()
  for (const row of [...notifications, ...logs]) {
    const id = `${row.userId}\u0000${row.dedupeKey}`
    const at = row.createdAt.getTime()
    const existing = offers.get(id)
    if (!existing || at < existing.at) offers.set(id, { userId: row.userId, at })
  }
  const offersByUser = new Map<string, number[]>()
  for (const offer of offers.values()) {
    offersByUser.set(offer.userId, [...(offersByUser.get(offer.userId) ?? []), offer.at])
  }

  let purchasesAfterOffer = 0
  let revenueKopecks = 0
  for (const purchase of purchases) {
    const at = purchase.createdAt.getTime()
    const counted = (offersByUser.get(purchase.userId) ?? []).some((offerAt) => at >= offerAt && at - offerAt <= DEVICE_UPSELL_WINDOW_MS)
    if (!counted) continue
    purchasesAfterOffer += 1
    revenueKopecks += purchase.amountKopecks
  }

  return { offersSent: offers.size, purchasesAfterOffer, revenueKopecks, purchasesTotal: purchases.length }
}

export type AcquisitionSourceRow = {
  source: string
  registered: number
  trial: number
  connected: number
  paidUsers: number
  revenueKopecks: number
  partnerPayoutKopecks: number
}

const PARTNER_FIRST_PAYMENT_SHARE = 0.3

/** Отчёт по меткам привлечения `?start=src_<код>`: воронка, выручка и расчёт 30% партнёру с первой оплаты. */
export async function getAcquisitionSourceReport(since: Date, now = new Date()): Promise<AcquisitionSourceRow[]> {
  const users = await prisma.user.findMany({
    where: {
      role: 'USER',
      acquisitionSource: { not: null },
      createdAt: { gte: since, lte: now },
    },
    select: {
      acquisitionSource: true,
      vpnFirstConnectedAt: true,
      trialPlanRedemptions: { take: 1, select: { id: true } },
      payments: {
        where: { status: 'SUCCEEDED', amountKopecks: { gt: 0 } },
        orderBy: [{ paidAt: 'asc' }, { createdAt: 'asc' }],
        select: { amountKopecks: true },
      },
    },
  })

  const bySource = new Map<string, AcquisitionSourceRow>()
  for (const user of users) {
    const source = user.acquisitionSource
    if (!source) continue
    const row = bySource.get(source) ?? {
      source,
      registered: 0,
      trial: 0,
      connected: 0,
      paidUsers: 0,
      revenueKopecks: 0,
      partnerPayoutKopecks: 0,
    }
    row.registered += 1
    if (user.trialPlanRedemptions.length > 0) row.trial += 1
    if (user.vpnFirstConnectedAt) row.connected += 1
    if (user.payments.length > 0) {
      row.paidUsers += 1
      for (const payment of user.payments) row.revenueKopecks += payment.amountKopecks
      const firstPayment = user.payments[0]
      if (firstPayment) row.partnerPayoutKopecks += Math.round(firstPayment.amountKopecks * PARTNER_FIRST_PAYMENT_SHARE)
    }
    bySource.set(source, row)
  }

  return [...bySource.values()].sort(
    (a, b) => b.revenueKopecks - a.revenueKopecks || b.paidUsers - a.paidUsers || b.registered - a.registered,
  )
}
