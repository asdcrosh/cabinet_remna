import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  updateMany: vi.fn(),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: { user: { updateMany: mocks.updateMany } },
}))

import { parseAcquisitionSource, recordAcquisitionSource } from './acquisition-source'

describe('acquisition-source', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('parses valid src_ payloads and normalizes to lowercase', () => {
    expect(parseAcquisitionSource('src_TG_Channel-1')).toBe('tg_channel-1')
    expect(parseAcquisitionSource('  src_vika  ')).toBe('vika')
  })

  it('rejects unrelated or invalid payloads', () => {
    expect(parseAcquisitionSource(null)).toBeNull()
    expect(parseAcquisitionSource('ref_ABC123')).toBeNull()
    expect(parseAcquisitionSource('src_')).toBeNull()
    expect(parseAcquisitionSource('src_bad space')).toBeNull()
    expect(parseAcquisitionSource(`src_${'a'.repeat(61)}`)).toBeNull()
  })

  it('records first-touch source only when acquisitionSource is null', async () => {
    const now = new Date('2026-12-09T10:00:00Z')
    mocks.updateMany.mockResolvedValue({ count: 1 })

    expect(await recordAcquisitionSource('u1', 'Channel_A', now)).toBe(true)
    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: 'u1', acquisitionSource: null },
      data: { acquisitionSource: 'channel_a', acquisitionSourceAt: now },
    })

    mocks.updateMany.mockResolvedValue({ count: 0 })
    expect(await recordAcquisitionSource('u1', 'other', now)).toBe(false)
  })
})
