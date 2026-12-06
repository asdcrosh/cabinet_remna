# Ручная оплата: исправление и отмена; трафик за 30 дней в обзоре бесплатных — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Цель:** закрыть хвосты пункта 14. Ошибочно записанную ручную оплату можно исправить (сумма, способ, дата) или отменить, и выручка в аналитике остаётся честной. В обзоре бесплатных и тестовых подписок виден трафик за 30 дней, чтобы раз в месяц смотреть, кто реально пользуется.

**Архитектура.**
- **Исправление и отмена — новый роут** `PATCH /api/admin/payments/[id]/manual`. Он работает только с ручными оплатами: провайдер `LOCAL`, `providerStatus` начинается с `manual_`, статус `SUCCEEDED`. Логика лежит в `src/lib/manual-payment.ts`.
  - Исправление меняет только запись платежа и заново синхронизирует её с Remnashop.
  - Отмена ставит статус `CANCELED`. Срок подписки не трогает.
- **Действия в админке.** Кнопки «Исправить» и «Отменить» стоят в строке платежа на странице «Платежи».
- **Трафик за 30 дней.** Его загружает `src/lib/free-access-overview.ts` из Remnawave (`getUsageRange`), только когда в списке пользователей выбран фильтр «Бесплатный» или «Тестовый». Запросы идут ограниченными пачками.

**Стек:** Next.js 16 (App Router), Prisma/Postgres, Vitest, Remnawave API.

**ТЗ:** `docs/superpowers/specs/2026-12-01-revenue-growth-design.md`, раздел «14. Бесплатные и оплаченные мимо кабинета подписки», пункты 1 и 4.

## Общие ограничения

- **Только ручные оплаты.** Исправлять и отменять можно только ручную оплату: `provider = 'LOCAL'`, `providerStatus` с префиксом `manual_`, `status = 'SUCCEEDED'`. Остальные платежи получают ответ 409 «Это не ручная оплата».
- **Отмена не трогает подписку.**
  - Срок подписки, Remnawave и уже выданные бонусы остаются как есть.
  - Перед подтверждением показываем текст: «Платёж перестанет учитываться в выручке. Срок подписки не изменится — если нужно, назначьте тариф заново в карточке пользователя.»
  - Отменённую оплату в Remnashop не меняем: там ручные оплаты и так помечены как тестовые (`is_test`).
- **Исправление** меняет сумму, способ и дату оплаты. Проверка та же, что при записи (`validateManualPayment`): сумма не меньше 1 ₽, дата не в будущем. После исправления — `syncCabinetPaymentToRemnashopBestEffort(paymentId)`.
- **Журнал.**
  - Оба действия пишутся в журнал аудита (`writeAuditLog`): прежние и новые значения, у отмены — причина.
  - В историю платежа (`recordPaymentEvent`, этап `ADMIN`) идёт строка «Ручная оплата исправлена» или «Ручная оплата отменена».
- **Права** такие же, как у записи оплаты: `requireAdmin()`.
- **Трафик за 30 дней.**
  - Это сумма дневных значений `getUsageRange` за последние 30 дней, включая сегодня.
  - Запросы к Remnawave идут не больше чем по 5 одновременно, у каждого таймаут 5 секунд.
  - Если запрос упал или у пользователя нет связи с Remnawave, показываем «—». Страница всё равно открывается.
  - Без фильтра «Бесплатный» или «Тестовый» запросов нет.
- **Тексты короткие, на «вы».**
- **Тесты.**
  - Vitest рядом с модулями. Полный прогон: `npx vitest run --exclude ".claude/**"`. Перед коммитом: `npm run typecheck && npm run lint`.
  - Нельзя запускать dev-сервер, воркеры, e2e, `prisma migrate dev`/`db push`, трогать БД и внешние API: в `.env` боевые секреты.
- **Миграций нет.**

## Состояние в проде (снято 2026-12-06, только чтение)

- **Ручных оплат пока нет.** Есть только 3 платежа `LOCAL` со статусом `succeeded`: это бесплатные выдачи, не ручные оплаты.
- **Бесплатных и тестовых подписок пока нет.** Все 41 активная подписка — `PAID`: владелец ещё не размечал. Разметку я сделаю после выката вместе с ним.

## Review Focus

1. **Отмена ручной оплаты, которая была единственной у пользователя.** Он перестаёт быть «платящим», и выручка в аналитике уменьшается. Срок подписки не меняется (задача 1).
2. **Попытка отменить или исправить обычный платёж ЮKassa или бесплатную выдачу `LOCAL` (`providerStatus: 'succeeded'`).** Ответ 409, запись не меняется (задача 1).
3. **Повторная отмена уже отменённой оплаты.** Ответ 409, повторных записей в журнале нет (задача 1).
4. **Remnawave недоступен.** Список бесплатных открывается, в колонке трафика «—» (задача 3).
5. **Исправление даты на будущую или суммы меньше 1 ₽.** Ответ 400 с текстом проверки (задача 1).

---

### Task 1: Исправление и отмена ручной оплаты на сервере

**Файлы:**
- Изменить: `src/lib/manual-payment.ts`.
- Создать:
  - `src/app/api/admin/payments/[id]/manual/route.ts`;
  - `src/app/api/admin/payments/[id]/manual/route.test.ts`.
- Тест: `src/lib/manual-payment.test.ts` (дополнить или создать).

**Интерфейсы:**
- Создаёт в `src/lib/manual-payment.ts`:
  - `isEditableManualPayment(payment: { provider: string; providerStatus: string | null; status: string }): boolean`;
  - `manualPaymentMethodFromStatus(providerStatus: string | null): ManualPaymentMethod | null` — обратное отображение `PROVIDER_STATUS`;
  - `correctManualPayment(paymentId: string, input: { amountKopecks: number; method: ManualPaymentMethod; paidAt: Date }): Promise<void>`. Обновляет `amountKopecks`, `originalAmountKopecks`, `providerStatus`, `paidAt`.
  - `cancelRecordedManualPayment(paymentId: string): Promise<void>`. Ставит `status: 'CANCELED'`, `providerStatus: 'manual_canceled'`.
    - `manual_canceled` начинается с `manual_`, поэтому подпись провайдера остаётся «ручной». Проверить, что `paymentProviderLabel` показывает для неё понятную подпись, например «Вручную · отменено».
- Роут `PATCH /api/admin/payments/[id]/manual`. Тело:
  - `{ action: 'correct', amountKopecks: number, method: 'TRANSFER' | 'CASH' | 'OTHER', paidAt: string }`;
  - или `{ action: 'cancel', reason?: string }`, где `reason` до 300 символов.
  - Ответы:
    - 200 `{ ok: true }`;
    - 400 — ошибка схемы или `validateManualPayment`;
    - 404 — платёж не найден;
    - 409 `{ error: 'Это не ручная оплата' }`.
- Задача 2 вызывает этот роут.

- [ ] **Step 1: Написать падающие тесты.**
  - **`manual-payment.test.ts`:**
    - `isEditableManualPayment`:
      - `true` для `LOCAL` / `manual_cash` / `SUCCEEDED`;
      - `false` для `LOCAL` / `succeeded`, для `YOOKASSA` и для `LOCAL` / `manual_cash` / `CANCELED`.
    - `manualPaymentMethodFromStatus('manual_transfer') === 'TRANSFER'`, для `'succeeded'` — `null`.
  - **`route.test.ts`** (prisma, `requireAdmin`, аудит, события и синхронизация с Remnashop замоканы):
    - `correct` у ручной оплаты:
      - `payment.update` вызван с новыми `amountKopecks`, `originalAmountKopecks`, `providerStatus: 'manual_transfer'`, `paidAt`;
      - аудит записан с прежними и новыми значениями;
      - синхронизация с Remnashop вызвана; ответ 200.
    - `correct` с датой в будущем → 400 «Дата оплаты не может быть в будущем», `update` не вызван.
    - `cancel` у ручной оплаты:
      - `status: 'CANCELED'`, `providerStatus: 'manual_canceled'`;
      - аудит с причиной, событие платежа «Ручная оплата отменена»;
      - `subscription.update` не вызывался; ответ 200.
    - `cancel` у платежа ЮKassa → 409, `update` не вызван.
    - `cancel` у уже отменённой ручной оплаты → 409.
    - Неизвестный id → 404.

- [ ] **Step 2: Запустить тесты и убедиться, что падают.**
  Команда: `npx vitest run src/lib/manual-payment.test.ts "src/app/api/admin/payments" --exclude ".claude/**"`. Ожидается: FAIL.

- [ ] **Step 3: Реализовать.**
  - Изменение статуса делать условным `updateMany` (`where: { id, status: 'SUCCEEDED', provider: 'LOCAL', providerStatus: { startsWith: 'manual_' } }`). Если `count === 0`, ответ 409. Так две одновременные отмены не запишут журнал дважды.
  - Событие платежа: этап `ADMIN` (если такого значения в enum этапов нет, взять ближайшее существующее и сказать об этом в отчёте), источник `admin-manual-payment`.

- [ ] **Step 4: Прогнать тесты и проверки.** Тесты из шага 2 — PASS. `npm run typecheck && npm run lint` — без ошибок.

- [ ] **Step 5: Коммит.**

```bash
git add src/lib/manual-payment.ts src/lib/manual-payment.test.ts "src/app/api/admin/payments/[id]/manual" src/lib/payment-provider-label.ts
git commit -m "feat: исправление и отмена ручной оплаты в админке (сервер)"
```

### Task 2: Кнопки «Исправить» и «Отменить» на странице платежей

**Файлы:**
- Создать: `src/components/admin/manual-payment-actions.tsx`.
- Изменить: `src/app/dashboard/admin/payments/page.tsx`, строки платежей около строки 179 и действия около строки 242.

**Интерфейсы:**
- Использует роут из задачи 1 и `manualPaymentMethodFromStatus`, `isEditableManualPayment`.
- `ManualPaymentActions({ paymentId, amountKopecks, method, paidAt }: { paymentId: string; amountKopecks: number; method: ManualPaymentMethod; paidAt: string })` — клиентский компонент.

- [ ] **Step 1: Компонент.**
  - **Кнопка «Исправить»** открывает небольшую форму с полями «Сумма, ₽», «Способ» («Перевод», «Наличные», «Другое») и «Дата оплаты». Значения предзаполнены. «Сохранить» отправляет `PATCH` с `action: 'correct'` (сумма в копейках).
  - **Кнопка «Отменить»** открывает подтверждение:
    - текст из «Общих ограничений»;
    - необязательное поле «Причина»;
    - кнопки «Отменить оплату» и «Назад».
  - После успеха — `router.refresh()`. Ошибку роута показать под формой.
  - Стиль и диалог — как у соседних админских кнопок (`PaymentTimelineButton`, `AdminActionsMenu`). Новых зависимостей нет.
- [ ] **Step 2: Подключить на странице платежей.** Компонент рендерится только у строк, где `isEditableManualPayment(payment)`. В выборку платежей добавить нужные поля, если их нет.
- [ ] **Step 3: Прогнать проверки.** `npm run typecheck && npm run lint` — без ошибок. Если есть тесты страницы платежей, запустить их.
- [ ] **Step 4: Коммит.**

```bash
git add src/components/admin/manual-payment-actions.tsx src/app/dashboard/admin/payments/page.tsx
git commit -m "feat: кнопки исправления и отмены ручной оплаты на странице платежей"
```

### Task 3: Трафик за 30 дней в обзоре бесплатных и тестовых

**Файлы:**
- Изменить:
  - `src/lib/free-access-overview.ts`;
  - `src/app/dashboard/admin/users/page.tsx`: выборка около строк 95–125, блок `showAccessColumns` около строк 332–353.
- Тест: `src/lib/free-access-overview.test.ts`.

**Интерфейсы:**
- Создаёт в `src/lib/free-access-overview.ts`:
  - `sumUsageBytes(series: Array<{ bytes: string }>): bigint`;
  - `loadThirtyDayTraffic(users: Array<{ id: string } & RemnawaveUserReferenceFields>, now: Date, options?: { concurrency?: number; timeoutMs?: number }): Promise<Map<string, bigint | null>>`.
    - Поля связи с Remnawave — те, что принимает `remnawaveUserReference`/`hasRemnawaveUserReference`.
    - По умолчанию `concurrency` 5, `timeoutMs` 5000.
    - Окно: `start` = `now` минус 29 дней (UTC), `end` = `now`.
    - Ряд нормализуется через `normalizeUsageSeries` из `src/lib/traffic-usage.ts`.
    - Без связи с Remnawave, при ошибке или по таймауту — `null`. Ошибки логировать `logWarn('admin.free_access.traffic_unavailable', { userId })` без тела ответа.

- [ ] **Step 1: Написать падающие тесты** (`remnawave.getUsageRange` замокан).
  - `sumUsageBytes([{ bytes: '1000' }, { bytes: '2500' }]) === 3500n`.
  - `loadThirtyDayTraffic`:
    - для двух пользователей со связью возвращает суммы;
    - для пользователя без связи — `null` без запроса;
    - для пользователя, у которого запрос отклонён, — `null`, остальные считаются;
    - запрос, который не ответил за `timeoutMs`, даёт `null` (фейковые таймеры);
    - одновременно идёт не больше `concurrency` запросов: счётчик в моке, 7 пользователей, `concurrency: 2` → максимум 2;
    - окно запроса: `start` — дата на 29 дней раньше `now`, `end` — `now`.

- [ ] **Step 2: Запустить и убедиться, что падают.** Команда: `npx vitest run src/lib/free-access-overview.test.ts --exclude ".claude/**"`. Ожидается: FAIL.

- [ ] **Step 3: Реализовать и вывести на странице.**
  - В `users/page.tsx` при `showAccessColumns` выбрать поля связи с Remnawave и вызвать `loadThirtyDayTraffic` для показанных пользователей.
  - В блоке «Причина / До / Устройств» добавить четвёртую ячейку «Трафик за 30 дн.»: `formatBytes(bytes)` из `src/lib/format.ts`, при `null` — «—». Сетка `sm:grid-cols-4`.

- [ ] **Step 4: Прогнать тесты и проверки.**
  - Тесты из шага 2 — PASS.
  - Полный прогон `npx vitest run --exclude ".claude/**"` — PASS.
  - `npm run typecheck && npm run lint` — без ошибок.

- [ ] **Step 5: Коммит.**

```bash
git add src/lib/free-access-overview.ts src/lib/free-access-overview.test.ts src/app/dashboard/admin/users/page.tsx
git commit -m "feat: трафик за 30 дней в обзоре бесплатных и тестовых подписок"
```
