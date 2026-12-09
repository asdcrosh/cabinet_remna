import { prisma } from '@/lib/prisma'

const ACQUISITION_SOURCE_PATTERN = /^src_([A-Za-z0-9_-]{1,60})$/

/** Разбирает payload `/start src_<код>` и нормализует код источника. */
export function parseAcquisitionSource(payload?: string | null): string | null {
  if (!payload) return null
  const match = payload.trim().match(ACQUISITION_SOURCE_PATTERN)
  return match?.[1] ? match[1].toLowerCase() : null
}

/** Фиксирует первоисточник привлечения пользователя один раз (существующий не перезаписывается). */
export async function recordAcquisitionSource(
  userId: string,
  source: string,
  now = new Date(),
): Promise<boolean> {
  const normalized = source.trim().toLowerCase()
  if (!normalized || normalized.length > 60) return false
  const updated = await prisma.user.updateMany({
    where: { id: userId, acquisitionSource: null },
    data: { acquisitionSource: normalized, acquisitionSourceAt: now },
  })
  return updated.count > 0
}
