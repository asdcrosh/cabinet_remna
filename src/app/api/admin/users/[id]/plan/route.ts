import { jsonResponse } from '@/lib/json-response'
import { z } from 'zod'
import { prisma } from '@/lib/prisma'
import { requireAdmin, withAuth } from '@/lib/auth/guard'
import { ensureRemnawaveSubscription } from '@/lib/subscription'
import { writeAuditLog } from '@/lib/audit-log'
import { logError } from '@/lib/logger'
import { RemnawaveError } from '@/lib/remnawave'
import { terminateUserSubscription } from '@/lib/subscription-termination'
import { buildServerErrorDiagnostics } from '@/lib/error-diagnostics'
import { refreshAutoRenewalSchedule } from '@/lib/auto-renewal'
import { withDistributedLock } from '@/lib/distributed-lock'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const schema = z.object({
  planId: z.string().min(1),
  mode: z.enum(['REPLACE', 'EXTEND']).default('REPLACE'),
  deviceLimit: z.number().int().min(1).max(100).optional(),
})

export const POST = withAuth(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const session = await requireAdmin()
  const { id } = await params
  const body = await req.json().catch(() => null)
  const parsed = schema.safeParse(body)
  if (!parsed.success) {
    const invalidLimit = parsed.error.issues.some((issue) => issue.path[0] === 'deviceLimit')
    return jsonResponse({
      error: invalidLimit ? 'Укажите целое количество устройств от 1 до 100' : 'Выберите тариф и способ начисления',
    }, { status: 400 })
  }
  const { planId, mode, deviceLimit } = parsed.data

  const [actor, user, plan] = await Promise.all([
    prisma.user.findUnique({ where: { id: session.uid }, select: { role: true } }),
    prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, role: true },
    }),
    prisma.plan.findUnique({ where: { id: planId } }),
  ])

  if (!actor || !user) {
    return jsonResponse({ error: 'Пользователь не найден' }, { status: 404 })
  }
  if (!plan) {
    return jsonResponse({ error: 'Тариф не найден' }, { status: 404 })
  }
  if (user.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
    return jsonResponse({ error: 'Изменять главного администратора нельзя' }, { status: 403 })
  }
  if (plan.unlimitedDevices && deviceLimit != null) {
    return jsonResponse({ error: 'В тарифе уже включён безлимит устройств' }, { status: 422 })
  }

  const grant = await withDistributedLock(`payment-provisioning:${user.id}`, async () => {
    const { subscription, remnawaveUser } = await ensureRemnawaveSubscription({
      userId: user.id,
      email: user.email,
      periodMode: mode,
      deviceLimitOverride: deviceLimit,
      plan,
    })

    const autoRenewalStatus = await refreshAutoRenewalSchedule(user.id).catch((error) => {
      logError('admin.subscription_auto_renewal_refresh_failed', error, { userId: user.id })
      return 'UNCHECKED' as const
    })

    await writeAuditLog({
      actorId: session.uid,
      targetId: user.id,
      action: 'ADMIN_PLAN_ASSIGNED',
      message: mode === 'REPLACE' ? 'Администратор назначил тариф' : 'Администратор продлил тариф',
      metadata: {
        planId: plan.id,
        planName: plan.name,
        mode,
        subscriptionId: subscription.id,
        expireAt: subscription.expireAt.toISOString(),
        deviceLimit: subscription.deviceLimit,
        externalSquadUuid: remnawaveUser?.externalSquadUuid ?? null,
      },
      request: req,
    })

    return { subscription, autoRenewalStatus }
  }, { timeoutMs: 120_000 })
  if (!grant.acquired) {
    return jsonResponse({ error: 'Подписка уже обновляется. Попробуйте ещё раз.' }, { status: 409 })
  }

  const { subscription, autoRenewalStatus } = grant.value
  return jsonResponse({
    subscription: {
      id: subscription.id,
      planId: subscription.planId,
      expireAt: subscription.expireAt.toISOString(),
      status: subscription.status,
      deviceLimit: subscription.deviceLimit,
    },
    autoRenewalStatus: autoRenewalStatus ?? null,
  })
})

export const DELETE = withAuth(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const session = await requireAdmin()
  const { id } = await params
  const [actor, user] = await Promise.all([
    prisma.user.findUnique({ where: { id: session.uid }, select: { role: true } }),
    prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, role: true, remnawaveId: true, remnawaveUuid: true },
    }),
  ])
  if (!actor || !user) {
    return jsonResponse({ error: 'Пользователь не найден' }, { status: 404 })
  }
  if (user.role === 'SUPER_ADMIN' && actor.role !== 'SUPER_ADMIN') {
    return jsonResponse({ error: 'Изменять главного администратора нельзя' }, { status: 403 })
  }

  try {
    const result = await terminateUserSubscription({
      userId: user.id,
      source: 'ADMIN_REQUEST',
    })
    if (!result.hadSubscription) {
      return jsonResponse({ error: 'Активная подписка не найдена' }, { status: 404 })
    }
  } catch (error) {
    if (error instanceof RemnawaveError) {
      logError('admin.subscription_disable_failed', error, {
        userId: user.id,
        remnawaveId: user.remnawaveId,
        remnawaveUuid: user.remnawaveUuid,
        status: error.status,
      })
      return jsonResponse(
        {
          error: 'Не удалось отключить подписку в Remnawave. Повторите позже.',
          details: buildServerErrorDiagnostics(error),
        },
        { status: 502 }
      )
    }
    throw error
  }

  await writeAuditLog({
    actorId: session.uid,
    targetId: user.id,
    action: 'ADMIN_SUBSCRIPTION_DISABLED',
    message: 'Администратор отключил подписку пользователя',
    metadata: {
      email: user.email,
      remnawaveId: user.remnawaveId,
      remnawaveUuid: user.remnawaveUuid,
    },
    request: req,
  })

  return jsonResponse({ ok: true })
})
