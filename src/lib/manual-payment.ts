import type { Plan, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { buildPlanPurchaseSnapshot } from '@/lib/plan-purchase'

export type ManualPaymentMethod = 'TRANSFER' | 'CASH' | 'OTHER'

const PROVIDER_STATUS: Record<ManualPaymentMethod, string> = {
  TRANSFER: 'manual_transfer',
  CASH: 'manual_cash',
  OTHER: 'manual_other',
}

export function validateManualPayment(
  input: { amountKopecks: number; paidAt: Date },
  now: Date = new Date()
): string | null {
  if (!Number.isFinite(input.amountKopecks) || input.amountKopecks < 100) {
    return 'Сумма должна быть не меньше 1 ₽'
  }
  if (Number.isNaN(input.paidAt.getTime())) return 'Некорректная дата оплаты'
  if (input.paidAt.getTime() > now.getTime()) return 'Дата оплаты не может быть в будущем'
  return null
}

function buildManualSnapshot(plan: Plan, deviceLimit: number) {
  // Админ может выдать больше устройств, чем разрешает тариф для покупки, поэтому цену считаем вручную.
  const extraDeviceCount = Math.max(0, deviceLimit - plan.deviceLimit)
  const extraDeviceAmountKopecks = extraDeviceCount * plan.extraDevicePriceKopecks
  return buildPlanPurchaseSnapshot(plan, {
    baseDeviceLimit: plan.deviceLimit,
    maxDeviceLimit: Math.max(plan.maxDeviceLimit, deviceLimit),
    selectedDeviceLimit: deviceLimit,
    extraDeviceCount,
    extraDeviceAmountKopecks,
    originalAmountKopecks: plan.priceKopecks + extraDeviceAmountKopecks,
  }) as unknown as Prisma.InputJsonValue
}

// Платёж создаётся без subscriptionProvisionedAt: срок начислит ensureRemnawaveSubscription.
export async function createManualPaymentRecord(input: {
  userId: string
  plan: Plan
  deviceLimit: number
  amountKopecks: number
  method: ManualPaymentMethod
  paidAt: Date
}): Promise<{ paymentId: string }> {
  const { plan } = input
  const payment = await prisma.payment.create({
    data: {
      userId: input.userId,
      planId: plan.id,
      amountKopecks: input.amountKopecks,
      originalAmountKopecks: input.amountKopecks,
      deviceLimit: input.deviceLimit,
      planSnapshot: buildManualSnapshot(plan, input.deviceLimit),
      provider: 'LOCAL',
      status: 'SUCCEEDED',
      paidAt: input.paidAt,
      providerStatus: PROVIDER_STATUS[input.method],
      purchaseChannel: 'ADMIN',
    },
    select: { id: true },
  })
  return { paymentId: payment.id }
}

// Фактический лимит мог остаться прежним (EXTEND без override): платёж не должен с ним расходиться.
export async function alignManualPaymentDeviceLimit(paymentId: string, plan: Plan, deviceLimit: number) {
  await prisma.payment.update({
    where: { id: paymentId },
    data: { deviceLimit, planSnapshot: buildManualSnapshot(plan, deviceLimit) },
  })
}

// Выдача не удалась: платёж нельзя оставлять SUCCEEDED, иначе его подхватит воркер.
export async function cancelManualPayment(paymentId: string, error: unknown) {
  await prisma.payment.update({
    where: { id: paymentId },
    data: {
      status: 'CANCELED',
      providerStatus: 'manual_provisioning_failed',
      provisioningError: (error instanceof Error ? error.message : String(error)).slice(0, 500),
    },
  })
}
