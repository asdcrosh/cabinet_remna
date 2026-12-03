import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ getCurrentUser: vi.fn(), reply: vi.fn(), redirect: vi.fn() }))

vi.mock('next/navigation', () => ({
  redirect: (url: string) => { mocks.redirect(url); throw new Error(`REDIRECT:${url}`) },
}))
vi.mock('@/lib/auth/cookies', () => ({ getCurrentUser: mocks.getCurrentUser }))
vi.mock('@/lib/abandoned-checkout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/abandoned-checkout')>()),
  abandonReasonReply: mocks.reply,
}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/app-url', () => ({ getAppUrl: () => 'https://app.test' }))
vi.mock('@/lib/miniapp/config', () => ({ miniAppUrl: () => 'https://app.test/miniapp' }))

import FeedbackPage from './page'

// Собирает текст и href из дерева React-элементов (JSON.stringify на них зацикливается).
function flatten(node: unknown): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(flatten).join(' ')
  const props = (node as { props?: Record<string, unknown> }).props ?? {}
  return `${typeof props.href === 'string' ? props.href : ''} ${flatten(props.children)}`
}

const run = (searchParams: Record<string, string>) => FeedbackPage({ searchParams: Promise.resolve(searchParams) })

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getCurrentUser.mockResolvedValue({ uid: 'u1' })
})

describe('payment feedback page', () => {
  it('redirects to login with the return path when signed out', async () => {
    mocks.getCurrentUser.mockResolvedValue(null)
    await expect(run({ payment: 'pay-1', reason: 'exp' })).rejects.toThrow('REDIRECT:/login?next=')
    expect(mocks.redirect).toHaveBeenCalledWith(`/login?next=${encodeURIComponent('/dashboard/payments/feedback?payment=pay-1&reason=exp')}`)
    expect(mocks.reply).not.toHaveBeenCalled()
  })

  it('records the reason and shows the reply', async () => {
    mocks.reply.mockResolvedValue({ ok: true, text: 'Спасибо, что ответили. Больше не напомним об этом заказе.' })
    const element = await run({ payment: 'pay-1', reason: 'no' })
    expect(mocks.reply).toHaveBeenCalledWith({ userId: 'u1', paymentId: 'pay-1', reason: 'CHANGED_MIND' })
    expect(flatten(element)).toContain('Спасибо, что ответили')
  })

  it('shows not found for an invalid code without writing', async () => {
    const element = await run({ payment: 'pay-1', reason: 'zzz' })
    expect(mocks.reply).not.toHaveBeenCalled()
    expect(flatten(element)).toContain('Заказ не найден')
  })

  it('shows not found when the payment is not the user\'s', async () => {
    mocks.reply.mockResolvedValue({ ok: false, error: 'NOT_FOUND' })
    expect(flatten(await run({ payment: 'pay-x', reason: 'exp' }))).toContain('Заказ не найден')
  })

  it('links to the ticket for a payment error', async () => {
    mocks.reply.mockResolvedValue({ ok: true, text: 'Создали обращение, поддержка ответит здесь.', ticketId: 't1' })
    expect(flatten(await run({ payment: 'pay-1', reason: 'error' }))).toContain('/dashboard/support?ticket=t1')
  })
})
