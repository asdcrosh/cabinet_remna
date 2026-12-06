export function formatRubles(kopecks: number) {
  const rubles = kopecks / 100
  return Number.isInteger(rubles) ? String(rubles) : rubles.toFixed(2)
}

export function parseRubles(value: string): number | null {
  const normalized = value.trim().replace(/\s/g, '').replace(',', '.')
  if (!/^\d+(\.\d{1,2})?$/.test(normalized)) return null
  const kopecks = Math.round(Number(normalized) * 100)
  return Number.isSafeInteger(kopecks) && kopecks > 0 ? kopecks : null
}

export function toDateInput(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

// Дата из поля -> ISO для сервера. Не редактировали день — отдаём исходное значение;
// выбрали сегодня — не позже текущего момента; иначе полдень выбранного дня.
export function resolvePaidAtIso(dateInput: string, originalPaidAtIso: string, now: Date = new Date()): string | null {
  if (!dateInput) return null
  if (dateInput === toDateInput(originalPaidAtIso)) return originalPaidAtIso
  const noon = new Date(`${dateInput}T12:00:00`)
  if (Number.isNaN(noon.getTime())) return null
  return (noon.getTime() > now.getTime() ? now : noon).toISOString()
}
