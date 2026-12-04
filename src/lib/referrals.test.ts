import { beforeEach, describe, expect, it, vi } from 'vitest'

const prismaMock = vi.hoisted(() => ({
  user: { findUnique: vi.fn(), updateMany: vi.fn() },
}))
vi.mock('./prisma', () => ({ prisma: prismaMock }))

import { ensureUserReferralCode } from './referrals'

describe('ensureUserReferralCode', () => {
  beforeEach(() => vi.clearAllMocks())

  it('returns the existing code without writing', async () => {
    prismaMock.user.findUnique.mockResolvedValueOnce({ referralCode: 'EXIST123' })
    await expect(ensureUserReferralCode('u1')).resolves.toBe('EXIST123')
    expect(prismaMock.user.updateMany).not.toHaveBeenCalled()
  })

  it('writes only while the code is still empty and returns the stored one', async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ referralCode: null }) // первичное чтение
      .mockResolvedValueOnce(null) // generateUniqueReferralCode: код свободен
      .mockResolvedValueOnce({ referralCode: 'WINNER12' }) // перечитали после записи
    prismaMock.user.updateMany.mockResolvedValue({ count: 0 }) // параллельный запрос успел раньше

    await expect(ensureUserReferralCode('u1')).resolves.toBe('WINNER12')
    expect(prismaMock.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'u1', referralCode: null },
      data: { referralCode: expect.any(String) },
    })
  })

  it('retries with a new code after a unique collision', async () => {
    prismaMock.user.findUnique
      .mockResolvedValueOnce({ referralCode: null })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ referralCode: 'SECOND12' })
    prismaMock.user.updateMany
      .mockRejectedValueOnce(new Error('Unique constraint failed'))
      .mockResolvedValueOnce({ count: 1 })

    await expect(ensureUserReferralCode('u1')).resolves.toBe('SECOND12')
    expect(prismaMock.user.updateMany).toHaveBeenCalledTimes(2)
  })
})
