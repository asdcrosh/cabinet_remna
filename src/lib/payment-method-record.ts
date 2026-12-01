import { logError } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import type { YooPayment } from '@/lib/yookassa'

// Фактический способ оплаты по данным провайдера. В `yookassaPaymentMethodType` лежит выбор клиента, здесь — результат.
export async function recordProviderPaymentMethod(localPaymentId: string, providerPayment: YooPayment): Promise<boolean> {
  const method = providerPayment.payment_method
  if (!method?.type) return false
  try {
    await prisma.payment.update({
      where: { id: localPaymentId },
      data: { providerPaymentMethodType: method.type, providerPaymentMethodSaved: method.saved === true },
    })
    return true
  } catch (error) {
    logError('payment.provider_method_record_failed', error, { paymentId: localPaymentId })
    return false
  }
}
