# Онбординг (п. 10) — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** новый человек сам получает пробный период при первом входе (бот, мини-приложение, сайт после подтверждения email), его доводят до подключения напоминаниями, а в конце пробного предлагают купить и дают скидку −20% на 48 часов.

**Architecture:** одна серверная функция выдачи пробного `grantWelcomeTrial` (вынесена из `/api/offers/welcome/claim`) вызывается из всех точек входа. Состояние подключения уже синхронизируется из Remnawave (фундамент, `User.vpnFirstConnectedAt`); добавляется обновление одного пользователя при открытии. Все сообщения онбординга — один модуль `src/lib/onboarding-notifications.ts`, который раз в цикл вызывает воркер `scripts/payment-reconciler.ts`; повтор исключает `dedupeKey`. Скидка — существующая `grantNextPurchaseDiscount`. Воронка — в `product-analytics.ts`. Разовая выдача прошедшим мимо — скрипт.

**Tech Stack:** Next.js 16, TypeScript, Prisma, Vitest (мок prisma).

**Spec:** `docs/superpowers/specs/2026-12-01-revenue-growth-design.md`, раздел «10. Онбординг», «Общие понятия», «Общие ограничения».

## Global Constraints

- Пробный не выдаётся, если у человека уже был пробный, любая подписка или успешная оплата, приветственный бонус, связь с Remnashop/Remnawave (`remnashopUserId`, `remnawaveId`, `remnawaveUuid`, `remnawaveUsername`) или роль не `USER`. Защиты «один пробный на Telegram-аккаунт» (проверка Remnashop по `telegramId`) и «один на телефон» (`TrialPlanRedemption.deviceKey`) сохраняются.
- Доверенная личность: Telegram (после проверки Remnashop) или подтверждённый email (не `@pending.invalid`). Без неё пробный не выдаём.
- Выдача включена, только если включён приветственный бонус (`WelcomeBonusSetting.enabled`) и среди доступных бонусов есть `TRIAL_PLAN`.
- Тексты короткие, на «вы». Точные тексты — в задачах; число дней берётся из тарифа (`plan.durationDays`) со склонением («1 день», «3 дня», «5 дней»).
- Сообщения — через `notifyUser` (Telegram, в приложении, письмо) с учётом настроек пользователя; повтор исключает `dedupeKey`.
- Даты для людей — по Москве (`Europe/Moscow`), формат «4 декабря, 18:00».
- Миграции Prisma — по одной на задачу, где меняется схема; заметка в PR.
- Тесты: Vitest рядом с модулями. Полный прогон: `npx vitest run --exclude ".claude/**"`. Перед PR — `npm run validate`.
- Не входит: продление пробного; скидки тем, кто уже платил; изменение мобильного приложения StealthNet.

## Review Focus

1. Два одновременных входа (бот `/start` и открытие мини-приложения в ту же секунду) → один пробный, второй вызов получает `ineligible`, а не 500. Тест — Task 1.
2. Telegram-пользователь, который есть в старом боте Remnashop (`findRemnashopUserByTelegramId` нашёл), или проверка Remnashop упала → пробный не выдаётся; при ошибке проверки следующий вход пробует снова. Тест — Task 1.
3. Человек подключился между напоминаниями → второе напоминание не уходит; купил тариф до конца пробного → ни «заканчивается завтра», ни скидки. Тест — Task 4 и Task 5.
4. У человека уже есть бо́льшая действующая скидка (например, 30% из рулетки) → скидка конца пробного её не заменяет, а в сообщении показаны его настоящие процент и срок. Тест — Task 5.
5. Воркер был выключен сутки → после включения старые напоминания и скидки «задним числом» не рассылаются (окна отправки). Тест — Task 4 и Task 5.

---

### Task 1: Общая выдача пробного и сайт после подтверждения email

**Files:**
- Create: `src/lib/welcome-trial.ts`, `src/lib/welcome-trial.test.ts`
- Modify: `src/app/api/offers/welcome/claim/route.ts` (ветка `TRIAL_PLAN` вызывает `grantWelcomeTrial`; остальные ветки без изменений)
- Modify: `src/app/api/auth/verify-email/route.ts` (после `syncVerifiedIdentity`)
- Modify: `src/app/api/auth/yandex/callback/route.ts` (после создания нового пользователя с подтверждённым email)

**Interfaces:**
- Produces:
  - `type WelcomeTrialResult = { status: 'granted'; paymentId: string; planName: string; durationDays: number } | { status: 'provisioning'; paymentId: string } | { status: 'ineligible'; reason: 'disabled' | 'not_configured' | 'untrusted' | 'existing_customer' | 'already_used' | 'check_failed' | 'not_found' | 'too_old' }`
  - `grantWelcomeTrial(input: { userId: string; channel: PurchaseChannel; maxAccountAgeDays?: number }, now?: Date): Promise<WelcomeTrialResult>` — проверяет настройку и права, создаёт `Payment` (LOCAL, 0 ₽, `purchaseChannel: channel`, `promoCodeSnapshot.type = 'welcome_trial'`), `TrialPlanRedemption` и `WelcomeBonusRedemption` в одной Serializable-транзакции (как сейчас в `claimTrialPlan`), затем `provisionPaymentSubscription`. Ошибка выдачи в Remnawave → запись `provisioningError` и `status: 'provisioning'`. `P2002` → `ineligible/already_used`. `maxAccountAgeDays` задан и `user.createdAt` старше → `too_old` (автовыдача при входе — только новым; старые идут через скрипт Task 7).
  - `AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS = 7` — экспорт, используют точки автоматического входа.
  - `pluralDays(n: number): string` → `'1 день' | '3 дня' | '5 дней'` (11–14 → «дней»).
  - `welcomeTrialReadyText(durationDays: number): { title: string; body: string }` → `title: 'VPN готов на 3 дня'`, `body: 'Подключите за минуту: установите приложение, добавьте подписку и включите VPN.'`.
- Правило проверки Remnashop: если у пользователя есть `telegramId`, а `remnashopSyncedAt` пуст — вызвать `findRemnashopUserByTelegramId(telegramId)`; нашёлся → `existing_customer`; ошибка → `check_failed`; не нашёлся → записать `remnashopSyncedAt = now` и продолжить.

- [ ] **Step 1: Падающие тесты `src/lib/welcome-trial.test.ts`** (prisma, `provisionPaymentSubscription`, `findRemnashopUserByTelegramId` замоканы)

```ts
it('grants a trial to a new verified Telegram user', async () => {
  // setting enabled + trialEnabled + trialPlan {isActive, isPromo, durationDays: 3}; user без подписок/оплат/пробного, remnashopSyncedAt задан
  // → status 'granted', durationDays 3; payment.create с purchaseChannel 'BOT', amountKopecks 0, provider 'LOCAL'
})
it('refuses when welcome bonus is off or has no trial', async () => { /* enabled false → disabled; trialEnabled false и type != TRIAL_PLAN → disabled */ })
it('refuses users with any subscription, payment, trial, welcome bonus or panel link', async () => { /* каждый признак → existing_customer или already_used */ })
it('refuses unverified email and pending Telegram e-mails', async () => { /* email не подтверждён, telegramId нет → untrusted */ })
it('checks Remnashop for Telegram users and retries after a failed check', async () => {
  // remnashopSyncedAt null: найден → existing_customer; throw → check_failed и user.update НЕ вызывается; не найден → remnashopSyncedAt записан, granted
})
it('treats a concurrent duplicate as already used', async () => { /* $transaction бросает P2002 → ineligible/already_used */ })
it('skips accounts older than maxAccountAgeDays', async () => { /* createdAt 8 дней назад, maxAccountAgeDays 7 → too_old */ })
it('marks provisioning failures and reports provisioning', async () => { /* provision бросает → payment.update provisioningError, status 'provisioning' */ })
it('pluralizes days', () => {
  expect([1, 2, 3, 5, 11, 21, 22].map(pluralDays)).toEqual(['1 день', '2 дня', '3 дня', '5 дней', '11 дней', '21 день', '22 дня'])
})
```

- [ ] **Step 2:** Run `npx vitest run src/lib/welcome-trial.test.ts` → FAIL.
- [ ] **Step 3: Реализовать** `src/lib/welcome-trial.ts`; перенести туда `getAvailableWelcomeBonusTypes` (экспорт) и тело `claimTrialPlan`. В `claim/route.ts` ветка `TRIAL_PLAN` вызывает `grantWelcomeTrial({ userId, channel: 'WEB' })` и переводит результат в прежние ответы (`granted` → 200 с `redirectUrl: '/dashboard/subscription?activated=1'`, `provisioning` → 202, `ineligible` → 409 с прежними текстами).
- [ ] **Step 4: Сайт.** В `verify-email/route.ts` после `syncVerifiedIdentity` — `grantWelcomeTrial({ userId: result.userId, channel: 'WEB', maxAccountAgeDays: AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS })` в `try/catch` с `logWarn('auth.verify_email.welcome_trial_failed', …)`; при `granted`/`provisioning` — `notifyUser({ type: 'BONUS_GRANTED', dedupeKey: \`onboarding:trial-ready:${paymentId}\`, ...welcomeTrialReadyText(days), actionHref: '/dashboard/subscription', actionLabel: 'Подключить', emailSubject/emailText/emailHtml через renderActionEmail })` и `loginUrl.searchParams.set('next', '/dashboard/subscription')`, если `next` не задан. То же в Yandex-колбэке для нового пользователя.
- [ ] **Step 5:** Run `npx vitest run src/lib/welcome-trial.test.ts src/app/api/offers src/app/api/auth` → PASS (существующие тесты маршрутов не сломаны).
- [ ] **Step 6:** Run `npm run typecheck && npm run lint` → без ошибок.
- [ ] **Step 7: Commit** `feat: общая выдача пробного и автоматическая выдача после подтверждения email`

---

### Task 2: Пробный сам в боте и мини-приложении

**Files:**
- Modify: `src/lib/telegram-miniapp-login.ts` (вынести поиск/создание пользователя в `upsertTelegramUser`)
- Modify: `src/app/api/miniapp/auth/route.ts` или `authenticateTelegramMiniApp` (выдача после входа, флаг в ответе)
- Modify: `src/lib/miniapp/bot.ts` (обработка `/start`)
- Modify: `src/components/miniapp/mini-app.tsx` (после первой выдачи — вкладка «Подключение» с подсказкой)
- Test: `src/lib/miniapp/bot-start.test.ts`, `src/lib/telegram-miniapp-login.test.ts` (создать, если нет), `src/lib/miniapp/miniapp.test.ts`

**Interfaces:**
- Consumes: `grantWelcomeTrial`, `AUTO_TRIAL_MAX_ACCOUNT_AGE_DAYS`, `welcomeTrialReadyText` (Task 1).
- Produces:
  - `upsertTelegramUser(telegram: { id: bigint; username: string | null; name: string | null }, options: { isolatedBot: boolean; referralCode?: unknown; request?: Request }): Promise<User>` — ровно та логика, что сейчас внутри `authenticateTelegramMiniApp` между проверкой `initData` и `syncLinkedTelegramUser` (поиск Remnashop, `resolveTelegramIdentity`, создание/обновление, реферал, уведомление админу, аудит). `request` нужен только для аудита/конфликтов и может отсутствовать.
  - Ответ `/api/miniapp/auth` дополняется `trialGranted: boolean`.
- Решение (ruling): бот создаёт аккаунт на первом `/start` через `upsertTelegramUser(..., { isolatedBot: true, referralCode })` — иначе у человека, который только нажал `/start`, нет аккаунта и выдавать некому. Выдача пробует на каждом `/start` и каждом входе в мини-приложение; повторов нет благодаря проверкам `grantWelcomeTrial`, старые аккаунты отсекает `maxAccountAgeDays`.
- Сообщение после выдачи (ТЗ 10.2): в боте вместо главного экрана открывается экран `connect` с `notice` = `${title}. ${body}` из `welcomeTrialReadyText`; в мини-приложении — вкладка `connect` с тем же текстом в `notice`. Отдельное Telegram-сообщение не шлём (экран уже показан); в приложении создаётся уведомление через `notifyUser({ ..., telegramText: undefined, dedupeKey: \`onboarding:trial-ready:${paymentId}\` })`.

- [ ] **Step 1: Падающие тесты**
  - `bot-start.test.ts`: `/start` от неизвестного Telegram-пользователя → `upsertTelegramUser` вызван с `isolatedBot: true`, `grantWelcomeTrial` вызван с `channel: 'BOT'` и `maxAccountAgeDays: 7`, показан экран `connect` с текстом «VPN готов на 3 дня»; `ineligible` → обычный главный экран; `/start admt_…` и `/start update` не выдают пробный.
  - `telegram-miniapp-login.test.ts`: `upsertTelegramUser` создаёт пользователя с `telegramId`, `role: 'USER'`, `remnashopUserId` из найденного Remnashop; повторный вызов обновляет, а не создаёт.
  - Вход в мини-приложение нового пользователя → `grantWelcomeTrial` с `channel: 'MINIAPP'`, в ответе `trialGranted: true`; ошибка выдачи не ломает вход (`trialGranted: false`, `logWarn`).
- [ ] **Step 2:** Run `npx vitest run src/lib/miniapp/bot-start.test.ts src/lib/telegram-miniapp-login.test.ts src/lib/miniapp/miniapp.test.ts` → FAIL.
- [ ] **Step 3: Реализовать** `upsertTelegramUser` (вынос без изменения поведения входа), выдачу в `/start` и во входе мини-приложения, переход на `connect` в `mini-app.tsx` (только если `trialGranted` и в ссылке нет явной вкладки/`plan`).
- [ ] **Step 4:** Run те же тесты → PASS; `npx vitest run src/lib/miniapp src/app/api/miniapp` → PASS.
- [ ] **Step 5:** Run `npm run typecheck && npm run lint` → без ошибок.
- [ ] **Step 6: Commit** `feat: пробный период сам при первом входе в бот и мини-приложение`

---

### Task 3: Несколько кнопок в Telegram и обновление подключения при открытии

**Files:**
- Modify: `src/lib/notifications.ts`, `src/lib/notifications.test.ts`
- Modify: `src/lib/miniapp/broadcast-notify.ts`
- Modify: `src/lib/vpn-connection-sync.ts`, `src/lib/vpn-connection-sync.test.ts`
- Modify: `src/app/api/miniapp/overview/route.ts`, `src/app/dashboard/page.tsx`

**Interfaces:**
- Produces:
  - `NotifyUserInput.telegramBotButtons?: Array<{ label: string; data?: string; url?: string }>` — каждая кнопка отдельной строкой. Задано → отправка через миниапп-бота (как `telegramBotButton`), при неудаче — откат на обычного бота с первой url-кнопкой (если есть) или без кнопок. `telegramBotButton` остаётся и равен списку из одной кнопки.
  - `sendBroadcastBotMessage(telegramId, { text, imageUrl?, imageFileId?, buttons: Array<{ label; data?; url? }> })` — `button` заменён на `buttons`; все вызовы обновлены.
  - `refreshUserVpnConnection(userId: string, now?: Date): Promise<{ updated: boolean }>` — только если у пользователя `vpnFirstConnectedAt` пуст и есть ссылка на пользователя панели (`hasRemnawaveUserReference`); один вызов `remnawave.getUser(remnawaveUserReference(user))`, те же правила записи, что в `syncVpnConnections` (первое подключение не сдвигается вперёд). Ошибки панели не пробрасываются (`updated: false`).
- Вызов `refreshUserVpnConnection` — в `/api/miniapp/overview` и на главной кабинета, без ожидания результата для ответа (`void …catch`), чтобы открытие не тормозило.

- [ ] **Step 1: Падающие тесты**
  - `notifications.test.ts`: `telegramBotButtons` из двух кнопок → `sendBroadcastBotMessage` получил обе по порядку; миниапп-бот вернул `false` → обычная отправка.
  - `vpn-connection-sync.test.ts`: уже подключённый пользователь → `getUser` не вызывается; не подключён и панель вернула `firstConnectedAt` → запись трёх полей; панель бросила → `{ updated: false }`.
- [ ] **Step 2:** Run `npx vitest run src/lib/notifications.test.ts src/lib/vpn-connection-sync.test.ts src/lib/miniapp/broadcast-bot.test.ts` → FAIL.
- [ ] **Step 3: Реализовать.** В rich-сообщении каждая кнопка — свой `<tg-button-row>`; в `sendPhoto` — `inline_keyboard` строками по одной кнопке.
- [ ] **Step 4:** Run те же тесты и `npx vitest run src/lib/broadcast-delivery.test.ts` → PASS.
- [ ] **Step 5:** Run `npm run typecheck && npm run lint` → без ошибок.
- [ ] **Step 6: Commit** `feat: несколько кнопок в Telegram-уведомлениях и обновление подключения при открытии`

---

### Task 4: Напоминания, если не подключился

**Files:**
- Create: `src/lib/onboarding-notifications.ts`, `src/lib/onboarding-notifications.test.ts`
- Modify: `scripts/payment-reconciler.ts` (вызов в `runOnce` через `runTask('onboarding.batch_failed', …)` рядом с `subscription_expiry`)

**Interfaces:**
- Consumes: `notifyUser` с `telegramBotButtons` (Task 3), `pluralDays` (Task 1).
- Produces:
  - `reconcileOnboardingNotifications(options?: { now?: Date; batchSize?: number; shouldStop?: () => boolean }): Promise<{ connectReminders: number; trialEnding: number; trialDiscounts: number }>` — Task 5 добавляет два последних шага в эту же функцию.
  - Кандидаты — `TrialPlanRedemption` с `payment.subscriptionProvisionedAt != null`, созданные не раньше `now − 7 дней`; пробная подписка = последняя по `expireAt` подписка пользователя с `planId = redemption.planId`.
- Правила напоминаний (ТЗ 10.4); тип уведомлений онбординга — `BONUS_GRANTED` (новый тип не заводим):
  - через 1 час: возраст выдачи в окне `[1 ч; 6 ч)`, `dedupeKey: onboarding:connect-1h:<redemptionId>`;
  - через 24 часа: окно `[24 ч; 30 ч)`, `dedupeKey: onboarding:connect-24h:<redemptionId>`;
  - только если `user.vpnFirstConnectedAt` пуст и пробная подписка ещё действует (`expireAt > now`).
  - Текст: заголовок «Вы ещё не подключили VPN», текст «Это займёт минуту: установите приложение, добавьте подписку и включите VPN.»; Telegram-кнопки `{ label: '🔌 Подключить', data: 'avp:connect' }`, `{ label: '🛟 Не получается — написать в поддержку', data: 'avp:sup:new' }`; в приложении `actionHref: '/dashboard/subscription'`, `actionLabel: 'Подключить'`; письмо через `renderActionEmail`.

- [ ] **Step 1: Падающие тесты `onboarding-notifications.test.ts`** (prisma и `notifyUser` замоканы, `now = 2026-12-02T12:00:00Z`)

```ts
it('sends the 1-hour reminder to a user who has not connected', async () => { /* выдача 90 мин назад → notifyUser с dedupeKey onboarding:connect-1h:<id> и двумя кнопками */ })
it('sends the 24-hour reminder only inside its window', async () => { /* 25 ч → отправка; 31 ч → нет */ })
it('skips reminders once the user has connected', async () => { /* vpnFirstConnectedAt задан → notifyUser не вызывается */ })
it('does not send stale reminders after downtime', async () => { /* выдача 7 ч назад, 1-часовое ещё не уходило → не отправляется */ })
it('skips trials that were not provisioned', async () => { /* subscriptionProvisionedAt null → не кандидат (проверить where) */ })
```

- [ ] **Step 2:** Run `npx vitest run src/lib/onboarding-notifications.test.ts` → FAIL.
- [ ] **Step 3: Реализовать** функцию и вызов в воркере (как `reconcileSubscriptionExpiryNotifications`: `now`, `batchSize`, `shouldStop`).
- [ ] **Step 4:** Run `npx vitest run src/lib/onboarding-notifications.test.ts scripts/payment-reconciler.test.ts` → PASS.
- [ ] **Step 5:** Run `npm run typecheck && npm run lint` → без ошибок.
- [ ] **Step 6: Commit** `feat: напоминания о подключении после выдачи пробного`

---

### Task 5: Конец пробного — предложение и скидка на первую покупку

**Files:**
- Modify: `prisma/schema.prisma` (model `WelcomeBonusSetting`: `trialEndDiscountPercent Int @default(20)`, `trialEndDiscountHours Int @default(48)`)
- Create: миграция `prisma/migrations/<ts>_trial_end_discount_settings/`
- Modify: `src/lib/onboarding-notifications.ts`, `src/lib/onboarding-notifications.test.ts`
- Modify: `src/app/api/admin/welcome-bonus/route.ts`, `src/app/api/admin/welcome-bonus/route.test.ts`, `src/components/admin/personal-offers-admin.tsx` (два поля в блоке приветственного бонуса: «Скидка после пробного, %» и «Срок скидки, ч»)

**Interfaces:**
- Consumes: `grantNextPurchaseDiscount`, `effectiveNextPurchaseDiscountPercent` (`src/lib/user-discounts.ts`), `buildPlanCatalog` (`src/lib/plan-catalog.ts`).
- Правила (ТЗ 10.5, 10.6), только если у пользователя нет успешной оплаты с суммой > 0 (`payment.count({ status: 'SUCCEEDED', amountKopecks: { gt: 0 } })`):
  - **За сутки до конца:** окно `0 < expireAt − now ≤ 24 ч`, `dedupeKey: onboarding:trial-ending:<redemptionId>`.
    - Подключался (`vpnFirstConnectedAt` задан): заголовок «Пробный период заканчивается завтра»; текст — цены за месяц по тарифам из `buildPlanCatalog({ userId })` без пробных и бессрочных: строка «<название> — <N> ₽/мес», у самой низкой цены за месяц приписка « — выгоднее всего»; цена за месяц = `Math.round(priceKopecks * 30 / durationDays / 100)`. Кнопки: `{ label: '💳 Оплатить «<лучший тариф>»', data: 'avp:pay:<planId>' }` (экран оплаты бота с двумя кнопками п. 6) и `{ label: '💎 Все тарифы', data: 'avp:plans' }`. Решение (ruling): в Telegram-сообщение нельзя встроить согласие на автоплатёж, поэтому две кнопки п. 6 — на экране оплаты в один тап.
    - Не подключался: заголовок тот же, текст «Вы ещё не подключились. Напишите нам — поможем настроить.»; кнопки `🔌 Подключить` (`avp:connect`) и `🛟 Написать в поддержку` (`avp:sup:new`).
  - **В момент окончания:** окно `0 ≤ now − expireAt < 6 ч`, процент из настройки > 0 → `grantNextPurchaseDiscount({ userId, percent, expiresAt: expireAt + hours })`; затем перечитать скидку пользователя и, если действующий процент > 0, отправить заголовок «Скидка −<P>% на первую покупку», текст «Действует до <дата, время> (МСК). Применится сама при оплате любого тарифа.»; кнопка `{ label: '💎 Выбрать тариф', data: 'avp:plans' }`; `actionHref: '/dashboard/plans'`. `dedupeKey: onboarding:trial-discount:<redemptionId>`. Процент 0 в настройке — скидку не даём и не пишем.
- Валидация в админке: процент 0–90 (целое), часы 1–720 (целое); ошибка — «Скидка после пробного: от 0 до 90%» / «Срок скидки: от 1 до 720 часов».

- [ ] **Step 1: Схема и миграция.** Run `npx prisma migrate dev --name trial_end_discount_settings` → миграция создана.
- [ ] **Step 2: Падающие тесты**

```ts
it('offers plans to a connected trial user a day before the end', async () => { /* expireAt через 20 ч, подключён → цены, «выгоднее всего» у минимальной цены за месяц, кнопки avp:pay:<id> и avp:plans */ })
it('offers help instead of plans to a user who never connected', async () => { /* текст про помощь, кнопки avp:connect и avp:sup:new */ })
it('sends nothing to a user who already paid', async () => { /* оплата 300 ₽ → ни trial-ending, ни скидки, grantNextPurchaseDiscount не вызван */ })
it('grants the trial-end discount with the configured size and expiry', async () => { /* expireAt 1 ч назад, настройка 20%/48ч → grantNextPurchaseDiscount({ percent: 20, expiresAt: expireAt + 48ч }); текст «до 4 декабря, 18:00 (МСК)» */ })
it('keeps a larger active discount and reports it', async () => { /* у пользователя 30% до 10 декабря → applied false, сообщение «−30% … до 10 декабря» */ })
it('skips the discount when the setting is zero or the window has passed', async () => { /* 0% → ничего; expireAt 7 ч назад → ничего */ })
```

  и в `welcome-bonus/route.test.ts`: сохранение 25%/72 ч; 95% → 400 с текстом из Interfaces.
- [ ] **Step 3:** Run `npx vitest run src/lib/onboarding-notifications.test.ts src/app/api/admin/welcome-bonus/route.test.ts` → FAIL.
- [ ] **Step 4: Реализовать** оба шага в `reconcileOnboardingNotifications`, поля в админ-API и форме.
- [ ] **Step 5:** Run те же тесты → PASS.
- [ ] **Step 6:** Run `npm run typecheck && npm run lint` → без ошибок.
- [ ] **Step 7: Commit** `feat: предложение и скидка −20% после окончания пробного`

---

### Task 6: Воронка онбординга в аналитике

**Files:**
- Modify: `src/lib/product-analytics.ts`, `src/lib/product-analytics.test.ts`
- Modify: `src/app/dashboard/admin/analytics/page.tsx`

**Interfaces:**
- Produces: `getOnboardingFunnel(since: Date, now?: Date): Promise<Array<{ day: string; registered: number; trial: number; connected: number; paid: number }>>` — пользователи с `role: 'USER'`, `createdAt >= since`, сгруппированы по дню регистрации по Москве (`'2026-12-02'`), по убыванию дня; `trial` — есть `TrialPlanRedemption`; `connected` — `vpnFirstConnectedAt` задан; `paid` — есть успешная оплата с суммой > 0. Период — из селектора страницы (как остальные блоки, не фиксированные 30 дней).
- Страница: блок «Новые пользователи» — таблица «Дата · Зарегистрировались · Пробный · Подключились · Купили» и строка «Итого» с процентами от зарегистрировавшихся через `conversionPercent`.

- [ ] **Step 1: Падающий тест** в `product-analytics.test.ts`: 4 пользователя за два дня (один зарегистрирован в 23:30 по UTC = следующий день по Москве) → правильная группировка и счётчики.
- [ ] **Step 2:** Run `npx vitest run src/lib/product-analytics.test.ts` → FAIL.
- [ ] **Step 3: Реализовать** функцию и блок на странице.
- [ ] **Step 4:** Run тот же тест → PASS; `npm run typecheck && npm run lint` → без ошибок.
- [ ] **Step 5: Commit** `feat: воронка новых пользователей в аналитике`

---

### Task 7: Разовая выдача пробного тем, кто прошёл мимо

**Files:**
- Create: `scripts/onboarding-backfill-trials.ts`, `scripts/onboarding-backfill-trials.test.ts`
- Modify: `package.json` (скрипт `onboarding:backfill-trials`)

**Interfaces:**
- Consumes: `grantWelcomeTrial`, `welcomeTrialReadyText` (Task 1), `notifyUser` с `telegramBotButtons` (Task 3).
- Produces: `findBackfillCandidates(now?: Date): Promise<Array<{ userId: string; label: string; createdAt: Date }>>` — `role: 'USER'`, `createdAt >= now − 60 дней`, нет подписок (любого типа, включая тестовые), нет успешных оплат, нет `TrialPlanRedemption`, нет `WelcomeBonusRedemption`. `runBackfill(options: { apply: boolean; now?: Date }): Promise<{ candidates: number; granted: number; skipped: Array<{ userId: string; reason: string }> }>`.
- Поведение: без `--apply` — печатает список (id, Telegram username или email, дата регистрации) и итог, ничего не выдаёт. С `--apply` — для каждого `grantWelcomeTrial({ userId, channel: 'ADMIN' })` без ограничения возраста; при `granted`/`provisioning` — `notifyUser` с текстом `welcomeTrialReadyText`, Telegram-кнопкой `{ label: '🔌 Подключить', data: 'avp:connect' }`, `dedupeKey: onboarding:trial-ready:<paymentId>`. Повторный запуск никому не выдаёт второй раз (кандидатов отсекает наличие `TrialPlanRedemption`). Причины пропуска (`untrusted`, `existing_customer`, `check_failed`) печатаются.

- [ ] **Step 1: Падающие тесты:** без `apply` `grantWelcomeTrial` не вызывается; с `apply` вызывается для каждого кандидата и `notifyUser` — только для `granted`; `ineligible` попадает в `skipped` с причиной.
- [ ] **Step 2:** Run `npx vitest run scripts/onboarding-backfill-trials.test.ts` → FAIL.
- [ ] **Step 3: Реализовать** скрипт (точка входа как у других `scripts/*.ts`, флаг `--apply`) и строку в `package.json`: `"onboarding:backfill-trials": "tsx scripts/onboarding-backfill-trials.ts"` (тот же раннер, что у соседних скриптов).
- [ ] **Step 4:** Run тест → PASS; `npm run validate` → без ошибок.
- [ ] **Step 5: Commit** `feat: скрипт разовой выдачи пробного недавно зарегистрированным`

---

### После выката (делает владелец)

- [ ] Проверить в админке «Предложения», что приветственный бонус включён с пробным «Старт 3 дн.», скидка после пробного 20% / 48 ч.
- [ ] На сервере, внутри контейнера приложения (сервис `app`, рабочая папка `/app`, бандл скрипта — `/app/ops/onboarding-backfill-trials.js`, см. `Dockerfile`):
  ```bash
  cd /opt/remnawave-cabinet
  # Просмотр списка (на 2026-12-01 ожидалось ~15 человек), ничего не выдаёт:
  docker compose --env-file .env -f docker-compose.yml exec app node ops/onboarding-backfill-trials.js
  # Выдача:
  docker compose --env-file .env -f docker-compose.yml exec app node ops/onboarding-backfill-trials.js --apply
  ```
  Без compose то же самое: `docker exec remnawave-cabinet-app node ops/onboarding-backfill-trials.js [--apply]`. `npm run onboarding:backfill-trials` в рабочем образе не сработает: исходников `scripts/` и `tsx` там нет, только собранный бандл в `ops/`.
- [ ] Через неделю посмотреть блок «Новые пользователи» в аналитике.
