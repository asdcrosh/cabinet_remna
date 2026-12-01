import { jsonResponse } from '@/lib/json-response'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { requireAdmin, withAuth } from '@/lib/auth/guard'
import { getPayingStatus } from '@/lib/paying-user'
import { writeAuditLog } from '@/lib/audit-log'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({
  accessType: z.enum(['PAID', 'FREE', 'TEST']),
  // Поле не передано — значение в подписке не меняется; null — очистить.
  accessReason: z.string().trim().max(200).nullable().optional(),
  accessUntil: z.string().min(1).nullable().optional(),
})

export const PATCH = withAuth(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const session = await requireAdmin()
  const { id } = await params
  const parsed = schema.safeParse(await req.json().catch(() => null))
  if (!parsed.success) {
    return jsonResponse({ error: 'Проверьте тип доступа и причину' }, { status: 400 })
  }
  const { accessType, accessReason } = parsed.data
  const accessUntil = parsed.data.accessUntil == null ? parsed.data.accessUntil : new Date(parsed.data.accessUntil)
  if (accessUntil && Number.isNaN(accessUntil.getTime())) {
    return jsonResponse({ error: 'Некорректная дата «До»' }, { status: 400 })
  }

  const [actor, user] = await Promise.all([
    prisma.user.findUnique({ where: { id: session.uid }, select: { role: true } }),
    prisma.user.findUnique({ where: { id }, select: { id: true, role: true } }),
  ])
  if (!actor || !user) {
    return jsonResponse({ error: 'Пользователь не найден' }, { status: 404 })
  }
  if (user.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
    return jsonResponse({ error: 'Изменять главного администратора нельзя' }, { status: 403 })
  }

  const status = await getPayingStatus(user.id)
  if (!status.subscriptionId) {
    return jsonResponse({ error: 'Нет активной подписки' }, { status: 404 })
  }

  await prisma.subscription.update({
    where: { id: status.subscriptionId },
    data: {
      accessType,
      ...(accessReason !== undefined ? { accessReason: accessReason || null } : {}),
      ...(accessUntil !== undefined ? { accessUntil } : {}),
    },
  })

  await writeAuditLog({
    actorId: session.uid,
    targetId: user.id,
    action: 'ADMIN_ACCESS_TYPE_CHANGED',
    message: 'Администратор изменил тип доступа подписки',
    metadata: {
      subscriptionId: status.subscriptionId,
      from: status.accessType,
      to: accessType,
      reason: accessReason === undefined ? undefined : accessReason || null,
      until: accessUntil === undefined ? undefined : accessUntil?.toISOString() ?? null,
    },
    request: req,
  })

  return jsonResponse({ ok: true, accessType })
})
