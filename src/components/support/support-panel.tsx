'use client'

import {
  FormEvent,
  KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from 'react'
import {
  Archive,
  AlertTriangle,
  ArrowLeft,
  BadgeCheck,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  Clock3,
  CreditCard,
  Gauge,
  Headphones,
  Inbox,
  Lock,
  MonitorSmartphone,
  MessageCircle,
  MessageSquarePlus,
  PanelRight,
  Paperclip,
  FileText,
  RadioTower,
  RotateCcw,
  Send,
  Search,
  Settings2,
  Smile,
  Sparkles,
  StickyNote,
  Timer,
  UserRound,
  UsersRound,
  Wifi,
  X,
  XCircle,
} from 'lucide-react'
import { cn } from '@/lib/cn'
import { paymentProviderLabel } from '@/lib/payment-provider-label'
import {
  supportCategories,
  supportCategoryLabel,
  supportStatusLabelForRole,
  type SupportCategoryValue,
} from '@/lib/support'
import { emojiCategories, emojiKeywords, type EmojiCategory } from './support-emojis'
import {
  formatSupportDate,
  formatSupportPrice,
  appendReturnTo,
  buildAdminSupportPath,
  formatSupportTicketAge,
  getSupportDraftKey,
  getSupportSlaState,
  getSupportTicketCursor,
  getUnreadCount,
  insertAtSelection,
  mergeSupportTicket,
  needsCurrentActor,
  readSupportDraft,
  saveSupportDraft,
  type SupportMessage,
  type SupportPanelProps,
  type SupportQueueCounts,
  type SupportStaffMember,
  type SupportTicket,
  type AdminSupportAssigneeScope,
  type TicketFolder,
  type TicketStatus,
} from './support-panel-model'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'

const SUPPORT_LIST_REFRESH_MS = 20_000
const SUPPORT_ACTIVE_TICKET_REFRESH_MS = 5_000

function ticketMatchesFolder(ticket: SupportTicket, folder: TicketFolder, mode: 'user' | 'admin') {
  if (folder === 'closed') return ticket.status === 'CLOSED'
  if (folder === 'need-answer') return needsCurrentActor(ticket, mode)
  if (folder === 'answered') return ticket.status === 'WAITING_USER'
  return ticket.status !== 'CLOSED'
}

function ticketMatchesAssigneeScope(
  ticket: SupportTicket,
  scope: AdminSupportAssigneeScope,
  currentStaffId: string
) {
  if (scope === 'mine') return ticket.assignee?.id === currentStaffId
  if (scope === 'unassigned') return !ticket.assignee
  return true
}

function getLocalFolderCounts(tickets: SupportTicket[], mode: 'user' | 'admin'): SupportQueueCounts {
  return {
    all: tickets.length,
    active: tickets.filter((ticket) => ticket.status !== 'CLOSED').length,
    'need-answer': tickets.filter((ticket) => needsCurrentActor(ticket, mode)).length,
    answered: tickets.filter((ticket) => ticket.status === 'WAITING_USER').length,
    closed: tickets.filter((ticket) => ticket.status === 'CLOSED').length,
  }
}

export function SupportPanel({
  mode,
  initialTickets,
  initialTicketId,
  slaWarningMinutes = 240,
  slaBreachMinutes = 1440,
  adminQuickReplies = [],
  initialTotal = initialTickets.length,
  pageSize = 25,
  initialQuery = '',
  initialFolder = 'active',
  initialCounts,
  initialAssigneeScope = 'all',
  currentStaffId = '',
  staffMembers = [],
  initialCategory = 'connection',
  initialMessage = '',
  initialNewTicketOpen = false,
  userTitle = 'Поддержка',
  onEditQuickReplies,
}: SupportPanelProps) {
  const messagesScrollRef = useRef<HTMLDivElement | null>(null)
  const loadMoreRef = useRef<HTMLDivElement | null>(null)
  const messageInputRef = useRef<HTMLTextAreaElement | null>(null)
  const stickToBottomRef = useRef(true)
  const [tickets, setTickets] = useState(initialTickets)
  const [listLimit, setListLimit] = useState(Math.max(pageSize, initialTickets.length))
  const [listTotal, setListTotal] = useState(initialTotal)
  const [listCursor, setListCursor] = useState(
    initialTickets.length < initialTotal ? getSupportTicketCursor(initialTickets.at(-1)) : null
  )
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false)
  // Пользователь пришёл по ссылке на обращение (уведомление «Ответ поддержки»).
  const requestedUserTicket = mode === 'user' && initialTicketId
    ? initialTickets.find((ticket) => ticket.id === initialTicketId) ?? null
    : null
  const initialActiveTicket = mode === 'admin'
    ? initialTickets.find((ticket) => ticket.id === initialTicketId) ?? (initialTicketId ? null : initialTickets[0] ?? null)
    : requestedUserTicket ?? initialTickets.find((ticket) => ticket.status !== 'CLOSED') ?? null
  const [selectedId, setSelectedId] = useState(mode === 'admin' && initialTicketId ? initialTicketId : initialActiveTicket?.id ?? '')
  const [selectedTicket, setSelectedTicket] = useState<SupportTicket | null>(
    initialActiveTicket
  )
  const [folder, setFolder] = useState<TicketFolder>(mode === 'admin' ? initialFolder : 'active')
  const [assigneeScope, setAssigneeScope] = useState<AdminSupportAssigneeScope>(initialAssigneeScope)
  const [queueCounts, setQueueCounts] = useState(() => initialCounts ?? getLocalFolderCounts(initialTickets, mode))
  const [mobileChatOpen, setMobileChatOpen] = useState(mode === 'user' && (initialNewTicketOpen || Boolean(requestedUserTicket)))
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [message, setMessage] = useState('')
  const [messageFiles, setMessageFiles] = useState<File[]>([])
  const [newMessage, setNewMessage] = useState(initialMessage)
  const [newFiles, setNewFiles] = useState<File[]>([])
  const [newCategory, setNewCategory] = useState<SupportCategoryValue>(initialCategory)
  const [newTicketOpen, setNewTicketOpen] = useState(mode === 'user' && initialNewTicketOpen)
  const [query, setQuery] = useState(initialQuery)
  const [debouncedQuery, setDebouncedQuery] = useState(initialQuery)
  const [error, setError] = useState('')
  const [sendingMessageId, setSendingMessageId] = useState('')
  const [failedSend, setFailedSend] = useState<{
    ticketId: string
    clientMessageId: string
    body: string
  } | null>(null)
  const draftContextRef = useRef<string | null>(null)
  const draftLoadedRef = useRef(false)
  const [isPending, startTransition] = useTransition()
  const [bulkSelectedIds, setBulkSelectedIds] = useState<string[]>([])
  const [bulkAction, setBulkAction] = useState<'assign' | 'close' | null>(null)
  const [bulkAssigneeId, setBulkAssigneeId] = useState(currentStaffId)
  const [bulkPending, setBulkPending] = useState(false)
  const [bulkFeedback, setBulkFeedback] = useState<{ success: number; failed: number } | null>(null)

  const selected = selectedTicket && selectedTicket.id === selectedId
    ? selectedTicket
    : tickets.find((ticket) => ticket.id === selectedId) ?? null

  useEffect(() => {
    const context = selectedId ? getSupportDraftKey(mode, selectedId) : null
    if (draftContextRef.current === context) return
    draftContextRef.current = context
    draftLoadedRef.current = false
    setMessage(context ? readSupportDraft(window.localStorage, context) : '')
    setMessageFiles([])
    setFailedSend(null)
  }, [mode, selectedId])

  useEffect(() => {
    const context = selectedId ? getSupportDraftKey(mode, selectedId) : null
    if (!context || draftContextRef.current !== context) return
    if (!draftLoadedRef.current) {
      draftLoadedRef.current = true
      return
    }
    saveSupportDraft(window.localStorage, context, message)
  }, [message, mode, selectedId])

  const folderCounts = useMemo(
    () => mode === 'admin' ? queueCounts : getLocalFolderCounts(tickets, mode),
    [mode, queueCounts, tickets]
  )

  const filteredTickets = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    return tickets.filter((ticket) => {
      if (!ticketMatchesFolder(ticket, folder, mode)) return false
      if (mode === 'admin') return ticketMatchesAssigneeScope(ticket, assigneeScope, currentStaffId)
      if (!normalizedQuery) return true

      const haystack = [
        ticket.subject,
        supportCategoryLabel(ticket.category),
        ticket.user?.email,
        ticket.user?.name,
        ticket.user?.remnawaveUsername,
        ticket.messages.at(-1)?.body,
      ].filter(Boolean).join(' ').toLowerCase()

      return haystack.includes(normalizedQuery)
    })
  }, [assigneeScope, currentStaffId, folder, mode, query, tickets])

  const unreadTotal = useMemo(() => {
    return tickets.reduce((sum, ticket) => sum + getUnreadCount(ticket, mode), 0)
  }, [mode, tickets])
  const bulkSelectedTickets = useMemo(
    () => tickets.filter((ticket) => bulkSelectedIds.includes(ticket.id)),
    [bulkSelectedIds, tickets]
  )
  const allFilteredSelected = mode === 'admin'
    && filteredTickets.length > 0
    && filteredTickets.every((ticket) => bulkSelectedIds.includes(ticket.id))

  const adminReturnPath = useMemo(() => buildAdminSupportPath({
    folder,
    assigneeScope,
    query: debouncedQuery,
    ticketId: selectedId,
  }), [assigneeScope, debouncedQuery, folder, selectedId])

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedQuery(query), 300)
    return () => window.clearTimeout(timeout)
  }, [query])

  useEffect(() => {
    if (mode !== 'admin') return
    window.history.replaceState(null, '', adminReturnPath)
  }, [adminReturnPath, mode])

  const fetchTicket = useCallback(async (id: string, before?: string | null) => {
    const base = mode === 'admin' ? `/api/admin/support/tickets/${id}` : `/api/support/tickets/${id}`
    const endpoint = before ? `${base}?before=${encodeURIComponent(before)}` : base
    const res = await fetch(endpoint, { cache: 'no-store' })
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      throw new Error(data?.error || 'Не удалось открыть обращение')
    }
    return data.ticket as SupportTicket
  }, [mode])

  const mergeTicketList = useCallback((incoming: SupportTicket[]) => {
    setTickets((current) => {
      const currentById = new Map(current.map((ticket) => [ticket.id, ticket]))
      return incoming.map((ticket) => {
        const previous = currentById.get(ticket.id)
        return previous && previous.messages.length > ticket.messages.length
          ? { ...ticket, messages: previous.messages }
          : ticket
      })
    })
  }, [])

  const appendTicketList = useCallback((incoming: SupportTicket[]) => {
    setTickets((current) => {
      const currentById = new Map(current.map((ticket) => [ticket.id, ticket]))
      const next = [...current]
      for (const ticket of incoming) {
        const previous = currentById.get(ticket.id)
        if (previous) {
          const merged = previous.messages.length > ticket.messages.length
            ? { ...ticket, messages: previous.messages }
            : ticket
          next[next.findIndex((item) => item.id === ticket.id)] = merged
          continue
        }
        next.push(ticket)
      }
      return next
    })
  }, [])

  const fetchTicketList = useCallback(async (limit: number, cursor?: string | null) => {
    const params = new URLSearchParams(window.location.search)
    params.set('pageSize', String(limit))
    if (mode === 'admin') {
      if (debouncedQuery.trim()) params.set('q', debouncedQuery.trim())
      else params.delete('q')
      params.set('folder', folder)
      params.set('assignee', assigneeScope)
      params.delete('status')
    }
    if (cursor) params.set('cursor', cursor)
    else params.set('page', '1')
    const listEndpoint = mode === 'admin'
      ? `/api/admin/support/tickets?${params.toString()}`
      : '/api/support/tickets'
    const listRes = await fetch(listEndpoint, { cache: 'no-store' })
    const listData = await listRes.json().catch(() => null)
    if (!listRes.ok || !Array.isArray(listData?.tickets)) return null
    return listData as {
      tickets: SupportTicket[]
      pagination?: { total?: number; nextCursor?: string | null }
      counts?: SupportQueueCounts
    }
  }, [assigneeScope, debouncedQuery, folder, mode])

  const loadMoreTickets = useCallback(async () => {
    if (mode !== 'admin' || loadingMore || tickets.length >= listTotal || !listCursor) return
    setLoadingMore(true)
    try {
      const data = await fetchTicketList(pageSize, listCursor)
      if (!data) return
      appendTicketList(data.tickets)
      setListLimit((current) => current + data.tickets.length)
      setListCursor(data.pagination?.nextCursor ?? null)
      if (typeof data.pagination?.total === 'number') setListTotal(data.pagination.total)
      if (data.counts) setQueueCounts(data.counts)
    } finally {
      setLoadingMore(false)
    }
  }, [appendTicketList, fetchTicketList, listCursor, listTotal, loadingMore, mode, pageSize, tickets.length])

  useEffect(() => {
    let active = true

    async function refreshSupport() {
      if (document.visibilityState === 'hidden') return
      try {
        const listData = await fetchTicketList(listLimit)
        if (active && listData) {
          mergeTicketList(listData.tickets)
          setListCursor(listData.pagination?.nextCursor ?? null)
          if (typeof listData.pagination?.total === 'number') setListTotal(listData.pagination.total)
          if (listData.counts) setQueueCounts(listData.counts)

          if (mode === 'admin' && !selectedId) {
            const nextTicket = listData.tickets[0] ?? null
            setSelectedId(nextTicket?.id ?? '')
            setSelectedTicket(nextTicket)
          }
        }

        if (selectedId) {
          const ticket = await fetchTicket(selectedId)
          if (active && ticket) {
            setSelectedTicket((current) => current?.id === ticket.id ? mergeSupportTicket(current, ticket, true) : ticket)
            setTickets((current) => current.map((item) => item.id === ticket.id ? mergeSupportTicket(item, ticket, true) : item))
          }
        }
      } catch {
        // Quiet polling: manual actions still show errors.
      }
    }

    void refreshSupport()
    const interval = window.setInterval(() => {
      void refreshSupport()
    }, selectedId ? SUPPORT_ACTIVE_TICKET_REFRESH_MS : SUPPORT_LIST_REFRESH_MS)

    const refreshOnVisible = () => {
      if (document.visibilityState === 'visible') void refreshSupport()
    }
    document.addEventListener('visibilitychange', refreshOnVisible)

    return () => {
      active = false
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', refreshOnVisible)
    }
  }, [fetchTicket, fetchTicketList, listLimit, mergeTicketList, mode, selectedId])

  useEffect(() => {
    const marker = loadMoreRef.current
    if (!marker || mode !== 'admin' || tickets.length >= listTotal) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMoreTickets()
      },
      { rootMargin: '160px 0px' }
    )
    observer.observe(marker)
    return () => observer.disconnect()
  }, [listTotal, loadMoreTickets, mode, tickets.length])

  useEffect(() => {
    const container = messagesScrollRef.current
    if (!container) return

    if (stickToBottomRef.current) {
      requestAnimationFrame(() => {
        container.scrollTop = container.scrollHeight
      })
    }
  }, [selected?.id, selected?.messages.length])

  async function loadTicket(id: string) {
    setSelectedId(id)
    setNewTicketOpen(false)
    setMobileChatOpen(true)
    setDetailsOpen(false)
    stickToBottomRef.current = true
    setError('')

    let ticket: SupportTicket
    try {
      ticket = await fetchTicket(id)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Не удалось открыть обращение')
      return
    }

    setSelectedTicket(ticket)
    setTickets((current) =>
      current.map((item) =>
        item.id === id
          ? {
              ...item,
              ...ticket,
              messages: ticket.messages.length ? ticket.messages : item.messages,
            }
          : item
      )
    )
  }

  async function loadOlderMessages() {
    const before = selected?.messagePagination?.before
    if (!selected || !before || loadingOlderMessages) return
    const container = messagesScrollRef.current
    const previousHeight = container?.scrollHeight ?? 0
    setLoadingOlderMessages(true)
    stickToBottomRef.current = false
    try {
      const ticket = await fetchTicket(selected.id, before)
      const merged = mergeSupportTicket(selected, ticket)
      setSelectedTicket(merged)
      setTickets((current) => current.map((item) => item.id === merged.id ? { ...item, ...merged } : item))
      requestAnimationFrame(() => {
        if (container) container.scrollTop += container.scrollHeight - previousHeight
      })
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Не удалось загрузить старые сообщения')
    } finally {
      setLoadingOlderMessages(false)
    }
  }

  async function createTicket(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')

    startTransition(async () => {
      const form = new FormData()
      form.set('category', newCategory)
      form.set('message', newMessage)
      for (const file of newFiles) form.append('files', file)
      const res = await fetch('/api/support/tickets', {
        method: 'POST',
        body: form,
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error || 'Не удалось создать обращение')
        return
      }
      setTickets((current) => [data.ticket, ...current])
      setSelectedId(data.ticket.id)
      setSelectedTicket(data.ticket)
      setFolder('active')
      setMobileChatOpen(true)
      setNewMessage('')
      setNewFiles([])
      setNewCategory('connection')
      setNewTicketOpen(false)
      stickToBottomRef.current = true
    })
  }

  async function sendMessage(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    if (!selected || !message.trim() || sendingMessageId) return
    setError('')

    const messageToSend = message.trim()
    const filesToSend = messageFiles
    const clientMessageId = failedSend?.ticketId === selected.id && failedSend.body === messageToSend
      ? failedSend.clientMessageId
      : crypto.randomUUID()
    const temporaryId = `pending-${clientMessageId}`
    const optimisticMessage: SupportMessage = {
      id: temporaryId,
      body: messageToSend,
      senderRole: mode === 'admin' ? 'ADMIN' : 'USER',
      createdAt: new Date().toISOString(),
      deliveryState: 'sending',
    }
    const optimisticTicket: SupportTicket = {
      ...selected,
      status: mode === 'admin' ? 'WAITING_USER' : 'WAITING_ADMIN',
      closedAt: null,
      lastMessageAt: optimisticMessage.createdAt,
      messages: [...selected.messages, optimisticMessage],
    }
    setSendingMessageId(clientMessageId)
    setFailedSend(null)
    stickToBottomRef.current = true
    setSelectedTicket(optimisticTicket)
    setTickets((current) => current.map((ticket) => ticket.id === selected.id ? { ...ticket, ...optimisticTicket } : ticket))

    startTransition(async () => {
      const endpoint = mode === 'admin' ? `/api/admin/support/tickets/${selected.id}` : `/api/support/tickets/${selected.id}`
      const form = new FormData()
      form.set('message', messageToSend)
      form.set('clientMessageId', clientMessageId)
      for (const file of filesToSend) form.append('files', file)
      let deliveredMessage: SupportMessage | null = null
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          body: form,
        })
        const data = await res.json().catch(() => null) as { message?: SupportMessage; error?: string } | null
        if (!res.ok) throw new Error(data?.error || 'Не удалось отправить сообщение')
        if (!data?.message) throw new Error('Сервер не вернул отправленное сообщение')
        deliveredMessage = data.message
      } catch (sendError) {
        setSelectedTicket((current) => current?.id === selected.id
          ? {
              ...current,
              status: selected.status,
              messages: current.messages.filter((item) => item.id !== temporaryId),
            }
          : current)
        setTickets((current) => current.map((ticket) => ticket.id === selected.id
          ? {
              ...ticket,
              status: selected.status,
              messages: ticket.messages.filter((item) => item.id !== temporaryId),
            }
          : ticket))
        setFailedSend({ ticketId: selected.id, clientMessageId, body: messageToSend })
        setSendingMessageId('')
        setError(sendError instanceof Error ? sendError.message : 'Нет соединения. Текст сохранён, повторите отправку.')
        return
      }
      const nextStatus: TicketStatus = mode === 'admin' ? 'WAITING_USER' : 'WAITING_ADMIN'
      const currentStaff = staffMembers.find((staff) => staff.id === currentStaffId) ?? null
      const updated = {
        ...selected,
        status: nextStatus,
        closedAt: null,
        lastMessageAt: deliveredMessage.createdAt,
        ...(mode === 'admin' && !selected.assignee && currentStaff
          ? { assignee: currentStaff, assignedAt: deliveredMessage.createdAt }
          : {}),
        messages: optimisticTicket.messages.map((item) => item.id === temporaryId ? deliveredMessage : item),
      }
      setSelectedTicket(updated)
      setTickets((current) => current.map((ticket) => ticket.id === updated.id ? { ...ticket, ...updated } : ticket))
      setMessage('')
      setMessageFiles([])
      setSendingMessageId('')
      window.localStorage.removeItem(getSupportDraftKey(mode, selected.id))
      advanceAdminQueueIfNeeded(updated)
    })
  }

  async function updateStatus(status: TicketStatus) {
    if (!selected) return
    setError('')

    startTransition(async () => {
      try {
        const endpoint = mode === 'admin' ? `/api/admin/support/tickets/${selected.id}` : `/api/support/tickets/${selected.id}`
        const res = await fetch(endpoint, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            status,
            ...(mode === 'admin' ? { expectedUpdatedAt: selected.updatedAt } : {}),
          }),
        })
        const data = await res.json().catch(() => null)
        if (!res.ok) {
          if (res.status === 409 && data?.ticket) {
            const current = { ...selected, ...data.ticket }
            setSelectedTicket(current)
            setTickets((tickets) => tickets.map((ticket) => ticket.id === current.id ? { ...ticket, ...current } : ticket))
          }
          throw new Error(data?.error || 'Не удалось обновить статус')
        }
        const updated = {
          ...selected,
          ...(data?.ticket ?? {}),
          status,
          closedAt: status === 'CLOSED' ? new Date().toISOString() : null,
        }
        setSelectedTicket(updated)
        setTickets((current) => current.map((ticket) => ticket.id === updated.id ? { ...ticket, ...updated } : ticket))
        if (mode === 'admin') {
          advanceAdminQueueIfNeeded(updated)
        } else if (status === 'CLOSED') {
          setFolder('closed')
        } else if (folder === 'closed') {
          setFolder('active')
        }
      } catch (statusError) {
        setError(statusError instanceof Error ? statusError.message : 'Нет соединения. Статус не изменён.')
        return
      }
    })
  }

  function updateAssignee(assigneeId: string | null) {
    if (!selected || mode !== 'admin') return
    setError('')

    startTransition(async () => {
      const res = await fetch(`/api/admin/support/tickets/${selected.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ assigneeId, expectedUpdatedAt: selected.updatedAt }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        if (res.status === 409 && data?.ticket) {
          const current = { ...selected, ...data.ticket }
          setSelectedTicket(current)
          setTickets((tickets) => tickets.map((ticket) => ticket.id === current.id ? { ...ticket, ...current } : ticket))
        }
        setError(data?.error || 'Не удалось назначить исполнителя')
        return
      }
      const updated = { ...selected, ...(data?.ticket ?? {}) }
      setSelectedTicket(updated)
      setTickets((current) => current.map((ticket) => ticket.id === updated.id ? { ...ticket, ...updated } : ticket))

      if (assigneeScope === 'mine' && assigneeId !== currentStaffId) advanceAdminQueueIfNeeded(updated, false)
      if (assigneeScope === 'unassigned' && assigneeId) advanceAdminQueueIfNeeded(updated, false)
    })
  }

  async function applyBulkAction() {
    if (mode !== 'admin' || !bulkAction || bulkSelectedTickets.length === 0 || bulkPending) return
    setBulkPending(true)
    setBulkFeedback(null)
    try {
      const response = await fetch('/api/admin/support/tickets/bulk', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          tickets: bulkSelectedTickets.map((ticket) => ({
            id: ticket.id,
            expectedUpdatedAt: ticket.updatedAt,
          })),
          action: bulkAction === 'close'
            ? { type: 'close' }
            : { type: 'assign', assigneeId: bulkAssigneeId },
        }),
      })
      const data = await response.json().catch(() => null) as {
        error?: string
        updated?: SupportTicket[]
        failed?: Array<{ id: string; reason: string }>
      } | null
      if (!response.ok || !Array.isArray(data?.updated) || !Array.isArray(data?.failed)) {
        throw new Error(data?.error || 'Не удалось выполнить массовую операцию')
      }

      const updatedById = new Map(data.updated.map((ticket) => [ticket.id, ticket]))
      const failedIds = data.failed.map((item) => item.id)
      setTickets((current) => current.map((ticket) => {
        const updated = updatedById.get(ticket.id)
        return updated ? { ...ticket, ...updated } : ticket
      }))
      if (selected && updatedById.has(selected.id)) {
        const updatedSelected = { ...selected, ...updatedById.get(selected.id)! }
        setSelectedTicket(updatedSelected)
        if (!ticketMatchesFolder(updatedSelected, folder, mode)
          || !ticketMatchesAssigneeScope(updatedSelected, assigneeScope, currentStaffId)) {
          setSelectedId('')
          setSelectedTicket(null)
          setMobileChatOpen(false)
        }
      }
      setBulkSelectedIds(failedIds)
      setBulkFeedback({ success: data.updated.length, failed: data.failed.length })
      setBulkAction(null)

      const listData = await fetchTicketList(listLimit)
      if (listData) {
        mergeTicketList(listData.tickets)
        setListCursor(listData.pagination?.nextCursor ?? null)
        if (typeof listData.pagination?.total === 'number') setListTotal(listData.pagination.total)
        if (listData.counts) setQueueCounts(listData.counts)
      }
    } catch (bulkError) {
      setError(bulkError instanceof Error ? bulkError.message : 'Не удалось выполнить массовую операцию')
    } finally {
      setBulkPending(false)
    }
  }

  function toggleBulkTicket(id: string) {
    setBulkSelectedIds((current) => current.includes(id)
      ? current.filter((ticketId) => ticketId !== id)
      : [...current, id].slice(0, 50))
    setBulkFeedback(null)
  }

  async function addInternalNote(body: string) {
    if (!selected || mode !== 'admin') return false
    setError('')
    const res = await fetch(`/api/admin/support/tickets/${selected.id}/notes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body }),
    })
    const data = await res.json().catch(() => null)
    if (!res.ok || !data?.note) {
      setError(data?.error || 'Не удалось сохранить заметку')
      return false
    }

    const updated = {
      ...selected,
      internalNotes: [...(selected.internalNotes ?? []), data.note],
    }
    setSelectedTicket(updated)
    return true
  }

  function advanceAdminQueueIfNeeded(updated: SupportTicket, checkFolder = true) {
    if (mode !== 'admin') return
    const remainsInQueue = ticketMatchesFolder(updated, folder, mode)
      && ticketMatchesAssigneeScope(updated, assigneeScope, currentStaffId)
    if (checkFolder && remainsInQueue) return
    const nextTicket = tickets.find((ticket) => (
      ticket.id !== updated.id
      && ticketMatchesFolder(ticket, folder, mode)
      && ticketMatchesAssigneeScope(ticket, assigneeScope, currentStaffId)
    )) ?? null
    if (nextTicket) {
      void loadTicket(nextTicket.id)
      return
    }
    setSelectedId('')
    setSelectedTicket(null)
    setMobileChatOpen(false)
  }

  function handleMessageKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || (!event.ctrlKey && !event.metaKey) || event.nativeEvent.isComposing) return
    event.preventDefault()
    void sendMessage()
  }

  function insertMessageEmoji(emoji: string) {
    const input = messageInputRef.current
    if (!input) {
      setMessage((current) => `${current}${emoji}`.slice(0, 3000))
      return
    }

    const next = insertAtSelection(message, emoji, input.selectionStart, input.selectionEnd, 3000)
    setMessage(next.value)
    requestAnimationFrame(() => {
      input.focus()
      input.setSelectionRange(next.cursor, next.cursor)
    })
  }

  function openNewTicket() {
    setNewTicketOpen(true)
    setMobileChatOpen(true)
    setError('')
  }

  function closeNewTicket() {
    setNewTicketOpen(false)
    setMobileChatOpen(false)
    setError('')
  }

  function changeFolder(nextFolder: TicketFolder) {
    setFolder(nextFolder)
    setMobileChatOpen(false)
    setNewTicketOpen(false)
    setError('')
    setBulkSelectedIds([])
    setBulkFeedback(null)

    if (mode === 'admin') {
      const url = new URL(window.location.href)
      url.searchParams.set('folder', nextFolder)
      window.history.replaceState(null, '', url)
      setListCursor(null)
      setListTotal(queueCounts[nextFolder])
      setSelectedId('')
      setSelectedTicket(null)
      return
    }

    if (selected && ticketMatchesFolder(selected, nextFolder, mode)) return
    const firstTicket = tickets.find((ticket) => ticketMatchesFolder(ticket, nextFolder, mode)) ?? null
    setSelectedId(firstTicket?.id ?? '')
    setSelectedTicket(firstTicket)
  }

  function changeAssigneeScope(nextScope: AdminSupportAssigneeScope) {
    if (mode !== 'admin' || assigneeScope === nextScope) return
    setAssigneeScope(nextScope)
    setTickets([])
    setListCursor(null)
    setListTotal(0)
    setSelectedId('')
    setSelectedTicket(null)
    setMobileChatOpen(false)
    setError('')
    setBulkSelectedIds([])
    setBulkFeedback(null)

    const url = new URL(window.location.href)
    url.searchParams.set('assignee', nextScope)
    window.history.replaceState(null, '', url)
  }

  return (
    <div
      className={cn(
        'grid h-[calc(100dvh-var(--app-sticky-top)-var(--app-mobile-nav-space)-1.25rem)] min-h-[34rem] gap-3 overflow-hidden xl:h-[calc(100dvh-6.25rem)]',
        mode === 'admin'
          ? 'xl:h-[calc(100dvh-5.5rem)] xl:grid-cols-[17.5rem_minmax(0,1fr)] 2xl:grid-cols-[17.5rem_minmax(0,1fr)_19rem]'
          : 'xl:grid-cols-[20rem_minmax(0,1fr)]'
      )}
    >
      <section className={cn('min-h-0 overflow-y-auto xl:flex xl:flex-col xl:overflow-hidden', mobileChatOpen && 'hidden xl:flex')}>
        <div className={cn(
          'flex min-h-0 flex-1 flex-col overflow-hidden border border-slate-200/80 bg-white dark:border-white/[0.09] dark:bg-white/[0.035]',
          mode === 'admin' ? 'rounded-xl' : 'rounded-[1.75rem] shadow-[0_24px_70px_-44px_rgba(15,23,42,0.48)] dark:shadow-black/20'
        )}>
          <div className={cn(
            'relative overflow-hidden border-b border-slate-100/80 px-3 py-2.5 dark:border-white/[0.07] sm:px-3.5',
            mode === 'admin'
              ? 'bg-slate-50/75 dark:bg-white/[0.025]'
              : 'bg-gradient-to-br from-fuchsia-50/90 via-white to-cyan-50/80 dark:from-fuchsia-500/[0.09] dark:via-transparent dark:to-cyan-400/[0.07]'
          )}>
            {mode === 'user' && <div aria-hidden="true" className="pointer-events-none absolute -right-10 -top-14 h-28 w-28 rounded-full bg-fuchsia-300/15 blur-3xl dark:bg-fuchsia-400/[0.07]" />}
            {mode === 'user' ? (
              <div className="relative">
                <div className="flex items-center gap-2.5">
                  <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-fuchsia-600 to-cyan-500 text-white shadow-md shadow-fuchsia-500/15 dark:from-fuchsia-500 dark:to-cyan-400">
                    <Headphones className="h-[18px] w-[18px]" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <h1 className="truncate text-base font-semibold tracking-[-0.025em] text-slate-950 dark:text-white">{userTitle}</h1>
                    <p className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" /> Ответим в этом чате
                    </p>
                  </div>
                  <button type="button" onClick={openNewTicket} className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl bg-slate-950 px-3 text-xs font-semibold text-white shadow-md shadow-slate-950/10 transition hover:bg-fuchsia-700 dark:bg-white dark:text-slate-950 dark:hover:bg-fuchsia-100" aria-label="Новое обращение">
                    <MessageSquarePlus className="h-4 w-4" />
                    <span className="hidden sm:inline">Новое</span>
                  </button>
                  {unreadTotal > 0 && <span className="grid h-5 min-w-5 place-items-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white">{unreadTotal}</span>}
                </div>
              </div>
            ) : (
              <div className="relative flex items-center justify-between gap-3">
                <div className="truncate text-sm font-semibold tracking-tight text-slate-950 dark:text-white">Обращения</div>
                <div className="flex items-center gap-2 text-xs tabular-nums text-slate-500 dark:text-slate-400">
                  {folderCounts['need-answer'] > 0 && (
                    <span className="font-medium text-red-600 dark:text-red-300">Ответить: {folderCounts['need-answer']}</span>
                  )}
                  <span>{queueCounts.all}</span>
                </div>
              </div>
            )}
            {mode === 'user' && <FolderTabs folder={folder} counts={folderCounts} mode={mode} onChange={changeFolder} />}
            {(mode === 'admin' || tickets.length > 4) && (
              <label className="relative mt-2 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-2 dark:border-white/[0.09] dark:bg-black/15">
                <Search className="h-4 w-4 shrink-0 text-slate-400" />
                <span className="sr-only">Поиск обращений</span>
                <input
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value)
                    if (mode === 'admin') {
                      setBulkSelectedIds([])
                      setBulkFeedback(null)
                    }
                  }}
                  className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-slate-400 sm:text-sm"
                  placeholder={mode === 'admin' ? 'Клиент, Telegram, платёж или текст' : 'Найти обращение'}
                />
                {query && <button type="button" onClick={() => setQuery('')} className="grid h-6 w-6 place-items-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white" aria-label="Очистить поиск"><X className="h-3.5 w-3.5" /></button>}
              </label>
            )}
            {mode === 'admin' && (
              <AdminQueueFilters
                folder={folder}
                counts={folderCounts}
                assigneeScope={assigneeScope}
                onFolderChange={changeFolder}
                onAssigneeChange={changeAssigneeScope}
              />
            )}
          </div>

          <div className={cn('min-h-0 flex-1 overflow-y-auto', mode === 'admin' ? 'pb-3' : 'px-2.5 pb-3 pt-2.5')}>
            {mode === 'admin' && (filteredTickets.length > 0 || bulkFeedback) ? (
              <div className="sticky top-0 z-10 flex flex-col gap-2 border-b border-slate-200 bg-white/95 px-3 py-2 backdrop-blur dark:border-white/[0.07] dark:bg-surface-900/95">
                {filteredTickets.length > 0 ? <div className="flex items-center justify-between gap-2">
                  <label className="flex min-h-8 cursor-pointer items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={allFilteredSelected}
                      onChange={() => setBulkSelectedIds(allFilteredSelected ? [] : filteredTickets.slice(0, 50).map((ticket) => ticket.id))}
                      className="h-4 w-4 rounded border-slate-300 text-violet-600 focus:ring-violet-500"
                    />
                    {bulkSelectedIds.length > 0 ? `Выбрано ${bulkSelectedIds.length}` : 'Выбрать показанные'}
                  </label>
                  {bulkSelectedIds.length > 0 ? (
                    <div className="flex items-center gap-1.5">
                      <button type="button" className="btn-secondary min-h-8 px-2 text-[11px]" onClick={() => setBulkAction('assign')}>
                        <UsersRound className="h-3.5 w-3.5" /> Назначить
                      </button>
                      <button type="button" className="btn-secondary min-h-8 px-2 text-[11px] text-red-600 dark:text-red-300" onClick={() => setBulkAction('close')}>
                        <Archive className="h-3.5 w-3.5" /> Закрыть
                      </button>
                    </div>
                  ) : null}
                </div> : null}
                {bulkFeedback ? (
                  <div role="status" className={cn('text-xs', bulkFeedback.failed > 0 ? 'text-amber-700 dark:text-amber-300' : 'text-emerald-700 dark:text-emerald-300')}>
                    Выполнено: {bulkFeedback.success}. Не применено: {bulkFeedback.failed}{bulkFeedback.failed > 0 ? ' из-за параллельных изменений или удаления.' : '.'}
                  </div>
                ) : null}
              </div>
            ) : null}
            {mode === 'user' && (
              <div className="mb-2 flex items-center justify-between gap-3 px-1.5">
                <span className="text-xs font-semibold uppercase tracking-[0.11em] text-slate-400">Ваши обращения</span>
                <span className="text-xs text-slate-400">{filteredTickets.length}</span>
              </div>
            )}
            <div className={cn(mode === 'admin' ? 'divide-y divide-slate-100 dark:divide-white/[0.06]' : 'space-y-1.5')}>
            {filteredTickets.length === 0 ? (
              <EmptyFolder folder={folder} mode={mode} onCreate={mode === 'user' ? openNewTicket : undefined} />
            ) : (
              filteredTickets.map((ticket) => (
                <TicketListItem
                  key={ticket.id}
                  ticket={ticket}
                  mode={mode}
                  slaWarningMinutes={slaWarningMinutes}
                  slaBreachMinutes={slaBreachMinutes}
                  selectedForBulk={bulkSelectedIds.includes(ticket.id)}
                  onBulkSelectionChange={mode === 'admin' ? () => toggleBulkTicket(ticket.id) : undefined}
                  active={selectedId === ticket.id}
                  onClick={() => void loadTicket(ticket.id)}
                />
              ))
            )}
            </div>
            {mode === 'admin' && (
              <div ref={loadMoreRef} className="flex flex-col items-center gap-2 px-2 py-3">
                <div className="text-xs text-slate-500">
                  Показано {tickets.length} из {listTotal}
                </div>
                {tickets.length < listTotal && (
                  <button
                    type="button"
                    className="btn-secondary min-h-9 px-3 text-xs"
                    onClick={() => void loadMoreTickets()}
                    disabled={loadingMore}
                  >
                    {loadingMore ? 'Загружаем...' : 'Показать ещё'}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </section>

      <section className={cn(
        'relative min-h-0 overflow-hidden border border-slate-200/80 bg-white dark:border-white/[0.09] dark:bg-white/[0.035]',
        mode === 'admin' ? 'rounded-xl' : 'rounded-[1.75rem] shadow-[0_24px_70px_-44px_rgba(15,23,42,0.48)] dark:shadow-black/20',
        !mobileChatOpen && 'hidden xl:block'
      )}>
        {mode === 'user' && newTicketOpen ? (
          <NewTicketForm
            category={newCategory}
            message={newMessage}
            error={error}
            isPending={isPending}
            onCategoryChange={setNewCategory}
            onMessageChange={setNewMessage}
            files={newFiles}
            onFilesChange={setNewFiles}
            onFileError={setError}
            onCancel={closeNewTicket}
            onSubmit={createTicket}
          />
        ) : selected ? (
          <div className="flex h-full min-h-0 flex-col">
            <div className={cn('border-b border-slate-100/80 bg-white/95 backdrop-blur dark:border-white/[0.07] dark:bg-surface-900/90', mode === 'admin' ? 'px-3 py-2.5 sm:px-4' : 'px-2.5 py-2 sm:px-3')}>
              {mode === 'admin' ? (
                <AdminConversationHeader
                  selected={selected}
                  staffMembers={staffMembers}
                  currentStaffId={currentStaffId}
                  isPending={isPending}
                  detailsOpen={detailsOpen}
                  onBack={() => setMobileChatOpen(false)}
                  onAssigneeChange={updateAssignee}
                  onStatusChange={updateStatus}
                  onToggleDetails={() => setDetailsOpen((current) => !current)}
                />
              ) : (
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
                  <button
                    type="button"
                    onClick={() => setMobileChatOpen(false)}
                    className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-slate-200 bg-white text-slate-600 shadow-sm transition-colors hover:bg-slate-50 dark:border-white/10 dark:bg-white/5 dark:text-slate-300 xl:hidden"
                    aria-label="Назад к обращениям"
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                  <CategoryIcon category={selected.category} />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <h2 className="min-w-0 truncate text-sm font-semibold tracking-[-0.01em] sm:text-base">{selected.subject}</h2>
                    </div>
                    <div className="mt-0.5 truncate text-xs text-slate-500 sm:text-sm">
                      {ticketStatusDescription(selected, mode)}
                    </div>
                  </div>
                </div>
                <TicketActions selected={selected} mode={mode} isPending={isPending} onUpdateStatus={updateStatus} />
              </div>
              )}
            </div>

            {mode === 'user' && <ConversationNotice ticket={selected} mode={mode} />}

            {error && (
              <div className="mx-4 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 sm:mx-5">
                <span>{error}</span>
                {failedSend?.ticketId === selected.id && (
                  <button
                    type="button"
                    className="rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-100"
                    disabled={Boolean(sendingMessageId)}
                    onClick={() => void sendMessage()}
                  >
                    Повторить отправку
                  </button>
                )}
              </div>
            )}

            <div
              ref={messagesScrollRef}
              onScroll={(event) => {
                const element = event.currentTarget
                stickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 120
              }}
              className={cn(
                'min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-5 sm:py-5',
                mode === 'admin'
                  ? 'bg-white dark:bg-transparent'
                  : 'bg-[radial-gradient(circle_at_top,rgba(217,70,239,0.055),transparent_24rem),linear-gradient(to_bottom,rgba(248,250,252,0.96),white)] dark:bg-[radial-gradient(circle_at_top,rgba(217,70,239,0.07),transparent_24rem)]'
              )}
            >
              <div className={cn('mx-auto', mode === 'admin' ? 'max-w-4xl' : 'max-w-3xl space-y-3.5')}>
                {selected.messagePagination?.hasMore && (
                  <div className="flex justify-center pb-1">
                    <button
                      type="button"
                      className="btn-secondary min-h-9 px-3 py-1.5 text-xs"
                      disabled={loadingOlderMessages}
                      onClick={() => void loadOlderMessages()}
                    >
                      {loadingOlderMessages ? 'Загрузка...' : 'Показать старые сообщения'}
                    </button>
                  </div>
                )}
                <div className={cn('text-xs text-slate-400', mode === 'admin' ? 'pb-3' : 'flex items-center gap-3 py-1')}>
                  {mode === 'user' && <span className="h-px flex-1 bg-slate-200/80 dark:bg-white/10" />}
                  Обращение создано {formatDate(selected.createdAt)}
                  {mode === 'user' && <span className="h-px flex-1 bg-slate-200/80 dark:bg-white/10" />}
                </div>
                {[
                  ...selected.messages.map((message) => ({ kind: 'message' as const, item: message })),
                  ...(mode === 'admin'
                    ? (selected.auditEvents ?? []).map((event) => ({ kind: 'audit' as const, item: event }))
                    : []),
                ]
                  .sort((left, right) => new Date(left.item.createdAt).getTime() - new Date(right.item.createdAt).getTime())
                  .map((entry) => {
                    if (entry.kind === 'audit') {
                      return (
                        <div key={`audit-${entry.item.id}`} className="flex items-center gap-3 py-1 text-[11px] text-slate-400">
                          <span className="h-px flex-1 bg-slate-200/80 dark:bg-white/10" />
                          <span className="max-w-[80%] text-center">
                            {entry.item.message} · {entry.item.actor?.name || entry.item.actor?.email || 'Система'} · {formatDate(entry.item.createdAt)}
                          </span>
                          <span className="h-px flex-1 bg-slate-200/80 dark:bg-white/10" />
                        </div>
                      )
                    }
                    const own = mode === 'admin' ? entry.item.senderRole === 'ADMIN' : entry.item.senderRole === 'USER'
                    return <MessageBubble key={entry.item.id} message={entry.item} own={own} mode={mode} />
                  })}
              </div>
            </div>

            <form onSubmit={sendMessage} className={cn('border-t border-slate-100/80 bg-white/95 pb-[calc(0.625rem+env(safe-area-inset-bottom))] backdrop-blur dark:border-white/[0.07] dark:bg-surface-900/90', mode === 'admin' ? 'px-4 py-2.5' : 'p-2.5 sm:p-3')}>
              {selected.status === 'CLOSED' && mode === 'admin' ? (
                <div className="flex items-center justify-between gap-3 text-sm text-slate-500 dark:text-slate-400">
                  <span className="flex items-center gap-2">
                  <Lock className="h-4 w-4" />
                  Диалог закрыт
                  </span>
                  <button type="button" className="text-xs font-semibold text-slate-700 hover:text-violet-700 dark:text-slate-200 dark:hover:text-violet-200" onClick={() => updateStatus('OPEN')}>Открыть снова</button>
                </div>
              ) : selected.status !== 'CLOSED' ? (
                <div className="space-y-2">
                  {mode === 'user' && <QuickReplies mode={mode} onPick={(value) => {
                    setFailedSend(null)
                    setMessage((current) => current.trim() ? `${current.trim()}\n\n${value}` : value)
                  }} />}
                  <div className={cn(
                    'relative flex items-end gap-1.5 border border-slate-200/90 bg-white p-1.5 focus-within:border-fuchsia-300 focus-within:ring-4 focus-within:ring-fuchsia-500/[0.06] dark:border-white/10 dark:bg-black/20 dark:focus-within:border-fuchsia-400/30 sm:gap-2',
                    mode === 'admin' ? 'rounded-lg' : 'rounded-2xl shadow-[0_12px_34px_-22px_rgba(15,23,42,0.5)]'
                  )}>
                    {mode === 'admin' && <QuickReplies mode={mode} replies={adminQuickReplies} onEdit={onEditQuickReplies} onPick={(value) => {
                      setFailedSend(null)
                      setMessage((current) => current.trim() ? `${current.trim()}\n\n${value}` : value)
                    }} />}
                    <EmojiPicker onPick={insertMessageEmoji} />
                    <AttachmentPicker
                      files={messageFiles}
                      disabled={isPending || Boolean(sendingMessageId)}
                      onChange={(files) => {
                        setFailedSend(null)
                        setMessageFiles(files)
                      }}
                      onError={setError}
                    />
                    <textarea
                      ref={messageInputRef}
                      className="max-h-32 min-h-11 flex-1 resize-none rounded-xl border-0 bg-transparent px-1.5 py-2.5 text-base leading-5 outline-none placeholder:text-slate-400 focus:ring-0 sm:px-2 sm:text-sm"
                      value={message}
                      onChange={(event) => {
                        setFailedSend(null)
                        setMessage(event.target.value)
                        event.currentTarget.style.height = 'auto'
                        event.currentTarget.style.height = `${Math.min(event.currentTarget.scrollHeight, 128)}px`
                      }}
                      onKeyDown={handleMessageKeyDown}
                      placeholder={mode === 'admin' ? 'Напишите понятный ответ пользователю' : 'Напишите сообщение'}
                      maxLength={3000}
                      disabled={Boolean(sendingMessageId)}
                      required
                    />
                    <button type="submit" className="grid h-11 w-11 shrink-0 place-items-center rounded-xl bg-slate-950 text-white shadow-lg shadow-slate-950/15 transition hover:bg-fuchsia-700 disabled:cursor-not-allowed disabled:opacity-35 dark:bg-white dark:text-slate-950 dark:hover:bg-fuchsia-100" disabled={isPending || Boolean(sendingMessageId) || !message.trim()} aria-label="Отправить сообщение">
                      <Send className="h-[18px] w-[18px]" />
                    </button>
                  </div>
                  <SelectedAttachments files={messageFiles} onChange={(files) => {
                    setFailedSend(null)
                    setMessageFiles(files)
                  }} />
                  {messageFiles.length > 0 && (
                    <p className="px-1 text-xs text-amber-600 dark:text-amber-300">
                      Текст черновика сохранится после перезагрузки, прикреплённые файлы нужно будет выбрать снова.
                    </p>
                  )}
                  <div className="hidden items-center justify-between px-1 text-xs text-slate-400 sm:flex">
                    <span>Ctrl + Enter, чтобы отправить</span>
                    <span className={message.length > 2700 ? 'text-amber-600' : ''}>{message.length}/3000</span>
                  </div>
                </div>
              ) : null}
            </form>

            {mode === 'admin' && detailsOpen && (
              <>
                <button
                  type="button"
                  className="absolute inset-0 z-20 bg-slate-950/15 backdrop-blur-[1px] dark:bg-black/35 2xl:hidden"
                  onClick={() => setDetailsOpen(false)}
                  aria-label="Закрыть панель"
                />
                <aside className="absolute inset-y-0 right-0 z-30 w-[min(24rem,calc(100%-1rem))] border-l border-slate-200 bg-white shadow-2xl shadow-slate-950/15 dark:border-white/10 dark:bg-surface-900 2xl:hidden">
                  <TicketSideMenu selected={selected} mode={mode} returnTo={adminReturnPath} onAddNote={addInternalNote} onClose={() => setDetailsOpen(false)} />
                </aside>
              </>
            )}
          </div>
        ) : (
          <div className="grid h-full min-h-0 place-items-center bg-gradient-to-br from-fuchsia-50/45 via-white to-cyan-50/60 p-6 text-center dark:from-fuchsia-500/[0.04] dark:via-transparent dark:to-cyan-400/[0.04]">
            <div className="max-w-sm px-4 py-8">
              <div className="mx-auto mb-4 grid h-16 w-16 place-items-center rounded-[1.35rem] bg-white text-fuchsia-600 shadow-xl shadow-slate-950/[0.06] ring-1 ring-fuchsia-100 dark:bg-white/[0.06] dark:text-fuchsia-300 dark:ring-white/10">
                <MessageCircle className="h-7 w-7" />
              </div>
              <h2 className="text-xl font-semibold tracking-tight">{mode === 'admin' ? 'Выберите обращение' : 'Здесь появится диалог'}</h2>
              <p className="mt-2 text-sm leading-6 text-slate-500">{mode === 'admin' ? 'Откройте обращение из очереди слева, чтобы ответить и проверить данные клиента.' : 'Создайте обращение, и вся переписка с поддержкой будет храниться в одном месте.'}</p>
              {mode === 'user' && <button type="button" onClick={openNewTicket} className="btn-primary mt-5"><MessageSquarePlus className="h-4 w-4" />Новое обращение</button>}
            </div>
          </div>
        )}
      </section>

      {mode === 'admin' && (
        <aside className="hidden min-h-0 overflow-hidden rounded-xl border border-slate-200/80 bg-white dark:border-white/[0.09] dark:bg-white/[0.035] 2xl:block">
          <TicketSideMenu selected={selected} mode={mode} returnTo={adminReturnPath} onAddNote={addInternalNote} />
        </aside>
      )}
      <ConfirmDialog
        open={bulkAction !== null}
        title={bulkAction === 'close' ? 'Закрыть выбранные обращения?' : 'Назначить выбранные обращения?'}
        description={`Будет обработано обращений: ${bulkSelectedTickets.length}`}
        confirmLabel={bulkAction === 'close' ? 'Закрыть обращения' : 'Назначить'}
        loading={bulkPending}
        tone={bulkAction === 'close' ? 'warning' : 'neutral'}
        onCancel={() => {
          if (!bulkPending) setBulkAction(null)
        }}
        onConfirm={() => void applyBulkAction()}
        details={(
          <div className="min-w-0 space-y-3">
            {bulkAction === 'assign' ? (
              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold">Исполнитель</span>
                <select
                  value={bulkAssigneeId}
                  onChange={(event) => setBulkAssigneeId(event.target.value)}
                  className="input"
                >
                  {staffMembers.map((staff) => (
                    <option key={staff.id} value={staff.id}>{staff.name || staff.email}{staff.id === currentStaffId ? ' (вы)' : ''}</option>
                  ))}
                </select>
              </label>
            ) : null}
            <div className="max-h-44 space-y-1 overflow-y-auto rounded-xl border border-slate-200 p-2 dark:border-white/10">
              {bulkSelectedTickets.map((ticket) => (
                <div key={ticket.id} className="rounded-lg px-2 py-1.5 text-xs">
                  <div className="truncate font-semibold">{ticket.user?.name || ticket.user?.email || 'Пользователь'}</div>
                  <div className="truncate text-slate-500">{ticket.subject}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      />
    </div>
  )
}

function NewTicketForm({
  category,
  message,
  error,
  isPending,
  onCategoryChange,
  onMessageChange,
  files,
  onFilesChange,
  onFileError,
  onCancel,
  onSubmit,
}: {
  category: SupportCategoryValue
  message: string
  error: string
  isPending: boolean
  onCategoryChange: (value: SupportCategoryValue) => void
  onMessageChange: (value: string) => void
  files: File[]
  onFilesChange: (files: File[]) => void
  onFileError: (message: string) => void
  onCancel?: () => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}) {
  const messageInputRef = useRef<HTMLTextAreaElement | null>(null)

  function insertEmoji(emoji: string) {
    const input = messageInputRef.current
    if (!input) {
      onMessageChange(`${message}${emoji}`.slice(0, 3000))
      return
    }

    const next = insertAtSelection(message, emoji, input.selectionStart, input.selectionEnd, 3000)
    onMessageChange(next.value)
    requestAnimationFrame(() => {
      input.focus()
      input.setSelectionRange(next.cursor, next.cursor)
    })
  }

  return (
    <form onSubmit={onSubmit} className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="border-b border-slate-100/80 bg-white/95 px-2.5 py-2 backdrop-blur dark:border-white/[0.07] dark:bg-surface-900/90 sm:px-3">
        <div className="flex items-center gap-2.5">
          <button type="button" className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-slate-200 bg-white text-slate-600 shadow-sm transition hover:bg-slate-50 dark:border-white/10 dark:bg-white/5 dark:text-slate-300" onClick={onCancel} disabled={isPending} aria-label="Назад к обращениям">
            <ArrowLeft className="h-4 w-4" />
          </button>
          <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-fuchsia-600 to-cyan-500 text-white shadow-md shadow-fuchsia-500/15 dark:from-fuchsia-500 dark:to-cyan-400">
            <MessageSquarePlus className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold tracking-[-0.01em] sm:text-base">Новое обращение</h2>
            <p className="text-xs text-slate-500">Тема и подробности проблемы</p>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto bg-gradient-to-b from-white to-slate-50/70 p-3 dark:from-transparent dark:to-black/10 sm:p-5">
        <div className="mx-auto max-w-3xl space-y-5">
          <section aria-labelledby="new-ticket-category-label">
            <div className="mb-2.5 flex items-center justify-between gap-3">
              <div id="new-ticket-category-label" className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.1em] text-slate-500">
                <span className="grid h-6 w-6 place-items-center rounded-lg bg-fuchsia-50 text-fuchsia-600 dark:bg-fuchsia-400/10 dark:text-fuchsia-300">1</span>
                Выберите тему
              </div>
              <span className="text-xs text-slate-400">Шаг 1 из 2</span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {supportCategories.map((item) => {
                const active = category === item.value
                return (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onCategoryChange(item.value)}
                    className={cn(
                      'group flex min-h-[5.25rem] flex-col items-start justify-between rounded-2xl border p-3 text-left transition-all',
                      active
                        ? 'border-fuchsia-300 bg-gradient-to-br from-fuchsia-50 to-cyan-50 text-slate-950 shadow-md shadow-fuchsia-950/5 ring-2 ring-fuchsia-500/10 dark:border-fuchsia-400/35 dark:from-fuchsia-400/10 dark:to-cyan-400/10 dark:text-white'
                        : 'border-slate-200/80 bg-white text-slate-700 hover:-translate-y-0.5 hover:border-fuchsia-200 hover:shadow-sm dark:border-white/[0.08] dark:bg-white/[0.025] dark:text-slate-200 dark:hover:border-fuchsia-400/25'
                    )}
                  >
                    <CategoryIcon category={item.value} compact active={active} />
                    <span className="mt-2 block text-sm font-semibold">{item.label}</span>
                  </button>
                )
              })}
            </div>
            <CategoryGuidance category={category} />
          </section>

          <section>
            <div className="mb-2.5 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.1em] text-slate-500">
                <span className="grid h-6 w-6 place-items-center rounded-lg bg-cyan-50 text-cyan-700 dark:bg-cyan-400/10 dark:text-cyan-200">2</span>
                Опишите проблему
              </div>
              <span className={cn('text-xs', message.length > 2700 ? 'text-amber-600' : 'text-slate-400')}>{message.length}/3000</span>
            </div>
            <div className="relative flex items-start gap-1.5 rounded-2xl border border-slate-200/90 bg-white p-1.5 shadow-[0_14px_38px_-26px_rgba(15,23,42,0.5)] focus-within:border-fuchsia-300 focus-within:ring-4 focus-within:ring-fuchsia-500/[0.06] dark:border-white/10 dark:bg-black/20 sm:gap-2 sm:p-2">
              <EmojiPicker onPick={insertEmoji} />
              <AttachmentPicker
                files={files}
                disabled={isPending}
                onChange={onFilesChange}
                onError={onFileError}
              />
              <textarea
                ref={messageInputRef}
                aria-label="Сообщение"
                className="min-h-40 flex-1 resize-none rounded-xl border-0 bg-transparent px-1.5 py-2.5 text-base leading-6 outline-none placeholder:text-slate-400 focus:ring-0 sm:min-h-48 sm:px-2 sm:text-sm"
                value={message}
                onChange={(event) => onMessageChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || (!event.ctrlKey && !event.metaKey) || event.nativeEvent.isComposing) return
                  event.preventDefault()
                  event.currentTarget.form?.requestSubmit()
                }}
                placeholder={ticketMessagePlaceholder(category)}
                maxLength={3000}
                required
              />
            </div>
            <SelectedAttachments files={files} onChange={onFilesChange} />
            <p className="mt-2 flex items-start gap-2 text-xs leading-5 text-slate-500">
              <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-fuchsia-500" />
              Чем точнее описание, тем быстрее мы поможем. Не отправляйте пароли и данные банковской карты.
            </p>
          </section>
          {error ? (
            <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-400/20 dark:bg-red-400/10 dark:text-red-200">
              {error}
            </div>
          ) : null}
        </div>
      </div>

      <div className="border-t border-slate-100/80 bg-white/95 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] backdrop-blur dark:border-white/[0.07] dark:bg-surface-900/90 sm:p-4">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
          <span className="hidden text-xs text-slate-400 sm:block">Ctrl + Enter, чтобы отправить</span>
          <button type="submit" className="btn-primary min-h-11 w-full justify-center sm:ml-auto sm:w-auto" disabled={isPending || message.trim().length < 5}>
            <Send className="h-4 w-4" />
            {isPending ? 'Отправляем...' : 'Отправить обращение'}
          </button>
        </div>
      </div>
    </form>
  )
}

function CategoryIcon({ category, compact = false, active = false }: { category: string; compact?: boolean; active?: boolean }) {
  const Icon = category === 'connection'
    ? Wifi
    : category === 'payment'
      ? CreditCard
      : category === 'subscription'
        ? RadioTower
        : category === 'devices'
          ? MonitorSmartphone
          : category === 'speed'
            ? Gauge
            : category === 'account'
              ? FileText
            : CircleHelp

  return (
    <span className={cn(
      'grid shrink-0 place-items-center rounded-2xl transition-colors',
      compact ? 'h-8 w-8 rounded-xl' : 'h-9 w-9 rounded-xl',
      active
        ? 'bg-fuchsia-600 text-white shadow-sm dark:bg-fuchsia-400 dark:text-slate-950'
        : 'bg-gradient-to-br from-fuchsia-50 to-cyan-50 text-fuchsia-600 ring-1 ring-fuchsia-100/80 dark:from-fuchsia-400/10 dark:to-cyan-400/10 dark:text-fuchsia-300 dark:ring-white/[0.07]'
    )}>
      <Icon className="h-4 w-4" />
    </span>
  )
}

const categoryGuidance: Record<SupportCategoryValue, { title: string; details: string }> = {
  connection: { title: 'Что поможет разобраться', details: 'Устройство, приложение и точный текст ошибки' },
  payment: { title: 'Что поможет найти платёж', details: 'Дата, сумма и способ оплаты. Не отправляйте данные карты' },
  subscription: { title: 'Что нужно уточнить', details: 'Какой тариф или срок хотите изменить и какой результат ожидаете' },
  devices: { title: 'Что поможет с устройством', details: 'Модель устройства, система и название приложения' },
  speed: { title: 'Что поможет проверить скорость', details: 'Устройство, тип сети и когда началась проблема' },
  account: { title: 'Что нужно указать', details: 'Экспорт или удаление аккаунта. Поддержка уточнит состав данных и подтвердит личность' },
  general: { title: 'Расскажите подробнее', details: 'Что произошло, что ожидали увидеть и что уже пробовали' },
}

function CategoryGuidance({ category }: { category: SupportCategoryValue }) {
  const guidance = categoryGuidance[category]
  return (
    <div className="mt-2.5 flex items-start gap-2.5 rounded-2xl border border-amber-100 bg-amber-50/70 px-3 py-2.5 dark:border-amber-400/15 dark:bg-amber-400/[0.06]">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
      <div className="min-w-0 text-xs leading-5">
        <span className="font-semibold text-slate-800 dark:text-slate-100">{guidance.title}: </span>
        <span className="text-slate-500 dark:text-slate-400">{guidance.details}</span>
      </div>
    </div>
  )
}

function ticketMessagePlaceholder(category: SupportCategoryValue) {
  const placeholders: Record<SupportCategoryValue, string> = {
    connection: 'Например: не подключается на iPhone, приложение показывает ошибку...',
    payment: 'Например: оплатил сегодня в 14:30, но подписка не продлилась...',
    subscription: 'Например: хочу изменить тариф или срок подписки...',
    devices: 'Например: не получается добавить устройство или открыть QR-код...',
    speed: 'Например: на Wi-Fi скорость упала вечером, проверял на двух устройствах...',
    account: 'Напишите, нужен экспорт данных или удаление аккаунта, и добавьте важные детали...',
    general: 'Опишите вопрос и ожидаемый результат...',
  }
  return placeholders[category]
}

function ticketStatusDescription(ticket: SupportTicket, mode: 'user' | 'admin') {
  if (ticket.status === 'CLOSED') return 'Обращение закрыто и хранится в архиве'
  if (ticket.status === 'WAITING_ADMIN') return mode === 'user' ? 'Сообщение доставлено, ждём ответ поддержки' : 'Пользователь ждёт ответа'
  if (ticket.status === 'WAITING_USER') return mode === 'user' ? 'Поддержка ответила, проверьте диалог' : 'Ответ отправлен, ждём пользователя'
  return 'Обращение открыто'
}

function ConversationNotice({ ticket, mode }: { ticket: SupportTicket; mode: 'user' | 'admin' }) {
  const waitingForAdmin = ticket.status === 'WAITING_ADMIN'
  const waitingForUser = ticket.status === 'WAITING_USER'
  const closed = ticket.status === 'CLOSED'
  const Icon = closed ? Lock : waitingForAdmin ? Clock3 : waitingForUser ? BadgeCheck : MessageCircle
  const title = ticketStatusDescription(ticket, mode)
  const detail = closed
    ? 'Новые сообщения недоступны'
    : waitingForAdmin
      ? mode === 'admin' ? `Последнее сообщение ${formatRelativeDate(ticket.lastMessageAt)}` : 'Ответ придёт сюда, обновлять страницу не нужно'
      : waitingForUser
        ? mode === 'admin' ? 'Можно закрыть после подтверждения клиента' : 'Если вопрос решён, обращение можно закрыть'
        : 'Можно продолжить переписку ниже'

  if (mode === 'admin') {
    return (
      <div className={cn(
        'flex min-h-9 items-center gap-2 border-b px-3 py-1.5 text-xs sm:px-4',
        closed
          ? 'border-slate-100 bg-slate-50 text-slate-500 dark:border-white/[0.07] dark:bg-white/[0.025] dark:text-slate-400'
          : waitingForAdmin
            ? 'border-amber-100 bg-amber-50/70 text-amber-900 dark:border-amber-400/15 dark:bg-amber-400/[0.06] dark:text-amber-100'
            : 'border-emerald-100 bg-emerald-50/65 text-emerald-900 dark:border-emerald-400/15 dark:bg-emerald-400/[0.06] dark:text-emerald-100'
      )}>
        <Icon className="h-3.5 w-3.5 shrink-0" />
        <span className="shrink-0 font-semibold">{title}</span>
        <span className="truncate opacity-65">{detail}</span>
      </div>
    )
  }

  return (
    <div className={cn(
      'flex items-start gap-2.5 border-b px-3 py-2.5 text-xs sm:px-4',
      closed
        ? 'border-slate-100 bg-slate-50 text-slate-500 dark:border-white/[0.07] dark:bg-white/[0.025] dark:text-slate-400'
        : waitingForAdmin
          ? 'border-amber-100 bg-amber-50/75 text-amber-900 dark:border-amber-400/15 dark:bg-amber-400/[0.06] dark:text-amber-100'
          : 'border-emerald-100 bg-emerald-50/70 text-emerald-900 dark:border-emerald-400/15 dark:bg-emerald-400/[0.06] dark:text-emerald-100'
    )}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="min-w-0">
        <div className="font-semibold">{title}</div>
        <div className="mt-0.5 opacity-70">{detail}</div>
      </div>
    </div>
  )
}

function EmojiPicker({ onPick }: { onPick: (emoji: string) => void }) {
  const [open, setOpen] = useState(false)
  const [category, setCategory] = useState<EmojiCategory>('recent')
  const [query, setQuery] = useState('')

  const items = useMemo(() => {
    const allItems = emojiCategories.flatMap((item) => item.items)
    const normalizedQuery = query.trim().toLowerCase()
    const source = normalizedQuery
      ? allItems.filter((emoji) => `${emoji} ${emojiKeywords[emoji] ?? ''}`.toLowerCase().includes(normalizedQuery))
      : emojiCategories.find((item) => item.value === category)?.items ?? []
    return Array.from(new Set(source))
  }, [category, query])

  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        className={cn(
          'grid h-10 w-10 place-items-center rounded-xl border text-slate-500 transition-colors',
          open
            ? 'border-slate-300 bg-slate-100 text-slate-950 dark:border-slate-700 dark:bg-surface-800 dark:text-white'
            : 'border-transparent hover:bg-slate-100 hover:text-slate-950 dark:hover:bg-surface-800 dark:hover:text-white'
        )}
        aria-label="Открыть emoji"
      >
        <Smile className="h-5 w-5" />
      </button>

      {open && (
        <div className="fixed inset-x-3 bottom-[calc(var(--app-mobile-nav-space)+0.5rem)] z-30 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xl shadow-slate-950/10 dark:border-slate-800 dark:bg-surface-900 sm:absolute sm:bottom-12 sm:left-0 sm:right-auto sm:w-[min(22rem,calc(100vw-2rem))]">
          <div className="border-b border-slate-100 p-2 dark:border-slate-800">
            <div className="flex items-center gap-2 rounded-xl bg-slate-100 px-3 py-2 dark:bg-surface-950">
              <Search className="h-4 w-4 shrink-0 text-slate-400" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-slate-400"
                placeholder="Поиск"
              />
            </div>
            <div className="mt-2 flex gap-1 overflow-x-auto">
              {emojiCategories.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => {
                    setCategory(item.value)
                    setQuery('')
                  }}
                  className={cn(
                    'min-w-fit rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors',
                    category === item.value && !query.trim()
                      ? 'bg-slate-950 text-white dark:bg-white dark:text-slate-950'
                      : 'text-slate-500 hover:bg-slate-100 hover:text-slate-950 dark:hover:bg-surface-800 dark:hover:text-white'
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <div className="max-h-[40dvh] overflow-y-auto p-2 sm:max-h-60">
            <div className="grid grid-cols-8 gap-1">
              {items.map((emoji, index) => (
                <button
                  key={`${emoji}-${index}`}
                  type="button"
                  onClick={() => {
                    onPick(emoji)
                    setOpen(false)
                  }}
                  className="grid h-9 w-full place-items-center rounded-lg text-xl transition-colors hover:bg-slate-100 dark:hover:bg-surface-800"
                  aria-label={`Вставить ${emoji}`}
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function AdminQueueFilters({
  folder,
  counts,
  assigneeScope,
  onFolderChange,
  onAssigneeChange,
}: {
  folder: TicketFolder
  counts: Record<TicketFolder, number>
  assigneeScope: AdminSupportAssigneeScope
  onFolderChange: (value: TicketFolder) => void
  onAssigneeChange: (value: AdminSupportAssigneeScope) => void
}) {
  const folderOptions = [
    { value: 'need-answer' as const, label: 'Нужно ответить' },
    { value: 'active' as const, label: 'Все активные' },
    { value: 'answered' as const, label: 'Ждём клиента' },
    { value: 'closed' as const, label: 'Архив' },
  ]

  return (
    <div className="mt-1.5 grid grid-cols-2 gap-1.5">
      <label>
        <span className="sr-only">Статус очереди</span>
        <select
          aria-label="Статус очереди"
          value={folder}
          onChange={(event) => onFolderChange(event.target.value as TicketFolder)}
          className="h-8 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 outline-none transition focus:border-violet-300 focus:ring-2 focus:ring-violet-500/10 dark:border-white/[0.09] dark:bg-black/15 dark:text-slate-300"
        >
          {folderOptions.map((item) => (
            <option key={item.value} value={item.value}>{item.label} · {counts[item.value]}</option>
          ))}
        </select>
      </label>
      <label>
        <span className="sr-only">Исполнитель очереди</span>
        <select
          aria-label="Исполнитель очереди"
          value={assigneeScope}
          onChange={(event) => onAssigneeChange(event.target.value as AdminSupportAssigneeScope)}
          className="h-8 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 outline-none transition focus:border-violet-300 focus:ring-2 focus:ring-violet-500/10 dark:border-white/[0.09] dark:bg-black/15 dark:text-slate-300"
        >
          <option value="all">Все исполнители</option>
          <option value="mine">Мои</option>
          <option value="unassigned">Без исполнителя</option>
        </select>
      </label>
    </div>
  )
}

function AdminConversationHeader({
  selected,
  staffMembers,
  currentStaffId,
  isPending,
  detailsOpen,
  onBack,
  onAssigneeChange,
  onStatusChange,
  onToggleDetails,
}: {
  selected: SupportTicket
  staffMembers: SupportStaffMember[]
  currentStaffId: string
  isPending: boolean
  detailsOpen: boolean
  onBack: () => void
  onAssigneeChange: (value: string | null) => void
  onStatusChange: (value: TicketStatus) => void
  onToggleDetails: () => void
}) {
  const renderAssigneeOptions = () => (
    <>
      <option value="">Без исполнителя</option>
      {staffMembers.map((staff) => (
        <option key={staff.id} value={staff.id}>
          {staff.name || staff.email}{staff.id === currentStaffId ? ' (вы)' : ''}
        </option>
      ))}
    </>
  )

  return (
    <div>
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onBack}
          className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-slate-200 text-slate-500 dark:border-white/10 dark:text-slate-300 xl:hidden"
          aria-label="Назад к обращениям"
        >
          <ArrowLeft className="h-4 w-4" />
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold tracking-[-0.01em] text-slate-950 dark:text-white sm:text-base">{selected.subject}</h2>
          <div className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
            {selected.user?.name || selected.user?.email || 'Пользователь'} · {supportCategoryLabel(selected.category)}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <label className="hidden sm:block">
            <span className="sr-only">Исполнитель обращения</span>
            <select
              aria-label="Исполнитель обращения"
              value={selected.assignee?.id ?? ''}
              onChange={(event) => onAssigneeChange(event.target.value || null)}
              disabled={isPending}
              className="h-8 max-w-40 rounded-lg border border-slate-200 bg-white pl-2.5 pr-7 text-[11px] font-medium text-slate-600 outline-none transition focus:border-violet-300 focus:ring-2 focus:ring-violet-500/10 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300"
            >
              {renderAssigneeOptions()}
            </select>
          </label>
          <label>
            <span className="sr-only">Статус обращения</span>
            <select
              aria-label="Статус обращения"
              value={selected.status}
              onChange={(event) => onStatusChange(event.target.value as TicketStatus)}
              disabled={isPending}
              className="h-8 max-w-36 rounded-lg border border-slate-200 bg-white pl-2.5 pr-7 text-[11px] font-medium text-slate-600 outline-none transition focus:border-violet-300 focus:ring-2 focus:ring-violet-500/10 dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300"
            >
              <option value="OPEN">Открыто</option>
              <option value="WAITING_ADMIN">Нужно ответить</option>
              <option value="WAITING_USER">Ждём клиента</option>
              <option value="CLOSED">Закрыто</option>
            </select>
          </label>
          <button
            type="button"
            className={cn(
              'grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-slate-200 text-slate-500 transition hover:bg-slate-50 hover:text-slate-950 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.06] dark:hover:text-white 2xl:hidden',
              detailsOpen && 'bg-slate-100 text-slate-950 dark:bg-white/[0.08] dark:text-white'
            )}
            onClick={onToggleDetails}
            aria-expanded={detailsOpen}
            aria-label="Контекст клиента"
            title="Контекст клиента"
          >
            <PanelRight className="h-4 w-4" />
          </button>
        </div>
      </div>
      <label className="mt-2 block sm:hidden">
        <span className="sr-only">Исполнитель обращения на телефоне</span>
        <select
          aria-label="Исполнитель обращения на телефоне"
          value={selected.assignee?.id ?? ''}
          onChange={(event) => onAssigneeChange(event.target.value || null)}
          disabled={isPending}
          className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2.5 text-xs text-slate-600 outline-none dark:border-white/10 dark:bg-white/[0.04] dark:text-slate-300"
        >
          {renderAssigneeOptions()}
        </select>
      </label>
    </div>
  )
}

function FolderTabs({
  folder,
  counts,
  mode,
  onChange,
}: {
  folder: TicketFolder
  counts: Record<TicketFolder, number>
  mode: 'user' | 'admin'
  onChange: (folder: TicketFolder) => void
}) {
  const items = mode === 'user' ? [
    { value: 'active' as const, label: 'Активные', icon: Inbox },
    { value: 'closed' as const, label: 'Архив', icon: Archive },
  ] : [
    { value: 'need-answer' as const, label: 'Ответить', icon: Timer },
    { value: 'active' as const, label: 'В работе', icon: Inbox },
    { value: 'answered' as const, label: 'Ждём', icon: CheckCircle2 },
    { value: 'closed' as const, label: 'Архив', icon: Archive },
  ]

  return (
    <div className={cn(
      'relative mt-2 grid grid-cols-2 gap-1 rounded-xl p-1',
      mode === 'admin'
        ? 'border border-slate-200/70 bg-slate-100/75 dark:border-white/[0.06] dark:bg-black/15'
        : 'border border-white/70 bg-slate-100/80 shadow-inner shadow-slate-950/[0.03] dark:border-white/[0.05] dark:bg-black/15'
    )}>
      {items.map((item) => {
        const Icon = item.icon
        const active = folder === item.value
        return (
          <button
            key={item.value}
            type="button"
            onClick={() => onChange(item.value)}
            className={cn(
              'flex min-w-0 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-all',
              active
                ? mode === 'admin'
                  ? 'bg-white text-slate-950 shadow-sm dark:bg-white/10 dark:text-white'
                  : 'bg-white text-fuchsia-700 shadow-sm dark:bg-white/10 dark:text-fuchsia-200'
                : 'text-slate-500 hover:bg-white/50 hover:text-slate-950 dark:text-slate-400 dark:hover:bg-white/5 dark:hover:text-white'
            )}
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{item.label}</span>
            </span>
            <span className={cn('rounded-full px-1.5 py-0.5 text-[10px] tabular-nums', active ? mode === 'admin' ? 'bg-slate-100 text-slate-700 dark:bg-black/15 dark:text-slate-200' : 'bg-fuchsia-50 text-fuchsia-700 dark:bg-black/15 dark:text-fuchsia-100' : 'bg-white/80 text-slate-500 dark:bg-white/5 dark:text-slate-400')}>
              {counts[item.value]}
            </span>
          </button>
        )
      })}
    </div>
  )
}

function TicketListItem({
  ticket,
  mode,
  slaWarningMinutes,
  slaBreachMinutes,
  selectedForBulk = false,
  onBulkSelectionChange,
  active,
  onClick,
}: {
  ticket: SupportTicket
  mode: 'user' | 'admin'
  slaWarningMinutes: number
  slaBreachMinutes: number
  selectedForBulk?: boolean
  onBulkSelectionChange?: () => void
  active: boolean
  onClick: () => void
}) {
  const unread = getUnreadCount(ticket, mode)
  const waitingAge = mode === 'admin' && ticket.status === 'WAITING_ADMIN'
    ? getWaitingAge(ticket.lastMessageAt, slaWarningMinutes, slaBreachMinutes)
    : null

  if (mode === 'admin') {
    const latestMessage = ticket.messages.at(-1)?.body || ticket.messages[0]?.body || 'Без сообщений'
    const customerName = ticket.user?.name || ticket.user?.email || 'Пользователь'
    const statusTone = ticket.status === 'WAITING_ADMIN'
      ? 'bg-red-500'
      : ticket.status === 'WAITING_USER'
        ? 'bg-emerald-500'
        : ticket.status === 'CLOSED'
          ? 'bg-slate-300 dark:bg-slate-600'
          : 'bg-violet-500'

    return (
      <div className={cn('group relative', selectedForBulk && 'bg-violet-50/70 dark:bg-violet-400/[0.06]')}>
        <input
          type="checkbox"
          checked={selectedForBulk}
          onChange={onBulkSelectionChange}
          aria-label={`Выбрать обращение ${customerName}`}
          className="absolute left-3 top-3.5 z-[1] h-4 w-4 rounded border-slate-300 text-violet-600 focus:ring-violet-500"
        />
        <button
          type="button"
          onClick={onClick}
          className={cn(
            'relative w-full py-2.5 pl-9 pr-3 text-left transition-colors',
            active
              ? 'bg-slate-100/90 text-slate-950 dark:bg-white/[0.07] dark:text-white'
              : 'hover:bg-slate-50 dark:hover:bg-white/[0.04]'
          )}
        >
          {active && <span className="absolute inset-y-0 left-0 w-0.5 bg-violet-500" />}
        <div className="flex min-w-0 items-center gap-2">
          <span className={cn('h-2 w-2 shrink-0 rounded-full', statusTone)} />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-900 dark:text-white">{customerName}</span>
          {unread > 0 && <span className="grid h-4 min-w-4 shrink-0 place-items-center rounded-full bg-red-600 px-1 text-[9px] font-bold text-white">{Math.min(unread, 9)}{unread > 9 ? '+' : ''}</span>}
          <span className="shrink-0 text-[11px] tabular-nums text-slate-400">{formatRelativeDate(ticket.lastMessageAt)}</span>
        </div>
        <div className="mt-1 flex min-w-0 items-center gap-2">
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-600 dark:text-slate-300">{ticket.subject}</span>
          {waitingAge && <span className={cn('shrink-0 text-[10px] font-semibold', waitingAge.textTone)}>{waitingAge.label}</span>}
        </div>
        <div className={cn('mt-0.5 truncate text-xs', unread > 0 ? 'text-slate-700 dark:text-slate-200' : 'text-slate-400')}>{latestMessage}</div>
        </button>
      </div>
    )
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'group relative w-full overflow-hidden rounded-2xl border p-3 text-left transition-all',
        active
          ? 'border-fuchsia-200 bg-gradient-to-r from-fuchsia-50/95 to-cyan-50/75 text-slate-950 shadow-sm ring-1 ring-fuchsia-500/[0.05] dark:border-fuchsia-400/25 dark:from-fuchsia-400/10 dark:to-cyan-400/[0.07] dark:text-white'
          : 'border-transparent hover:border-slate-200/80 hover:bg-slate-50/90 hover:shadow-sm dark:hover:border-white/[0.07] dark:hover:bg-white/[0.035]'
      )}
    >
      {active && <span className="absolute inset-y-4 left-0 w-[3px] rounded-full bg-gradient-to-b from-fuchsia-500 to-cyan-400" />}
      <div className="flex items-start gap-3">
        <div className="relative shrink-0">
          <CategoryIcon category={ticket.category} compact />
          {unread > 0 && <span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-red-600 px-1 text-[9px] font-bold text-white ring-2 ring-white dark:ring-surface-900">{Math.min(unread, 9)}{unread > 9 ? '+' : ''}</span>}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <div className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-950 dark:text-white">
              {ticket.subject}
            </div>
            <span className="shrink-0 text-xs tabular-nums text-slate-400">{formatRelativeDate(ticket.lastMessageAt)}</span>
          </div>
          <div className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
            {supportCategoryLabel(ticket.category)}
          </div>
          <div className={cn('mt-1.5 line-clamp-2 text-sm leading-5', unread > 0 ? 'font-medium text-slate-800 dark:text-slate-100' : 'text-slate-500 dark:text-slate-400')}>
            {ticket.messages.at(-1)?.body || ticket.messages[0]?.body || 'Без сообщений'}
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <TicketStatusBadge status={ticket.status} mode={mode} />
              {waitingAge && (
                <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold', waitingAge.tone)}>
                  <Clock3 className="h-3 w-3" />
                  {waitingAge.label}
                </span>
              )}
            </div>
            <ChevronRight className="h-4 w-4 text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-fuchsia-500 dark:text-slate-600" />
          </div>
        </div>
      </div>
    </button>
  )
}

function getWaitingAge(value: string, warningMinutes: number, breachMinutes: number) {
  const sla = getSupportSlaState(value, warningMinutes, breachMinutes)
  const label = sla.state === 'breached'
    ? `SLA просрочен · ${sla.duration}`
    : sla.state === 'warning'
      ? `SLA скоро · ${sla.duration}`
      : `Ждёт ${sla.duration}`
  const tone = sla.state === 'breached'
    ? 'bg-red-50 text-red-700 dark:bg-red-400/10 dark:text-red-200'
    : sla.state === 'warning'
      ? 'bg-amber-50 text-amber-700 dark:bg-amber-400/10 dark:text-amber-200'
      : 'bg-slate-100 text-slate-500 dark:bg-white/[0.06] dark:text-slate-300'
  const textTone = sla.state === 'breached'
    ? 'text-red-600 dark:text-red-300'
    : sla.state === 'warning'
      ? 'text-amber-600 dark:text-amber-300'
      : 'text-slate-400'
  return { label, tone, textTone }
}

function TicketActions({
  selected,
  mode,
  isPending,
  onUpdateStatus,
}: {
  selected: SupportTicket
  mode: 'user' | 'admin'
  isPending: boolean
  onUpdateStatus: (status: TicketStatus) => void
}) {
  return (
    <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
      {mode === 'admin' && selected.status === 'CLOSED' && (
        <button type="button" className="btn-secondary min-h-9 px-3 text-xs" onClick={() => onUpdateStatus('OPEN')} disabled={isPending}>
          <RotateCcw className="h-3.5 w-3.5" />
          Открыть снова
        </button>
      )}
      {mode === 'admin' && selected.status !== 'CLOSED' && selected.status !== 'WAITING_ADMIN' && (
        <button type="button" className="btn-secondary min-h-9 px-3 text-xs" onClick={() => onUpdateStatus('WAITING_ADMIN')} disabled={isPending}>
          <Timer className="h-3.5 w-3.5" />
          В работу
        </button>
      )}
      {mode === 'admin' && selected.status !== 'CLOSED' && selected.status !== 'WAITING_USER' && (
        <button type="button" className="btn-secondary min-h-9 px-3 text-xs" onClick={() => onUpdateStatus('WAITING_USER')} disabled={isPending}>
          <CheckCircle2 className="h-3.5 w-3.5" />
          Ждём клиента
        </button>
      )}
      {selected.status !== 'CLOSED' && (
        <button type="button" className="btn-secondary min-h-9 px-2.5 text-xs sm:px-3" onClick={() => onUpdateStatus('CLOSED')} disabled={isPending} aria-label="Закрыть обращение">
          <XCircle className="h-3.5 w-3.5" />
          <span className={mode === 'user' ? 'hidden sm:inline' : ''}>{mode === 'user' ? 'Закрыть' : 'В архив'}</span>
        </button>
      )}
    </div>
  )
}

function TicketSideMenu({
  selected,
  mode,
  returnTo,
  onAddNote,
  onClose,
}: {
  selected: SupportTicket | null
  mode: 'user' | 'admin'
  returnTo: string
  onAddNote: (body: string) => Promise<boolean>
  onClose?: () => void
}) {
  const [panelTab, setPanelTab] = useState<'context' | 'notes'>('context')
  const [noteBody, setNoteBody] = useState('')
  const [notePending, setNotePending] = useState(false)

  useEffect(() => {
    setNoteBody('')
    setPanelTab('context')
  }, [selected?.id])

  if (!selected) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-5 text-center text-sm text-slate-500">
        <MessageCircle className="mb-3 h-6 w-6 text-slate-300" />
        Выберите обращение
      </div>
    )
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-slate-100 px-3 pt-3 dark:border-white/[0.08]">
        <div className="flex items-center justify-between gap-3">
          <div className="truncate text-sm font-semibold tracking-tight text-slate-950 dark:text-white">Контекст обращения</div>
          {onClose && (
            <button
              type="button"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-950 dark:hover:bg-white/5 dark:hover:text-white"
              onClick={onClose}
              aria-label="Закрыть данные клиента"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="mt-2 flex gap-1" role="tablist" aria-label="Данные обращения">
          <button
            type="button"
            role="tab"
            aria-selected={panelTab === 'context'}
            onClick={() => setPanelTab('context')}
            className={cn(
              'border-b-2 px-2.5 py-2 text-xs font-semibold transition-colors',
              panelTab === 'context' ? 'border-violet-500 text-slate-950 dark:text-white' : 'border-transparent text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
            )}
          >
            Клиент
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={panelTab === 'notes'}
            onClick={() => setPanelTab('notes')}
            className={cn(
              'flex items-center gap-1.5 border-b-2 px-2.5 py-2 text-xs font-semibold transition-colors',
              panelTab === 'notes' ? 'border-amber-500 text-slate-950 dark:text-white' : 'border-transparent text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
            )}
          >
            Заметки
            {(selected.internalNotes ?? []).length > 0 && (
              <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-white/[0.08] dark:text-slate-300">{selected.internalNotes?.length}</span>
            )}
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {panelTab === 'context' ? (
          <div className="space-y-4">
            <div className="border-b border-slate-100 pb-4 dark:border-white/[0.08]">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="line-clamp-2 text-sm font-semibold text-slate-950 dark:text-white">{selected.subject}</div>
                  <div className="mt-1 text-xs text-slate-500">{supportCategoryLabel(selected.category)} · {formatRelativeDate(selected.lastMessageAt)}</div>
                </div>
                <TicketStatusBadge status={selected.status} mode={mode} />
              </div>
              <div className="mt-2 text-[11px] text-slate-400">Создано {formatDate(selected.createdAt)} · возраст {formatSupportTicketAge(selected.createdAt)} · {selected.messages.length} сообщ.</div>
            </div>

            {selected.user ? (
              <>
                <div className="flex items-center gap-3 border-b border-slate-100 pb-4 dark:border-white/[0.08]">
                  <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-600 dark:bg-white/[0.08] dark:text-slate-200">
                    <UserRound className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold text-slate-950 dark:text-white">{selected.user.name || 'Пользователь'}</div>
                    <div className="truncate text-xs text-slate-500" title={selected.user.email}>{selected.user.email}</div>
                  </div>
                  <a href={appendReturnTo(`/dashboard/admin/users?q=${encodeURIComponent(selected.user.email)}`, returnTo)} className="shrink-0 text-xs font-semibold text-violet-700 hover:text-slate-950 dark:text-violet-200 dark:hover:text-white">Профиль</a>
                </div>
                <SupportUserDiagnostics user={selected.user} returnTo={returnTo} />
              </>
            ) : (
              <div className="text-sm text-slate-500">Данные клиента недоступны</div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-start gap-2 border-b border-slate-100 pb-3 dark:border-white/[0.08]">
              <StickyNote className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
              <div>
                <div className="text-sm font-semibold text-slate-900 dark:text-white">Внутренние заметки</div>
                <div className="mt-0.5 text-xs text-slate-400">Их видит только команда поддержки</div>
              </div>
            </div>
            {(selected.internalNotes ?? []).length > 0 ? (
              <div className="space-y-2">
                {(selected.internalNotes ?? []).map((note) => (
                  <div key={note.id} className="rounded-xl bg-amber-50/70 px-3 py-2.5 text-xs dark:bg-amber-400/[0.06]">
                    <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-slate-700 dark:text-slate-200">{note.body}</div>
                    <div className="mt-1.5 text-[10px] text-slate-400">
                      {note.author?.name || note.author?.email || 'Сотрудник'} · {formatDate(note.createdAt)}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-slate-200 px-3 py-5 text-center text-xs text-slate-400 dark:border-white/10">Пока без заметок</div>
            )}
            <form
              className="space-y-2"
              onSubmit={async (event) => {
                event.preventDefault()
                if (!noteBody.trim() || notePending) return
                setNotePending(true)
                const saved = await onAddNote(noteBody)
                if (saved) setNoteBody('')
                setNotePending(false)
              }}
            >
              <label className="sr-only" htmlFor={`support-note-${selected.id}`}>Внутренняя заметка</label>
              <textarea
                id={`support-note-${selected.id}`}
                value={noteBody}
                onChange={(event) => setNoteBody(event.target.value)}
                placeholder="Контекст для коллег"
                maxLength={3000}
                className="min-h-24 w-full resize-y rounded-xl border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none transition placeholder:text-slate-400 focus:border-amber-300 focus:ring-4 focus:ring-amber-500/10 dark:border-white/10 dark:bg-white/[0.06] dark:text-white"
              />
              <button type="submit" className="btn-secondary min-h-9 w-full justify-center text-xs" disabled={notePending || !noteBody.trim()}>
                <StickyNote className="h-3.5 w-3.5" />
                {notePending ? 'Сохраняем...' : 'Добавить заметку'}
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  )
}

function SupportUserDiagnostics({ user, returnTo }: { user: NonNullable<SupportTicket['user']>; returnTo: string }) {
  const subscription = user.subscriptions?.[0] ?? null
  const payment = user.payments?.[0] ?? null
  const paymentSearchId = payment?.externalPaymentId || payment?.yookassaId || payment?.id || ''
  const syncProblems = [
    subscription?.pendingSync ? 'Подписка ждет синхронизацию' : '',
    payment?.provisioningError ? `Выдача: ${payment.provisioningError}` : '',
    payment?.remnashopSyncError ? `Remnashop: ${payment.remnashopSyncError}` : '',
  ].filter(Boolean)

  return (
    <div className="space-y-4">
      <div className="text-xs font-semibold uppercase tracking-wide text-slate-400">Состояние аккаунта</div>

      <div className="grid gap-2.5 text-xs">
        <DiagnosticRow
          label="Telegram"
          value={user.telegramUsername ? `@${user.telegramUsername}` : user.telegramId ? `ID ${user.telegramId}` : 'не привязан'}
          ok={Boolean(user.telegramId)}
        />
        <DiagnosticRow label="Remnashop" value={user.remnashopUserId ? `ID ${user.remnashopUserId}` : 'не связан'} ok={Boolean(user.remnashopUserId)} />
        <DiagnosticRow
          label="Remnawave"
          value={user.remnawaveUsername || (user.remnawaveId ? `ID ${user.remnawaveId}` : user.remnawaveUuid) || 'нет'}
          ok={Boolean(user.remnawaveId || user.remnawaveUsername || user.remnawaveUuid)}
          mono
        />
      </div>

      {subscription ? (
        <div className="border-t border-slate-100 pt-3 text-xs dark:border-white/10">
          <div className="text-slate-400">Подписка</div>
          <div className="font-semibold text-slate-900 dark:text-white">{subscription.plan?.name ?? 'Подписка'}</div>
          <div className="mt-1 text-slate-500">
            {supportSubscriptionStatusLabel(subscription.status)} до {formatDate(subscription.expireAt)}
          </div>
        </div>
      ) : (
        <div className="border-t border-amber-200 pt-3 text-xs text-amber-700 dark:border-amber-500/30 dark:text-amber-200">
          Активная подписка не найдена
        </div>
      )}

      {payment && (
        <div className="border-t border-slate-100 pt-3 text-xs dark:border-white/10">
          <div className="mb-1 text-slate-400">Последний платёж</div>
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-slate-900 dark:text-white">{payment.plan?.name ?? 'Платеж'}</span>
            <span className={cn(
              'rounded-full px-2 py-0.5 font-semibold',
              payment.status === 'SUCCEEDED'
                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-200'
                : payment.status === 'PENDING'
                  ? 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-200'
                  : 'bg-red-100 text-red-700 dark:bg-red-500/15 dark:text-red-200'
            )}>
              {supportPaymentStatusLabel(payment.status)}
            </span>
          </div>
          <div className="mt-1 text-slate-500">
            {formatSupportPrice(payment.amountKopecks)} · {paymentProviderLabel(payment.provider, payment.providerStatus)} · {formatDate(payment.paidAt ?? payment.createdAt)}
          </div>
          <div className="mt-1 truncate font-mono text-[10px] text-slate-400" title={paymentSearchId}>{paymentSearchId}</div>
          <div className="mt-2 grid gap-1 text-slate-500">
            <span>Выдача: {payment.subscriptionProvisionedAt ? 'готово' : 'нет'}</span>
            <span>Remnashop: {payment.remnashopSyncedAt ? 'записан' : 'нет записи'}</span>
          </div>
        </div>
      )}

      {syncProblems.length > 0 && (
        <div className="rounded-xl bg-red-50 p-3 text-xs text-red-700 dark:bg-red-500/10 dark:text-red-100">
          <div className="mb-1 font-semibold">Проблемы</div>
          <ul className="space-y-1">
            {syncProblems.map((problem) => <li key={problem}>{problem}</li>)}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-3 dark:border-white/10">
        <a href={appendReturnTo(`/dashboard/admin/payments?q=${encodeURIComponent(paymentSearchId || user.email)}`, returnTo)} className="btn-secondary h-9 justify-center px-2 text-xs">
          Платежи
        </a>
        <a href="/dashboard/admin/recovery" className="btn-secondary h-9 justify-center px-2 text-xs">
          Довыдача
        </a>
      </div>
    </div>
  )
}

function supportPaymentStatusLabel(status: string) {
  const labels: Record<string, string> = {
    PENDING: 'Ожидает',
    SUCCEEDED: 'Оплачен',
    CANCELED: 'Отменён',
    REFUNDED: 'Возврат',
  }
  return labels[status] ?? status
}

function supportSubscriptionStatusLabel(status: string) {
  const labels: Record<string, string> = {
    ACTIVE: 'Активна',
    LIMITED: 'Ограничена',
    PAUSED: 'На паузе',
    EXPIRED: 'Истекла',
    DISABLED: 'Отключена',
  }
  return labels[status] ?? status
}

function DiagnosticRow({ label, value, ok, mono = false }: { label: string; value: string; ok: boolean; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-slate-500">{label}</span>
      <span className={cn('truncate font-medium', ok ? 'text-emerald-600 dark:text-emerald-300' : 'text-slate-400', mono && 'font-mono')}>
        {value}
      </span>
    </div>
  )
}

function QuickReplies({
  mode,
  replies: configuredReplies = [],
  onPick,
  onEdit,
}: {
  mode: 'user' | 'admin'
  replies?: string[]
  onPick: (value: string) => void
  onEdit?: () => void
}) {
  const [open, setOpen] = useState(mode === 'user')
  const replies = mode === 'admin'
    ? configuredReplies.length > 0 ? configuredReplies : [
        'Проверяю и скоро вернусь с ответом.',
        'Готово, попробуйте подключиться еще раз.',
        'Пришлите, пожалуйста, скрин ошибки и модель устройства.',
        'Проверил оплату. Если доступ не появился, нажмите синхронизацию в кабинете.',
        'Закрою обращение после вашего подтверждения, что все работает.',
      ]
    : [
        'Не подключается VPN',
        'Оплата прошла, доступа нет',
        'Нужна помощь с приложением',
        'Хочу сменить устройство',
      ]

  if (mode === 'admin') {
    return (
      <div className="relative shrink-0">
        <button
          type="button"
          onClick={() => setOpen((current) => !current)}
          aria-expanded={open}
          aria-label="Открыть шаблоны ответов"
          title="Шаблоны ответов"
          className={cn(
            'grid h-10 w-10 place-items-center rounded-xl transition-colors',
            open ? 'bg-slate-100 text-slate-900 dark:bg-white/[0.08] dark:text-white' : 'text-slate-400 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-white/[0.06] dark:hover:text-white'
          )}
        >
          <FileText className="h-4 w-4" />
        </button>
        {open && (
          <div className="fixed inset-x-3 bottom-[calc(var(--app-mobile-nav-space)+0.5rem)] z-30 overflow-hidden rounded-2xl border border-slate-200 bg-white p-2 shadow-xl shadow-slate-950/10 dark:border-slate-800 dark:bg-surface-900 sm:absolute sm:bottom-12 sm:left-0 sm:right-auto sm:w-80">
            {onEdit ? (
              <div className="flex items-center justify-between gap-2 pb-1 pl-2">
                <span className="text-xs font-semibold text-slate-400">Шаблоны ответов</span>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false)
                    onEdit()
                  }}
                  aria-label="Настроить шаблоны и SLA"
                  title="Настроить шаблоны и SLA"
                  className="grid h-8 w-8 place-items-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-white/[0.06] dark:hover:text-white"
                >
                  <Settings2 className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <div className="px-2 pb-1.5 text-xs font-semibold text-slate-400">Шаблоны ответов</div>
            )}
            <div className="space-y-1">
              {replies.map((reply) => (
                <button
                  key={reply}
                  type="button"
                  onClick={() => {
                    onPick(reply)
                    setOpen(false)
                  }}
                  className="block w-full rounded-xl px-2.5 py-2 text-left text-xs leading-5 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-white/[0.06] dark:hover:text-white"
                >
                  {reply}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="flex items-center gap-2 overflow-hidden">
      <div className="shrink-0 text-xs font-medium text-slate-400">Быстрый ответ</div>
      <div className="flex min-w-0 gap-1.5 overflow-x-auto pb-0.5">
        {replies.map((reply) => (
          <button
            key={reply}
            type="button"
            onClick={() => onPick(reply)}
            className="max-w-64 shrink-0 truncate rounded-full bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-600 transition-colors hover:bg-cyan-50 hover:text-cyan-800 dark:bg-white/5 dark:text-slate-300 dark:hover:bg-cyan-400/10 dark:hover:text-cyan-100"
            title={reply}
          >
            {reply}
          </button>
        ))}
      </div>
    </div>
  )
}

function MessageBubble({ message, own, mode }: { message: SupportMessage; own: boolean; mode: 'user' | 'admin' }) {
  if (mode === 'admin') {
    const fromSupport = message.senderRole === 'ADMIN'
    const senderName = message.sender?.name || (fromSupport ? 'Поддержка' : 'Пользователь')

    return (
      <article className="flex gap-3 border-t border-slate-100 py-4 first:border-t-0 dark:border-white/[0.06]">
        <span className={cn(
          'grid h-8 w-8 shrink-0 place-items-center rounded-lg',
          fromSupport
            ? 'bg-violet-50 text-violet-600 dark:bg-violet-400/10 dark:text-violet-300'
            : 'bg-slate-100 text-slate-500 dark:bg-white/[0.06] dark:text-slate-300'
        )}>
          {fromSupport ? <Headphones className="h-4 w-4" /> : <UserRound className="h-4 w-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-xs font-semibold text-slate-700 dark:text-slate-200">{senderName}</span>
            <time className="shrink-0 text-[11px] tabular-nums text-slate-400">{formatDate(message.createdAt)}</time>
          </div>
          <div className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-800 [overflow-wrap:anywhere] dark:text-slate-100">{message.body}</div>
          {message.deliveryState === 'sending' && (
            <div className="mt-1 text-[11px] font-medium text-slate-400">Отправляем...</div>
          )}
          {message.attachments && message.attachments.length > 0 ? (
            <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
              {message.attachments.map((attachment) => (
                <a
                  key={attachment.id}
                  href={`/api/support/attachments/${attachment.id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-2 rounded-lg border border-slate-200 px-2.5 py-2 text-xs font-medium text-slate-600 transition-colors hover:bg-slate-50 dark:border-white/10 dark:text-slate-300 dark:hover:bg-white/[0.04]"
                >
                  <FileText className="h-4 w-4 shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{attachment.fileName}</span>
                  <span className="shrink-0 text-slate-400">{formatFileSize(attachment.sizeBytes)}</span>
                </a>
              ))}
            </div>
          ) : null}
        </div>
      </article>
    )
  }

  return (
    <div className={cn('flex items-end gap-2', own ? 'justify-end' : 'justify-start')}>
      {!own && (
        <span className="mb-1 grid h-7 w-7 shrink-0 place-items-center rounded-xl bg-white text-fuchsia-600 shadow-sm ring-1 ring-slate-200/80 dark:bg-white/[0.07] dark:text-fuchsia-300 dark:ring-white/10">
          {message.senderRole === 'ADMIN' ? <Headphones className="h-3.5 w-3.5" /> : <UserRound className="h-3.5 w-3.5" />}
        </span>
      )}
      <div
        className={cn(
          'max-w-[min(42rem,86%)] px-3.5 py-2.5 sm:max-w-[76%] sm:px-4 sm:py-3',
          own
              ? 'rounded-[1.25rem_1.25rem_0.35rem_1.25rem] bg-slate-950 text-white shadow-[0_10px_28px_-20px_rgba(15,23,42,0.55)] ring-1 ring-slate-950/20 dark:bg-fuchsia-400/[0.14] dark:text-slate-100 dark:ring-fuchsia-300/20'
              : 'rounded-[1.25rem_1.25rem_1.25rem_0.35rem] bg-white/95 text-slate-900 shadow-[0_10px_28px_-20px_rgba(15,23,42,0.55)] ring-1 ring-slate-200/90 dark:bg-white/[0.07] dark:text-white dark:ring-white/10'
        )}
      >
        <div className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm leading-relaxed">{message.body}</div>
        {message.deliveryState === 'sending' && (
          <div className="mt-1 text-[11px] font-medium opacity-60">Отправляем...</div>
        )}
        {message.attachments && message.attachments.length > 0 ? (
          <div className="mt-2 space-y-1.5">
            {message.attachments.map((attachment) => (
              <a
                key={attachment.id}
                href={`/api/support/attachments/${attachment.id}`}
                target="_blank"
                rel="noreferrer"
                className={cn(
                  'flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium ring-1 transition-colors',
                  own
                    ? 'bg-white/10 text-white ring-white/15 hover:bg-white/15 dark:bg-white/[0.06] dark:text-slate-100 dark:ring-white/10 dark:hover:bg-white/10'
                    : 'bg-slate-50 text-slate-700 ring-slate-200 hover:bg-slate-100 dark:bg-white/[0.05] dark:text-slate-200 dark:ring-white/10'
                )}
              >
                <FileText className="h-4 w-4 shrink-0" />
                <span className="min-w-0 flex-1 truncate">{attachment.fileName}</span>
                <span className="shrink-0 opacity-60">{formatFileSize(attachment.sizeBytes)}</span>
              </a>
            ))}
          </div>
        ) : null}
        <div className={cn('mt-1.5 text-xs', own ? 'text-white/50 dark:text-fuchsia-100/55' : 'text-slate-400')}>
          {message.senderRole === 'ADMIN' ? 'Поддержка' : 'Пользователь'} · {formatDate(message.createdAt)}
        </div>
      </div>
    </div>
  )
}

function AttachmentPicker({
  files,
  disabled,
  onChange,
  onError,
}: {
  files: File[]
  disabled: boolean
  onChange: (files: File[]) => void
  onError: (message: string) => void
}) {
  return (
    <label className="grid h-10 w-10 shrink-0 cursor-pointer place-items-center rounded-xl text-slate-400 transition hover:bg-slate-100 hover:text-fuchsia-600 dark:hover:bg-white/[0.07] dark:hover:text-fuchsia-300" title="Прикрепить файл">
      <Paperclip className="h-4 w-4" />
      <span className="sr-only">Прикрепить файл</span>
      <input
        type="file"
        multiple
        disabled={disabled}
        accept="image/jpeg,image/png,image/webp,application/pdf"
        className="sr-only"
        onChange={(event) => {
          const selected = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          const allowedTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
          if (selected.some((file) => !allowedTypes.has(file.type))) {
            onError('Поддерживаются JPG, PNG, WEBP и PDF.')
            return
          }
          if (selected.some((file) => file.size <= 0)) {
            onError('Нельзя прикрепить пустой файл.')
            return
          }
          if (selected.some((file) => file.size > 5 * 1024 * 1024)) {
            onError('Размер каждого файла должен быть не больше 5 МБ.')
            return
          }
          const next = [...files, ...selected]
          if (next.length > 3) {
            onError('Можно прикрепить не больше 3 файлов.')
            return
          }
          onError('')
          onChange(next)
        }}
      />
    </label>
  )
}

function SelectedAttachments({ files, onChange }: { files: File[]; onChange: (files: File[]) => void }) {
  if (files.length === 0) return null
  return (
    <div className="flex flex-wrap gap-1.5 px-1">
      {files.map((file, index) => (
        <span key={`${file.name}-${file.size}-${file.lastModified}`} className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-xs text-slate-600 dark:bg-white/[0.06] dark:text-slate-300">
          <Paperclip className="h-3 w-3 shrink-0" />
          <span className="max-w-48 truncate">{file.name}</span>
          <button
            type="button"
            className="rounded-full p-0.5 hover:bg-slate-200 dark:hover:bg-white/10"
            onClick={() => onChange(files.filter((_, fileIndex) => fileIndex !== index))}
            aria-label={`Убрать файл ${file.name}`}
          >
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
    </div>
  )
}

function formatFileSize(value: number) {
  if (value < 1024) return `${value} Б`
  if (value < 1024 * 1024) return `${Math.ceil(value / 1024)} КБ`
  return `${(value / (1024 * 1024)).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} МБ`
}

function EmptyFolder({ folder, mode, onCreate }: { folder: TicketFolder; mode: 'user' | 'admin'; onCreate?: () => void }) {
  const labels: Record<TicketFolder, string> = {
    active: 'Активных обращений нет',
    'need-answer': 'Новых сообщений нет',
    answered: 'Отвеченных обращений нет',
    closed: 'Архив пуст',
  }

  return (
    <div className="grid min-h-52 place-items-center px-4 py-10 text-center">
      <div>
        <div className="mx-auto mb-3 grid h-12 w-12 place-items-center rounded-2xl bg-gradient-to-br from-fuchsia-50 to-cyan-50 text-fuchsia-500 ring-1 ring-fuchsia-100/80 dark:from-fuchsia-400/10 dark:to-cyan-400/10 dark:text-fuchsia-300 dark:ring-white/[0.07]">
          {folder === 'need-answer' ? <BadgeCheck className="h-5 w-5" /> : <MessageCircle className="h-5 w-5" />}
        </div>
        <div className="font-medium">{labels[folder]}</div>
        <div className="mt-1 text-sm text-slate-500">{mode === 'user' && folder === 'active' ? 'Если нужна помощь, создайте новое обращение.' : 'Здесь появятся подходящие обращения.'}</div>
        {onCreate && folder === 'active' && <button type="button" onClick={onCreate} className="btn-secondary mt-4 min-h-10 px-3 text-xs"><MessageSquarePlus className="h-4 w-4" />Новое обращение</button>}
      </div>
    </div>
  )
}

function TicketStatusBadge({
  status,
  mode,
  active = false,
}: {
  status: TicketStatus
  mode: 'user' | 'admin'
  active?: boolean
}) {
  const className =
    status === 'CLOSED'
      ? 'badge-disabled'
      : status === 'WAITING_ADMIN'
        ? 'badge-limited'
        : status === 'WAITING_USER'
          ? 'badge-active'
          : 'badge-limited'

  return (
    <span className={cn(className, 'whitespace-nowrap', active && 'bg-white/15 text-white ring-1 ring-white/20 dark:bg-slate-950/10 dark:text-slate-950 dark:ring-slate-950/20')}>
      {supportStatusLabelForRole(status, mode)}
    </span>
  )
}

function formatDate(value: string) {
  return formatSupportDate(value)
}

function formatRelativeDate(value: string) {
  const timestamp = new Date(value).getTime()
  if (!Number.isFinite(timestamp)) return formatDate(value)

  const diffMs = Math.max(0, Date.now() - timestamp)
  const minutes = Math.floor(diffMs / 60_000)
  if (minutes < 1) return 'сейчас'
  if (minutes < 60) return `${minutes} мин`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} ч`

  const days = Math.floor(hours / 24)
  if (days < 7) return `${days} дн`
  return formatDate(value)
}
