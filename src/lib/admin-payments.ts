import type { Prisma } from '@prisma/client'
import { buildAdminPaymentSearchFilters } from '@/lib/admin-search'
import { readDeviceLimitAddonSnapshot } from '@/lib/device-limit-addon'
import { readPlanPurchaseSnapshot, resolveEffectiveDeviceLimit } from '@/lib/plan-purchase'
import { readBundledWhitelistAddonSnapshot, readWhitelistAddonSnapshot } from '@/lib/whitelist-addon'
import {
  type AdminPaymentChannelFilter,
  type AdminPaymentDeliveryFilter,
  type AdminPaymentOriginFilter,
  type AdminPaymentProviderFilter,
  type AdminPaymentPurchaseTypeFilter,
  type AdminPaymentRangeFilter,
  type AdminPaymentStatusFilter,
  type AdminPaymentsFilters,
  type PaymentItemSummary,
} from '@/lib/admin-payments-labels'

export * from '@/lib/admin-payments-labels'

const STATUS_VALUES = ['PENDING', 'SUCCEEDED', 'CANCELED', 'REFUNDED'] as const
const PROVIDER_VALUES = ['YOOKASSA', 'PAYANYWAY', 'PLATEGA', 'TELEGRAM_STARS', 'LOCAL'] as const
const DELIVERY_VALUES = ['DELIVERED', 'RETRY', 'REMNASHOP_RETRY'] as const
const PURCHASE_TYPE_VALUES = ['SUBSCRIPTION', 'WHITELIST_ADDON', 'DEVICE_LIMIT_ADDON'] as const
const CHANNEL_VALUES = ['WEB', 'MOBILE_APP', 'MINIAPP', 'BOT', 'ADMIN'] as const
const ORIGIN_VALUES = ['MANUAL', 'AUTO_RENEWAL'] as const
const RANGE_VALUES = ['TODAY', 'WEEK', '7D', '30D', 'CUSTOM'] as const

function parseEnum<const T extends readonly string[]>(
  value: string | undefined | null,
  allowed: T
): T[number] | 'ALL' {
  return value && allowed.includes(value) ? (value as T[number]) : 'ALL'
}

function normalizeDateInput(value: string | undefined | null): string {
  const trimmed = value?.trim() ?? ''
  return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : ''
}

export function parseAdminPaymentsFilters(
  raw: Record<string, string | undefined | null>
): AdminPaymentsFilters {
  const rawRange = parseEnum(raw.range, RANGE_VALUES)
  const range: AdminPaymentRangeFilter = rawRange === '7D' ? 'WEEK' : rawRange
  const legacyDelivery = raw.needsProvisioning === 'true' ? 'RETRY' : null
  const delivery = parseEnum(raw.delivery ?? legacyDelivery, DELIVERY_VALUES)

  return {
    q: raw.q?.trim() ?? '',
    status: parseEnum(raw.status, STATUS_VALUES) as AdminPaymentStatusFilter,
    provider: parseEnum(raw.provider, PROVIDER_VALUES) as AdminPaymentProviderFilter,
    delivery: delivery as AdminPaymentDeliveryFilter,
    purchaseType: parseEnum(raw.purchaseType, PURCHASE_TYPE_VALUES) as AdminPaymentPurchaseTypeFilter,
    channel: parseEnum(raw.channel, CHANNEL_VALUES) as AdminPaymentChannelFilter,
    origin: parseEnum(raw.origin, ORIGIN_VALUES) as AdminPaymentOriginFilter,
    range,
    from: normalizeDateInput(raw.from),
    to: normalizeDateInput(raw.to),
  }
}

export function hasActiveAdminPaymentsFilters(filters: AdminPaymentsFilters): boolean {
  return Boolean(
    filters.q
    || filters.status !== 'ALL'
    || filters.provider !== 'ALL'
    || filters.delivery !== 'ALL'
    || filters.purchaseType !== 'ALL'
    || filters.channel !== 'ALL'
    || filters.origin !== 'ALL'
    || filters.range !== 'ALL'
    || filters.from
    || filters.to
  )
}

export function countSecondaryAdminPaymentsFilters(filters: AdminPaymentsFilters): number {
  let count = 0
  if (filters.delivery !== 'ALL') count += 1
  if (filters.purchaseType !== 'ALL') count += 1
  if (filters.channel !== 'ALL') count += 1
  if (filters.origin !== 'ALL') count += 1
  if (filters.range === 'CUSTOM' && (filters.from || filters.to)) count += 1
  return count
}

function parseDateEdge(value: string, edge: 'start' | 'end'): Date | null {
  if (!value) return null
  const date = new Date(`${value}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}`)
  return Number.isNaN(date.getTime()) ? null : date
}

export function resolveAdminPaymentsDateRange(
  range: AdminPaymentRangeFilter,
  fromRaw: string,
  toRaw: string,
  now: Date = new Date()
): { from: Date | null; to: Date | null } {
  if (range === 'TODAY') {
    const start = new Date(now)
    start.setHours(0, 0, 0, 0)
    const end = new Date(now)
    end.setHours(23, 59, 59, 999)
    return { from: start, to: end }
  }
  if (range === 'WEEK' || range === '30D') {
    const start = new Date(now)
    start.setDate(start.getDate() - (range === '30D' ? 30 : 7))
    start.setHours(0, 0, 0, 0)
    return { from: start, to: now }
  }
  if (range === 'CUSTOM' || fromRaw || toRaw) {
    return {
      from: parseDateEdge(fromRaw, 'start'),
      to: parseDateEdge(toRaw, 'end'),
    }
  }
  return { from: null, to: null }
}

export function buildAdminPaymentsWhere(
  filters: AdminPaymentsFilters,
  options?: { omitStatusAndDelivery?: boolean; now?: Date }
): Prisma.PaymentWhereInput {
  const { from, to } = resolveAdminPaymentsDateRange(filters.range, filters.from, filters.to, options?.now)
  const omitStatus = options?.omitStatusAndDelivery === true

  const deliveryWhere: Prisma.PaymentWhereInput = omitStatus
    ? {}
    : filters.delivery === 'DELIVERED'
      ? { subscriptionProvisionedAt: { not: null } }
      : filters.delivery === 'RETRY'
        ? { status: 'SUCCEEDED', subscriptionProvisionedAt: null }
        : filters.delivery === 'REMNASHOP_RETRY'
          ? { status: 'SUCCEEDED', subscriptionProvisionedAt: { not: null }, remnashopSyncedAt: null }
          : {}

  return {
    ...(!omitStatus && filters.status !== 'ALL' ? { status: filters.status } : {}),
    ...(filters.provider !== 'ALL' ? { provider: filters.provider } : {}),
    ...deliveryWhere,
    ...(filters.purchaseType !== 'ALL' ? { purchaseType: filters.purchaseType } : {}),
    ...(filters.channel !== 'ALL' ? { purchaseChannel: filters.channel } : {}),
    ...(filters.origin !== 'ALL' ? { origin: filters.origin } : {}),
    ...(from || to
      ? {
          createdAt: {
            ...(from ? { gte: from } : {}),
            ...(to ? { lte: to } : {}),
          },
        }
      : {}),
    ...(filters.q ? { OR: buildAdminPaymentSearchFilters(filters.q) } : {}),
  }
}

function buildFilterSearchParams(filters: AdminPaymentsFilters): URLSearchParams {
  const params = new URLSearchParams()
  if (filters.q) params.set('q', filters.q)
  if (filters.status !== 'ALL') params.set('status', filters.status)
  if (filters.provider !== 'ALL') params.set('provider', filters.provider)
  if (filters.delivery !== 'ALL') params.set('delivery', filters.delivery)
  if (filters.purchaseType !== 'ALL') params.set('purchaseType', filters.purchaseType)
  if (filters.channel !== 'ALL') params.set('channel', filters.channel)
  if (filters.origin !== 'ALL') params.set('origin', filters.origin)
  if (filters.range !== 'ALL') params.set('range', filters.range)
  if (filters.range === 'CUSTOM' && filters.from) params.set('from', filters.from)
  if (filters.range === 'CUSTOM' && filters.to) params.set('to', filters.to)
  return params
}

export function buildAdminPaymentsHref(
  current: AdminPaymentsFilters,
  overrides: Partial<AdminPaymentsFilters>,
  returnTo?: string | null
): string {
  const merged: AdminPaymentsFilters = { ...current, ...overrides }
  const params = buildFilterSearchParams(merged)
  if (returnTo) params.set('returnTo', returnTo)
  const query = params.toString()
  return query ? `/dashboard/admin/payments?${query}` : '/dashboard/admin/payments'
}

export function buildAdminPaymentsExportHref(filters: AdminPaymentsFilters): string {
  const params = buildFilterSearchParams(filters)
  params.set('format', 'csv')
  return `/api/admin/payments?${params.toString()}`
}

export function resolvePaymentItemSummary(payment: {
  purchaseType: 'SUBSCRIPTION' | 'WHITELIST_ADDON' | 'DEVICE_LIMIT_ADDON'
  plan: {
    name: string
    durationDays: number
    deviceLimit: number
    unlimitedDevices?: boolean
  }
  deviceLimit: number | null
  planSnapshot: Prisma.JsonValue | null
  addonSnapshot: Prisma.JsonValue | null
  subscription?: { deviceLimit: number | null } | null
}): PaymentItemSummary {
  if (payment.purchaseType === 'WHITELIST_ADDON') {
    const addon = readWhitelistAddonSnapshot(payment.addonSnapshot)
    return {
      title: addon?.name ?? 'Доступ к серверам с белыми списками',
      subtitle: `Для тарифа ${payment.plan.name}`,
      switchFromPlanName: null,
      bundledWhitelistAddon: false,
    }
  }

  if (payment.purchaseType === 'DEVICE_LIMIT_ADDON') {
    const addon = readDeviceLimitAddonSnapshot(payment.addonSnapshot)
    return {
      title: 'Дополнительные устройства',
      subtitle: addon
        ? `+${addon.additionalDevices} (${addon.fromLimit} → ${addon.toLimit}) · ост. ${addon.remainingDays} дн.`
        : `Для тарифа ${payment.plan.name}`,
      switchFromPlanName: null,
      bundledWhitelistAddon: false,
    }
  }

  const purchase = readPlanPurchaseSnapshot(payment.planSnapshot)
  const bundled = Boolean(readBundledWhitelistAddonSnapshot(payment.addonSnapshot))
  const effectiveLimit = resolveEffectiveDeviceLimit({
    snapshot: payment.planSnapshot,
    paymentDeviceLimit: payment.deviceLimit,
    subscriptionDeviceLimit: payment.subscription?.deviceLimit,
    planDeviceLimit: payment.plan.deviceLimit,
  })
  const unlimitedDevices = purchase?.unlimitedDevices ?? payment.plan.unlimitedDevices === true
  const devicesPart = unlimitedDevices ? 'безлимит устройств' : `${effectiveLimit} устр.`
  const durationDays = purchase?.durationDays ?? payment.plan.durationDays
  const durationPart = purchase?.unlimitedDuration ? 'бессрочно' : `${durationDays} дн.`

  return {
    title: purchase?.name ?? payment.plan.name,
    subtitle: `${durationPart} · ${devicesPart}`,
    switchFromPlanName: purchase?.switchFromPlan?.name ?? null,
    bundledWhitelistAddon: bundled,
  }
}
