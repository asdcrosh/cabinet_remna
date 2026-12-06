'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useRouter } from 'next/navigation'
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import type { DragEndEvent, DragStartEvent } from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  ChevronDown,
  Edit3,
  GripVertical,
  Link2,
  Plus,
  Power,
  RefreshCw,
  Server,
  Trash2,
} from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import { formatPrice } from '@/lib/format'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/cn'
import { planAvailabilityLabels, type PlanAvailabilityValue } from '@/lib/plan-availability'
import { AdminModal } from '@/components/admin/admin-modal'
import { AdminActionsMenu } from '@/components/admin/admin-actions-menu'
import { AdminEmptyState } from '@/components/admin/admin-empty-state'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Checkbox } from '@/components/ui/checkbox'

export interface PlanAdminRow {
  id: string
  name: string
  description: string | null
  priceKopecks: number
  durationDays: number
  unlimitedDuration: boolean
  trafficLimitGb: number | null
  deviceLimit: number
  unlimitedDevices: boolean
  maxDeviceLimit: number
  deviceAddonEnabled: boolean
  extraDevicePriceKopecks: number
  activeInternalSquads: string[]
  whitelistAddonEnabled: boolean
  whitelistAddonPriceKopecks: number
  whitelistAddonInternalSquads: string[]
  availability: PlanAvailabilityValue
  allowedEmails: string[]
  allowedTelegramIds: string[]
  isPromo: boolean
  promoCodesEnabled: boolean
  isFeatured: boolean
  isActive: boolean
  paymentsCount: number
  subscriptionsCount: number
}

interface PlanFormState {
  name: string
  description: string
  priceRub: string
  durationDays: string
  unlimitedDuration: boolean
  trafficLimitGb: string
  unlimitedTraffic: boolean
  deviceLimit: string
  unlimitedDevices: boolean
  maxDeviceLimit: string
  deviceAddonEnabled: boolean
  extraDevicePriceRub: string
  activeInternalSquads: string
  whitelistAddonEnabled: boolean
  whitelistAddonPriceRub: string
  whitelistAddonInternalSquads: string
  availability: PlanAvailabilityValue
  allowedUsers: string
  isPromo: boolean
  promoCodesEnabled: boolean
  isFeatured: boolean
  isActive: boolean
}

interface RemnawaveSquad {
  uuid: string
  name: string
  isActive: boolean
}

const emptyForm: PlanFormState = {
  name: '',
  description: '',
  priceRub: '300',
  durationDays: '30',
  unlimitedDuration: false,
  trafficLimitGb: '200',
  unlimitedTraffic: false,
  deviceLimit: '5',
  unlimitedDevices: false,
  maxDeviceLimit: '5',
  deviceAddonEnabled: false,
  extraDevicePriceRub: '0',
  activeInternalSquads: '',
  whitelistAddonEnabled: false,
  whitelistAddonPriceRub: '200',
  whitelistAddonInternalSquads: '',
  availability: 'ALL',
  allowedUsers: '',
  isPromo: false,
  promoCodesEnabled: true,
  isFeatured: false,
  isActive: true,
}

export function PlansAdmin({ plans }: { plans: PlanAdminRow[] }) {
  const router = useRouter()
  const [orderedPlans, setOrderedPlans] = useState(plans)
  const [draggedPlanId, setDraggedPlanId] = useState<string | null>(null)
  const [reordering, setReordering] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [createForm, setCreateForm] = useState<PlanFormState>(emptyForm)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editForm, setEditForm] = useState<PlanFormState | null>(null)
  const [loadingId, setLoadingId] = useState<string | null>(null)
  const [squads, setSquads] = useState<RemnawaveSquad[]>([])
  const [squadsLoading, setSquadsLoading] = useState(false)
  const [squadsError, setSquadsError] = useState<string | null>(null)
  const [deleteCandidate, setDeleteCandidate] = useState<PlanAdminRow | null>(null)
  const orderedPlansRef = useRef(plans)
  const dragStartPlansRef = useRef<PlanAdminRow[] | null>(null)
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  )

  useEffect(() => {
    void loadSquads()
  }, [])

  useEffect(() => {
    orderedPlansRef.current = plans
    setOrderedPlans(plans)
  }, [plans])

  async function loadSquads() {
    setSquadsLoading(true)
    setSquadsError(null)
    try {
      const result = await apiFetch<{ squads: RemnawaveSquad[] }>('/api/admin/remnawave/squads')
      setSquads(result.squads)
    } catch (error) {
      setSquadsError(error instanceof Error ? error.message : 'Не удалось загрузить группы')
    } finally {
      setSquadsLoading(false)
    }
  }

  async function submit(form: PlanFormState, planId?: string) {
    const loadingKey = planId ?? 'create'
    setLoadingId(loadingKey)
    try {
      await apiFetch(planId ? `/api/admin/plans/${planId}` : '/api/admin/plans', {
        method: planId ? 'PATCH' : 'POST',
        body: JSON.stringify(toPayload(form)),
      })
      toast(planId ? 'Тариф обновлён' : 'Тариф создан', 'success')
      if (planId) {
        setEditingId(null)
        setEditForm(null)
      } else {
        setCreateForm(emptyForm)
        setCreateOpen(false)
      }
      router.refresh()
    } finally {
      setLoadingId(null)
    }
  }

  async function toggleActive(plan: PlanAdminRow) {
    setLoadingId(plan.id)
    try {
      await apiFetch(`/api/admin/plans/${plan.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !plan.isActive }),
      })
      toast(plan.isActive ? 'Тариф скрыт' : 'Тариф опубликован', 'success')
      router.refresh()
    } finally {
      setLoadingId(null)
    }
  }

  function requestDeletePlan(plan: PlanAdminRow) {
    if (plan.paymentsCount > 0 || plan.subscriptionsCount > 0) {
      toast('Используемый тариф можно только скрыть')
      return
    }
    setDeleteCandidate(plan)
  }

  async function deletePlan() {
    if (!deleteCandidate) return
    const plan = deleteCandidate
    setLoadingId(plan.id)
    try {
      await apiFetch(`/api/admin/plans/${plan.id}`, { method: 'DELETE' })
      toast('Тариф удалён', 'success')
      setDeleteCandidate(null)
      router.refresh()
    } finally {
      setLoadingId(null)
    }
  }

  async function copyPlanLink(plan: PlanAdminRow) {
    const url = `${window.location.origin}/dashboard/plans?plan=${encodeURIComponent(plan.id)}`
    try {
      await navigator.clipboard.writeText(url)
      toast('Ссылка на тариф скопирована', 'success')
    } catch {
      toast('Не удалось скопировать ссылку')
    }
  }

  function startEdit(plan: PlanAdminRow) {
    setEditingId(plan.id)
    setEditForm(formFromPlan(plan))
  }

  function closeEditor() {
    setCreateOpen(false)
    setEditingId(null)
    setEditForm(null)
  }

  function updatePlanOrder(nextPlans: PlanAdminRow[]) {
    orderedPlansRef.current = nextPlans
    setOrderedPlans(nextPlans)
  }

  function beginDrag(event: DragStartEvent) {
    dragStartPlansRef.current = orderedPlansRef.current
    setDraggedPlanId(String(event.active.id))
  }

  async function finishDrag(event: DragEndEvent) {
    const previousPlans = dragStartPlansRef.current ?? orderedPlansRef.current
    const sourcePlanId = String(event.active.id)
    const targetPlanId = event.over ? String(event.over.id) : null
    dragStartPlansRef.current = null
    setDraggedPlanId(null)

    if (!targetPlanId || sourcePlanId === targetPlanId) return

    const sourceIndex = previousPlans.findIndex((plan) => plan.id === sourcePlanId)
    const targetIndex = previousPlans.findIndex((plan) => plan.id === targetPlanId)
    if (sourceIndex < 0 || targetIndex < 0) return

    const nextPlans = arrayMove(previousPlans, sourceIndex, targetIndex)
    updatePlanOrder(nextPlans)

    setReordering(true)

    try {
      await apiFetch('/api/admin/plans/reorder', {
        method: 'PATCH',
        body: JSON.stringify({ planIds: nextPlans.map((plan) => plan.id) }),
      })
      toast('Порядок тарифов сохранён', 'success')
      router.refresh()
    } catch {
      updatePlanOrder(previousPlans)
    } finally {
      setReordering(false)
    }
  }

  function cancelDrag() {
    dragStartPlansRef.current = null
    setDraggedPlanId(null)
  }

  const squadById = useMemo(() => new Map(squads.map((squad) => [squad.uuid, squad])), [squads])
  const activePlansCount = orderedPlans.filter((plan) => plan.isActive).length
  const subscriptionsCount = orderedPlans.reduce((total, plan) => total + plan.subscriptionsCount, 0)
  const draggedPlan = draggedPlanId ? orderedPlans.find((plan) => plan.id === draggedPlanId) ?? null : null

  return (
    <div className="space-y-4">
      <section className="grid gap-3 rounded-3xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-white/[0.03] sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:p-4">
        <div className="grid grid-cols-3 divide-x divide-slate-200 rounded-2xl bg-slate-50 px-2 py-3 dark:divide-white/10 dark:bg-white/[0.035] sm:max-w-lg">
          <CatalogMetric value={orderedPlans.length} label="Тарифы" />
          <CatalogMetric value={activePlansCount} label="Активны" />
          <CatalogMetric value={subscriptionsCount} label="Подписки" />
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex">
          <button type="button" className="btn-secondary justify-center sm:flex-none" onClick={() => void loadSquads()} disabled={squadsLoading} aria-label="Обновить группы Remnawave">
            <RefreshCw className={cn('h-4 w-4', squadsLoading && 'animate-spin')} />
            <span>Группы</span>
          </button>
          <button type="button" className="btn-primary justify-center sm:flex-none" onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" />
            <span>Новый тариф</span>
          </button>
        </div>
      </section>

      <AdminModal
        open={createOpen}
        title="Новый тариф"
        description="Цена, срок, аудитория и группы Remnawave"
        onClose={closeEditor}
        size="xl"
        footer={(
          <button
            type="button"
            className="btn-primary w-full sm:w-auto"
            onClick={() => void submit(createForm)}
            disabled={loadingId === 'create' || isPlanConfigurationInvalid(createForm)}
          >
            {loadingId === 'create' ? 'Сохраняем...' : 'Создать тариф'}
          </button>
        )}
      >
        <PlanEditor
          form={createForm}
          setForm={setCreateForm}
          squads={squads}
          squadsLoading={squadsLoading}
          squadsError={squadsError}
        />
      </AdminModal>

      <AdminModal
        open={Boolean(editingId && editForm)}
        title={editForm ? `Редактировать «${editForm.name}»` : 'Редактировать тариф'}
        description="Изменения применятся к карточке тарифа после сохранения"
        onClose={closeEditor}
        size="xl"
        footer={editingId && editForm ? (
          <button
            type="button"
            className="btn-primary w-full sm:w-auto"
            onClick={() => void submit(editForm, editingId)}
            disabled={loadingId === editingId || isPlanConfigurationInvalid(editForm)}
          >
            {loadingId === editingId ? 'Сохраняем...' : 'Сохранить изменения'}
          </button>
        ) : undefined}
      >
        {editingId && editForm && (
          <PlanEditor
            form={editForm}
            setForm={(value) => {
              setEditForm((current) => {
                const base = current ?? editForm
                return typeof value === 'function' ? value(base) : value
              })
            }}
            squads={squads}
            squadsLoading={squadsLoading}
            squadsError={squadsError}
          />
        )}
      </AdminModal>

      {orderedPlans.length === 0 && (
        <AdminEmptyState
          title="Тарифов пока нет"
          description="Создайте первый тариф, чтобы пользователи могли оформить подписку."
          action={(
            <button type="button" onClick={() => setCreateOpen(true)} className="btn-primary">
              Создать первый тариф
            </button>
          )}
        />
      )}

      {orderedPlans.length > 0 && (
        <DndContext
          id="admin-plans-sortable"
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragStart={beginDrag}
          onDragEnd={(event) => void finishDrag(event)}
          onDragCancel={cancelDrag}
          accessibility={{
            screenReaderInstructions: {
              draggable: 'Нажмите пробел, чтобы поднять тариф. Используйте стрелки для перемещения. Нажмите пробел ещё раз, чтобы сохранить позицию, или Escape для отмены.',
            },
          }}
        >
          <div className="flex flex-col gap-3 rounded-2xl border border-violet-200/80 bg-violet-50/70 px-4 py-3 text-sm text-violet-950 dark:border-violet-400/20 dark:bg-violet-400/[0.06] dark:text-violet-100 sm:flex-row sm:items-center sm:justify-between">
            <span className="flex items-center gap-2.5">
              <span className="grid h-8 w-8 place-items-center rounded-lg border border-violet-200 bg-white text-violet-600 dark:border-violet-400/30 dark:bg-violet-400/10 dark:text-violet-200">
                <GripVertical className="h-4 w-4" />
              </span>
              <span><strong>Порядок каталога.</strong> Потяните тариф за маркер или используйте клавиатуру.</span>
            </span>
            <span className="shrink-0 font-medium text-violet-700 dark:text-violet-200">
              {reordering
                ? 'Сохраняем новый порядок...'
                : draggedPlan
                  ? `Перемещаем «${draggedPlan.name}»`
                  : 'Изменения сохраняются автоматически'}
            </span>
          </div>
          <SortableContext items={orderedPlans.map((plan) => plan.id)} strategy={verticalListSortingStrategy}>
            <div data-testid="admin-plan-grid" className="admin-list">
              <div className="admin-list-header grid-cols-[minmax(14rem,1.15fr)_minmax(12rem,.9fr)_minmax(12rem,.9fr)_2.5rem] items-center gap-x-6">
                <span>Тариф <span className="ml-2 hidden normal-case tracking-normal text-slate-400 lg:inline">порядок можно менять</span></span>
                <span>Условия</span>
                <span>Доступ и использование</span>
                <span className="sr-only">Действия</span>
              </div>
              {orderedPlans.map((plan) => (
                <SortablePlanCard
                  key={plan.id}
                  plan={plan}
                  squadById={squadById}
                  disabled={reordering}
                  loading={loadingId === plan.id}
                  onEdit={() => startEdit(plan)}
                  onCopy={() => void copyPlanLink(plan)}
                  onToggle={() => void toggleActive(plan)}
                  onDelete={() => requestDeletePlan(plan)}
                />
              ))}
            </div>
          </SortableContext>
          {typeof document !== 'undefined'
            ? createPortal(
                <DragOverlay
                  adjustScale={false}
                  dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}
                >
                  {draggedPlan ? <PlanDragOverlay plan={draggedPlan} /> : null}
                </DragOverlay>,
                document.body
              )
            : null}
        </DndContext>
      )}
      <ConfirmDialog
        open={Boolean(deleteCandidate)}
        title="Удалить тариф"
        description={deleteCandidate ? `Тариф «${deleteCandidate.name}» будет удалён из каталога. Это действие нельзя отменить.` : ''}
        confirmLabel="Удалить"
        loading={Boolean(deleteCandidate && loadingId === deleteCandidate.id)}
        onConfirm={() => void deletePlan()}
        onCancel={() => setDeleteCandidate(null)}
      />
    </div>
  )
}

function SortablePlanCard({
  plan,
  squadById,
  disabled,
  loading,
  onEdit,
  onCopy,
  onToggle,
  onDelete,
}: {
  plan: PlanAdminRow
  squadById: Map<string, RemnawaveSquad>
  disabled: boolean
  loading: boolean
  onEdit: () => void
  onCopy: () => void
  onToggle: () => void
  onDelete: () => void
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
    isOver,
  } = useSortable({
    id: plan.id,
    disabled,
    transition: {
      duration: 220,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    },
  })
  const selectedSquads = plan.activeInternalSquads.map((id) => squadById.get(id)).filter(Boolean) as RemnawaveSquad[]
  const unknownSquads = plan.activeInternalSquads.filter((id) => !squadById.has(id))
  const allowedUsersCount = new Set([...plan.allowedEmails, ...plan.allowedTelegramIds]).size
  const style: CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 10 : undefined,
  }

  return (
    <article
      ref={setNodeRef}
      style={style}
      data-testid="admin-plan-card"
      className={cn(
        'admin-list-row relative min-w-0 p-3.5 transition-[opacity,box-shadow,background-color] sm:p-4 lg:grid lg:grid-cols-[minmax(14rem,1.15fr)_minmax(12rem,.9fr)_minmax(12rem,.9fr)_auto] lg:items-center lg:gap-x-6',
        isDragging && 'bg-violet-100/50 opacity-25 shadow-inner dark:bg-violet-400/[0.08]',
        isOver && !isDragging && 'bg-violet-50/80 dark:bg-violet-400/[0.05]'
      )}
    >
      <div className="min-w-0">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <button
              ref={setActivatorNodeRef}
              type="button"
              className="inline-flex h-10 w-10 shrink-0 cursor-grab touch-none items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-500 shadow-sm transition-[border-color,background-color,color,transform,box-shadow] hover:border-violet-300 hover:bg-violet-50 hover:text-violet-700 hover:shadow-md active:cursor-grabbing active:scale-95 disabled:cursor-wait disabled:opacity-50 dark:border-white/10 dark:bg-white/[0.035] dark:text-slate-300 dark:hover:border-violet-400/40 dark:hover:bg-violet-400/10 dark:hover:text-violet-200"
              title="Изменить позицию тарифа"
              aria-label={`Изменить позицию тарифа ${plan.name}`}
              disabled={disabled}
              {...attributes}
              {...listeners}
            >
              <GripVertical className="h-5 w-5" />
            </button>
            <h3 className="break-words font-semibold tracking-tight">{plan.name}</h3>
            {!plan.isActive && <span className="badge-disabled">Скрыт</span>}
            {plan.isPromo && <span className="badge-limited">Пробный</span>}
          </div>
          {plan.description && <p className="mt-1 line-clamp-2 text-sm leading-5 text-slate-500 dark:text-slate-400">{plan.description}</p>}
        </div>
        <div className="mt-3 flex items-baseline gap-1.5 lg:mt-2">
          <span className="text-lg font-semibold tracking-tight text-slate-950 dark:text-white">{formatPrice(plan.priceKopecks)}</span>
          <span className="text-xs text-slate-400">
            {plan.unlimitedDuration ? 'бессрочно' : `за ${plan.durationDays} дн.`}
          </span>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2 lg:mt-0">
        <PlanFact label="Срок" value={plan.unlimitedDuration ? 'Бессрочно' : `${plan.durationDays} дней`} />
        <PlanFact label="Трафик" value={plan.trafficLimitGb == null ? 'Безлимит' : `${plan.trafficLimitGb} ГБ`} />
        <PlanFact
          label="Устройства"
          value={plan.unlimitedDevices
            ? 'Безлимит'
            : plan.deviceAddonEnabled && plan.maxDeviceLimit > plan.deviceLimit
            ? `${plan.deviceLimit}–${plan.maxDeviceLimit} · +${formatPrice(plan.extraDevicePriceKopecks)}`
            : String(plan.deviceLimit)}
        />
        <PlanFact label="Доступ" value={planAvailabilityLabels[plan.availability]} />
      </div>

      <div className="mt-3 min-w-0 rounded-2xl bg-slate-50 p-3 text-sm text-slate-500 dark:bg-white/[0.035] dark:text-slate-400 lg:mt-0 lg:rounded-none lg:bg-transparent lg:p-0 lg:dark:bg-transparent">
        {plan.activeInternalSquads.length > 0 ? (
          <div className="flex min-w-0 items-center gap-2">
            <Server className="h-4 w-4 shrink-0 text-slate-400" />
            <span className="min-w-0 break-words lg:truncate">
              {selectedSquads.slice(0, 2).map((squad) => squad.name).join(', ') || 'Группы не найдены'}
            </span>
            {plan.activeInternalSquads.length > 2 && <span className="shrink-0">+{plan.activeInternalSquads.length - 2}</span>}
            {unknownSquads.length > 0 && <span className="shrink-0 text-amber-600">{unknownSquads.length}?</span>}
          </div>
        ) : (
          <span>Без серверных групп</span>
        )}
        <div className="mt-2 flex flex-wrap gap-1.5 text-xs">
          {plan.isFeatured && <PlanTag>Выгодно</PlanTag>}
          {!plan.promoCodesEnabled && <PlanTag>Без скидок</PlanTag>}
          {plan.deviceAddonEnabled && (
            <PlanTag>Доп. устройства +{formatPrice(plan.extraDevicePriceKopecks)}</PlanTag>
          )}
          {plan.whitelistAddonEnabled && (
            <PlanTag>Белые списки +{formatPrice(plan.whitelistAddonPriceKopecks)}</PlanTag>
          )}
          {plan.availability === 'ALLOWED' && <PlanTag>{allowedUsersCount} польз.</PlanTag>}
          <PlanTag>{plan.subscriptionsCount} подписок</PlanTag>
          <PlanTag>{plan.paymentsCount} оплат</PlanTag>
        </div>
      </div>

      <div className="mt-3 flex justify-end border-t border-slate-100 pt-3 dark:border-white/[0.07] lg:mt-0 lg:border-0 lg:pt-0">
        <AdminActionsMenu compact label={`Действия: ${plan.name}`}>
          <PlanActions
            plan={plan}
            loading={loading}
            onEdit={onEdit}
            onCopy={onCopy}
            onToggle={onToggle}
            onDelete={onDelete}
          />
        </AdminActionsMenu>
      </div>
    </article>
  )
}

function PlanDragOverlay({ plan }: { plan: PlanAdminRow }) {
  return (
    <div className="flex min-w-[18rem] max-w-[32rem] cursor-grabbing items-center gap-3 rounded-2xl border border-violet-300 bg-white px-4 py-3 text-slate-950 shadow-2xl shadow-violet-950/20 ring-2 ring-violet-500/20 dark:border-violet-400/40 dark:bg-surface-900 dark:text-white">
      <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-400/15 dark:text-violet-200">
        <GripVertical className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{plan.name}</span>
        <span className="mt-0.5 block text-xs text-slate-500 dark:text-slate-400">
          {formatPrice(plan.priceKopecks)} · {plan.unlimitedDuration ? 'бессрочно' : `${plan.durationDays} дн.`}
        </span>
      </span>
      <span className="rounded-full bg-violet-100 px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.08em] text-violet-700 dark:bg-violet-400/15 dark:text-violet-200">
        Перемещение
      </span>
    </div>
  )
}

function CatalogMetric({ value, label }: { value: number; label: string }) {
  return (
    <div className="min-w-0 px-2 text-center sm:px-4 sm:text-left">
      <div className="truncate text-lg font-semibold tracking-tight text-slate-950 dark:text-white">{value}</div>
      <div className="truncate text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400">{label}</div>
    </div>
  )
}

function PlanFact({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-xl bg-slate-50 px-2.5 py-2 dark:bg-white/[0.035]">
      <div className="text-[10px] font-semibold uppercase tracking-[0.07em] text-slate-400">{label}</div>
      <div className="mt-0.5 truncate text-sm font-medium text-slate-800 dark:text-slate-100" title={value}>{value}</div>
    </div>
  )
}

function PlanTag({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full bg-white px-2 py-1 text-slate-500 ring-1 ring-slate-200 dark:bg-white/[0.04] dark:text-slate-300 dark:ring-white/10">
      {children}
    </span>
  )
}

function PlanActions({
  plan,
  loading,
  onEdit,
  onCopy,
  onToggle,
  onDelete,
}: {
  plan: PlanAdminRow
  loading: boolean
  onEdit: () => void
  onCopy: () => void
  onToggle: () => void
  onDelete: () => void
}) {
  return (
    <>
      <button type="button" className="btn-secondary min-h-10 px-3 py-2 text-xs" onClick={onEdit} aria-label={`Изменить тариф ${plan.name}`}>
        <Edit3 className="h-4 w-4" />
        Изменить
      </button>
      {plan.availability === 'LINK' ? (
        <button type="button" className="btn-secondary min-h-10 px-3 py-2 text-xs" onClick={onCopy} aria-label={`Скопировать ссылку на тариф ${plan.name}`}>
          <Link2 className="h-4 w-4" />
          Ссылка
        </button>
      ) : null}
      <button
        type="button"
        className={cn('btn-secondary min-h-10 px-3 py-2 text-xs', plan.isActive ? 'text-amber-700 dark:text-amber-200' : 'text-emerald-700 dark:text-emerald-200')}
        onClick={onToggle}
        disabled={loading}
        aria-label={`${plan.isActive ? 'Скрыть' : 'Опубликовать'} тариф ${plan.name}`}
      >
        <Power className="h-4 w-4" />
        {plan.isActive ? 'Скрыть' : 'Опубликовать'}
      </button>
      <button type="button" className="btn-secondary min-h-10 px-3 py-2 text-xs text-red-600 dark:text-red-300" onClick={onDelete} disabled={loading} aria-label={`Удалить тариф ${plan.name}`}>
        <Trash2 className="h-4 w-4" />
        Удалить
      </button>
    </>
  )
}

function PlanEditor({
  form,
  setForm,
  squads,
  squadsLoading,
  squadsError,
}: {
  form: PlanFormState
  setForm: (value: PlanFormState | ((current: PlanFormState) => PlanFormState)) => void
  squads: RemnawaveSquad[]
  squadsLoading: boolean
  squadsError: string | null
}) {
  const selected = useMemo(() => new Set(parseSquads(form.activeInternalSquads)), [form.activeInternalSquads])
  const selectedAddon = useMemo(
    () => new Set(parseSquads(form.whitelistAddonInternalSquads)),
    [form.whitelistAddonInternalSquads]
  )
  const set = <K extends keyof PlanFormState>(key: K, value: PlanFormState[K]) =>
    setForm((current) => ({ ...current, [key]: value }))
  const selectAllActive = () =>
    set('activeInternalSquads', squads.filter((squad) => squad.isActive).map((squad) => squad.uuid).join('\n'))
  const toggleSquad = (uuid: string) => {
    const next = selected.has(uuid) ? [...selected].filter((id) => id !== uuid) : [...selected, uuid]
    set('activeInternalSquads', next.join('\n'))
  }
  const toggleAddonSquad = (uuid: string) => {
    const next = selectedAddon.has(uuid)
      ? [...selectedAddon].filter((id) => id !== uuid)
      : [...selectedAddon, uuid]
    set('whitelistAddonInternalSquads', next.join('\n'))
  }
  const toggleWhitelistAddon = (enabled: boolean) => {
    setForm((current) => ({
      ...current,
      whitelistAddonEnabled: enabled,
      whitelistAddonPriceRub: enabled && Number(current.whitelistAddonPriceRub) <= 0
        ? '200'
        : current.whitelistAddonPriceRub,
    }))
  }
  const toggleDeviceAddon = (enabled: boolean) => {
    setForm((current) => ({
      ...current,
      deviceAddonEnabled: enabled,
      maxDeviceLimit: enabled && Number(current.maxDeviceLimit) <= Number(current.deviceLimit)
        ? String(Number(current.deviceLimit) + 1)
        : current.maxDeviceLimit,
      extraDevicePriceRub: enabled && Number(current.extraDevicePriceRub) <= 0
        ? '100'
        : current.extraDevicePriceRub,
    }))
  }
  const toggleUnlimitedDevices = (enabled: boolean) => {
    setForm((current) => ({
      ...current,
      unlimitedDevices: enabled,
      deviceAddonEnabled: enabled ? false : current.deviceAddonEnabled,
    }))
  }
  const deviceAddonMaxInvalid = form.deviceAddonEnabled && (
    !Number.isFinite(Number(form.maxDeviceLimit))
    || !Number.isFinite(Number(form.deviceLimit))
    || Number(form.maxDeviceLimit) <= Number(form.deviceLimit)
  )
  const deviceAddonPriceInvalid = form.deviceAddonEnabled
    && (!Number.isFinite(Number(form.extraDevicePriceRub)) || Number(form.extraDevicePriceRub) <= 0)
  const addonPriceInvalid = form.whitelistAddonEnabled
    && (!Number.isFinite(Number(form.whitelistAddonPriceRub)) || Number(form.whitelistAddonPriceRub) <= 0)
  const addonSquadsInvalid = form.whitelistAddonEnabled && selectedAddon.size === 0

  return (
    <div className="space-y-5">
      <EditorSection title="Основное" description="Название и текст, которые увидит пользователь.">
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]">
          <Field label="Название">
            <input value={form.name} onChange={(event) => set('name', event.target.value)} className="input" placeholder="Стандарт 30 дней" />
          </Field>
          <Field label="Описание">
            <textarea value={form.description} onChange={(event) => set('description', event.target.value)} className="input min-h-11 resize-y" placeholder="Короткое описание для карточки" />
          </Field>
        </div>
      </EditorSection>

      <EditorSection title="Условия тарифа" description="Цена, срок и пользовательские ограничения.">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <Field label="Цена, ₽">
            <input value={form.priceRub} onChange={(event) => set('priceRub', event.target.value)} className="input" type="number" min={0} step="0.01" />
          </Field>
          <Field label="Срок, дней">
            <input value={form.durationDays} onChange={(event) => set('durationDays', event.target.value)} className="input" type="number" min={1} disabled={form.unlimitedDuration} />
          </Field>
          <Field label="Включено устройств">
            <input value={form.deviceLimit} onChange={(event) => set('deviceLimit', event.target.value)} className="input" type="number" min={1} disabled={form.unlimitedDevices} />
          </Field>
          <Field label="Максимум устройств">
            <input value={form.maxDeviceLimit} onChange={(event) => set('maxDeviceLimit', event.target.value)} className="input" type="number" min={1} max={100} disabled={form.unlimitedDevices || !form.deviceAddonEnabled} aria-invalid={deviceAddonMaxInvalid} />
          </Field>
          <Field label="Доплата за устройство, ₽">
            <input value={form.extraDevicePriceRub} onChange={(event) => set('extraDevicePriceRub', event.target.value)} className="input" type="number" min={0} step="0.01" disabled={form.unlimitedDevices || !form.deviceAddonEnabled} aria-invalid={deviceAddonPriceInvalid} />
          </Field>
          <Field label="Трафик, ГБ">
            <input value={form.trafficLimitGb} onChange={(event) => set('trafficLimitGb', event.target.value)} className="input" type="number" min={1} disabled={form.unlimitedTraffic} placeholder="Безлимит" />
          </Field>
        </div>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <Toggle
            checked={form.unlimitedDuration}
            onChange={(value) => set('unlimitedDuration', value)}
            label="Безлимит по дням"
            description="Доступ без даты окончания"
          />
          <Toggle
            checked={form.unlimitedTraffic}
            onChange={(value) => set('unlimitedTraffic', value)}
            label="Безлимит по трафику"
            description="Лимит в гигабайтах не применяется"
          />
          <Toggle
            checked={form.unlimitedDevices}
            onChange={toggleUnlimitedDevices}
            label="Безлимит по устройствам"
            description="Количество устройств не ограничено"
          />
        </div>
        <div className="mt-2">
          {form.unlimitedDevices ? (
            <div className="rounded-xl border border-cyan-200 bg-cyan-50/70 px-3 py-3 text-sm text-cyan-950 dark:border-cyan-400/30 dark:bg-cyan-400/10 dark:text-cyan-100">
              Докупка устройств отключена: в тарифе уже действует безлимит.
            </div>
          ) : (
            <Toggle
              checked={form.deviceAddonEnabled}
              onChange={toggleDeviceAddon}
              label="Докупка устройств"
              description="Разрешить увеличивать лимит устройств"
            />
          )}
        </div>
        {deviceAddonMaxInvalid ? (
          <p className="mt-2 text-sm font-medium text-red-600 dark:text-red-300">
            Максимум устройств должен быть больше включённого количества.
          </p>
        ) : null}
        {deviceAddonPriceInvalid ? (
          <p className="mt-2 text-sm font-medium text-red-600 dark:text-red-300">
            Стоимость дополнительного устройства должна быть больше нуля.
          </p>
        ) : null}
      </EditorSection>

      <EditorSection title="Публикация и доступ" description="Кому показывать тариф и как он участвует в каталоге.">
        <Field label="Кому доступен тариф">
          <select value={form.availability} onChange={(event) => set('availability', event.target.value as PlanAvailabilityValue)} className="input">
            {Object.entries(planAvailabilityLabels).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </Field>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          <Toggle checked={form.isActive} onChange={(value) => set('isActive', value)} label="Опубликован" description="Доступен в каталоге" />
          <Toggle checked={form.isFeatured} onChange={(value) => set('isFeatured', value)} label="Выгодно" description="Метка и первое место в списке тарифов" />
          <Toggle checked={form.isPromo} onChange={(value) => set('isPromo', value)} label="Пробный" description="Промо-тариф" />
          <Toggle checked={form.promoCodesEnabled} onChange={(value) => set('promoCodesEnabled', value)} label="Промокоды" description="Скидки разрешены" />
        </div>
      </EditorSection>

      <EditorSection
        title="Дополнение: белые списки"
        description="Пользователь сможет купить доступ к выбранным группам на 30 дней."
      >
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(12rem,.45fr)]">
          <Toggle
            checked={form.whitelistAddonEnabled}
            onChange={toggleWhitelistAddon}
            label="Разрешить покупку дополнения"
            description="Показывать предложение в активной подписке"
          />
          <Field label="Цена дополнения, ₽">
            <input
              value={form.whitelistAddonPriceRub}
              onChange={(event) => set('whitelistAddonPriceRub', event.target.value)}
              className="input"
              type="number"
              min={0}
              step="0.01"
              disabled={!form.whitelistAddonEnabled}
              aria-invalid={addonPriceInvalid}
            />
          </Field>
        </div>
        {form.whitelistAddonEnabled ? (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-950 dark:border-amber-400/20 dark:bg-amber-400/10 dark:text-amber-100">
            Укажите цену и выберите ниже серверные группы с белыми списками. Через 30 дней после оплаты группы автоматически снимутся.
          </div>
        ) : null}
        {addonPriceInvalid ? (
          <p className="mt-2 text-sm font-medium text-red-600 dark:text-red-300">
            Цена дополнения должна быть больше нуля.
          </p>
        ) : null}
        <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {squads.map((squad) => (
            <button
              key={squad.uuid}
              type="button"
              disabled={!form.whitelistAddonEnabled}
              onClick={() => toggleAddonSquad(squad.uuid)}
              className={cn(
                'flex min-w-0 items-center gap-3 rounded-xl border px-3 py-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                selectedAddon.has(squad.uuid)
                  ? 'border-amber-300 bg-amber-50 text-amber-950 dark:border-amber-400/40 dark:bg-amber-400/10 dark:text-amber-100'
                  : 'border-slate-200 bg-white hover:border-slate-300 dark:border-white/10 dark:bg-surface-900/70'
              )}
            >
              <span className={cn('grid h-5 w-5 shrink-0 place-items-center rounded border text-xs', selectedAddon.has(squad.uuid) ? 'border-amber-500 bg-amber-500 text-white' : 'border-slate-300')}>
                {selectedAddon.has(squad.uuid) ? '✓' : ''}
              </span>
              <span className="min-w-0 truncate text-sm font-medium">{squad.name}</span>
            </button>
          ))}
        </div>
        {addonSquadsInvalid ? (
          <p className="mt-2 text-sm font-medium text-red-600 dark:text-red-300">
            Выберите хотя бы одну серверную группу.
          </p>
        ) : null}
        <details className="mt-4 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 dark:border-white/10 dark:bg-surface-900/60">
          <summary className="cursor-pointer text-xs font-medium text-slate-500">Ручной ввод UUID групп дополнения</summary>
          <textarea
            value={form.whitelistAddonInternalSquads}
            onChange={(event) => set('whitelistAddonInternalSquads', event.target.value)}
            className="input mt-2 min-h-[76px] resize-y font-mono text-xs"
            disabled={!form.whitelistAddonEnabled}
          />
        </details>
      </EditorSection>

      {form.availability === 'ALLOWED' && (
        <div className="rounded-3xl border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-500/20 dark:bg-amber-500/5 sm:p-5">
          <div className="font-semibold text-slate-950 dark:text-white">Разрешённые пользователи</div>
          <p className="mt-1 text-sm leading-5 text-slate-500">
            По одному email или Telegram ID на строку. При синхронизации этот список переносится из Remnashop.
          </p>
          <textarea
            value={form.allowedUsers}
            onChange={(event) => set('allowedUsers', event.target.value)}
            className="input mt-3 min-h-[110px] resize-y font-mono text-xs"
            placeholder={'user@example.com\n123456789'}
          />
        </div>
      )}

      <div className="rounded-3xl border border-slate-200 bg-slate-50/70 p-4 dark:border-white/10 dark:bg-white/[0.025] sm:p-5">
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <div className="font-semibold text-slate-950 dark:text-white">Группы Remnawave</div>
            <div className="mt-1 text-sm text-slate-500">Выберите серверные группы, доступные по тарифу.</div>
          </div>
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <button type="button" className="btn-secondary justify-center px-3 py-2 text-xs" onClick={selectAllActive}>Все активные</button>
            <button type="button" className="btn-secondary justify-center px-3 py-2 text-xs" onClick={() => set('activeInternalSquads', '')}>Очистить</button>
          </div>
        </div>
        {squads.length > 0 ? (
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {squads.map((squad) => (
              <button
                key={squad.uuid}
                type="button"
                onClick={() => toggleSquad(squad.uuid)}
                className={cn(
                  'flex min-w-0 items-center gap-3 rounded-xl border px-3 py-3 text-left transition-colors',
                  selected.has(squad.uuid)
                    ? 'border-cyan-300 bg-cyan-50 text-cyan-950 dark:border-cyan-400/40 dark:bg-cyan-400/10 dark:text-cyan-100'
                    : 'border-slate-200 bg-white hover:border-slate-300 dark:border-white/10 dark:bg-surface-900/70 dark:hover:border-white/20'
                )}
              >
                <span className={cn('grid h-5 w-5 shrink-0 place-items-center rounded border text-xs', selected.has(squad.uuid) ? 'border-cyan-500 bg-cyan-500 text-white' : 'border-slate-300')}>
                  {selected.has(squad.uuid) ? '✓' : ''}
                </span>
                <span className="min-w-0">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{squad.name}</span>
                    {!squad.isActive && <span className="badge-disabled">off</span>}
                  </span>
                  <span className="block truncate font-mono text-[10px] text-slate-400">{squad.uuid}</span>
                </span>
              </button>
            ))}
          </div>
        ) : (
          <div className="rounded-xl bg-slate-50 px-3 py-4 text-sm text-slate-500 dark:bg-white/5">
            {squadsLoading ? 'Загружаем группы...' : squadsError || 'Группы не найдены'}
          </div>
        )}
        <details className="mt-4 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 dark:border-white/10 dark:bg-surface-900/60">
          <summary className="flex cursor-pointer items-center gap-1 text-xs font-medium text-slate-500">
            <ChevronDown className="h-3.5 w-3.5" />
            Ручной ввод UUID
          </summary>
          <textarea value={form.activeInternalSquads} onChange={(event) => set('activeInternalSquads', event.target.value)} className="input mt-2 min-h-[76px] resize-y font-mono text-xs" />
        </details>
      </div>

    </div>
  )
}

function EditorSection({
  title,
  description,
  children,
}: {
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-surface-900/60 sm:p-5">
      <div className="mb-4">
        <h3 className="font-semibold text-slate-950 dark:text-white">{title}</h3>
        <p className="mt-1 text-sm leading-5 text-slate-500">{description}</p>
      </div>
      {children}
    </section>
  )
}

function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={cn('block', className)}>
      <span className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-200">{label}</span>
      {children}
    </label>
  )
}

function Toggle({
  checked,
  onChange,
  label,
  description,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  description?: string
}) {
  return (
    <Checkbox
      checked={checked}
      onChange={(event) => onChange(event.target.checked)}
      label={label}
      description={description}
      className={cn(
        'flex min-h-14 items-center rounded-xl border px-3 py-2.5 transition-colors',
        checked
          ? 'border-cyan-200 bg-cyan-50/70 dark:border-cyan-400/30 dark:bg-cyan-400/10'
          : 'border-slate-200 bg-white dark:border-white/10 dark:bg-white/[0.025]'
      )}
    />
  )
}

function formFromPlan(plan: PlanAdminRow): PlanFormState {
  return {
    name: plan.name,
    description: plan.description ?? '',
    priceRub: String(plan.priceKopecks / 100),
    durationDays: String(plan.durationDays),
    unlimitedDuration: plan.unlimitedDuration,
    trafficLimitGb: plan.trafficLimitGb == null ? '' : String(plan.trafficLimitGb),
    unlimitedTraffic: plan.trafficLimitGb == null,
    deviceLimit: String(plan.deviceLimit),
    unlimitedDevices: plan.unlimitedDevices,
    maxDeviceLimit: String(plan.maxDeviceLimit),
    deviceAddonEnabled: plan.deviceAddonEnabled,
    extraDevicePriceRub: String(plan.extraDevicePriceKopecks / 100),
    activeInternalSquads: plan.activeInternalSquads.join('\n'),
    whitelistAddonEnabled: plan.whitelistAddonEnabled,
    whitelistAddonPriceRub: String(plan.whitelistAddonPriceKopecks / 100),
    whitelistAddonInternalSquads: plan.whitelistAddonInternalSquads.join('\n'),
    availability: plan.availability,
    allowedUsers: [...plan.allowedEmails, ...plan.allowedTelegramIds].join('\n'),
    isPromo: plan.isPromo,
    promoCodesEnabled: plan.promoCodesEnabled,
    isFeatured: plan.isFeatured,
    isActive: plan.isActive,
  }
}

function isPlanConfigurationInvalid(form: PlanFormState) {
  if (form.unlimitedDevices && form.deviceAddonEnabled) return true
  const deviceAddonInvalid = form.deviceAddonEnabled && (
    !Number.isFinite(Number(form.maxDeviceLimit))
    || !Number.isFinite(Number(form.deviceLimit))
    || Number(form.maxDeviceLimit) <= Number(form.deviceLimit)
    || !Number.isFinite(Number(form.extraDevicePriceRub))
    || Number(form.extraDevicePriceRub) <= 0
  )
  if (deviceAddonInvalid) return true
  if (!form.whitelistAddonEnabled) return false
  const whitelistPrice = Number(form.whitelistAddonPriceRub)
  return !Number.isFinite(whitelistPrice)
    || whitelistPrice <= 0
    || parseSquads(form.whitelistAddonInternalSquads).length === 0
}

function toPayload(form: PlanFormState) {
  return {
    name: form.name,
    description: form.description || null,
    priceKopecks: Math.round(Number(form.priceRub) * 100),
    durationDays: Number(form.durationDays),
    unlimitedDuration: form.unlimitedDuration,
    trafficLimitGb: form.unlimitedTraffic || !form.trafficLimitGb ? null : Number(form.trafficLimitGb),
    deviceLimit: Number(form.deviceLimit),
    unlimitedDevices: form.unlimitedDevices,
    maxDeviceLimit: Number(form.maxDeviceLimit),
    deviceAddonEnabled: form.deviceAddonEnabled,
    extraDevicePriceKopecks: Math.round(Number(form.extraDevicePriceRub) * 100),
    activeInternalSquads: parseSquads(form.activeInternalSquads),
    whitelistAddonEnabled: form.whitelistAddonEnabled,
    whitelistAddonPriceKopecks: Math.round(Number(form.whitelistAddonPriceRub) * 100),
    whitelistAddonInternalSquads: parseSquads(form.whitelistAddonInternalSquads),
    availability: form.availability,
    allowedEmails: parseAllowedUsers(form.allowedUsers).emails,
    allowedTelegramIds: parseAllowedUsers(form.allowedUsers).telegramIds,
    isPromo: form.isPromo,
    promoCodesEnabled: form.promoCodesEnabled,
    isFeatured: form.isFeatured,
    isActive: form.isActive,
  }
}

function parseSquads(value: string) {
  return value.split(/[\s,;]+/).map((item) => item.trim()).filter(Boolean)
}

function parseAllowedUsers(value: string) {
  const items = value.split(/[\n,;]+/).map((item) => item.trim()).filter(Boolean)
  return {
    emails: Array.from(new Set(items.filter((item) => item.includes('@')).map((item) => item.toLowerCase()))),
    telegramIds: Array.from(new Set(items.filter((item) => /^\d+$/.test(item)))),
  }
}
