import { pathToFileURL } from 'node:url'
import { prisma } from '../src/lib/prisma'
import { logError } from '../src/lib/logger'
import { grantWelcomeTrial, notifyWelcomeTrialReady } from '../src/lib/welcome-trial'

const DAY_MS = 24 * 60 * 60 * 1000
const BACKFILL_WINDOW_DAYS = 60

export type BackfillCandidate = { userId: string; label: string; createdAt: Date }
export type BackfillResult = {
  candidates: number
  granted: number
  skipped: Array<{ userId: string; reason: string }>
}

// Недавно зарегистрированные без подписок, оплат и использованного пробного.
export async function findBackfillCandidates(now = new Date()): Promise<BackfillCandidate[]> {
  const users = await prisma.user.findMany({
    where: {
      role: 'USER',
      createdAt: { gte: new Date(now.getTime() - BACKFILL_WINDOW_DAYS * DAY_MS) },
      subscriptions: { none: {} },
      payments: { none: { status: 'SUCCEEDED' } },
      trialPlanRedemptions: { none: {} },
      welcomeBonusRedemptions: { none: {} },
    },
    select: { id: true, email: true, telegramUsername: true, createdAt: true },
    orderBy: { createdAt: 'asc' },
  })
  return users.map((user) => ({
    userId: user.id,
    label: user.telegramUsername ? `@${user.telegramUsername}` : user.email,
    createdAt: user.createdAt,
  }))
}

export async function runBackfill(options: { apply: boolean; now?: Date }): Promise<BackfillResult> {
  const now = options.now ?? new Date()
  const candidates = await findBackfillCandidates(now)
  const result: BackfillResult = { candidates: candidates.length, granted: 0, skipped: [] }

  console.log(options.apply ? 'Режим: выдача (--apply)' : 'Режим: просмотр, ничего не выдаётся (для выдачи добавьте --apply)')
  for (const candidate of candidates) {
    console.log(`${candidate.userId}\t${candidate.label}\t${candidate.createdAt.toISOString().slice(0, 10)}`)
  }

  if (options.apply) {
    for (const candidate of candidates) {
      let trial: Awaited<ReturnType<typeof grantWelcomeTrial>>
      try {
        trial = await grantWelcomeTrial({ userId: candidate.userId, channel: 'ADMIN' }, now)
      } catch (error) {
        logError('onboarding_backfill.grant_failed', error)
        result.skipped.push({ userId: candidate.userId, reason: 'error' })
        console.log(`${candidate.label}: ошибка выдачи`)
        continue
      }
      if (trial.status === 'ineligible') {
        result.skipped.push({ userId: candidate.userId, reason: trial.reason })
        console.log(`${candidate.label}: пропущен (${trial.reason})`)
        continue
      }
      result.granted += 1
      console.log(`${candidate.label}: выдан (${trial.status})`)
      try {
        await notifyWelcomeTrialReady(candidate.userId, trial, { telegram: true })
      } catch (error) {
        logError('onboarding_backfill.notify_failed', error)
        result.skipped.push({ userId: candidate.userId, reason: 'notify_error' })
        console.log(`${candidate.label}: пробный выдан, уведомление не отправлено`)
      }
    }
  }

  console.log(`Кандидатов: ${result.candidates}, выдано: ${result.granted}, пропущено: ${result.skipped.length}`)
  for (const item of result.skipped) console.log(`  пропуск ${item.userId}: ${item.reason}`)
  return result
}

const isMainModule = typeof require !== 'undefined' && typeof module !== 'undefined'
  ? require.main === module
  : Boolean(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)

if (isMainModule) {
  runBackfill({ apply: process.argv.includes('--apply') })
    .then(() => prisma.$disconnect())
    .catch(async (error) => {
      logError('onboarding_backfill.fatal', error)
      await prisma.$disconnect()
      process.exit(1)
    })
}
