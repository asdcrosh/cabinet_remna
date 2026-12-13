import { z } from 'zod'
import { cancelPendingPaymentByAdmin } from '@/lib/admin-payment-cancel'
import { requireAdmin, withAuth } from '@/lib/auth/guard'
import { jsonResponse } from '@/lib/json-response'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const cancelSchema = z.object({
  reason: z.string().trim().max(300).optional(),
  notifyUser: z.boolean().optional(),
  forceLocal: z.boolean().optional(),
})

export const POST = withAuth(async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
  const session = await requireAdmin()
  const { id } = await params
  const parsed = cancelSchema.safeParse(await req.json().catch(() => ({})))
  if (!parsed.success) {
    return jsonResponse({ error: 'Проверьте параметры отмены' }, { status: 400 })
  }

  const result = await cancelPendingPaymentByAdmin({
    paymentId: id,
    actorId: session.uid,
    reason: parsed.data.reason,
    notifyUser: parsed.data.notifyUser,
    forceLocal: parsed.data.forceLocal,
    request: req,
  })

  if (!result.ok) {
    return jsonResponse({ error: result.error, code: result.code }, { status: result.status })
  }

  return jsonResponse({
    ok: true,
    paymentId: result.paymentId,
    status: result.status,
    providerCanceled: result.providerCanceled,
    warning: result.warning,
  })
})
