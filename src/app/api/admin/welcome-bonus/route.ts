import { jsonResponse } from '@/lib/json-response'
import { WelcomeBonusType } from '@prisma/client'
import { requireAdmin, withAuth } from '@/lib/auth/guard'
import { prisma } from '@/lib/prisma'
import { writeAuditLog } from '@/lib/audit-log'

export const PATCH = withAuth(async (req: Request) => {
  const session = await requireAdmin()
  const body = await req.json().catch(() => null)
  const parsed = await parseWelcomeBonusInput(body)
  if ('error' in parsed) return jsonResponse({ error: parsed.error }, { status: 422 })

  const setting = await prisma.welcomeBonusSetting.upsert({
    where: { id: 'default' },
    create: { id: 'default', ...parsed.data },
    update: parsed.data,
  })

  await writeAuditLog({
    actorId: session.uid,
    action: 'PERSONAL_OFFER_UPDATED',
    message: 'Обновлён приветственный бонус',
    metadata: { setting },
    request: req,
  })

  return jsonResponse({ setting })
})

async function parseWelcomeBonusInput(body: any):
  Promise<
    | {
        data: {
          enabled: boolean
          type: WelcomeBonusType
          trialEnabled: boolean
          trialPlanId: string | null
          bonusAttemptsEnabled: boolean
          bonusAttempts: number
          promoCodeEnabled: boolean
          promoCodeId: string | null
          trialEndDiscountPercent?: number
          trialEndDiscountHours?: number
        }
      }
    | { error: string }
  > {
  const enabled = Boolean(body?.enabled)
  const trialEnabled = Boolean(body?.trialEnabled)
  const bonusAttemptsEnabled = Boolean(body?.bonusAttemptsEnabled)
  const promoCodeEnabled = Boolean(body?.promoCodeEnabled)
  const trialPlanId = normalizeNullableText(body?.trialPlanId, 80)
  const promoCodeId = normalizeNullableText(body?.promoCodeId, 80)
  const bonusAttempts = Number(body?.bonusAttempts)
  const type: WelcomeBonusType = !enabled
    ? 'NONE'
    : trialEnabled
      ? 'TRIAL_PLAN'
      : promoCodeEnabled
        ? 'PROMO_CODE'
        : bonusAttemptsEnabled
          ? 'BONUS_BOX_ATTEMPTS'
          : 'NONE'

  if (enabled && !trialEnabled && !bonusAttemptsEnabled && !promoCodeEnabled) {
    return { error: 'Включите хотя бы один вариант приветственного бонуса' }
  }
  if (enabled && trialEnabled && !trialPlanId) return { error: 'Выберите пробный тариф' }
  if (enabled && promoCodeEnabled && !promoCodeId) return { error: 'Выберите промокод' }
  if (enabled && bonusAttemptsEnabled && (!Number.isFinite(bonusAttempts) || bonusAttempts < 1)) {
    return { error: 'Укажите количество прокруток' }
  }

  // Скидка после пробного не зависит от включения бонуса; без поля значение не меняем.
  const trialEndDiscountPercent = parseOptionalInt(body?.trialEndDiscountPercent, 0, 90)
  if (trialEndDiscountPercent === 'invalid') return { error: 'Скидка после пробного: от 0 до 90%' }
  const trialEndDiscountHours = parseOptionalInt(body?.trialEndDiscountHours, 1, 720)
  if (trialEndDiscountHours === 'invalid') return { error: 'Срок скидки: от 1 до 720 часов' }

  if (trialPlanId) {
    const plan = await prisma.plan.findFirst({
      where: { id: trialPlanId, isActive: true, isPromo: true },
      select: { id: true },
    })
    if (!plan) return { error: 'Пробный тариф не найден или отключён' }
  }

  if (promoCodeId) {
    const promoCode = await prisma.promoCode.findFirst({
      where: { id: promoCodeId, isActive: true, bonusBoxOpenings: { none: {} } },
      select: { id: true },
    })
    if (!promoCode) return { error: 'Выберите активный промокод, созданный вручную' }
  }

  return {
    data: {
      enabled,
      type,
      trialEnabled: enabled && trialEnabled,
      trialPlanId: enabled && trialEnabled ? trialPlanId : null,
      bonusAttemptsEnabled: enabled && bonusAttemptsEnabled,
      bonusAttempts: enabled && bonusAttemptsEnabled
        ? Math.max(1, Math.min(50, Math.floor(bonusAttempts)))
        : 0,
      promoCodeEnabled: enabled && promoCodeEnabled,
      promoCodeId: enabled && promoCodeEnabled ? promoCodeId : null,
      ...(trialEndDiscountPercent === undefined ? {} : { trialEndDiscountPercent }),
      ...(trialEndDiscountHours === undefined ? {} : { trialEndDiscountHours }),
    },
  }
}

function parseOptionalInt(value: unknown, min: number, max: number): number | undefined | 'invalid' {
  if (value === undefined) return undefined
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  if (!Number.isInteger(number) || number < min || number > max) return 'invalid'
  return number
}

function normalizeNullableText(value: unknown, max: number) {
  const text = typeof value === 'string' ? value.trim().slice(0, max) : ''
  return text || null
}
