import type { SubscriptionAccessType, SubscriptionStatus } from '@prisma/client'
import { logWarn } from '@/lib/logger'
import { hasRemnawaveUserReference, remnawave, remnawaveUserReference } from '@/lib/remnawave'
import { normalizeUsageSeries } from '@/lib/traffic-usage'

export function isAccessOverdue(accessUntil: Date | null, now: Date): boolean {
  return accessUntil != null && accessUntil.getTime() < now.getTime()
}

export function pickSubscriptionForAccess<
  T extends { accessType: SubscriptionAccessType; status: SubscriptionStatus; expireAt: Date },
>(subscriptions: T[], access: SubscriptionAccessType, now: Date): T | null {
  return subscriptions.find((item) => (
    item.accessType === access
    && (item.status === 'ACTIVE' || item.status === 'LIMITED')
    && item.expireAt.getTime() > now.getTime()
  )) ?? null
}

export function sumUsageBytes(series: Array<{ bytes: string }>): bigint {
  return series.reduce((total, point) => total + BigInt(point.bytes), 0n)
}

type TrafficUser = {
  id: string
  remnawaveId?: number | null
  remnawaveUuid?: string | null
  remnawaveUsername?: string | null
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), timeoutMs)
  })
  try {
    return await Promise.race([promise, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function loadThirtyDayTraffic(
  users: TrafficUser[],
  now: Date,
  options: { concurrency?: number; timeoutMs?: number } = {}
): Promise<Map<string, bigint | null>> {
  const concurrency = Math.max(1, options.concurrency ?? 5)
  const timeoutMs = options.timeoutMs ?? 5000
  const result = new Map<string, bigint | null>()
  const start = new Date(now)
  start.setUTCDate(start.getUTCDate() - 29)

  const queue: TrafficUser[] = []
  for (const user of users) {
    if (hasRemnawaveUserReference(user)) queue.push(user)
    else result.set(user.id, null)
  }

  async function worker() {
    for (let user = queue.shift(); user; user = queue.shift()) {
      try {
        const response = await withTimeout(
          remnawave.getUsageRange(remnawaveUserReference(user), start, now),
          timeoutMs
        )
        result.set(user.id, sumUsageBytes(normalizeUsageSeries(response, { start, end: now })))
      } catch {
        logWarn('admin.free_access.traffic_unavailable', { userId: user.id })
        result.set(user.id, null)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker))
  return result
}
