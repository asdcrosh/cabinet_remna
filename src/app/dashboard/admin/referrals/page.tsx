import { prisma } from '@/lib/prisma'
import { requireAdminPage } from '@/lib/auth/admin-page'
import { getReferralSettings } from '@/lib/referral-settings'
import { getReferralFunnel } from '@/lib/product-analytics'
import { pluralDays } from '@/lib/welcome-trial'
import { cn } from '@/lib/cn'
import { AdminPageShell } from '@/components/admin/admin-page-shell'
import { ReferralSettingsAdmin } from '@/components/admin/referral-settings-admin'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Реферальная программа — Админка' }

const PERIODS = [7, 30, 90]

export default async function AdminReferralsPage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string }>
}) {
  await requireAdminPage()
  const params = await searchParams
  const requestedDays = Number(params.days)
  const periodDays = PERIODS.includes(requestedDays) ? requestedDays : 30
  const funnel = await getReferralFunnel(new Date(Date.now() - periodDays * 24 * 60 * 60 * 1000))
  const funnelItems = [
    { label: 'Перешли по ссылке', value: String(funnel.visits) },
    { label: 'Зарегистрировались', value: String(funnel.registered) },
    { label: 'Получили пробный', value: String(funnel.trials) },
    { label: 'Оплатили', value: String(funnel.paid) },
    { label: 'Начислено наград (дней)', value: `${funnel.rewards} (${pluralDays(funnel.rewardDays)})` },
  ]
  const [settings, invitedCount, rewardsCount, appliedCount] = await Promise.all([
    getReferralSettings(),
    prisma.user.count({ where: { referredById: { not: null } } }),
    prisma.referralReward.count(),
    prisma.referralReward.count({ where: { status: 'APPLIED' } }),
  ])

  return (
    <AdminPageShell
      title="Реферальная программа"
      description="Условия приглашения и награды для обеих сторон"
      action={(
        <nav className="inline-flex rounded-xl border border-slate-200 bg-white p-1 dark:border-white/10 dark:bg-white/[0.03]" aria-label="Период воронки">
          {PERIODS.map((days) => (
            <a
              key={days}
              href={`/dashboard/admin/referrals?days=${days}`}
              className={cn(
                'rounded-lg px-3 py-1.5 text-xs font-semibold transition',
                days === periodDays
                  ? 'bg-slate-950 text-white dark:bg-white dark:text-slate-950'
                  : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white',
              )}
            >
              {days} дн.
            </a>
          ))}
        </nav>
      )}
    >
      <section className="rounded-[1.4rem] border border-slate-200 bg-white p-5 dark:border-white/[0.09] dark:bg-white/[0.025]">
        <h2 className="text-base font-semibold text-slate-950 dark:text-white">Воронка за {periodDays} дн.</h2>
        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
          Пробный и оплата — среди приглашённых, зарегистрировавшихся за период. Награды — начисленные за период.
        </p>
        <dl className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
          {funnelItems.map((item) => (
            <div key={item.label} className="rounded-xl border border-slate-200 px-4 py-3 dark:border-white/[0.08]">
              <dt className="text-xs text-slate-500 dark:text-slate-400">{item.label}</dt>
              <dd className="mt-1 text-xl font-semibold text-slate-950 dark:text-white">{item.value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <ReferralSettingsAdmin
        initialSettings={settings}
        stats={{
          invited: invitedCount,
          rewards: rewardsCount,
          applied: appliedCount,
        }}
      />
    </AdminPageShell>
  )
}
