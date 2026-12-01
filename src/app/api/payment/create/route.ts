import { jsonResponse } from '@/lib/json-response'
import { requireAuth, withAuth } from '@/lib/auth/guard'
import { rateLimit } from '@/lib/rate-limit'
import { withDistributedLock } from '@/lib/distributed-lock'
import { createPaymentForUser } from '@/lib/payment-checkout'
import { isMobileSession } from '@/lib/auth/jwt'

export const runtime = 'nodejs'

export const POST = withAuth(async (req: Request) => {
  const session = await requireAuth()
  const limited = await rateLimit(req, `payment-create:${session.uid}`, 10, 60_000)
  if (!limited.ok) {
    return jsonResponse(
      { error: 'Слишком много попыток оплаты. Попробуйте позже.' },
      { status: 429, headers: { 'Retry-After': String(limited.retryAfter) } }
    )
  }

  const locked = await withDistributedLock(
    `billing-operation:${session.uid}`,
    () => createPaymentForUser(req, session.uid, { mobileApp: isMobileSession(session), channel: isMobileSession(session) ? 'MOBILE_APP' : 'WEB' }),
    { timeoutMs: 30_000 }
  )
  if (!locked.acquired) {
    return jsonResponse(
      { error: 'Другая операция оплаты уже выполняется. Дождитесь её завершения и повторите.' },
      { status: 409 }
    )
  }
  return locked.value
})
