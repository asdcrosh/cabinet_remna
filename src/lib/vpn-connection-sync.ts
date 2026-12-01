import { prisma } from './prisma'
import { remnawave, type UserResponse } from './remnawave'

const DEFAULT_PAGE_SIZE = 100

function parseDate(value: string | null | undefined) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export function parseConnectionTimes(user: Pick<UserResponse, 'userTraffic'>) {
  return {
    firstConnectedAt: parseDate(user.userTraffic?.firstConnectedAt),
    lastOnlineAt: parseDate(user.userTraffic?.onlineAt),
  }
}

function sameTime(a: Date | null, b: Date | null) {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null)
}

// Первое подключение не сдвигается вперёд и не стирается: панель могла сбросить статистику.
function earliestDate(stored: Date | null, panel: Date | null) {
  if (!stored) return panel
  if (!panel) return stored
  return panel.getTime() < stored.getTime() ? panel : stored
}

export async function syncVpnConnections(options: {
  pageSize?: number
  shouldStop?: () => boolean
  now?: Date
} = {}) {
  const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE
  const now = options.now ?? new Date()
  let scanned = 0
  let matched = 0
  let updated = 0
  let start = 0

  while (!options.shouldStop?.()) {
    const { total, users } = await remnawave.listUsers({ start, size: pageSize })
    if (users.length === 0) break
    scanned += users.length

    const ids = users.flatMap((user) => (typeof user.id === 'number' ? [user.id] : []))
    const usernames = users.map((user) => user.username).filter(Boolean)
    const cabinetUsers = await prisma.user.findMany({
      where: { OR: [{ remnawaveId: { in: ids } }, { remnawaveUsername: { in: usernames } }] },
      select: {
        id: true,
        remnawaveId: true,
        remnawaveUsername: true,
        vpnFirstConnectedAt: true,
        vpnLastOnlineAt: true,
      },
    })
    const byId = new Map(cabinetUsers.flatMap((user) => (user.remnawaveId == null ? [] : [[user.remnawaveId, user] as const])))
    const byUsername = new Map(cabinetUsers.flatMap((user) => (user.remnawaveUsername ? [[user.remnawaveUsername, user] as const] : [])))

    const matchedIds = new Set<string>()

    for (const panelUser of users) {
      const cabinetUser =
        (typeof panelUser.id === 'number' ? byId.get(panelUser.id) : undefined) ?? byUsername.get(panelUser.username)
      if (!cabinetUser) continue
      matched += 1
      matchedIds.add(cabinetUser.id)

      const panelTimes = parseConnectionTimes(panelUser)
      const firstConnectedAt = earliestDate(cabinetUser.vpnFirstConnectedAt, panelTimes.firstConnectedAt)
      const lastOnlineAt = panelTimes.lastOnlineAt
      if (
        sameTime(cabinetUser.vpnFirstConnectedAt, firstConnectedAt) &&
        sameTime(cabinetUser.vpnLastOnlineAt, lastOnlineAt)
      ) {
        continue
      }
      await prisma.user.update({
        where: { id: cabinetUser.id },
        data: {
          vpnFirstConnectedAt: firstConnectedAt,
          vpnLastOnlineAt: lastOnlineAt,
        },
      })
      updated += 1
    }

    // Отметка проверки — всем найденным, даже без изменений: так «не подключался» отличается от «не проверяли».
    if (matchedIds.size > 0) {
      await prisma.user.updateMany({
        where: { id: { in: [...matchedIds] } },
        data: { vpnConnectionSyncedAt: now },
      })
    }

    start += users.length
    if (users.length < pageSize || start >= total) break
  }

  return { scanned, matched, updated }
}
