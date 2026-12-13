// Главная кабинета: белые списки, рулетка и управление подпиской.

import { Suspense } from 'react'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  LifeBuoy,
  CreditCard,
  Gift,
  Globe2,
  KeyRound,
  MonitorSmartphone,
  ShieldCheck,
  Smartphone,
} from 'lucide-react'
import { deviceLimitDisplay } from '@/lib/reward-device-slots'
import { prisma } from '@/lib/prisma'
import { refreshUserVpnConnection } from '@/lib/vpn-connection-sync'
import { getCurrentUser } from '@/lib/auth/cookies'
import { remnawave, RemnawaveError } from '@/lib/remnawave'
import { StatusBadge } from '@/components/dashboard/status-badge'
import { DashboardOnboardingCard, type DashboardOnboardingState } from '@/components/dashboard/onboarding-card'
import { logWarn } from '@/lib/logger'
import { formatSubscriptionDaysLeft } from '@/lib/subscription-time'
import { resolveSubscriptionPresentation } from '@/lib/subscription-presentation'
import { getFreshPendingPaymentCutoff } from '@/lib/payment-sync'
import { getFeatureFlags } from '@/lib/feature-flags'
import { getBrandName } from '@/lib/branding'
import { isMobileAppPromoEnabled, MOBILE_APP_PAGE_PATH } from '@/lib/mobile-app-page'
import { getAvailablePaymentProviders } from '@/lib/payment-providers'
import { cn } from '@/lib/cn'
import styles from './home.module.css'
import { HomeWhitelistAddon } from '@/components/dashboard/home-whitelist-addon'
import { HomeDeviceAddon } from '@/components/dashboard/home-device-addon'
import { BonusBoxClientDynamic } from '@/components/bonus-box/bonus-box-client-dynamic'
import { LoadingPanel } from '@/components/ui/loading-panel'
import { getBonusBoxOverview } from '@/lib/bonus-box'
import { countAvailableBonusBoxAttempts } from '@/lib/bonus-box-attempts'
import { buildDeviceAddonOffer, buildWhitelistAddonOffer } from '@/lib/subscription-addon-offers'

export const dynamic = 'force-dynamic'

export default async function DashboardHome({
  searchParams,
}: {
  searchParams?: Promise<{ deviceAddon?: string | string[]; devices?: string | string[] }>
}) {
  const params = searchParams ? await searchParams : undefined
  const openDeviceAddon = firstParam(params?.deviceAddon) === '1'
  const requestedAddonDevices = parsePositiveIntParam(firstParam(params?.devices))
  const session = await getCurrentUser()
  if (!session) {
    const nextPath = openDeviceAddon
      ? `/dashboard?${new URLSearchParams({
          deviceAddon: '1',
          ...(requestedAddonDevices != null ? { devices: String(requestedAddonDevices) } : {}),
        }).toString()}#device-addon`
      : '/dashboard'
    redirect(`/login?next=${encodeURIComponent(nextPath)}`)
  }

  const freshPendingCutoff = getFreshPendingPaymentCutoff()
  const [features, user, paymentProviders, whitelistPlan] = await Promise.all([
    getFeatureFlags(),
    prisma.user.findUnique({
      where: { id: session.uid },
      include: {
        subscriptions: { orderBy: { expireAt: 'desc' }, take: 5, include: { plan: true } },
        payments: {
          where: { status: 'PENDING', createdAt: { gt: freshPendingCutoff } },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { id: true, confirmationUrl: true, createdAt: true },
        },
        _count: { select: { devices: true } },
      },
    }),
    getAvailablePaymentProviders(),
    prisma.plan.findFirst({
      where: {
        isActive: true,
        isPromo: false,
        availability: 'ALL',
        whitelistAddonEnabled: true,
        whitelistAddonPriceKopecks: { gt: 0 },
        whitelistAddonInternalSquads: { isEmpty: false },
      },
      orderBy: { sortOrder: 'asc' },
      select: { id: true },
    }),
  ])
  if (!user) {
    logWarn('auth.dashboard.stale_session_redirect', { userId: session.uid })
    redirect('/login?next=/dashboard')
  }

  // Первое подключение подтягиваем из панели в фоне: страница не ждёт.
  void refreshUserVpnConnection(user.id).catch(() => {})

  const subRow = user.subscriptions[0] ?? null
  const onboardingState: DashboardOnboardingState = {
    emailVerified: Boolean(user.emailVerifiedAt && !user.email.endsWith('@pending.invalid')),
    telegramLinked: Boolean(user.telegramId),
    remnashopSynced: Boolean(user.remnashopSyncedAt),
    hasLocalSubscription: Boolean(subRow),
    hasRemnawaveProfile: Boolean(user.remnawaveUsername),
    pendingSync: Boolean(subRow?.pendingSync),
    deviceCount: user._count.devices,
  }

  if (!user.remnawaveUsername && features.newDesign) {
    // Новый дизайн для пользователя без подписки: первым экраном — следующий шаг к VPN.
    return (
      <div className={cn('user-workspace', styles.page)} data-design="v2">
        <HomeHeader name={dashboardDisplayName(user.name, user.email)} />
        {user.payments[0] ? (
          <PendingPaymentCard payment={user.payments[0]} />
        ) : (
          <DashboardOnboardingCard
            state={onboardingState}
            mode="full"
            supportEnabled={features.support}
            focus="access"
          />
        )}
        {whitelistPlan ? <HomeWhitelistPlans planId={whitelistPlan.id} /> : null}
        {features.bonusBox ? (
          <Suspense fallback={null}>
            <HomeBonusTeaser userId={session.uid} />
          </Suspense>
        ) : null}
      </div>
    )
  }

  if (!user.remnawaveUsername) {
    return (
      <div className={cn('user-workspace', styles.page)}>
        <HomeHeader name={dashboardDisplayName(user.name, user.email)} />
        <div className={styles.highlights}>
          {whitelistPlan ? <HomeWhitelistPlans planId={whitelistPlan.id} /> : null}
          {features.bonusBox ? (
            <Suspense fallback={<LoadingPanel label="Загрузка рулетки" />}>
              <HomeBonusBox userId={session.uid} referralsEnabled={features.referrals} />
            </Suspense>
          ) : null}
        </div>
        {user.payments[0] ? (
          <PendingPaymentCard payment={user.payments[0]} />
        ) : (
          <DashboardOnboardingCard
            state={onboardingState}
            mode="full"
            supportEnabled={features.support}
            focus="access"
          />
        )}
        <HomeActions supportEnabled={features.support} hasSubscription={false} />
      </div>
    )
  }

  const remnawaveCardResult = await remnawave.getSubscriptionByUsername(user.remnawaveUsername)
    .then((data) => ({ data, errorStatus: null as number | null }))
    .catch((error) => {
      if (error instanceof RemnawaveError) return { data: null, errorStatus: error.status }
      throw error
    })
  const remnawaveCard = remnawaveCardResult.data
  const remnawaveErrorStatus = remnawaveCardResult.errorStatus
  const sub = remnawaveCard?.response.user
  const now = new Date()
  const unlimitedDuration = Boolean(subRow?.plan?.unlimitedDuration)
  const subscriptionState = resolveSubscriptionPresentation({
    localStatus: subRow?.status,
    remoteStatus: sub?.userStatus,
    localExpireAt: subRow?.expireAt,
    remoteExpireAt: sub?.expiresAt ? new Date(sub.expiresAt) : null,
    remoteDaysLeft: sub?.daysLeft,
    graceExpireAt: subRow?.graceExpireAt,
    unlimitedDuration,
    pendingSync: subRow?.pendingSync,
    remoteUnavailable: remnawaveErrorStatus !== null,
    now,
  })
  const subscriptionStatus = subscriptionState.status
  const subscriptionExpired = subscriptionState.requiresRenewal
  const expiresAt = subscriptionState.expireAt
  const daysLeft = subscriptionState.daysLeft ?? 0
  const graceActive = subscriptionState.phase === 'grace'
  const effectiveExpireAt = subscriptionState.expireAt
  const expiresAtLabel = unlimitedDuration ? 'Бессрочно' : expiresAt?.toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }) ?? null
  const primaryAction = subscriptionState.phase === 'paused'
    ? {
        href: '/dashboard/billing#auto-renewal',
        label: 'Возобновить подписку',
        icon: <CreditCard className="h-4 w-4" />,
      }
    : subscriptionState.phase === 'syncing'
      ? {
          href: '/dashboard/subscription',
          label: 'Проверить доступ',
          icon: <KeyRound className="h-4 w-4" />,
        }
      : subscriptionExpired || (!unlimitedDuration && daysLeft <= 7)
    ? {
        href: '/dashboard/plans?intent=renew',
        label: subscriptionExpired ? 'Возобновить доступ' : 'Продлить подписку',
        icon: <CreditCard className="h-4 w-4" />,
      }
    : user._count.devices === 0
      ? {
          href: '/dashboard/subscription',
          label: 'Подключить устройство',
          icon: <KeyRound className="h-4 w-4" />,
        }
      : {
          href: '/dashboard/subscription',
          label: 'Управлять подключением',
          icon: <KeyRound className="h-4 w-4" />,
        }
  const whitelistAddonOffer = buildWhitelistAddonOffer({
    subscriptions: user.subscriptions,
    usable: subscriptionState.usable,
    effectiveExpireAt,
    now,
  })
  // Как в Remnawave: оплаченный лимит плюс действующее устройство из рулетки.
  const currentDevices = deviceLimitDisplay(subRow?.deviceLimit ?? subRow?.plan?.deviceLimit ?? null, subRow, now)
  const currentDeviceLimit = currentDevices.limit
  const deviceAddonOffer = buildDeviceAddonOffer({
    subscription: subRow,
    usable: subscriptionState.usable,
    expireAt: sub?.expiresAt ? new Date(sub.expiresAt) : subRow?.expireAt ?? null,
  })
  const v2 = features.newDesign
  const highlights = (
    <div className={styles.highlights}>
      {whitelistAddonOffer ? (
        <HomeWhitelistAddon {...whitelistAddonOffer} paymentProviders={paymentProviders} />
      ) : whitelistPlan ? <HomeWhitelistPlans planId={whitelistPlan.id} /> : null}
      {features.bonusBox ? (
        <Suspense fallback={<LoadingPanel label="Загрузка рулетки" />}>
          <HomeBonusBox userId={session.uid} referralsEnabled={features.referrals} />
        </Suspense>
      ) : null}
    </div>
  )
  const remnawaveNotice = remnawaveErrorStatus !== null && (
        <div className="flex flex-col gap-3 rounded-2xl border border-amber-200/80 bg-amber-50/80 px-4 py-3.5 text-sm text-amber-900 shadow-sm dark:border-amber-500/25 dark:bg-amber-500/[0.08] dark:text-amber-100 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" />
            <div>
              <div className="font-medium">
                {remnawaveErrorStatus === 404 ? 'Профиль доступа не найден' : 'Данные обновляются с задержкой'}
              </div>
              <div className="mt-1 opacity-80">
                {remnawaveErrorStatus === 404
                  ? 'Локальная подписка сохранена. Если повторная загрузка не поможет, обратитесь в поддержку.'
                  : `Срок показан по данным кабинета${subRow?.lastSyncedAt ? ` от ${subRow.lastSyncedAt.toLocaleString('ru-RU')}` : ''}, трафик временно недоступен.`}
              </div>
            </div>
          </div>
          <Link href="/dashboard" className="btn-secondary w-full shrink-0 justify-center sm:w-auto">
            Обновить
          </Link>
        </div>
      )
  const overview = (
    <div className={styles.overview}>
      <section
        className={cn(styles.access, subscriptionExpired && styles.expired)}
        data-testid="subscription-overview"
      >
        <div className={styles.accessTop}>
          <span className={styles.eyebrow}>Ваша подписка</span>
          <StatusBadge status={subscriptionStatus} />
        </div>
        <div className={styles.accessContent}>
          <h2 className={styles.planName}>{subRow?.plan?.name ?? 'VPN-подписка'}</h2>
          <div className={styles.remainingLabel}>{unlimitedDuration ? 'Доступ' : 'Осталось'}</div>
          <strong className={cn(styles.remaining, unlimitedDuration && styles.remainingUnlimited)}>
            {unlimitedDuration
              ? 'Бессрочно'
              : subRow || sub
                ? subscriptionState.phase === 'paused'
                  ? 'На паузе'
                  : formatSubscriptionDaysLeft(daysLeft, subscriptionStatus)
                : 'Нет данных'}
          </strong>
          <p className={styles.accessDescription}>
            {subscriptionState.remoteUnavailable
              ? subscriptionState.description
              : graceActive
              ? `Льготный доступ до ${subRow?.graceExpireAt?.toLocaleString('ru-RU')}. Оплатите тариф, чтобы сохранить подключение.`
              : subscriptionState.phase === 'paused' || subscriptionState.phase === 'syncing' || subscriptionExpired
                ? subscriptionState.description
                : unlimitedDuration
                  ? 'Продление не требуется. Подключайте свои устройства и пользуйтесь VPN.'
                  : expiresAtLabel
                    ? `Оплачено до ${expiresAtLabel}`
                    : 'Срок подписки пока недоступен.'}
          </p>
        </div>
        <div className={styles.accessBottom}>
          <Link href={primaryAction.href} className={styles.primaryAction}>
            {primaryAction.icon}
            <span>{primaryAction.label}</span>
            <ArrowRight className="h-4 w-4 shrink-0" />
          </Link>
          <span className={styles.accessNote}>Одна подписка для ваших устройств</span>
        </div>
        <div className={styles.orbit} aria-hidden="true">
          <div className={styles.orbitMiddle}><div className={styles.orbitCore}><ShieldCheck /></div></div>
        </div>
      </section>

      <div className={styles.metrics}>
        <Link href={v2 ? '/dashboard/subscription#devices' : '/dashboard/devices'} className={styles.metric}>
          <div className={styles.metricTop}>
            <span className={styles.metricIcon}><MonitorSmartphone className="h-5 w-5" /></span>
            <ArrowRight className="h-4 w-4" />
          </div>
          <span className={styles.metricLabel}>Мои устройства</span>
          <strong className={styles.metricValue}>
            {user._count.devices}
            <span>{subRow?.plan?.unlimitedDevices ? ' / ∞' : currentDeviceLimit ? ` / ${currentDeviceLimit}` : ' подключено'}</span>
          </strong>
          <span className={styles.metricHint}>{currentDevices.rewardLine ?? 'Посмотреть и управлять'}</span>
        </Link>
        <Link href={v2 ? '/dashboard/billing' : '/dashboard/billing#auto-renewal'} className={styles.metric}>
          <div className={styles.metricTop}>
            <span className={styles.metricIcon}><CalendarDays className="h-5 w-5" /></span>
            <ArrowRight className="h-4 w-4" />
          </div>
          <span className={styles.metricLabel}>{unlimitedDuration ? 'Срок подписки' : 'Оплачено до'}</span>
          <strong className={styles.metricDate}>{expiresAtLabel ?? 'Нет данных'}</strong>
          <span className={styles.metricHint}>Автопродление и платежи</span>
        </Link>
      </div>
    </div>
  )
  const pendingPayment = user.payments[0] ? <PendingPaymentCard payment={user.payments[0]} /> : null

  if (v2) {
    // Новый дизайн: сначала статус и одно действие, затем одно предложение и строка бонусов.
    return (
      <div className={cn('user-workspace', styles.page)} data-design="v2">
        <HomeHeader name={dashboardDisplayName(user.name, user.email)} />
        {pendingPayment}
        {remnawaveNotice}
        {overview}
        {deviceAddonOffer ? (
          <HomeDeviceAddon
            {...deviceAddonOffer}
            paymentProviders={paymentProviders}
            initialOpen={openDeviceAddon}
            initialTargetLimit={requestedAddonDevices}
          />
        ) : null}
        {whitelistAddonOffer ? (
          <HomeWhitelistAddon {...whitelistAddonOffer} paymentProviders={paymentProviders} />
        ) : whitelistPlan ? <HomeWhitelistPlans planId={whitelistPlan.id} /> : null}
        {features.bonusBox ? (
          <Suspense fallback={null}>
            <HomeBonusTeaser userId={session.uid} />
          </Suspense>
        ) : null}
      </div>
    )
  }

  return (
    <div className={cn('user-workspace', styles.page)}>
      <HomeHeader name={dashboardDisplayName(user.name, user.email)} />

      {highlights}

      {remnawaveNotice}

      {overview}

      {pendingPayment}

      <HomeActions supportEnabled={features.support} hasSubscription />

      {deviceAddonOffer ? (
        <section className={styles.extras} aria-label="Дополнительные возможности">
          <div className={styles.sectionHeading}>
            <h2>Больше возможностей</h2>
            <p>Дополнения и бонусы к вашей подписке</p>
          </div>
          <HomeDeviceAddon
            {...deviceAddonOffer}
            paymentProviders={paymentProviders}
            initialOpen={openDeviceAddon}
            initialTargetLimit={requestedAddonDevices}
          />
        </section>
      ) : null}
    </div>
  )
}

async function HomeBonusBox({ userId, referralsEnabled }: { userId: string; referralsEnabled: boolean }) {
  const data = await getBonusBoxOverview(userId).catch(() => {
    logWarn('dashboard.bonus_box.unavailable', { userId })
    return null
  })
  if (!data) {
    return (
      <div className="rounded-2xl border border-slate-200 p-4 dark:border-white/10" role="status">
        <p className="text-sm text-slate-500">Не удалось загрузить рулетку.</p>
        <Link href="/dashboard/bonus-box" className="mt-2 inline-flex min-h-11 items-center font-semibold text-brand-600 dark:text-brand-300">
          Открыть бонусы <ArrowRight className="ml-2 h-4 w-4" />
        </Link>
      </div>
    )
  }
  return <BonusBoxClientDynamic initialData={data} compact referralsEnabled={referralsEnabled} />
}

async function HomeBonusTeaser({ userId }: { userId: string }) {
  const attempts = await countAvailableBonusBoxAttempts(userId).catch(() => 0)
  if (attempts <= 0) return null
  return (
    <section aria-label="Бонусы" className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 dark:border-white/10 dark:bg-white/[0.03]">
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700 dark:bg-brand-400/10 dark:text-brand-200">
        <Gift className="h-5 w-5" />
      </span>
      <div className="min-w-0 flex-1">
        <h2 className="text-sm font-semibold text-slate-950 dark:text-white">У вас {attempts} {pluralizeAttempts(attempts)}</h2>
        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">Крутите рулетку и забирайте призы</p>
      </div>
      <Link href="/dashboard/bonus-box" className="btn-primary shrink-0">
        Крутить
      </Link>
    </section>
  )
}

function pluralizeAttempts(count: number) {
  const mod10 = count % 10
  const mod100 = count % 100
  if (mod10 === 1 && mod100 !== 11) return 'попытка'
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'попытки'
  return 'попыток'
}

function HomeWhitelistPlans({ planId }: { planId: string }) {
  return (
    <section aria-label="Белые списки" className="flex flex-col gap-3 rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3 dark:border-amber-400/20 dark:bg-amber-400/[0.06] sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-center gap-3">
        <Globe2 className="h-6 w-6 shrink-0 text-amber-600 dark:text-amber-300" />
        <div>
          <h2 className="text-sm font-semibold">Обход белых списков</h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">Подключите вместе с VPN-тарифом. Только в INCY.</p>
        </div>
      </div>
      <Link href={`/dashboard/plans?plan=${encodeURIComponent(planId)}&whitelistAddon=true`} className="btn-primary w-full shrink-0 sm:w-auto">
        Выбрать тариф с белыми списками <ArrowRight className="h-4 w-4" />
      </Link>
    </section>
  )
}

function HomeHeader({ name }: { name: string }) {
  return (
    <header className={styles.header}>
      <h1>Привет, {name}</h1>
    </header>
  )
}

function HomeActions({ supportEnabled, hasSubscription }: { supportEnabled: boolean; hasSubscription: boolean }) {
  const actions = [
    {
      href: hasSubscription ? '/dashboard/subscription' : '/dashboard/plans',
      title: hasSubscription ? 'Подключить VPN' : 'Выбрать подписку',
      description: hasSubscription ? 'Приложение и инструкция для вашего устройства' : 'Тарифы, сроки и количество устройств',
      icon: KeyRound,
    },
    {
      href: '/dashboard/billing',
      title: 'Подписка и оплата',
      description: 'История платежей и управление автопродлением',
      icon: CreditCard,
    },
    ...(isMobileAppPromoEnabled() ? [{
      href: MOBILE_APP_PAGE_PATH,
      title: `Приложение ${getBrandName()}`,
      description: 'Своё приложение для Android',
      icon: Smartphone,
    }] : []),
    ...(supportEnabled ? [{
      href: '/dashboard/support',
      title: 'Нужна помощь?',
      description: 'Обратитесь в поддержку, если что-то не получается',
      icon: LifeBuoy,
    }] : []),
  ]
  return (
    <section aria-label="Быстрые действия" className={styles.actionsSection}>
      <div className={styles.sectionHeading}><h2>Всегда под рукой</h2></div>
      <div className={styles.actions}>
        {actions.map(({ href, title, description, icon: Icon }) => (
          <Link key={href} href={href} className={styles.action}>
            <span className={styles.actionIcon}><Icon className="h-5 w-5" /></span>
            <span className={styles.actionText}><strong>{title}</strong><span>{description}</span></span>
            <ArrowRight className="h-4 w-4 shrink-0" />
          </Link>
        ))}
      </div>
    </section>
  )
}

function PendingPaymentCard({
  payment,
}: {
  payment: { id: string; confirmationUrl: string | null; createdAt: Date }
}) {
  const href = payment.confirmationUrl || '/dashboard/billing'
  return (
    <section className="access-pass home-pending-card p-5 sm:p-6">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="text-xs font-semibold uppercase tracking-[0.1em] text-amber-700 dark:text-amber-200">
            Оплата не завершена
          </div>
          <h2 className="mt-1 text-xl font-semibold tracking-tight text-slate-950 dark:text-white">
            Продолжить оформление
          </h2>
          <p className="mt-1 text-sm leading-6 text-slate-500 dark:text-slate-400">
            Тариф уже выбран. После оплаты доступ появится автоматически.
          </p>
        </div>
        <Link
          href={href}
          target={payment.confirmationUrl ? '_blank' : undefined}
          rel={payment.confirmationUrl ? 'noreferrer' : undefined}
          className="btn-primary w-full shrink-0 justify-between sm:w-auto"
        >
          Продолжить оплату
          <ArrowRight className="h-4 w-4" />
        </Link>
      </div>
    </section>
  )
}

function dashboardDisplayName(name: string | null, email: string) {
  const value = name?.trim() || email.split('@')[0] || 'друг'
  return value.split(/\s+/)[0] ?? 'друг'
}

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

function parsePositiveIntParam(value: string | undefined): number | undefined {
  if (!value) return undefined
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined
}
