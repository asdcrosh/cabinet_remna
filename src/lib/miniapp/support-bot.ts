import { prisma } from '@/lib/prisma'
import { rateLimitKey } from '@/lib/rate-limit'
import { supportCategories, supportCategorySubject, type SupportCategoryValue } from '@/lib/support'
import { createAdminNotification } from '@/lib/admin-notifications'
import { buildAdminSupportTelegramText } from '@/lib/admin-telegram-notifications'
import { notifySupportReply } from '@/lib/notifications'
import { writeAuditLog } from '@/lib/audit-log'
import { syncAdminTicketsQueues, syncSupportThreadViews } from './support-sync'

export type BotSupportResult = { ok: true; ticketId?: string } | { ok: false; error: string }

// Вложение, уже проверенное buildSupportAttachment (лимит, тип, сигнатура).
export type BotSupportAttachment = { fileName: string; mimeType: string; sizeBytes: number; data: Buffer }

const categoryValues = new Set<string>(supportCategories.map(category => category.value))
export function isSupportCategory(value: string): value is SupportCategoryValue {
  return categoryValues.has(value)
}

// Обращения из бота проходят через те же таблицы и уведомления, что и из кабинета:
// диалог виден в обоих местах сразу.
export async function createTicketFromBot(userId: string, category: SupportCategoryValue, message: string, attachment?: BotSupportAttachment | null,
  options?: { skipRateLimit?: boolean }): Promise<BotSupportResult> {
  const text = message.trim()
  if (text.length < 5) return { ok: false, error: 'Напишите чуть подробнее — от 5 символов.' }
  if (text.length > 3000) return { ok: false, error: 'Сообщение слишком длинное. Сократите до 3000 символов.' }
  // Системные обращения (например, из «Что помешало?») не должны упираться в лимит ручных.
  if (!options?.skipRateLimit) {
    const limited = await rateLimitKey(`bot-support:create:${userId}`, 5, 10 * 60 * 1000)
    if (!limited.ok) return { ok: false, error: 'Слишком много обращений. Попробуйте позже.' }
  }

  const ticket = await prisma.supportTicket.create({
    data: {
      userId,
      subject: supportCategorySubject(category),
      category,
      status: 'WAITING_ADMIN',
      adminUnreadCount: 1,
      messages: { create: {
        senderId: userId,
        senderRole: 'USER',
        body: text,
        ...(attachment ? { attachments: { create: attachment } } : {}),
      } },
    },
    select: { id: true, subject: true },
  })
  await notifyAdmins(userId, 'ticket', ticket.id, ticket.subject, text)
  await syncAdminTicketsQueues('🆕 Новое обращение в очереди.')
  return { ok: true, ticketId: ticket.id }
}

export async function replyToTicketFromBot(userId: string, ticketId: string, message: string, attachment?: BotSupportAttachment | null): Promise<BotSupportResult> {
  const text = message.trim()
  if (!text) return { ok: false, error: 'Напишите сообщение перед отправкой.' }
  if (text.length > 3000) return { ok: false, error: 'Сообщение слишком длинное. Сократите до 3000 символов.' }
  const limited = await rateLimitKey(`bot-support:message:${userId}`, 20, 10 * 60 * 1000)
  if (!limited.ok) return { ok: false, error: 'Слишком много сообщений. Попробуйте позже.' }

  const ticket = await prisma.supportTicket.findFirst({ where: { id: ticketId, userId }, select: { id: true, subject: true, status: true } })
  if (!ticket) return { ok: false, error: 'Обращение не найдено.' }
  if (ticket.status === 'CLOSED') return { ok: false, error: 'Обращение уже закрыто. Создайте новое.' }

  const created = await prisma.$transaction(async tx => {
    const message = await tx.supportMessage.create({
      data: {
        ticketId: ticket.id,
        senderId: userId,
        senderRole: 'USER',
        body: text,
        ...(attachment ? { attachments: { create: attachment } } : {}),
      },
      select: { id: true, createdAt: true },
    })
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: { status: 'WAITING_ADMIN', adminUnreadCount: { increment: 1 }, lastMessageAt: message.createdAt },
    })
    return message
  })
  await notifyAdmins(userId, 'message', ticket.id, ticket.subject, text, created.id)
  // Открытое окно переписки и очередь у администратора обновляются на месте.
  await syncSupportThreadViews(ticket.id, { admin: true, adminNotice: '💬 Новое сообщение от пользователя.' })
  await syncAdminTicketsQueues()
  return { ok: true }
}

export async function closeTicketFromBot(userId: string, ticketId: string): Promise<BotSupportResult> {
  const ticket = await prisma.supportTicket.findFirst({ where: { id: ticketId, userId }, select: { id: true, status: true } })
  if (!ticket) return { ok: false, error: 'Обращение не найдено.' }
  if (ticket.status === 'CLOSED') return { ok: true }
  await prisma.supportTicket.update({ where: { id: ticket.id }, data: { status: 'CLOSED', closedAt: new Date() } })
  await syncSupportThreadViews(ticketId, { admin: true, adminNotice: '✅ Пользователь закрыл обращение.' })
  await syncAdminTicketsQueues()
  return { ok: true }
}

// Ответ администратора из бота: то же сообщение, что отправляет панель
// кабинета — пользователь получает его в бот и в переписку кабинета.
export async function replyToTicketAsAdmin(adminId: string, ticketId: string, message: string, attachment?: BotSupportAttachment | null): Promise<BotSupportResult> {
  const admin = await prisma.user.findUnique({ where: { id: adminId }, select: { role: true } })
  if (!admin || admin.role === 'USER') return { ok: false, error: 'Раздел доступен администраторам.' }
  const text = message.trim()
  if (!text) return { ok: false, error: 'Напишите сообщение перед отправкой.' }
  if (text.length > 3000) return { ok: false, error: 'Сообщение слишком длинное. Сократите до 3000 символов.' }
  const limited = await rateLimitKey(`bot-support:admin:${adminId}`, 40, 10 * 60 * 1000)
  if (!limited.ok) return { ok: false, error: 'Слишком много сообщений. Попробуйте позже.' }

  const ticket = await prisma.supportTicket.findUnique({ where: { id: ticketId }, select: { id: true, userId: true, status: true, assigneeId: true } })
  if (!ticket) return { ok: false, error: 'Обращение не найдено.' }
  if (ticket.status === 'CLOSED') return { ok: false, error: 'Обращение уже закрыто.' }

  const created = await prisma.$transaction(async tx => {
    const message = await tx.supportMessage.create({
      data: {
        ticketId: ticket.id,
        senderId: adminId,
        senderRole: 'ADMIN',
        body: text,
        ...(attachment ? { attachments: { create: attachment } } : {}),
      },
      select: { id: true, createdAt: true },
    })
    await tx.supportTicket.update({
      where: { id: ticket.id },
      data: {
        status: 'WAITING_USER',
        userUnreadCount: { increment: 1 },
        adminUnreadCount: 0,
        lastMessageAt: message.createdAt,
        ...(!ticket.assigneeId ? { assigneeId: adminId, assignedAt: message.createdAt } : {}),
      },
    })
    return message
  })
  await notifySupportReply({ ticketId: ticket.id, messageId: created.id })
  await writeAuditLog({
    actorId: adminId,
    targetId: ticket.userId,
    action: 'ADMIN_SUPPORT_UPDATED',
    message: 'Администратор ответил в обращении из бота',
    metadata: { ticketId: ticket.id, messageId: created.id, fromStatus: ticket.status, toStatus: 'WAITING_USER' },
  })
  await syncAdminTicketsQueues()
  return { ok: true }
}

// Оценка закрытого обращения пользователем: один раз, 👍 = 5, 👎 = 1.
export async function rateTicketFromBot(userId: string, ticketId: string, rating: 'up' | 'down'): Promise<BotSupportResult> {
  const ticket = await prisma.supportTicket.findFirst({
    where: { id: ticketId, userId },
    select: { id: true, status: true, satisfactionRating: true },
  })
  if (!ticket) return { ok: false, error: 'Обращение не найдено.' }
  if (ticket.status !== 'CLOSED') return { ok: false, error: 'Оценить можно только закрытое обращение.' }
  if (ticket.satisfactionRating != null) return { ok: false, error: 'Оценка уже сохранена. Спасибо!' }
  await prisma.supportTicket.update({
    where: { id: ticket.id },
    data: { satisfactionRating: rating === 'up' ? 5 : 1, ratedAt: new Date() },
  })
  // Оценка сразу видна администратору в окне треда.
  await syncSupportThreadViews(ticket.id, { admin: true })
  return { ok: true, ticketId: ticket.id }
}

// Назначение исполнителя обращения из бота.
export async function assignTicketAsAdmin(adminId: string, ticketId: string, assigneeId: string): Promise<BotSupportResult> {
  const admin = await prisma.user.findUnique({ where: { id: adminId }, select: { role: true } })
  if (!admin || admin.role === 'USER') return { ok: false, error: 'Раздел доступен администраторам.' }
  const ticket = await prisma.supportTicket.findUnique({ where: { id: ticketId }, select: { id: true, userId: true, status: true } })
  if (!ticket) return { ok: false, error: 'Обращение не найдено.' }
  if (ticket.status === 'CLOSED') return { ok: false, error: 'Обращение уже закрыто.' }
  const assignee = await prisma.user.findUnique({ where: { id: assigneeId }, select: { id: true, role: true } })
  if (!assignee || assignee.role === 'USER') return { ok: false, error: 'Администратор не найден.' }
  await prisma.supportTicket.update({ where: { id: ticket.id }, data: { assigneeId: assignee.id, assignedAt: new Date() } })
  await writeAuditLog({
    actorId: adminId,
    targetId: ticket.userId,
    action: 'ADMIN_SUPPORT_UPDATED',
    message: 'Администратор назначил исполнителя обращения из бота',
    metadata: { ticketId: ticket.id, assigneeId: assignee.id },
  })
  await syncSupportThreadViews(ticket.id, { admin: true })
  return { ok: true, ticketId: ticket.id }
}

// Внутренняя заметка к обращению из бота: видна только команде в кабинете.
export async function addTicketNoteAsAdmin(adminId: string, ticketId: string, note: string): Promise<BotSupportResult> {
  const admin = await prisma.user.findUnique({ where: { id: adminId }, select: { role: true } })
  if (!admin || admin.role === 'USER') return { ok: false, error: 'Раздел доступен администраторам.' }
  const text = note.trim()
  if (!text) return { ok: false, error: 'Напишите текст заметки.' }
  if (text.length > 1000) return { ok: false, error: 'Заметка слишком длинная. Сократите до 1000 символов.' }
  const ticket = await prisma.supportTicket.findUnique({ where: { id: ticketId }, select: { id: true, userId: true } })
  if (!ticket) return { ok: false, error: 'Обращение не найдено.' }
  await prisma.supportInternalNote.create({ data: { ticketId: ticket.id, authorId: adminId, body: text } })
  await writeAuditLog({
    actorId: adminId,
    targetId: ticket.userId,
    action: 'ADMIN_SUPPORT_UPDATED',
    message: 'Администратор добавил внутреннюю заметку из бота',
    metadata: { ticketId: ticket.id },
  })
  return { ok: true, ticketId: ticket.id }
}

export async function closeTicketAsAdmin(adminId: string, ticketId: string): Promise<BotSupportResult> {
  const admin = await prisma.user.findUnique({ where: { id: adminId }, select: { role: true } })
  if (!admin || admin.role === 'USER') return { ok: false, error: 'Раздел доступен администраторам.' }
  const ticket = await prisma.supportTicket.findUnique({ where: { id: ticketId }, select: { id: true, userId: true, status: true } })
  if (!ticket) return { ok: false, error: 'Обращение не найдено.' }
  if (ticket.status !== 'CLOSED') {
    await prisma.supportTicket.update({ where: { id: ticket.id }, data: { status: 'CLOSED', closedAt: new Date() } })
    await writeAuditLog({
      actorId: adminId,
      targetId: ticket.userId,
      action: 'ADMIN_SUPPORT_UPDATED',
      message: 'Администратор закрыл обращение из бота',
      metadata: { ticketId: ticket.id, fromStatus: ticket.status, toStatus: 'CLOSED' },
    })
    // Окно переписки у пользователя сразу показывает «Закрыто».
    await syncSupportThreadViews(ticketId, { user: true })
    await syncAdminTicketsQueues()
  }
  return { ok: true }
}

async function notifyAdmins(userId: string, kind: 'ticket' | 'message', ticketId: string, subject: string, text: string, messageId?: string) {
  const customer = await prisma.user.findUnique({
    where: { id: userId },
    select: { name: true, email: true, telegramUsername: true },
  })
  // Deep link в миниапп-бота: уведомление открывает тред прямо в чате бота.
  const miniAppBot = process.env.TELEGRAM_MINIAPP_ENABLED === 'true'
    ? process.env.TELEGRAM_MINIAPP_BOT_USERNAME?.trim().replace(/^@/, '')
    : null
  await createAdminNotification({
    type: 'support',
    severity: 'INFO',
    dedupeKey: kind === 'ticket' ? `admin:support-ticket:${ticketId}` : `admin:support-message:${messageId}`,
    title: kind === 'ticket' ? 'Новое обращение в поддержку' : 'Новое сообщение в поддержку',
    body: `${subject}: ${text.slice(0, 180)}`,
    entityType: 'supportTicket',
    entityId: ticketId,
    actionHref: '/dashboard/admin/support',
    actionLabel: 'Открыть поддержку',
    ...(customer
      ? {
          telegram: {
            text: buildAdminSupportTelegramText({
              kind,
              subject,
              message: text,
              customerName: customer.name,
              customerEmail: customer.email,
              telegramUsername: customer.telegramUsername,
            }),
            actionHref: `/dashboard/admin/support?q=${encodeURIComponent(ticketId)}`,
            actionLabel: 'Открыть и ответить',
            ...(miniAppBot
              ? { actionHref2: `https://t.me/${miniAppBot}?start=admt_${ticketId}`, actionLabel2: '💬 Открыть в боте' }
              : {}),
          },
        }
      : {}),
  })
}
