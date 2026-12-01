export type AccessType = 'PAID' | 'FREE' | 'TEST'

export interface CurrentAccess {
  accessType: AccessType
  accessReason: string | null
  accessUntil: string | null
}

export function toDateInputValue(iso: string | null) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function endOfDayIso(value: string) {
  return new Date(`${value}T23:59:59`).toISOString()
}

// Неизменённая дата «До» сохраняет точное время из подписки.
function untilIso(current: CurrentAccess, until: string) {
  return until === toDateInputValue(current.accessUntil) && current.accessUntil
    ? current.accessUntil
    : endOfDayIso(until)
}

/**
 * Поля типа доступа для выдачи тарифа. Пустой объект — администратор ничего не менял,
 * и сервер сохранит тип, причину и срок подписки.
 */
export function buildPlanAccessFields(
  current: CurrentAccess,
  form: { accessType: AccessType; reason: string; until: string; recordPayment: boolean }
) {
  const accessType = form.recordPayment ? 'PAID' : form.accessType
  const reason = accessType === 'PAID' ? '' : form.reason.trim()
  const until = accessType === 'FREE' ? form.until : ''
  if (
    accessType === current.accessType
    && reason === (current.accessReason ?? '')
    && until === toDateInputValue(current.accessUntil)
  ) {
    return {}
  }
  return {
    accessType,
    accessReason: reason || undefined,
    accessUntil: until ? untilIso(current, until) : undefined,
  }
}

// Тело смены типа доступа: null очищает поле, отсутствие поля оставляет сохранённое значение.
export function buildAccessTypePatch(
  current: CurrentAccess,
  form: { accessType: AccessType; reason: string; until: string }
) {
  return {
    accessType: form.accessType,
    accessReason: form.accessType === 'PAID' ? null : form.reason.trim() || null,
    accessUntil: form.accessType !== 'FREE'
      ? null
      : form.until === toDateInputValue(current.accessUntil)
        ? undefined
        : form.until ? endOfDayIso(form.until) : null,
  }
}
