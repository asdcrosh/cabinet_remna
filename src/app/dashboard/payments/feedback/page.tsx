import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getCurrentUser } from '@/lib/auth/cookies'
import { abandonReasonReply, parseAbandonReasonCode } from '@/lib/abandoned-checkout'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Оплата' }

type SearchParams = Promise<{ payment?: string; reason?: string }>

// Ссылка приходит из письма об отменённой оплате. Причина записывается при открытии страницы:
// ссылка личная, а запись идемпотентна (повторное открытие перезаписывает ту же причину).
export default async function PaymentFeedbackPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams
  const paymentId = params.payment?.trim().slice(0, 100) ?? ''
  const code = params.reason?.trim().slice(0, 20) ?? ''

  const session = await getCurrentUser()
  if (!session) {
    const next = `/dashboard/payments/feedback?payment=${encodeURIComponent(paymentId)}&reason=${encodeURIComponent(code)}`
    redirect(`/login?next=${encodeURIComponent(next)}`)
  }

  const reason = parseAbandonReasonCode(code)
  const reply = reason && paymentId ? await abandonReasonReply({ userId: session.uid, paymentId, reason }) : null

  let text = 'Заказ не найден'
  const links: Array<{ href: string; label: string }> = []
  if (reply?.ok) {
    text = reply.text
    if (reply.cheapest) {
      links.push({ href: `/dashboard/plans?plan=${encodeURIComponent(reply.cheapest.planId)}&checkout=1`, label: `💳 Оформить «${reply.cheapest.name}»` })
    }
    if (reason === 'EXPENSIVE') links.push({ href: '/dashboard/plans', label: '💎 Все тарифы' })
    if (reason === 'NO_METHOD') links.push({ href: '/dashboard/support', label: '🛟 Написать в поддержку' })
    if (reply.ticketId) links.push({ href: `/dashboard/support?ticket=${encodeURIComponent(reply.ticketId)}`, label: '🛟 Открыть обращение' })
  } else {
    links.push({ href: '/dashboard/plans', label: '💎 Тарифы' })
  }

  return (
    <div className="mx-auto max-w-xl space-y-4 py-8">
      <h1 className="text-xl font-semibold">Оплата</h1>
      <p className="text-slate-700 dark:text-slate-200">{text}</p>
      <div className="flex flex-wrap gap-2">
        {links.map((link) => (
          <Link
            key={link.href}
            href={link.href}
            className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700"
          >
            {link.label}
          </Link>
        ))}
      </div>
    </div>
  )
}
