import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  listUsers: vi.fn(),
  getUser: vi.fn(),
  findUnique: vi.fn(),
  findMany: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  notifyInvite: vi.fn(),
  logError: vi.fn(),
}))

vi.mock('./prisma', () => ({
  prisma: { user: { findUnique: mocks.findUnique, findMany: mocks.findMany, update: mocks.update, updateMany: mocks.updateMany } },
}))
vi.mock('./remnawave', () => ({ remnawave: { listUsers: mocks.listUsers, getUser: mocks.getUser },
  hasRemnawaveUserReference: (user: { remnawaveId?: number | null; remnawaveUuid?: string | null; remnawaveUsername?: string | null }) =>
    Boolean(user.remnawaveId || user.remnawaveUuid || user.remnawaveUsername),
  remnawaveUserReference: (user: { remnawaveId?: number | null; remnawaveUuid?: string | null; remnawaveUsername?: string | null }) =>
    ({ id: user.remnawaveId, uuid: user.remnawaveUuid, username: user.remnawaveUsername }),
}))

vi.mock('./referral-invite', () => ({ notifyReferralInviteAfterConnection: mocks.notifyInvite }))
vi.mock('./logger', () => ({ logError: mocks.logError }))

import { parseConnectionTimes, refreshUserVpnConnection, syncVpnConnections } from './vpn-connection-sync'

const FIRST = '2026-11-01T09:00:00.000Z'
const ONLINE = '2026-11-30T10:00:00.000Z'

function panelUser(id: number, username: string, traffic: Record<string, string | null> = { onlineAt: ONLINE, firstConnectedAt: FIRST }) {
  return { id, username, userTraffic: traffic }
}

describe('parseConnectionTimes', () => {
  it('parses connection times', () => {
    expect(parseConnectionTimes({ userTraffic: { onlineAt: ONLINE, firstConnectedAt: FIRST } })).toEqual({
      firstConnectedAt: new Date(FIRST),
      lastOnlineAt: new Date(ONLINE),
    })
  })

  it('handles missing traffic, nulls and invalid dates', () => {
    expect(parseConnectionTimes({})).toEqual({ firstConnectedAt: null, lastOnlineAt: null })
    expect(parseConnectionTimes({ userTraffic: { onlineAt: null, firstConnectedAt: 'not-a-date' } })).toEqual({
      firstConnectedAt: null,
      lastOnlineAt: null,
    })
  })
})

describe('syncVpnConnections', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    mocks.update.mockResolvedValue({})
    mocks.updateMany.mockResolvedValue({ count: 0 })
  })

  it('matches by remnawave id, then by username, and skips unknown users', async () => {
    mocks.listUsers.mockResolvedValue({
      total: 3,
      users: [panelUser(13, 'rs_1'), panelUser(99, 'rs_99'), panelUser(7, 'rs_7')],
    })
    mocks.findMany.mockResolvedValue([
      { id: 'u1', remnawaveId: 13, remnawaveUsername: 'x', vpnFirstConnectedAt: null, vpnLastOnlineAt: null },
      { id: 'u2', remnawaveId: null, remnawaveUsername: 'rs_7', vpnFirstConnectedAt: null, vpnLastOnlineAt: null },
    ])
    const now = new Date('2026-12-01T00:00:00.000Z')

    const result = await syncVpnConnections({ now })

    expect(result).toEqual({ scanned: 3, matched: 2, updated: 2 })
    expect(mocks.update).toHaveBeenCalledTimes(2)
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: {
        vpnFirstConnectedAt: new Date(FIRST),
        vpnLastOnlineAt: new Date(ONLINE),
      },
    })
    expect(mocks.update.mock.calls.map(([arg]) => arg.where.id).sort()).toEqual(['u1', 'u2'])
    expect(mocks.updateMany).toHaveBeenCalledTimes(1)
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['u1', 'u2'] } },
      data: { vpnConnectionSyncedAt: now },
    })
    expect(mocks.findMany).toHaveBeenCalledTimes(1)
    expect(mocks.findMany.mock.calls[0]![0].where).toEqual({
      OR: [{ remnawaveId: { in: [13, 99, 7] } }, { remnawaveUsername: { in: ['rs_1', 'rs_99', 'rs_7'] } }],
    })
  })

  it('does not write when nothing changed', async () => {
    mocks.listUsers.mockResolvedValue({ total: 1, users: [panelUser(13, 'rs_1')] })
    mocks.findMany.mockResolvedValue([
      {
        id: 'u1',
        remnawaveId: 13,
        remnawaveUsername: 'rs_1',
        vpnFirstConnectedAt: new Date(FIRST),
        vpnLastOnlineAt: new Date(ONLINE),
      },
    ])

    const now = new Date('2026-12-01T00:00:00.000Z')

    const result = await syncVpnConnections({ now })

    expect(result).toEqual({ scanned: 1, matched: 1, updated: 0 })
    expect(mocks.update).not.toHaveBeenCalled()
    // Синхронизирован, даже если даты не изменились: «проверен и не подключался» ≠ «не проверялся».
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['u1'] } },
      data: { vpnConnectionSyncedAt: now },
    })
  })

  it('overwrites the last online date with null but keeps the first connection', async () => {
    mocks.listUsers.mockResolvedValue({ total: 1, users: [panelUser(13, 'rs_1', { onlineAt: null, firstConnectedAt: null })] })
    mocks.findMany.mockResolvedValue([
      { id: 'u1', remnawaveId: 13, remnawaveUsername: null, vpnFirstConnectedAt: new Date(FIRST), vpnLastOnlineAt: new Date(ONLINE) },
    ])

    const result = await syncVpnConnections()

    expect(result.updated).toBe(1)
    expect(mocks.update.mock.calls[0]![0].data).toEqual({ vpnFirstConnectedAt: new Date(FIRST), vpnLastOnlineAt: null })
  })

  it('never moves the first connection later', async () => {
    const later = '2026-11-20T09:00:00.000Z'
    mocks.listUsers.mockResolvedValue({ total: 1, users: [panelUser(13, 'rs_1', { onlineAt: ONLINE, firstConnectedAt: later })] })
    mocks.findMany.mockResolvedValue([
      { id: 'u1', remnawaveId: 13, remnawaveUsername: null, vpnFirstConnectedAt: new Date(FIRST), vpnLastOnlineAt: new Date(ONLINE) },
    ])

    const result = await syncVpnConnections()

    expect(result.updated).toBe(0)
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('takes an earlier first connection from the panel', async () => {
    const earlier = '2026-10-01T09:00:00.000Z'
    mocks.listUsers.mockResolvedValue({ total: 1, users: [panelUser(13, 'rs_1', { onlineAt: ONLINE, firstConnectedAt: earlier })] })
    mocks.findMany.mockResolvedValue([
      { id: 'u1', remnawaveId: 13, remnawaveUsername: null, vpnFirstConnectedAt: new Date(FIRST), vpnLastOnlineAt: new Date(ONLINE) },
    ])

    await syncVpnConnections()

    expect(mocks.update.mock.calls[0]![0].data).toEqual({ vpnFirstConnectedAt: new Date(earlier), vpnLastOnlineAt: new Date(ONLINE) })
  })

  it('pages until all users are read', async () => {
    mocks.listUsers.mockImplementation(async ({ start }: { start: number }) => ({
      total: 250,
      users: Array.from({ length: Math.min(100, 250 - start) }, (_, i) => panelUser(start + i + 1, `u${start + i}`)),
    }))
    mocks.findMany.mockResolvedValue([])

    const result = await syncVpnConnections({ pageSize: 100 })

    expect(mocks.listUsers.mock.calls.map(([arg]) => arg)).toEqual([
      { start: 0, size: 100 },
      { start: 100, size: 100 },
      { start: 200, size: 100 },
    ])
    expect(result).toEqual({ scanned: 250, matched: 0, updated: 0 })
    expect(mocks.updateMany).not.toHaveBeenCalled()
  })

  it('handles an empty panel and stops on an empty page', async () => {
    mocks.listUsers.mockResolvedValue({ total: 0, users: [] })

    expect(await syncVpnConnections()).toEqual({ scanned: 0, matched: 0, updated: 0 })
    expect(mocks.listUsers).toHaveBeenCalledTimes(1)
    expect(mocks.findMany).not.toHaveBeenCalled()
  })

  it('stops paging when shouldStop returns true', async () => {
    mocks.listUsers.mockResolvedValue({ total: 250, users: Array.from({ length: 100 }, (_, i) => panelUser(i + 1, `u${i}`)) })
    mocks.findMany.mockResolvedValue([])
    let calls = 0

    const result = await syncVpnConnections({ pageSize: 100, shouldStop: () => calls++ >= 1 })

    expect(mocks.listUsers).toHaveBeenCalledTimes(1)
    expect(result.scanned).toBe(100)
  })

  it('propagates listUsers errors', async () => {
    mocks.listUsers.mockRejectedValue(new Error('panel down'))
    await expect(syncVpnConnections()).rejects.toThrow('panel down')
  })
})

describe('refreshUserVpnConnection', () => {
  const now = new Date('2026-12-02T10:00:00.000Z')
  const linked = { remnawaveId: 7, remnawaveUuid: null, remnawaveUsername: 'u7', vpnFirstConnectedAt: null, vpnLastOnlineAt: null }

  beforeEach(() => {
    vi.resetAllMocks()
    mocks.update.mockResolvedValue({})
  })

  it('does not call the panel when the user already connected', async () => {
    mocks.findUnique.mockResolvedValue({ ...linked, vpnFirstConnectedAt: new Date(FIRST) })
    expect(await refreshUserVpnConnection('u1', now)).toEqual({ updated: false })
    expect(mocks.getUser).not.toHaveBeenCalled()
  })

  it('does not call the panel without a panel reference', async () => {
    mocks.findUnique.mockResolvedValue({ ...linked, remnawaveId: null, remnawaveUsername: null })
    expect(await refreshUserVpnConnection('u1', now)).toEqual({ updated: false })
    expect(mocks.getUser).not.toHaveBeenCalled()
  })

  it('writes three fields when the panel reports a first connection', async () => {
    mocks.findUnique.mockResolvedValue(linked)
    mocks.getUser.mockResolvedValue({ response: panelUser(7, 'u7') })
    expect(await refreshUserVpnConnection('u1', now)).toEqual({ updated: true })
    expect(mocks.getUser).toHaveBeenCalledWith({ id: 7, uuid: null, username: 'u7' })
    expect(mocks.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { vpnFirstConnectedAt: new Date(FIRST), vpnLastOnlineAt: new Date(ONLINE), vpnConnectionSyncedAt: now },
    })
  })

  it('returns updated false when the panel throws', async () => {
    mocks.findUnique.mockResolvedValue(linked)
    mocks.getUser.mockRejectedValue(new Error('panel down'))
    expect(await refreshUserVpnConnection('u1', now)).toEqual({ updated: false })
    expect(mocks.update).not.toHaveBeenCalled()
  })
})

describe('referral invite on first connection', () => {
  const now = new Date('2026-12-02T10:00:00.000Z')
  const linked = { remnawaveId: 7, remnawaveUuid: null, remnawaveUsername: 'u7', vpnFirstConnectedAt: null, vpnLastOnlineAt: null }

  beforeEach(() => {
    vi.resetAllMocks()
    mocks.update.mockResolvedValue({})
    mocks.updateMany.mockResolvedValue({})
  })

  it('refreshUserVpnConnection notifies on the null -> value transition', async () => {
    mocks.findUnique.mockResolvedValue(linked)
    mocks.getUser.mockResolvedValue({ response: panelUser(7, 'u7') })
    await refreshUserVpnConnection('u1', now)
    expect(mocks.notifyInvite).toHaveBeenCalledWith('u1', new Date(FIRST), now)
  })

  it('refreshUserVpnConnection does not notify when the panel has no first connection', async () => {
    mocks.findUnique.mockResolvedValue(linked)
    mocks.getUser.mockResolvedValue({ response: panelUser(7, 'u7', { onlineAt: ONLINE, firstConnectedAt: null }) })
    await refreshUserVpnConnection('u1', now)
    expect(mocks.notifyInvite).not.toHaveBeenCalled()
  })

  it('refreshUserVpnConnection still updates when the notification fails', async () => {
    mocks.findUnique.mockResolvedValue(linked)
    mocks.getUser.mockResolvedValue({ response: panelUser(7, 'u7') })
    mocks.notifyInvite.mockRejectedValue(new Error('boom'))
    expect(await refreshUserVpnConnection('u1', now)).toEqual({ updated: true })
    expect(mocks.logError).toHaveBeenCalled()
  })

  it('syncVpnConnections notifies only transitioned users and survives failures', async () => {
    mocks.listUsers.mockResolvedValue({ total: 2, users: [panelUser(1, 'a'), panelUser(2, 'b')] })
    mocks.findMany.mockResolvedValue([
      { id: 'u1', remnawaveId: 1, remnawaveUsername: 'a', vpnFirstConnectedAt: null, vpnLastOnlineAt: null },
      { id: 'u2', remnawaveId: 2, remnawaveUsername: 'b', vpnFirstConnectedAt: new Date(FIRST), vpnLastOnlineAt: null },
    ])
    mocks.notifyInvite.mockRejectedValue(new Error('boom'))
    const result = await syncVpnConnections({ now })
    expect(result.updated).toBe(2)
    expect(mocks.notifyInvite).toHaveBeenCalledTimes(1)
    expect(mocks.notifyInvite).toHaveBeenCalledWith('u1', new Date(FIRST), now)
    expect(mocks.logError).toHaveBeenCalled()
  })
})
