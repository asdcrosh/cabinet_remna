'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Save, Tag } from 'lucide-react'
import { AdminModal } from '@/components/admin/admin-modal'
import { apiFetch } from '@/lib/api-client'
import { toast } from '@/components/ui/toaster'
import { FormAlert } from '@/components/ui/form-alert'
import { buildAccessTypePatch, toDateInputValue, type AccessType } from '@/components/admin/access-type-model'

const OPTIONS: Array<{ value: AccessType; label: string }> = [
  { value: 'PAID', label: 'Платный' },
  { value: 'FREE', label: 'Бесплатный' },
  { value: 'TEST', label: 'Тестовый' },
]

export function UserAccessTypeButton({
  userId,
  email,
  currentType,
  currentReason,
  currentUntil,
}: {
  userId: string
  email: string
  currentType: AccessType
  currentReason: string | null
  currentUntil: string | null
}) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [accessType, setAccessType] = useState<AccessType>(currentType)
  const [reason, setReason] = useState(currentReason ?? '')
  const [until, setUntil] = useState(() => toDateInputValue(currentUntil))
  const [loading, setLoading] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setServerError(null)
    setLoading(true)
    try {
      await apiFetch(`/api/admin/users/${userId}/access`, {
        method: 'PATCH',
        body: JSON.stringify(buildAccessTypePatch(
          { accessType: currentType, accessReason: currentReason, accessUntil: currentUntil },
          { accessType, reason, until }
        )),
      })
      toast('Тип доступа изменён', 'success')
      setOpen(false)
      router.refresh()
    } catch (error) {
      setServerError(error instanceof Error ? error.message : 'Не удалось изменить тип доступа')
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <button
        type="button"
        className="btn-secondary h-10 min-h-10 shrink-0 px-3"
        onClick={() => {
          setAccessType(currentType)
          setReason(currentReason ?? '')
          setUntil(toDateInputValue(currentUntil))
          setServerError(null)
          setOpen(true)
        }}
      >
        <Tag className="h-4 w-4" />
        <span>Сменить тип доступа</span>
      </button>

      <AdminModal open={open} onClose={() => !loading && setOpen(false)} title="Тип доступа" description={email} size="md">
        <form onSubmit={submit} className="space-y-4">
          <div className="grid grid-cols-3 gap-2 rounded-xl bg-slate-50 p-1 dark:bg-white/5">
            {OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={accessType === option.value}
                className={accessType === option.value ? 'btn-primary' : 'btn-secondary'}
                onClick={() => setAccessType(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
          {accessType !== 'PAID' && (
            <label className="block">
              <span className="label">Причина</span>
              <input className="input" maxLength={200} value={reason} onChange={(event) => setReason(event.target.value)} />
            </label>
          )}
          {accessType === 'FREE' && (
            <label className="block">
              <span className="label">До (необязательно)</span>
              <input type="date" className="input" value={until} onChange={(event) => setUntil(event.target.value)} />
            </label>
          )}
          {serverError && <FormAlert>{serverError}</FormAlert>}
          <div className="grid grid-cols-2 gap-2 border-t pt-4 sm:flex sm:justify-end">
            <button type="button" className="btn-secondary" onClick={() => setOpen(false)} disabled={loading}>Отмена</button>
            <button type="submit" className="btn-primary" disabled={loading}>
              <Save className="h-4 w-4" />
              {loading ? 'Сохраняем...' : 'Сохранить'}
            </button>
          </div>
        </form>
      </AdminModal>
    </>
  )
}
