'use client'

import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Dispatch, ReactNode, SetStateAction } from 'react'
import { useRouter } from 'next/navigation'
import { createPortal } from 'react-dom'
import {
  AlertTriangle,
  Clock3,
  Edit3,
  Gift,
  History,
  Plus,
  Power,
  RefreshCw,
  ShieldCheck,
  TicketPercent,
  UserRound,
  X,
} from 'lucide-react'
import { apiFetch } from '@/lib/api-client'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/cn'
import { handleTabListKeyDown } from '@/lib/tab-keyboard'
import { AdminEmptyState } from '@/components/admin/admin-empty-state'
import { AdminActionsMenu } from '@/components/admin/admin-actions-menu'
import { LazyListLoader } from '@/components/admin/lazy-list-loader'
import { AutoSubmitForm } from '@/components/ui/auto-submit-form'
import { Switch } from '@/components/ui/switch'
import { useBodyScrollLock } from '@/lib/use-body-scroll-lock'
import { BonusBoxAttemptGrantPanel } from '@/components/admin/bonus-box-attempt-grant-panel'
import {
  emptyBonusBoxPrizeForm,
  estimatePrizeChance,
  formatChance,
  formatPrizeChance,
  formatDateOnly,
  formatDateTime,
  getEconomyWarnings,
  getFocusableElements,
  getPrizeStats,
  previewPrizeValue,
  prizeTypeLabel,
  audienceLabel,
  prizeValue,
  prizeValueFromParts,
  rarityClass,
  rarityLabel,
  sourceLabel,
  valueLabel,
  type BonusBoxOpeningAdminRow,
  type BonusBoxPrizeAdminRow,
  type BonusBoxPrizeFormState,
  type BonusBoxSettingsAdminRow,
  type PrizeAudience,
  type PrizeType,
  type Rarity,
} from '@/components/admin/bonus-box-prize-utils'

type AdminBonusTab = 'prizes' | 'history'
/** Части экрана для плоских вкладок нового дизайна. Без sections — прежний экран целиком. */
export type BonusBoxPrizesSection = 'catalog' | 'settings' | 'history'

export type { BonusBoxOpeningAdminRow, BonusBoxPrizeAdminRow, BonusBoxSettingsAdminRow }
type FormState = BonusBoxPrizeFormState
const emptyForm = emptyBonusBoxPrizeForm

export function BonusBoxPrizesAdmin({
  prizes,
  openings,
  settings,
  totalOpenings,
  pendingSyncCount,
  filteredOpenings,
  historyFilters,
  initialTab,
  canGrantAttempts,
  eligibleUsersCount,
  sections,
}: {
  prizes: BonusBoxPrizeAdminRow[]
  openings: BonusBoxOpeningAdminRow[]
  settings: BonusBoxSettingsAdminRow
  totalOpenings: number
  pendingSyncCount: number
  filteredOpenings: number
  historyFilters: {
    q: string
    prizeId: string
    sync: string
    from: string
    to: string
  }
  initialTab: AdminBonusTab
  canGrantAttempts: boolean
  eligibleUsersCount: number
  sections?: BonusBoxPrizesSection[]
}) {
  // Плоский режим (новый дизайн): без свёрнутых блоков и подвкладок, массовое начисление — в шапке раздела.
  const flat = Boolean(sections)
  const show = (section: BonusBoxPrizesSection) => !sections || sections.includes(section)
  const router = useRouter()
  const [editingId, setEditingId] = useState<string | null>(null)
  const [form, setForm] = useState<FormState>(emptyForm)
  const [loading, setLoading] = useState(false)
  const [syncLoading, setSyncLoading] = useState(false)
  const [settingsLoading, setSettingsLoading] = useState(false)
  const [activeTab, setActiveTab] = useState<AdminBonusTab>(initialTab)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [settingsForm, setSettingsForm] = useState<BonusBoxSettingsAdminRow>(settings)

  const editingPrize = useMemo(() => prizes.find((prize) => prize.id === editingId) ?? null, [editingId, prizes])
  const stats = useMemo(() => getPrizeStats(prizes), [prizes])
  const economyWarnings = useMemo(
    () => getEconomyWarnings(prizes, settingsForm),
    [prizes, settingsForm]
  )
  const estimatedChance = useMemo(
    () => estimatePrizeChance(prizes, editingId, editingPrize, form),
    [editingId, editingPrize, form, prizes]
  )

  async function submit() {
    if (form.type === 'WHITELIST_DAYS' && form.internalSquads.length === 0) {
      toast('Выберите сквады для награды «Белые списки»', 'error')
      return
    }
    setLoading(true)
    try {
      await apiFetch(editingId ? `/api/admin/bonus-box/prizes/${editingId}` : '/api/admin/bonus-box/prizes', {
        method: editingId ? 'PATCH' : 'POST',
        body: JSON.stringify(toPayload(form)),
      })
      toast(editingId ? 'Подарок обновлён' : 'Подарок создан', 'success')
      resetForm()
      router.refresh()
    } catch {
      // apiFetch уже покажет toast
    } finally {
      setLoading(false)
    }
  }

  async function toggleActive(prize: BonusBoxPrizeAdminRow) {
    try {
      await apiFetch(`/api/admin/bonus-box/prizes/${prize.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !prize.isActive }),
      })
      toast(prize.isActive ? 'Подарок отключён' : 'Подарок включён', 'success')
      router.refresh()
    } catch {
      // apiFetch уже покажет toast
    }
  }

  async function saveSettings() {
    setSettingsLoading(true)
    try {
      await apiFetch('/api/admin/bonus-box/settings', {
        method: 'PATCH',
        body: JSON.stringify(settingsForm),
      })
      toast('Настройки рулетки сохранены', 'success')
      router.refresh()
    } catch {
      // apiFetch уже покажет toast
    } finally {
      setSettingsLoading(false)
    }
  }

  async function retryPendingSyncs() {
    setSyncLoading(true)
    try {
      const result = await apiFetch<{ attempted: number; synced: number; pending: number }>(
        '/api/admin/bonus-box/sync',
        { method: 'POST' }
      )
      if (result.attempted === 0) {
        toast('Начислений для повтора не найдено', 'success')
      } else if (result.synced === result.attempted) {
        toast(`Синхронизировано начислений: ${result.synced}`, 'success')
      } else {
        toast(`Синхронизировано ${result.synced} из ${result.attempted}. Осталось: ${result.pending}`)
      }
      router.refresh()
    } catch {
      // apiFetch уже покажет toast
    } finally {
      setSyncLoading(false)
    }
  }

  function startEdit(prize: BonusBoxPrizeAdminRow) {
    setEditingId(prize.id)
    setDrawerOpen(true)
    setForm({
      title: prize.title,
      description: prize.description ?? '',
      type: prize.type,
      internalSquads: prize.internalSquads ?? [],
      value: String(prize.value),
      weight: String(prize.weight),
      rarity: prize.rarity,
      audience: prize.audience,
      isActive: prize.isActive,
      maxWins: prize.maxWins == null ? '' : String(prize.maxWins),
      promoExpiresInDays: prize.promoExpiresInDays == null ? '' : String(prize.promoExpiresInDays),
      estimatedCostRubles: String(prize.estimatedCostKopecks / 100),
      eventOnly: prize.eventOnly,
    })
  }

  function startCreate() {
    setEditingId(null)
    setForm(emptyForm)
    setDrawerOpen(true)
  }

  function resetForm() {
    setEditingId(null)
    setForm(emptyForm)
    setDrawerOpen(false)
  }

  function changePrizeType(type: PrizeType) {
    setForm((current) => ({
      ...current,
      type,
      value: type === 'NO_PRIZE' ? '0' : current.value === '0' ? '1' : current.value,
      rarity: type === 'NO_PRIZE' ? 'COMMON' : current.rarity,
      promoExpiresInDays: type === 'PROMO_CODE_PERCENT' ? current.promoExpiresInDays : '',
    }))
  }

  const retrySyncButton = pendingSyncCount > 0 ? (
    <button
      type="button"
      className="btn-secondary w-full shrink-0 justify-center sm:w-auto"
      onClick={retryPendingSyncs}
      disabled={syncLoading}
    >
      <RefreshCw className={cn('h-4 w-4', syncLoading && 'animate-spin')} />
      {syncLoading ? 'Повторяем...' : 'Повторить начисления'}
    </button>
  ) : null

  const settingsFields = (
    <>
      <div className="grid gap-3 xl:grid-cols-2">
        <SettingsCard
          title="Гарантия редкого"
          description="Гарантировать редкий приз после серии обычных исходов."
          checked={settingsForm.pityEnabled}
          onToggle={(checked) => setSettingsForm((current) => ({ ...current, pityEnabled: checked }))}
          fieldLabel="Открытий до гарантии"
          fieldValue={settingsForm.pityOpenings}
          fieldMin={2}
          fieldMax={100}
          fieldDisabled={!settingsForm.pityEnabled}
          onFieldChange={(value) => setSettingsForm((current) => ({ ...current, pityOpenings: value }))}
        />
        <SettingsCard
          title="Лучший выигрыш"
          description="Показывать лучший недавний результат пользователя."
          checked={settingsForm.showBestRecentOpening}
          onToggle={(checked) => setSettingsForm((current) => ({ ...current, showBestRecentOpening: checked }))}
          fieldLabel="Промокодов в кабинете"
          fieldValue={settingsForm.activePromoRewardsLimit}
          fieldMin={0}
          fieldMax={12}
          onFieldChange={(value) => setSettingsForm((current) => ({ ...current, activePromoRewardsLimit: value }))}
        />
        <SettingsCard
          title="Объединение промокодов"
          description="Пользователь меняет несколько своих промокодов из рулетки на один: max(лучший, ⌊сумма × коэффициент⌋), не выше потолка."
          checked={settingsForm.promoMergeEnabled}
          onToggle={(checked) => setSettingsForm((current) => ({ ...current, promoMergeEnabled: checked }))}
          fieldLabel="Потолок скидки, %"
          fieldValue={settingsForm.promoMergeCapPercent}
          fieldMin={5}
          fieldMax={99}
          fieldDisabled={!settingsForm.promoMergeEnabled}
          onFieldChange={(value) => setSettingsForm((current) => ({ ...current, promoMergeCapPercent: value }))}
          extraField={{
            label: 'Коэффициент суммы, %',
            value: settingsForm.promoMergeCoefficient,
            min: 10,
            max: 100,
            onChange: (value) => setSettingsForm((current) => ({ ...current, promoMergeCoefficient: value })),
          }}
        />
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.035]">
          <Switch
            checked={settingsForm.weeklyReminderEnabled}
            onCheckedChange={(checked) => setSettingsForm((current) => ({ ...current, weeklyReminderEnabled: checked }))}
            label="Напоминание о рулетке"
            description="В день еженедельной попытки вечером пишем тем, у кого есть неиспользованное вращение."
          />
        </div>
      </div>
      <div className="mt-3 flex justify-end">
        <button type="button" className="btn-primary w-full justify-center sm:w-auto" onClick={saveSettings} disabled={settingsLoading}>
          <ShieldCheck className="h-4 w-4" />
          {settingsLoading ? 'Сохраняем...' : 'Сохранить настройки'}
        </button>
      </div>
    </>
  )

  return (
    <div className="page-stack">
      {show('catalog') && (
      <section className="rounded-3xl border border-slate-200 bg-white p-4 dark:border-white/[0.08] dark:bg-white/[0.035] sm:p-5">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h2 className="text-lg font-semibold tracking-tight text-slate-950 dark:text-white">Состав подарков</h2>
              <p className="mt-1 text-sm text-slate-500">Вес определяет шанс среди активных исходов.</p>
            </div>
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
              {retrySyncButton}
              <button type="button" className="btn-primary w-full shrink-0 justify-center sm:w-auto" onClick={startCreate}>
                <Plus className="h-4 w-4" />
                Создать подарок
              </button>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <SummaryCell label="Активных" value={`${stats.active}/${prizes.length}`} />
            <SummaryCell label="Шанс награды" value={formatChance(stats.rewardChance)} />
            <SummaryCell label="Без подарка" value={formatChance(stats.noPrizeChance)} tone="danger" />
            <SummaryCell label="Открытий" value={totalOpenings} />
            <SummaryCell label="Ожидают синхронизации" value={pendingSyncCount} tone={pendingSyncCount > 0 ? 'danger' : undefined} />
          </div>

          <PrizeProbabilityBoard prizes={prizes} />

          {economyWarnings.length > 0 && (
            <div className="mt-4 border-t border-slate-100 pt-4 dark:border-white/10" role="status">
              <div className="flex items-center gap-2 text-sm font-semibold text-amber-800 dark:text-amber-200">
                <AlertTriangle className="h-4 w-4" />
                Проверьте настройку рулетки
              </div>
              <div className="mt-3 divide-y divide-slate-100 border-y border-slate-100 dark:divide-white/10 dark:border-white/10">
                {economyWarnings.map((warning) => (
                  <div
                    key={warning.title}
                    className={cn(
                      'border-l-2 py-2.5 pl-3',
                      warning.tone === 'danger' ? 'border-red-500' : 'border-amber-400'
                    )}
                  >
                    <div className="text-sm font-semibold text-slate-900 dark:text-white">{warning.title}</div>
                    <div className="mt-0.5 text-xs leading-5 text-slate-500 dark:text-slate-400">{warning.detail}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
      </section>
      )}

      {flat && show('settings') && (
        <section
          aria-labelledby="bonus-roulette-settings-title"
          className="rounded-3xl border border-slate-200 bg-white p-4 dark:border-white/[0.08] dark:bg-white/[0.035] sm:p-5"
        >
          <h2 id="bonus-roulette-settings-title" className="text-lg font-semibold tracking-tight text-slate-950 dark:text-white">Настройки рулетки</h2>
          <p className="mt-1 text-sm text-slate-500">Гарантия редкого приза, промокоды в кабинете и их объединение.</p>
          <div className="mt-4">{settingsFields}</div>
        </section>
      )}

      {!flat && (
      <details className="overflow-hidden rounded-3xl border border-slate-200 bg-white dark:border-white/[0.08] dark:bg-white/[0.035]">
        <summary className="cursor-pointer px-4 py-3 font-semibold">Настройки рулетки</summary>
        <div className="border-t border-slate-100 p-4 dark:border-white/10">
          {settingsFields}
          {canGrantAttempts && (
            <BonusBoxAttemptGrantPanel eligibleUsersCount={eligibleUsersCount} />
          )}
        </div>
      </details>
      )}

      {!flat && (
      <div
        className="grid grid-cols-2 gap-1 rounded-2xl bg-slate-100 p-1 dark:bg-white/[0.05]"
        role="tablist"
        aria-label="Состав и история подарков"
        onKeyDown={handleTabListKeyDown}
      >
        <AdminTabButton
          id="bonus-admin-tab-prizes"
          controls="bonus-admin-panel-prizes"
          active={activeTab === 'prizes'}
          icon={<Gift className="h-4 w-4" />}
          label="Состав"
          meta={`${prizes.length}`}
          onClick={() => setActiveTab('prizes')}
        />
        <AdminTabButton
          id="bonus-admin-tab-history"
          controls="bonus-admin-panel-history"
          active={activeTab === 'history'}
          icon={<History className="h-4 w-4" />}
          label="История"
          meta={`${totalOpenings}`}
          onClick={() => setActiveTab('history')}
        />
      </div>
      )}

      {(flat ? show('catalog') : activeTab === 'prizes') && (
        <section
          {...(flat
            ? { 'aria-label': 'Состав призов' }
            : { id: 'bonus-admin-panel-prizes', role: 'tabpanel', 'aria-labelledby': 'bonus-admin-tab-prizes' })}
          className="overflow-hidden rounded-3xl border border-slate-200 bg-white divide-y divide-slate-200 dark:border-white/10 dark:bg-white/[0.025] dark:divide-white/[0.07]"
        >
          {prizes.map((prize) => (
            <PrizeAdminRow
              key={prize.id}
              prize={prize}
              onEdit={() => startEdit(prize)}
              onToggle={() => toggleActive(prize)}
            />
          ))}
          {prizes.length === 0 && (
            <AdminEmptyState
              title="Подарков пока нет"
              description="Добавьте первый подарок для Подарочного бокса."
              surface="plain"
            />
          )}
        </section>
      )}

      {(flat ? show('history') : activeTab === 'history') && (
        <div
          {...(flat
            ? {}
            : { id: 'bonus-admin-panel-history', role: 'tabpanel', 'aria-labelledby': 'bonus-admin-tab-history' })}
          className="space-y-4"
        >
          <BonusBoxOpeningHistory
            openings={openings}
            prizes={prizes}
            filters={historyFilters}
            total={filteredOpenings}
            action={flat ? retrySyncButton : null}
          />
          <LazyListLoader loaded={openings.length} total={filteredOpenings} />
        </div>
      )}

      {show('catalog') && (
      <PrizeEditorDrawer
        open={drawerOpen}
        editingPrize={editingPrize}
        form={form}
        loading={loading}
        onClose={resetForm}
        onSubmit={submit}
        onChange={setForm}
        onTypeChange={changePrizeType}
        estimatedChance={estimatedChance}
      />
      )}
    </div>
  )
}

function AdminTabButton({
  active,
  id,
  controls,
  icon,
  label,
  meta,
  onClick,
}: {
  active: boolean
  id: string
  controls: string
  icon: ReactNode
  label: string
  meta: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      role="tab"
      id={id}
      aria-controls={controls}
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      className={cn(
        'flex min-h-10 flex-1 items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-sm transition-colors sm:flex-none sm:min-w-40',
        active
          ? 'bg-slate-950 text-white dark:bg-white dark:text-slate-950'
          : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-white/5'
      )}
      onClick={onClick}
    >
      <span className="inline-flex items-center gap-2 font-semibold">
        {icon}
        {label}
      </span>
      <span
        className={cn(
          'rounded-full px-2 py-0.5 text-[11px] font-semibold',
          active
            ? 'bg-white/15 text-white dark:bg-slate-950/10 dark:text-slate-700'
            : 'bg-slate-100 text-slate-500 dark:bg-white/10 dark:text-slate-400'
        )}
      >
        {meta}
      </span>
    </button>
  )
}

function SummaryCell({
  label,
  value,
  tone = 'default',
}: {
  label: string
  value: ReactNode
  tone?: 'default' | 'danger'
}) {
  return (
    <div className="inline-flex items-baseline gap-2 rounded-full bg-slate-50 px-3 py-2 text-sm dark:bg-white/5">
      <span className="text-slate-500">{label}</span>
      <span className={cn('font-semibold tabular-nums', tone === 'danger' && 'text-red-600 dark:text-red-300')}>
        {value}
      </span>
    </div>
  )
}

function PrizeProbabilityBoard({ prizes }: { prizes: BonusBoxPrizeAdminRow[] }) {
  const activePrizes = prizes.filter((prize) => prize.isActive && prize.chance > 0)

  return (
    <section className="bonus-admin-probability" aria-labelledby="bonus-probability-title" data-testid="bonus-probability-board">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <div className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-violet-600 dark:text-violet-300">
            Вероятности сейчас
          </div>
          <h3 id="bonus-probability-title" className="mt-1 text-sm font-semibold text-slate-950 dark:text-white">
            Карта выпадения
          </h3>
        </div>
        <span className="text-xs text-slate-500">Вес пересчитывается автоматически</span>
      </div>

      {activePrizes.length > 0 ? (
        <>
          <div className="bonus-admin-probability-bar mt-3" aria-hidden="true">
            {activePrizes.map((prize) => (
              <span
                key={prize.id}
                style={{
                  width: `${prize.chance * 100}%`,
                  background: probabilityColor(prize),
                }}
              />
            ))}
          </div>
          <div className="bonus-admin-probability-list">
            {activePrizes.map((prize) => (
              <div className="bonus-admin-probability-item" key={prize.id}>
                <i style={{ background: probabilityColor(prize) }} aria-hidden="true" />
                <span title={prize.title}>{prize.title}</span>
                <strong>{formatPrizeChance(prize)}</strong>
              </div>
            ))}
          </div>
        </>
      ) : (
        <p className="mt-3 text-sm text-slate-500">Включите хотя бы один подарок с положительным весом.</p>
      )}
    </section>
  )
}

function probabilityColor(prize: BonusBoxPrizeAdminRow) {
  if (prize.type === 'NO_PRIZE') return '#94a3b8'
  if (prize.rarity === 'LEGENDARY') return '#e4a228'
  if (prize.rarity === 'EPIC') return '#d832d4'
  if (prize.rarity === 'RARE') return '#35d9ff'
  return '#6f35df'
}

function PrizeAdminRow({
  prize,
  onEdit,
  onToggle,
}: {
  prize: BonusBoxPrizeAdminRow
  onEdit: () => void
  onToggle: () => void
}) {
  return (
    <article className="grid min-w-0 gap-3 p-4 sm:grid-cols-[minmax(13rem,1fr)_minmax(16rem,1.2fr)_auto] sm:items-center sm:gap-5">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="truncate font-semibold text-slate-950 dark:text-white">{prize.title}</h3>
          <span className={prize.isActive ? 'badge-active' : 'badge-disabled'}>
            {prize.isActive ? 'Активен' : 'Отключён'}
          </span>
          <span className={cn('rounded-full px-2 py-0.5 text-xs font-semibold', rarityClass(prize.rarity))}>
            {rarityLabel(prize.rarity)}
          </span>
        </div>
        <div className="mt-1 truncate text-xs text-slate-500 dark:text-slate-400">
          {prize.description || prizeTypeLabel(prize.type)}
        </div>
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1">
        <CompactMetric label="Подарок" value={prizeValue(prize)} />
        <CompactMetric label="Шанс" value={formatPrizeChance(prize)} />
        <CompactMetric label="Вес" value={prize.weight} />
        <CompactMetric label="Выпало" value={`${prize.winsCount}/${prize.maxWins ?? '∞'}`} />
        <CompactMetric label="Себестоимость" value={`${(prize.estimatedCostKopecks / 100).toFixed(0)} ₽`} />
        <CompactMetric label="Аудитория" value={audienceLabel(prize.audience)} />
        {prize.eventOnly && <CompactMetric label="Доступность" value="Только событие" />}
      </div>

      <div className="flex justify-end">
        <AdminActionsMenu compact label={`Действия: ${prize.title}`}>
          <button type="button" className="btn-secondary min-h-10 px-3 text-xs" onClick={onEdit}>
            <Edit3 className="h-3.5 w-3.5" />
            Изменить
          </button>
          <button type="button" className="btn-secondary min-h-10 px-3 text-xs" onClick={onToggle}>
            <Power className="h-3.5 w-3.5" />
            {prize.isActive ? 'Отключить' : 'Включить'}
          </button>
        </AdminActionsMenu>
      </div>
    </article>
  )
}

function PrizeEditorDrawer({
  open,
  editingPrize,
  form,
  loading,
  onClose,
  onSubmit,
  onChange,
  onTypeChange,
  estimatedChance,
}: {
  open: boolean
  editingPrize: BonusBoxPrizeAdminRow | null
  form: FormState
  loading: boolean
  onClose: () => void
  onSubmit: () => void
  onChange: Dispatch<SetStateAction<FormState>>
  onTypeChange: (type: PrizeType) => void
  estimatedChance: number
}) {
  useBodyScrollLock(open)
  const titleId = useId()
  const descriptionId = useId()
  const drawerRef = useRef<HTMLElement | null>(null)
  const onCloseRef = useRef(onClose)
  const previouslyFocusedRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  useEffect(() => {
    if (!open) return
    previouslyFocusedRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null

    window.setTimeout(() => {
      drawerRef.current?.focus()
    }, 0)

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return

      const focusable = getFocusableElements(drawerRef.current)
      if (focusable.length === 0) {
        event.preventDefault()
        drawerRef.current?.focus()
        return
      }

      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (!first || !last) return

      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      previouslyFocusedRef.current?.focus()
      previouslyFocusedRef.current = null
    }
  }, [open])

  if (!open) return null

  return createPortal(
    <div className="fixed inset-0 z-[160] h-dvh w-dvw">
      <button
        type="button"
        className="absolute inset-0 bg-slate-950/45 backdrop-blur-sm"
        aria-label="Закрыть"
        onClick={onClose}
      />
      <aside
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        className="absolute bottom-0 right-0 h-[calc(100dvh-var(--app-safe-top)-0.75rem)] w-full max-w-xl overflow-y-auto rounded-t-3xl border border-b-0 border-slate-200 bg-white shadow-2xl dark:border-white/10 dark:bg-surface-950 sm:bottom-auto sm:top-0 sm:h-dvh sm:rounded-none sm:border-y-0 sm:border-r-0"
      >
        <div className="sticky top-0 z-10 border-b border-slate-100 bg-white/95 p-5 backdrop-blur dark:border-white/10 dark:bg-surface-950/95 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 id={titleId} className="text-xl font-semibold">
                {editingPrize ? `Редактировать ${editingPrize.title}` : 'Новый подарок'}
              </h2>
              <p id={descriptionId} className="mt-1 text-sm text-slate-500">
                Вес управляет шансом выпадения среди активных исходов.
              </p>
            </div>
            <button type="button" className="btn-secondary h-10 w-10 px-0" onClick={onClose}>
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="grid gap-4 p-5 pb-[max(1.25rem,calc(var(--app-safe-bottom)+0.75rem))] sm:p-6">
          <Field label="Название">
            <input
              value={form.title}
              onChange={(event) => onChange((current) => ({ ...current, title: event.target.value }))}
              className="input"
              placeholder="+3 дня"
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Тип">
              <select
                value={form.type}
                onChange={(event) => onTypeChange(event.target.value as PrizeType)}
                className="input"
              >
                <option value="SUBSCRIPTION_DAYS">Дни подписки</option>
                <option value="WHITELIST_DAYS">Белые списки</option>
                <option value="TRAFFIC_GB">Трафик, ГБ</option>
                <option value="PROMO_CODE_PERCENT">Промокод, %</option>
                <option value="BONUS_ATTEMPTS">Открытия бокса</option>
                <option value="NEXT_PURCHASE_DISCOUNT">Скидка на продление, %</option>
                <option value="DEVICE_SLOT_DAYS">Устройство на срок, дни</option>
                <option value="NO_PRIZE">Без подарка</option>
              </select>
            </Field>
            <Field label={valueLabel(form.type)}>
              <input
                value={form.value}
                onChange={(event) => onChange((current) => ({ ...current, value: event.target.value }))}
                className="input"
                type="number"
                min={form.type === 'NO_PRIZE' ? 0 : 1}
                max={form.type === 'NO_PRIZE' ? 0 : form.type === 'PROMO_CODE_PERCENT' || form.type === 'NEXT_PURCHASE_DISCOUNT' ? 99 : form.type === 'DEVICE_SLOT_DAYS' ? 30 : form.type === 'BONUS_ATTEMPTS' ? 100 : 10000}
                disabled={form.type === 'NO_PRIZE'}
              />
            </Field>
            <Field label="Аудитория">
              <select
                value={form.audience}
                onChange={(event) => onChange((current) => ({ ...current, audience: event.target.value as PrizeAudience }))}
                className="input"
              >
                <option value="ALL">{audienceLabel('ALL')}</option>
                <option value="PAYING">{audienceLabel('PAYING')}</option>
                <option value="NON_PAYING">{audienceLabel('NON_PAYING')}</option>
              </select>
            </Field>
            <Field label="Вес выпадения">
              <input
                value={form.weight}
                onChange={(event) => onChange((current) => ({ ...current, weight: event.target.value }))}
                className="input"
                type="number"
                min={1}
              />
            </Field>
            <Field label="Редкость">
              <select
                value={form.rarity}
                onChange={(event) => onChange((current) => ({ ...current, rarity: event.target.value as Rarity }))}
                className="input"
                disabled={form.type === 'NO_PRIZE'}
              >
                <option value="COMMON">База</option>
                <option value="RARE">Редкий</option>
                <option value="EPIC">Эпик</option>
                <option value="LEGENDARY">Легенда</option>
              </select>
            </Field>
            <Field label="Лимит выпадений">
              <input
                value={form.maxWins}
                onChange={(event) => onChange((current) => ({ ...current, maxWins: event.target.value }))}
                className="input"
                type="number"
                min={1}
                placeholder="Без лимита"
              />
            </Field>
            <Field label="Промокод, дней">
              <input
                value={form.promoExpiresInDays}
                onChange={(event) => onChange((current) => ({ ...current, promoExpiresInDays: event.target.value }))}
                className="input"
                type="number"
                min={1}
                placeholder="Из .env"
                disabled={form.type !== 'PROMO_CODE_PERCENT'}
              />
            </Field>
            <Field label="Себестоимость, ₽">
              <input
                value={form.estimatedCostRubles}
                onChange={(event) => onChange((current) => ({ ...current, estimatedCostRubles: event.target.value }))}
                className="input"
                type="number"
                min={0}
                step="0.01"
              />
            </Field>
          </div>

          {form.type === 'WHITELIST_DAYS' && (
            <WhitelistRewardSquadPicker selected={form.internalSquads} onChange={(internalSquads) => onChange((current) => ({ ...current, internalSquads }))} />
          )}
          <PrizeFormPreview form={form} estimatedChance={estimatedChance} />

          <Switch
            checked={form.isActive}
            onCheckedChange={(checked) => onChange((current) => ({ ...current, isActive: checked }))}
            label="Подарок активен"
            description="Участвует в следующих открытиях бокса"
            className="border-y border-slate-200/90 py-3 dark:border-white/[0.09]"
          />
          <Switch
            checked={form.eventOnly}
            onCheckedChange={(checked) => onChange((current) => ({ ...current, eventOnly: checked }))}
            label="Только для сезонного события"
            description="В обычном режиме подарок выпадать не будет"
            className="border-b border-slate-200/90 pb-3 dark:border-white/[0.09]"
          />

          <Field label="Описание">
            <textarea
              value={form.description}
              onChange={(event) => onChange((current) => ({ ...current, description: event.target.value }))}
              className="input min-h-24"
              placeholder="Коротко для пользователя"
            />
          </Field>

          <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-4 dark:border-white/10 sm:flex sm:justify-end">
            <button type="button" className="btn-secondary justify-center" onClick={onClose}>
              Отмена
            </button>
            <button type="button" className="btn-primary justify-center" onClick={onSubmit} disabled={loading}>
              {loading ? 'Сохраняем...' : editingPrize ? 'Сохранить' : 'Создать'}
            </button>
          </div>
        </div>
      </aside>
    </div>,
    document.body
  )
}

function BonusBoxOpeningHistory({
  openings,
  prizes,
  filters,
  total,
  action,
}: {
  openings: BonusBoxOpeningAdminRow[]
  prizes: BonusBoxPrizeAdminRow[]
  filters: {
    q: string
    prizeId: string
    sync: string
    from: string
    to: string
  }
  total: number
  action?: ReactNode
}) {
  const totalBadge = (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600 dark:bg-white/10 dark:text-slate-300">
      <Clock3 className="h-3.5 w-3.5" />
      {total}
    </span>
  )
  const exportParams = new URLSearchParams()
  if (filters.q) exportParams.set('q', filters.q)
  if (filters.prizeId) exportParams.set('prize', filters.prizeId)
  if (filters.sync) exportParams.set('sync', filters.sync)
  if (filters.from) exportParams.set('from', filters.from)
  if (filters.to) exportParams.set('to', filters.to)
  return (
    <section className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.035]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">История открытий</h2>
          <p className="mt-1 text-sm text-slate-500">
            Последние исходы, пользователи и промокоды для контроля начислений.
          </p>
        </div>
        {action ? (
          <div className="flex flex-wrap items-center gap-2">
            {action}
            {totalBadge}
          </div>
        ) : totalBadge}
      </div>

      <AutoSubmitForm action="/dashboard/admin/bonus-box" className="grid gap-2 border-y border-slate-100 py-3 dark:border-white/10 sm:grid-cols-2 xl:grid-cols-[1.2fr_1fr_0.8fr_0.8fr_0.8fr]">
        <input type="hidden" name="view" value="history" />
        <input className="input" name="q" defaultValue={filters.q} placeholder="Email или имя" />
        <select className="input" name="prize" defaultValue={filters.prizeId}>
          <option value="">Все подарки</option>
          {prizes.map((prize) => <option key={prize.id} value={prize.id}>{prize.title}</option>)}
        </select>
        <select className="input" name="sync" defaultValue={filters.sync}>
          <option value="">Любой статус</option>
          <option value="ready">Синхронизировано</option>
          <option value="pending">Ожидает</option>
        </select>
        <input className="input" type="date" name="from" defaultValue={filters.from} aria-label="Дата от" />
        <input className="input" type="date" name="to" defaultValue={filters.to} aria-label="Дата до" />
        <div className="flex flex-wrap gap-2 sm:col-span-2 xl:col-span-5">
          <a className="text-sm font-medium text-cyan-700 hover:underline dark:text-cyan-300" href={`/api/admin/bonus-box/export?${exportParams.toString()}`}>
            Скачать CSV
          </a>
          {(filters.q || filters.prizeId || filters.sync || filters.from || filters.to) && (
            <a className="text-sm text-slate-500 hover:underline" href="/dashboard/admin/bonus-box?view=history">
              Сбросить фильтры
            </a>
          )}
        </div>
      </AutoSubmitForm>

      {openings.length > 0 ? (
        <>
        <div className="hidden overflow-hidden rounded-2xl border border-slate-200 dark:border-white/10 xl:block">
          <table className="w-full min-w-[860px] text-sm">
            <caption className="sr-only">История открытий бонусной коробки</caption>
            <thead className="text-left text-xs uppercase tracking-wide text-slate-400">
              <tr>
                <th className="py-2 pr-4 font-medium">Когда</th>
                <th className="px-4 py-2 font-medium">Пользователь</th>
                <th className="px-4 py-2 font-medium">Подарок</th>
                <th className="px-4 py-2 font-medium">Источник</th>
                <th className="py-2 pl-4 font-medium">Промокод</th>
                <th className="py-2 pl-4 font-medium">Синхронизация</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-white/10">
              {openings.map((opening) => (
                <tr key={opening.id}>
                  <td className="py-3 pr-4 text-slate-500">{formatDateTime(opening.createdAt)}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-start gap-2">
                      <span className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-500 dark:bg-white/10 dark:text-slate-300">
                        <UserRound className="h-4 w-4" />
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-medium">{opening.userName || opening.userEmail}</div>
                        {opening.userName && (
                          <div className="truncate text-xs text-slate-500">{opening.userEmail}</div>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{opening.prizeTitle}</span>
                      <span className={cn('rounded-full px-2 py-1 text-[11px] font-semibold', rarityClass(opening.prizeRarity))}>
                        {rarityLabel(opening.prizeRarity)}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-slate-500">{prizeValueFromParts(opening.prizeType, opening.prizeValue)}</div>
                  </td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                    {sourceLabel(opening.attemptSource)}
                  </td>
                  <td className="py-3 pl-4">
                    {opening.promoCode ? (
                      <div className="inline-flex max-w-[220px] flex-wrap items-center gap-1.5 rounded-xl bg-slate-50 px-2.5 py-1.5 text-xs dark:bg-surface-800">
                        <TicketPercent className="h-3.5 w-3.5 text-slate-400" />
                        <span className="break-all font-mono">{opening.promoCode}</span>
                        {opening.promoCodeExpiresAt && (
                          <span className="text-slate-500">до {formatDateOnly(opening.promoCodeExpiresAt)}</span>
                        )}
                      </div>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="py-3 pl-4">
                    <span
                      className={cn(
                        'inline-flex rounded-sm px-2 py-1 font-mono text-[9px] font-semibold uppercase',
                        opening.remoteSynced
                          ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-200'
                          : 'bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-200'
                      )}
                      title={opening.lastSyncError ?? undefined}
                    >
                      {opening.remoteSynced ? 'Готово' : `Ожидает · ${opening.syncAttempts}`}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="space-y-3 xl:hidden">
          {openings.map((opening) => (
            <article key={opening.id} className="rounded-2xl border border-slate-200 bg-white p-3 dark:border-white/10 dark:bg-white/[0.03]">
              <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 gap-3">
                  <span className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-slate-100 text-slate-500 dark:bg-white/10 dark:text-slate-300">
                    <UserRound className="h-4 w-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="break-words text-sm font-semibold">{opening.userName || opening.userEmail}</div>
                    {opening.userName && <div className="mt-0.5 break-words text-xs text-slate-500">{opening.userEmail}</div>}
                    <div className="mt-1 text-xs text-slate-400">{formatDateTime(opening.createdAt)}</div>
                  </div>
                </div>
                <span className={cn('shrink-0 rounded-full px-2 py-1 text-[11px] font-semibold', rarityClass(opening.prizeRarity))}>
                  {rarityLabel(opening.prizeRarity)}
                </span>
              </div>
              <div className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-white/[0.04]">
                  <div className="text-xs text-slate-500">Подарок</div>
                  <div className="mt-1 font-medium">{opening.prizeTitle}</div>
                  <div className="text-xs text-slate-500">{prizeValueFromParts(opening.prizeType, opening.prizeValue)}</div>
                </div>
                <div className="rounded-xl bg-slate-50 px-3 py-2 dark:bg-white/[0.04]">
                  <div className="text-xs text-slate-500">Источник</div>
                  <div className="mt-1 font-medium">{sourceLabel(opening.attemptSource)}</div>
                </div>
              </div>
              {opening.promoCode ? (
                <div className="mt-3 flex flex-wrap items-center gap-1.5 rounded-xl bg-slate-50 px-2.5 py-2 text-xs dark:bg-surface-800">
                  <TicketPercent className="h-3.5 w-3.5 text-slate-400" />
                  <span className="break-all font-mono">{opening.promoCode}</span>
                  {opening.promoCodeExpiresAt && (
                    <span className="text-slate-500">до {formatDateOnly(opening.promoCodeExpiresAt)}</span>
                  )}
                </div>
              ) : null}
              {!opening.remoteSynced && (
                <div className="mt-3 border-l-2 border-amber-400 pl-2 text-xs text-amber-700 dark:text-amber-200">
                  Ожидает синхронизации, попыток: {opening.syncAttempts}
                  {opening.lastSyncError ? ` · ${opening.lastSyncError}` : ''}
                </div>
              )}
            </article>
          ))}
        </div>
        </>
      ) : (
        <AdminEmptyState
          title="Открытий пока не было"
          description="История появится после первого открытия Подарочного бокса."
          surface="plain"
        />
      )}
    </section>
  )
}

function WhitelistRewardSquadPicker({ selected, onChange }: {
  selected: string[]
  onChange: (ids: string[]) => void
}) {
  const [squads, setSquads] = useState<Array<{ uuid: string; name: string; isActive: boolean }>>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [reload, setReload] = useState(0)
  useEffect(() => {
    let cancelled = false
    apiFetch<{ squads: typeof squads }>('/api/admin/remnawave/squads')
      .then((result) => { if (!cancelled) { setSquads(result.squads); setError('') } })
      .catch((reason: unknown) => { if (!cancelled) setError(reason instanceof Error ? reason.message : 'Не удалось загрузить сквады') })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [reload])
  const choices = [...squads, ...selected.filter((id) => !squads.some((squad) => squad.uuid === id))
    .map((uuid) => ({ uuid, name: `Недоступный сквад: ${uuid}`, isActive: false }))]
  return (
    <fieldset className="rounded-2xl border border-cyan-200 p-4 dark:border-cyan-500/25">
      <legend className="px-1 text-sm font-semibold">Белые списки</legend>
      <p className="mb-3 text-xs text-slate-500">Выберите сквады награды. Срок добавится к текущему сроку белых списков, сквады объединятся.</p>
      {loading && <p className="text-sm text-slate-500">Загружаем сквады…</p>}
      {error && <div role="alert" className="mb-3 text-sm text-amber-700 dark:text-amber-200">{error} <button type="button" className="underline" onClick={() => { setLoading(true); setReload((value) => value + 1) }}>Повторить</button></div>}
      <div className="max-h-56 space-y-2 overflow-y-auto">
        {choices.map((squad) => (
          <label key={squad.uuid} className="flex items-center gap-2 rounded-lg p-2 text-sm hover:bg-slate-50 dark:hover:bg-white/5">
            <input type="checkbox" checked={selected.includes(squad.uuid)} disabled={!squad.isActive && !selected.includes(squad.uuid)}
              onChange={(event) => onChange(event.target.checked ? [...selected, squad.uuid] : selected.filter((id) => id !== squad.uuid))} />
            <span className="break-all">{squad.name}{!squad.isActive && ' · неактивен'}</span>
          </label>
        ))}
      </div>
      {!loading && !error && choices.length === 0 && <p className="text-sm text-slate-500">В Remnawave нет доступных сквадов.</p>}
      {selected.length === 0 && <p className="mt-2 text-xs text-amber-700 dark:text-amber-200">Выберите хотя бы один сквад.</p>}
    </fieldset>
  )
}

function toPayload(form: FormState) {
  return {
    title: form.title,
    description: form.description || null,
    type: form.type,
    internalSquads: form.type === 'WHITELIST_DAYS' ? form.internalSquads : [],
    value: form.type === 'NO_PRIZE' ? 0 : Number(form.value),
    weight: Number(form.weight),
    rarity: form.type === 'NO_PRIZE' ? 'COMMON' : form.rarity,
    audience: form.audience,
    isActive: form.isActive,
    maxWins: form.maxWins ? Number(form.maxWins) : null,
    promoExpiresInDays:
      form.type === 'PROMO_CODE_PERCENT' && form.promoExpiresInDays
        ? Number(form.promoExpiresInDays)
        : null,
    estimatedCostKopecks: Math.max(0, Math.round(Number(form.estimatedCostRubles || 0) * 100)),
    eventOnly: form.eventOnly,
  }
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium">{label}</span>
      {children}
    </label>
  )
}

function SettingsCard({
  title,
  description,
  checked,
  onToggle,
  fieldLabel,
  fieldValue,
  fieldMin,
  fieldMax,
  fieldDisabled = false,
  onFieldChange,
  extraField,
}: {
  title: string
  description: string
  checked: boolean
  onToggle: (checked: boolean) => void
  fieldLabel: string
  fieldValue: number
  fieldMin: number
  fieldMax: number
  fieldDisabled?: boolean
  onFieldChange: (value: number) => void
  extraField?: { label: string; value: number; min: number; max: number; onChange: (value: number) => void }
}) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-white/10 dark:bg-white/[0.035]">
      <Switch
        checked={checked}
        onCheckedChange={onToggle}
        label={title}
        description={description}
      />
      <label className={cn('mt-4 block border-t border-slate-100 pt-4 dark:border-white/10', fieldDisabled && 'opacity-55')}>
        <span className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">{fieldLabel}</span>
        <input
          type="number"
          min={fieldMin}
          max={fieldMax}
          value={fieldValue}
          onChange={(event) => onFieldChange(Number(event.target.value))}
          className="input h-12 bg-slate-50 text-base font-semibold dark:bg-surface-900"
          disabled={fieldDisabled}
        />
      </label>
      {extraField && (
        <label className={cn('mt-3 block', fieldDisabled && 'opacity-55')}>
          <span className="mb-1.5 block text-sm font-semibold text-slate-700 dark:text-slate-200">{extraField.label}</span>
          <input
            type="number"
            min={extraField.min}
            max={extraField.max}
            value={extraField.value}
            onChange={(event) => extraField.onChange(Number(event.target.value))}
            className="input h-12 bg-slate-50 text-base font-semibold dark:bg-surface-900"
            disabled={fieldDisabled}
          />
        </label>
      )}
    </div>
  )
}

function PrizeFormPreview({ form, estimatedChance }: { form: FormState; estimatedChance: number }) {
  const title = form.title.trim() || 'Новый подарок'
  const value = previewPrizeValue(form.type, Number(form.value || 0))
  const rarity = form.type === 'NO_PRIZE' ? 'COMMON' : form.rarity

  return (
    <div className="bonus-admin-prize-preview" data-rarity={rarity.toLowerCase()}>
      <div className="bonus-admin-prize-preview-wheel" aria-hidden="true">
        <span>{value}</span>
        <small>{title}</small>
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[10px] font-semibold uppercase tracking-[0.16em] text-slate-400">Так увидит пользователь</div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <div className="truncate text-base font-semibold text-slate-950 dark:text-white">{title}</div>
          <span className={cn('shrink-0 rounded-full px-2 py-1 text-[11px] font-semibold', rarityClass(rarity))}>
            {form.type === 'NO_PRIZE' ? 'Без подарка' : rarityLabel(rarity)}
          </span>
        </div>
        <div className="mt-1 text-sm font-medium text-slate-600 dark:text-slate-300">{value}</div>
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
          <span>{prizeTypeLabel(form.type)}</span>
          <span>Вес {form.weight || '0'}</span>
          <span>Шанс {formatChance(estimatedChance)}</span>
        </div>
      </div>
    </div>
  )
}

function CompactMetric({ label, value }: { label: string; value: ReactNode }) {
  return (
    <span className="text-xs text-slate-500">
      {label}: <strong className="font-semibold text-slate-800 dark:text-slate-200">{value}</strong>
    </span>
  )
}
