# Рассылки: лимит частоты, заблокировавшие бота и напоминание о рулетке — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Цель:** писать реже и точнее. Рекламная рассылка приходит человеку не чаще раза в 7 дней. Заблокировавшим бота не пишем в Telegram. Перед отправкой видно, сколько людей получит сообщение по каждому каналу. Про рулетку пишет автоматическое напоминание, а не ручные пятничные рассылки.

**Архитектура.**
- **Пометка «заблокировал бота».** Поле `User.telegramBlockedAt` ставит отправка в `notifyUser` и в напоминаниях о промокодах, когда Telegram отвечает 403 или «chat not found». Снимает её вебхук бота на любое сообщение или нажатие от этого человека.
- **Лимит частоты** проверяется при постановке кампании в очередь (`createBroadcastCampaign`) по `BroadcastDelivery` за 7 дней. Флаг `BroadcastCampaign.service` его обходит.
- **Предпросмотр в админке** считает получателей с учётом лимита и блокировок.
- **Напоминание о рулетке** — новая задача воркера `payment-reconciler`, раз в 30 минут. Окно отправки — день еженедельной попытки, 18:00–24:00 по Москве. Переключатель — `BonusBoxSetting.weeklyReminderEnabled`.

**Стек:** Next.js 16 (App Router), Prisma/Postgres, Vitest, Telegram-бот (`src/lib/miniapp/*`).

**ТЗ:** `docs/superpowers/specs/2026-12-01-revenue-growth-design.md`, раздел «13. Рассылки: правила и авто-напоминания о рулетке» и «Общие ограничения».

## Общие ограничения

- **Лимит частоты.**
  - Не больше одной рекламной рассылки на человека за 7 дней (`PROMO_FREQUENCY_DAYS = 7`).
  - «Уже писали» значит: есть `BroadcastDelivery` этого пользователя со статусом не `CANCELED`, созданная за последние 7 дней, у кампании с `service = false`.
  - Флаг «Служебное» (`service = true`) обходит лимит и сам в лимит не входит.
  - Платёжные, сервисные и триггерные сообщения (`notifyUser` с типом не `BROADCAST`) в лимит не входят и не меняются.
- **Заблокировавшие бота.**
  - Пометка ставится, когда отправка в Telegram получила ответ 403 (любой: «bot was blocked by the user», «user is deactivated») или 400 с «chat not found».
  - Пока пометка стоит, в Telegram не пишем: `notifyUser` возвращает для Telegram `skipped`. Уведомление в приложении и письмо работают как раньше, в режиме `emailDeliveryMode: 'fallback'` письмо уходит вместо Telegram.
  - Пометку снимает любое сообщение или нажатие кнопки этого человека в личном чате с ботом, включая `/start`.
- **Тексты короткие, на «вы».** Точные строки даны в задачах.
- **Владелец в админке ничего не настраивает.**
  - Напоминание о рулетке включено по умолчанию (`weeklyReminderEnabled` по умолчанию `true`).
  - Существующие заблокировавшие помечаются миграцией по журналу доставок.
  - Новых переменных окружения нет.
- **Миграция.** Одна: `prisma/migrations/20261207000000_broadcast_limits/migration.sql`. Изменения схемы и бэкфилл `telegramBlockedAt`, без изменений enum.
- **Тесты.**
  - Vitest рядом с модулями. Полный прогон: `npx vitest run --exclude ".claude/**"`. Перед коммитом: `npm run typecheck && npm run lint`.
  - Нельзя запускать dev-сервер, воркеры, e2e, `prisma migrate dev`/`db push`, трогать БД и внешние API: в `.env` боевые секреты. `npx prisma generate` можно.

## Состояние в проде (снято 2026-12-05, только чтение)

- **Рассылки.** С августа все рассылки шли на сегмент «Все». Последние: 116 получателей, 79 доставлено в Telegram, 30 ошибок.
- **Ошибки Telegram в журнале доставок.**
  - Рассылки: 225 ответов «bot was blocked», 19 «user is deactivated», 15 «chat not found».
  - Напоминания о продлении: ещё 11 «bot was blocked».
- **Бэкфилл.** У 30 пользователей последняя попытка в Telegram закончилась 403 или «chat not found», и после неё успешных доставок нет. Их пометит миграция.
- **Боты.** Основной бот (`TELEGRAM_BOT_TOKEN`) и бот мини-приложения — один и тот же, мини-приложение включено. Блокировка одна на оба пути отправки.
- **Рулетка.**
  - Еженедельная попытка начисляется по пятницам (`BONUS_BOX_WEEKLY_DAY=5`), часовой пояс сервера UTC.
  - Активных подписок с Telegram — 39, неиспользованные попытки есть у 16 человек.
  - Строка `BonusBoxSetting` уже есть.

## Review Focus

1. **Служебная рассылка.** Она уходит всем подходящим, даже тем, кому писали вчера, и не мешает следующей рекламной (задача 2).
2. **Человек разблокировал бота и нажал /start.** Пометка снята, следующая рассылка снова идёт в Telegram. Ошибка при снятии пометки не ломает обработку сообщения (задача 1).
3. **Сбой сети или 5xx Telegram (`fetch failed`).** Это не блокировка, пометку не ставим (задача 1).
4. **Напоминание о рулетке.** Не уходит:
   - вне окна;
   - второй раз за ту же неделю;
   - тем, кто отключил рассылки;
   - тем, у кого нет активной подписки или неиспользованного вращения;
   - тем, кому в тот же московский день ушла рекламная рассылка (задача 4).
5. **Кампания, где у человека только Telegram, а он заблокировал бота.** Человек не ставится в очередь и не считается получателем ни в предпросмотре, ни в кампании (задача 2).

---

### Task 1: Пометка «заблокировал бота»

**Файлы:**
- Изменить: `prisma/schema.prisma`.
  - `User`: `telegramBlockedAt DateTime?`.
  - `BroadcastCampaign`: `service Boolean @default(false)`, `frequencySkipped Int @default(0)`.
  - `BonusBoxSetting`: `weeklyReminderEnabled Boolean @default(true)`.
  - Поля кампании и рулетки нужны задачам 2–4. Схему меняем одной миграцией здесь.
- Создать:
  - `prisma/migrations/20261207000000_broadcast_limits/migration.sql`;
  - `src/lib/telegram-blocked.ts`, `src/lib/telegram-blocked.test.ts`.
- Изменить:
  - `src/lib/notifications.ts`: `notifyUser` около строк 66–135 и класс `DefinitiveDeliveryError`;
  - `src/lib/promo-expiry-reminders.ts`: выборка около строки 91, каналы около строки 103, обработка результата около строки 150;
  - `src/app/api/telegram-miniapp/webhook/route.ts`.
- Тесты:
  - `src/lib/notifications.test.ts`;
  - `src/lib/promo-expiry-reminders.test.ts`;
  - `src/app/api/telegram-miniapp/webhook/route.test.ts`.

**Интерфейсы:**
- Создаёт в `src/lib/telegram-blocked.ts`. Это листовой модуль: импортирует только `prisma` и `logger`.
  - `isTelegramUnreachableStatus(status: number | undefined, message: string): boolean` — `true` для 403 и для 400 с `/chat not found/i`.
  - `markTelegramBlocked(userId: string, now?: Date): Promise<void>` — `updateMany where { id, telegramBlockedAt: null }`, ошибки логирует и не бросает.
  - `clearTelegramBlocked(telegramId: bigint): Promise<void>` — `updateMany where { telegramId, telegramBlockedAt: { not: null } } data { telegramBlockedAt: null }`, ошибки логирует и не бросает.
  - `extractTelegramActorId(update: unknown): number | null` — `message.from.id` или `callback_query.from.id`, только если чат личный (`chat.type === 'private'` и `chat.id === from.id`).
- Задачи 2–4 используют поле `User.telegramBlockedAt`.

- [ ] **Step 1: Написать миграцию.** Схема — `ALTER TABLE` на три новых поля кампании, пользователя и настроек рулетки. Бэкфилл:

```sql
WITH last AS (
  SELECT DISTINCT ON ("userId") "userId", status, error, "createdAt"
  FROM "NotificationLog"
  WHERE channel = 'TELEGRAM' AND status IN ('SENT', 'FAILED')
  ORDER BY "userId", "createdAt" DESC
)
UPDATE "User" u SET "telegramBlockedAt" = last."createdAt"
FROM last
WHERE last."userId" = u.id AND last.status = 'FAILED'
  AND (last.error LIKE 'Telegram failed: 403%' OR last.error ILIKE '%chat not found%');
```

Запустить `npx prisma generate`.

- [ ] **Step 2: Написать падающие тесты.**
  - `telegram-blocked.test.ts`:
    - `isTelegramUnreachableStatus(403, 'Forbidden: bot was blocked by the user') === true`;
    - `(400, 'Bad Request: chat not found') === true`;
    - `(400, 'Bad Request: message is too long') === false`;
    - `(500, '') === false`;
    - `(undefined, 'fetch failed') === false`.
    - `extractTelegramActorId` даёт id из сообщения и из `callback_query`; `null` для группового чата и для `pre_checkout_query`.
  - `notifications.test.ts`:
    - «does not send Telegram to a user who blocked the bot»: у пользователя `telegramBlockedAt` задан → `telegram === 'skipped'`, `fetch` к Telegram не вызывался, уведомление в приложении создано, письмо в режиме `fallback` ушло.
    - «marks the user blocked when Telegram answers 403»: `fetch` отвечает 403 → `prisma.user.updateMany` вызван с `data: { telegramBlockedAt: expect.any(Date) }`, результат `failed`.
    - «does not mark on network failure»: `fetch` бросает → `updateMany` с `telegramBlockedAt` не вызывался.
  - `promo-expiry-reminders.test.ts`:
    - пользователь с `telegramBlockedAt` получает напоминание письмом, не в Telegram;
    - результат `unavailable` по Telegram ставит пометку.
  - `webhook/route.test.ts`:
    - сообщение `/start` от `from.id = 42` в личном чате → `clearTelegramBlocked(42n)` вызван;
    - если `clearTelegramBlocked` бросил, ответ всё равно 200 или как без него.

- [ ] **Step 3: Запустить тесты и убедиться, что падают.**
  Команда: `npx vitest run src/lib/telegram-blocked.test.ts src/lib/notifications.test.ts src/lib/promo-expiry-reminders.test.ts src/app/api/telegram-miniapp/webhook/route.test.ts --exclude ".claude/**"`.
  Ожидается: FAIL, функций нет и поле не учитывается.

- [ ] **Step 4: Реализовать.**
  - `notifyUser`: выбрать `telegramBlockedAt`. При заданной пометке Telegram — `skipped`, проверка стоит рядом с `preferences?.telegramEnabled`.
    - В замыкании `send` обернуть `sendTelegramMessage` в `try/catch`. Если `error instanceof DefinitiveDeliveryError && isTelegramUnreachableStatus(error.status, error.message)`, сначала `await markTelegramBlocked(user.id)`, потом пробросить ошибку дальше.
  - Напоминания о промокодах:
    - не добавлять канал `TELEGRAM`, если стоит `telegramBlockedAt`;
    - при `result === 'unavailable'` по Telegram вызвать `markTelegramBlocked(user.id)`.
  - Вебхук: после `JSON.parse` и до маршрутизации вызвать `const actor = extractTelegramActorId(value); if (actor) await clearTelegramBlocked(BigInt(actor))`. Так снятие работает и для обновлений, которые уходят старому обработчику.

- [ ] **Step 5: Прогнать тесты и проверки.** Тесты из шага 3 — PASS. `npm run typecheck && npm run lint` — без ошибок.

- [ ] **Step 6: Коммит.**

```bash
git add prisma src/lib/telegram-blocked.ts src/lib/telegram-blocked.test.ts src/lib/notifications.ts src/lib/notifications.test.ts src/lib/promo-expiry-reminders.ts src/lib/promo-expiry-reminders.test.ts src/app/api/telegram-miniapp/webhook
git commit -m "feat: не пишем в Telegram заблокировавшим бота"
```

### Task 2: Лимит частоты и «Служебное» на сервере

**Файлы:**
- Создать: `src/lib/broadcast-frequency.ts`, `src/lib/broadcast-frequency.test.ts`.
- Изменить:
  - `src/lib/broadcast-audience.ts`;
  - `src/lib/broadcast-campaign.ts`: `broadcastUserSelect` и `createBroadcastCampaign`;
  - `src/app/api/admin/broadcasts/route.ts`: схема, превью, постановка, `broadcastCampaignSelect`;
  - `src/lib/miniapp/broadcast-bot.ts`: темы и `createBotBroadcast`;
  - `src/lib/miniapp/rich-screens.ts`: `buildBroadcastSentScreen`;
  - `src/lib/miniapp/bot.ts`: около строки 487.
- Тесты:
  - `src/lib/broadcast-audience.test.ts`;
  - `src/lib/miniapp/broadcast-bot.test.ts`;
  - тест роута админки (`src/app/api/admin/broadcasts/route.test.ts`, создать, если нет).

**Интерфейсы:**
- Использует `User.telegramBlockedAt`, `BroadcastCampaign.service`, `BroadcastCampaign.frequencySkipped` из задачи 1.
- Создаёт:
  - `PROMO_FREQUENCY_DAYS = 7`;
  - `findRecentPromoRecipientIds(userIds: string[], now: Date): Promise<Set<string>>` — один запрос `broadcastDelivery.findMany` с условием `{ userId: { in }, createdAt: { gte: now − 7 дней }, status: { not: 'CANCELED' }, campaign: { service: false } }`;
  - `applyPromoFrequencyLimit<T extends { id: string }>(users: T[], options: { service: boolean; now: Date }): Promise<{ users: T[]; skipped: number }>` — при `service` возвращает всех и `skipped: 0`.
- `broadcast-audience.ts`:
  - экспорт `canUseBroadcastChannel(user, channel): boolean`: для `TELEGRAM` дополнительно требует `!user.telegramBlockedAt`;
  - `buildBroadcastAudiencePreview(users, channels)` возвращает ещё `telegramBlocked: number`. Это пользователи с `telegramId`, включённым Telegram и рассылками, у которых стоит пометка; считаются, только если выбран `TELEGRAM`;
  - `recipients` считает только тех, кому доступен хотя бы один выбранный канал.
- `createBroadcastCampaign` принимает `service?: boolean` и возвращает ещё `frequencySkipped: number`. Порядок:
  1. сегмент;
  2. `applyPromoFrequencyLimit`;
  3. отбор тех, у кого есть доступный канал;
  4. запись кампании с `service`, `frequencySkipped` и `recipients` (число поставленных доставок).
- Ответ превью админки: `{ preview: { recipients, channels: { inApp, telegram, email }, telegramBlocked, frequencySkipped }, limited }`.
- Схема POST принимает `service: z.boolean().optional()`. История отдаёт `service` и `frequencySkipped`.
- `BroadcastTheme` получает `service?: boolean`. У темы `support` — `true`, у остальных не задано.
- `buildBroadcastSentScreen` принимает `frequencySkipped?: number`.

- [ ] **Step 1: Написать падающие тесты.**
  - `broadcast-frequency.test.ts`:
    - `applyPromoFrequencyLimit` убирает пользователя с доставкой обычной кампании 3 дня назад, `skipped: 1`;
    - оставляет пользователя с доставкой 8 дней назад;
    - оставляет, если та кампания `service`;
    - оставляет, если доставка `CANCELED`;
    - при `service: true` не делает запрос и возвращает всех.
  - `broadcast-audience.test.ts`:
    - пользователь только с Telegram и `telegramBlockedAt` не в `recipients`, `telegram: 0`, `telegramBlocked: 1`;
    - тот же пользователь при выбранном `IN_APP` — в `recipients`.
  - Роут админки, `previewMode`: из двух пользователей сегмента одному писали вчера → `preview.recipients === 1`, `preview.frequencySkipped === 1`. С `service: true` → 2 и 0.
  - `broadcast-bot.test.ts`:
    - тема `support` вызывает `createBroadcastCampaign` с `service: true`, тема `promo` — без него;
    - экран отправки при `frequencySkipped: 2` содержит строку «Пропущено по лимиту частоты: 2».

- [ ] **Step 2: Запустить тесты и убедиться, что падают.**
  Команда: `npx vitest run src/lib/broadcast-frequency.test.ts src/lib/broadcast-audience.test.ts src/lib/miniapp/broadcast-bot.test.ts src/app/api/admin/broadcasts --exclude ".claude/**"`.
  Ожидается: FAIL.

- [ ] **Step 3: Реализовать по интерфейсам выше.**
  - `broadcastUserSelect` выбирает `telegramBlockedAt`.
  - Тестовая отправка (`testMode`) лимит не применяет.
  - В экране отправки бота строка «Пропущено по лимиту частоты: N» стоит строкой таблицы после «👥 Получателей» и показывается только при N > 0.

- [ ] **Step 4: Прогнать тесты и проверки.** Тесты из шага 2 и `src/lib/broadcast-delivery.test.ts` — PASS. `npm run typecheck && npm run lint` — без ошибок.

- [ ] **Step 5: Коммит.**

```bash
git add src/lib/broadcast-frequency.ts src/lib/broadcast-frequency.test.ts src/lib/broadcast-audience.ts src/lib/broadcast-audience.test.ts src/lib/broadcast-campaign.ts src/app/api/admin/broadcasts src/lib/miniapp/broadcast-bot.ts src/lib/miniapp/broadcast-bot.test.ts src/lib/miniapp/rich-screens.ts src/lib/miniapp/bot.ts
git commit -m "feat: рекламная рассылка не чаще раза в 7 дней"
```

### Task 3: Админка рассылок — «Служебное», предпросмотр и подсказка

**Файлы:**
- Изменить:
  - `src/components/admin/broadcast-admin.tsx`: тип превью около строки 33, `submit` и `loadAudiencePreview` около строк 133–195, блок превью около строки 517, история около строки 1023;
  - `src/components/admin/broadcast-config.ts`: `BroadcastHistoryItem`.

**Интерфейсы:**
- Использует ответ превью и поле `service` в POST из задачи 2. История отдаёт `service` и `frequencySkipped`.

- [ ] **Step 1: Галочка «Служебное».**
  - Галочка на шаге настроек, рядом с каналами. Подпись «Служебное — без лимита частоты». Под ней мелко: «Для сбоев и важных изменений. Рекламу так не отправляйте.»
  - Значение уходит как `service` и в превью, и в постановку.
  - Значение хранится в черновике (`BROADCAST_DRAFT_KEY`) так же, как другие поля.
  - После смены галочки превью сбрасывается, как при смене сегмента.

- [ ] **Step 2: Предпросмотр.**
  - К метрикам «Получатели / Кабинет / Telegram / Email» добавить:
    - «Пропущено по лимиту» — `frequencySkipped`; при `service` метрика не показывается;
    - «Заблокировали бота» — `telegramBlocked`; показывается, только если выбран Telegram.
  - Если выбран сегмент `ALL`, под блоком превью показать подсказку: «Сегмент «Все» включает тех, кто давно не пользуется сервисом. Точнее — «Активная подписка» или «Истекла подписка».»

- [ ] **Step 3: История.**
  - У служебных кампаний метка «Служебное».
  - Если `frequencySkipped > 0`, в строке статистики добавить « · Пропущено по лимиту {N}».

- [ ] **Step 4: Прогнать проверки.**
  - `npm run typecheck && npm run lint` — без ошибок.
  - Если есть тест компонента (`broadcast-admin*.test.tsx`), запустить его: `npx vitest run src/components/admin --exclude ".claude/**"` — PASS.

- [ ] **Step 5: Коммит.**

```bash
git add src/components/admin/broadcast-admin.tsx src/components/admin/broadcast-config.ts
git commit -m "feat: служебные рассылки и предпросмотр с учётом лимита и блокировок"
```

### Task 4: Еженедельное напоминание о рулетке

**Файлы:**
- Создать: `src/lib/bonus-box-reminders.ts`, `src/lib/bonus-box-reminders.test.ts`.
- Изменить:
  - `src/lib/bonus-box.ts`: тип `BonusBoxSettings`, `getBonusBoxSettings`, `updateBonusBoxSettings`;
  - `src/lib/auth/validation.ts`: `adminBonusBoxSettingsSchema`;
  - `src/components/bonus-box/bonus-box-types.ts`;
  - `src/components/admin/bonus-box-prizes-admin.tsx`: блок `settingsFields` и начальное состояние формы;
  - `scripts/payment-reconciler.ts`.
- Тесты:
  - `src/lib/bonus-box-reminders.test.ts`;
  - тест роута `src/app/api/admin/bonus-box/settings` (если есть, дополнить);
  - `scripts/payment-reconciler.test.ts` (если проверяет список задач).

**Интерфейсы:**
- Использует:
  - `grantWeeklyBonusBoxAttempts(userId)`, `getBonusBoxConfig()`, `getBonusBoxSettings()` из `bonus-box.ts`;
  - `getCurrentWeeklyBonusDate(now, weeklyDay)` из `bonus-box-overview.ts`;
  - `isFeatureEnabled('bonusBox')`;
  - `notifyUser`.
- Создаёт:
  - `isWeeklyReminderWindow(now: Date, weeklyDay: number): boolean` — день недели по `Europe/Moscow` равен `weeklyDay`, и час по Москве не меньше 18;
  - `weeklyReminderDedupeKey(now: Date, weeklyDay: number): string` — `bonus-weekly:<YYYY-MM-DD>`, дата из `getCurrentWeeklyBonusDate` (UTC, как у начисления);
  - `sendWeeklyBonusBoxReminders(options: { now?: Date; batchSize?: number; shouldStop?: () => boolean }): Promise<{ checked: number; sent: number; skipped: number }>`.
- `BonusBoxSettings` получает `weeklyReminderEnabled: boolean`. По умолчанию `true`, если строки нет.

- [ ] **Step 1: Написать падающие тесты** (`bonus-box-reminders.test.ts`, prisma и `notifyUser` замоканы).
  - `isWeeklyReminderWindow`:
    - пятница 15:00 UTC (18:00 МСК), `weeklyDay = 5` → `true`;
    - пятница 14:59 UTC → `false`;
    - четверг 20:00 UTC → `false`.
  - «sends once to an active subscriber with an unused spin» (`now = 2026-12-11T15:30:00Z`, пятница):
    - `notifyUser` вызван с `type: 'BONUS_GRANTED'`, `dedupeKey: 'bonus-weekly:2026-12-11'`, `title: 'Есть вращение рулетки'`, `body: 'Крутите — может выпасть скидка или дополнительное устройство.'`;
    - кнопки: `telegramBotButtons: [{ label: '🎰 Крутить', data: 'avp:bonus' }]`, `actionHref: '/dashboard/bonus-box'`, `actionLabel: 'Крутить'`.
  - Не вызывает `notifyUser`, если:
    - вне окна;
    - `weeklyReminderEnabled: false`;
    - фича `bonusBox` выключена или `weeklyEnabled` false;
    - неиспользованных непросроченных попыток после `grantWeeklyBonusBoxAttempts` — 0;
    - сегодня (московский день) этому пользователю создана доставка кампании с `service: false`.
  - Выборка кандидатов не берёт тех, у кого `notificationPreference.broadcastsEnabled === false`, и тех, у кого нет активной подписки (ACTIVE/LIMITED, `expireAt > now`).

- [ ] **Step 2: Запустить тесты и убедиться, что падают.**
  Команда: `npx vitest run src/lib/bonus-box-reminders.test.ts --exclude ".claude/**"`.
  Ожидается: FAIL.

- [ ] **Step 3: Реализовать `sendWeeklyBonusBoxReminders`.**
  - Кандидаты выбираются партиями по `id` (курсор `afterId`, `batchSize` по умолчанию 50), пока не кончатся или `shouldStop()`.
  - Для каждого кандидата: `grantWeeklyBonusBoxAttempts`, затем подсчёт попыток, затем проверка рекламы за день, затем `notifyUser`.
  - Повтор за неделю отсекает дедуп `notifyUser`. Ещё одного маркера не нужно.
  - Письмо не отправляем: полей `email*` нет.
  - `telegramText` = `<b>Есть вращение рулетки</b>\nКрутите — может выпасть скидка или дополнительное устройство.`.
  - Для обычного бота: `telegramActionUrl` = `${getAppUrl()}/dashboard/bonus-box`, `telegramActionLabel` = `Крутить`.
  - Ошибка одного пользователя логируется, проход продолжается.

- [ ] **Step 4: Переключатель.**
  - `weeklyReminderEnabled` добавить в `getBonusBoxSettings` (`settings?.weeklyReminderEnabled ?? true`), в `updateBonusBoxSettings` (create и update) и в `adminBonusBoxSettingsSchema` (`z.boolean().default(true)`).
  - В админке рулетки — переключатель «Напоминание о рулетке» с описанием «В день еженедельной попытки вечером пишем тем, у кого есть неиспользованное вращение.»
  - Если `SettingsCard` требует числовое поле, сделать простую карточку-переключатель рядом, в том же стиле.

- [ ] **Step 5: Воркер.**
  - В `scripts/payment-reconciler.ts`: `sendWeeklyBonusBoxRemindersIfDue` с интервалом-константой 30 минут, по образцу `reconcileDeviceLimitOffersIfDue`.
  - Вызов: `runTask('bonus_box_reminders.batch_failed', ...)`.
  - Лог `bonus_box_reminders.completed`, если `sent > 0`.

- [ ] **Step 6: Прогнать тесты и проверки.**
  - `npx vitest run src/lib/bonus-box-reminders.test.ts src/app/api/admin/bonus-box scripts/payment-reconciler.test.ts --exclude ".claude/**"` — PASS.
  - Полный прогон `npx vitest run --exclude ".claude/**"` — PASS.
  - `npm run typecheck && npm run lint` — без ошибок.

- [ ] **Step 7: Коммит.**

```bash
git add src/lib/bonus-box-reminders.ts src/lib/bonus-box-reminders.test.ts src/lib/bonus-box.ts src/lib/auth/validation.ts src/components/bonus-box/bonus-box-types.ts src/components/admin/bonus-box-prizes-admin.tsx scripts/payment-reconciler.ts src/app/api/admin/bonus-box
git commit -m "feat: еженедельное напоминание о рулетке тем, у кого есть вращение"
```

### После выката (делаю я вместе с деплоем)

- Применить миграцию. Проверить, что пометку получили около 30 пользователей: `SELECT count(*) FROM "User" WHERE "telegramBlockedAt" IS NOT NULL`.
- Владельцу: ручные пятничные рассылки «крутите рулетку» больше не нужны, их заменяет напоминание. Его можно выключить в админке рулетки.
