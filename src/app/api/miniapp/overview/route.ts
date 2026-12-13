import { requireAuth, withAuth } from '@/lib/auth/guard'
import { jsonResponse } from '@/lib/json-response'
import { requireMiniApp } from '@/lib/miniapp/config'
import { getMiniAppOverview } from '@/lib/miniapp/overview'
import { telegramRubleMethods, verifyBotCheckoutGrant } from '@/lib/miniapp/ruble-payments'
import { getAvailablePaymentProviders } from '@/lib/payment-providers'
import { refreshUserVpnConnection } from '@/lib/vpn-connection-sync'
import { rateLimit } from '@/lib/rate-limit'

export const dynamic = 'force-dynamic'
export const GET = withAuth(async (req: Request) => {
  requireMiniApp()
  const session = await requireAuth()
  const limit = await rateLimit(req, `miniapp-overview:${session.uid}`, 30, 60_000)
  if (!limit.ok) return jsonResponse({ error: 'Слишком много запросов' }, { status: 429 })
  // Первое подключение подтягиваем из панели в фоне: ответ не ждёт.
  void refreshUserVpnConnection(session.uid).catch(() => {})
  const { searchParams } = new URL(req.url)
  const grant = searchParams.get('botCheckout')
  const planId = searchParams.get('plan')
  const botMethods = session.telegramMiniApp && grant && planId && verifyBotCheckoutGrant(grant, session.uid, planId)
    ? telegramRubleMethods('bot') : []
  const miniAppMethods = session.telegramMiniApp ? telegramRubleMethods('miniapp') : []
  const [overview, availableProviders] = await Promise.all([
    getMiniAppOverview(session.uid),
    getAvailablePaymentProviders(),
  ])
  const yookassaAvailable = (miniAppMethods.length || botMethods.length)
    ? availableProviders.some((provider) => provider.id === 'YOOKASSA')
    : false
  return jsonResponse({
    ...overview,
    sitePaymentAvailable: availableProviders.length > 0,
    rublePaymentMethods: yookassaAvailable ? miniAppMethods : [],
    ...(yookassaAvailable && botMethods.length && planId ? { botCheckout: { planId, methods: botMethods } } : {}),
  }, { headers: { 'Cache-Control': 'private, no-store' } })
})
