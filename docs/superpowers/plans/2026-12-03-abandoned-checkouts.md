# Брошенные оплаты (п. 7) — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** человек, бросивший оплату, одним нажатием возвращается к тому же заказу, отвечает «что помешало», получает одно напоминание через сутки; сетевой сбой при создании платежа повторяется сам; причины видны в админке.

**Architecture:** новый модуль `src/lib/abandoned-checkout.ts` — ссылки «тот же заказ» для сайта/мини-приложения/бота, запись причины, тексты ответов на причины и напоминание. `notifyPaymentCanceled` для ручных оплат тарифа шлёт новое сообщение с кнопками через `telegramBotButtons` (миниапп-бот). Ответы на кнопки: в боте — callback `avp:why:<paymentId>:<code>` и `avp:retry:<paymentId>`; с сайта/из письма — страница `/dashboard/payments/feedback`. Напоминание — шаг в воркере `scripts/payment-reconciler.ts`. Повтор создания платежа — в `payment-checkout.ts` с тем же ключом идемпотентности ЮKassa.

**Tech Stack:** Next.js 16, TypeScript, Prisma, Vitest (мок prisma).

**Spec:** `docs/superpowers/specs/2026-12-01-revenue-growth-design.md`, раздел «7. Брошенные оплаты», «Общие понятия», «Общие ограничения».

## Global Constraints

- Новое поведение — только для ручных оплат тарифа: `purchaseType = 'SUBSCRIPTION'` и `origin = 'MANUAL'`, сумма > 0. Автосписания (`AUTO_RENEWAL`), допы и пробный — как сейчас.
- «Тот же заказ» = тот же `planId`, `deviceLimit`, докупка белых списков (`addonSnapshot`/метаданные `whitelistAddon`) и промокод, если он ещё действует для этого пользователя (иначе — без промокода, без ошибки).
- Никаких скидок за возврат к оплате.
- Тексты короткие, на «вы». Точные тексты — в задачах.
- Одинаково в трёх местах (сайт, мини-приложение, бот) там, где спец это требует (п. 7.2).
- Сообщения — через `notifyUser`; повтор исключает `dedupeKey`.
- Даты для людей — по Москве.
- Миграции Prisma — одна, в Task 1; заметка в PR.
- Тесты: Vitest рядом с модулями. Полный прогон: `npx vitest run --exclude ".claude/**"`. Перед PR — `npm run lint && npm run typecheck`.
- Не входит: скидки за возврат; изменение интеграции Platega (выключает владелец).

## Review Focus

1. Промокод из брошенного заказа уже использован/истёк → «Оплатить заново» открывает тот же тариф без промокода, а не ошибку. Тест — Task 2.
2. Человек нажал «Передумал» → напоминание через 24 ч не уходит; нажал другую причину → тоже не уходит (ответил); не ответил, но оплатил любой тариф или у него активная оплаченная подписка → не уходит. Тест — Task 5.
3. Кнопка причины из чужого платежа (подделанный `paymentId` в callback или ссылке) → ничего не записывается, ответ «Заказ не найден». Тест — Task 3.
4. Повторная отмена одного платежа (вебхук + сверка) → одно сообщение. Тест — Task 2 (dedupeKey прежний `payment-canceled:<id>`).
5. Сетевой сбой ЮKassa дважды подряд → клиент получает прежнюю ошибку, локальный платёж отменён один раз; сбой с ответом ЮKassa (4xx) не повторяется. Тест — Task 6.

---

### Task 1: Причина отказа у платежа и ссылки «тот же заказ»

**Files:**
- Modify: `prisma/schema.prisma` (enum `CheckoutAbandonReason { EXPENSIVE NO_METHOD PAYMENT_ERROR CHANGED_MIND }`; model `Payment`: `abandonReason CheckoutAbandonReason?`, `abandonReasonAt DateTime?`, `abandonReminderSentAt DateTime?`; индекс `@@index([abandonReason, abandonReasonAt])`)
- Create: миграция `prisma/migrations/<ts>_checkout_abandon_reason/` (если нет безопасной локальной БД — SQL вручную в стиле соседних миграций)
- Create: `src/lib/abandoned-checkout.ts`, `src/lib/abandoned-checkout.test.ts`
- Create: `src/lib/plan-monthly-price.ts` (вынести расчёт цены за месяц из `src/lib/onboarding-notifications.ts` `monthlyOffers`; онбординг переходит на него)

**Interfaces:**
- Produces:
  - `isAbandonableCheckout(payment: { purchaseType; origin; amountKopecks }): boolean`
  - `ABANDON_REASON_CODES: Record<CheckoutAbandonReason, 'exp' | 'method' | 'error' | 'no'>` и обратное `parseAbandonReasonCode(code: string): CheckoutAbandonReason | null` (короткие коды — для callback_data ≤ 64 байт).
  - `findOwnAbandonedPayment(userId: string, paymentId: string)` → платёж пользователя со статусом `CANCELED`, для которого `isAbandonableCheckout`, иначе `null`.
  - `resolveRetryOrder(payment)` → `{ planId: string; deviceLimit: number | null; whitelistAddon: boolean; promoCode: string | null }`; промокод берётся из `promoCodeSnapshot`/`promoCode` и возвращается, только если он ещё действует для пользователя (та же проверка, что при оплате в кабинете — найти существующую и переиспользовать).
  - `buildRetryUrls(order)` → `{ web: string; miniApp: string }`: сайт `/dashboard/plans?plan=<id>&devices=<n>&checkout=1[&promo=<code>][&whitelistAddon=true]`; мини-приложение `<miniAppUrl>?plan=<id>&devices=<n>[&promo=<code>][&whitelistAddon=true]`.
  - `recordAbandonReason(input: { userId: string; paymentId: string; reason: CheckoutAbandonReason }, now?: Date): Promise<{ ok: true } | { ok: false; error: 'NOT_FOUND' }>` — пишет причину и время (повторный ответ перезаписывает причину).
  - `planMonthlyRubles(plan: { priceKopecks: number; durationDays: number }): number` = `Math.round(priceKopecks * 30 / durationDays / 100)` в `src/lib/plan-monthly-price.ts`; `cheapestMonthlyPlan(userId: string)` там же — по тарифам из `buildPlanCatalog({ userId })` без пробных и бессрочных.

- [ ] **Step 1: Схема и миграция.**
- [ ] **Step 2: Падающие тесты** `abandoned-checkout.test.ts`: `isAbandonableCheckout` (ручная оплата тарифа — да; автосписание, доп, 0 ₽ — нет); `parseAbandonReasonCode` для четырёх кодов и мусора; `recordAbandonReason` с чужим/неотменённым платежом → `NOT_FOUND`, со своим → запись причины; `resolveRetryOrder` с действующим и с использованным промокодом; `buildRetryUrls` — точные строки. Онбординг-тесты продолжают проходить после выноса цены за месяц.
- [ ] **Step 3:** Run `npx vitest run src/lib/abandoned-checkout.test.ts` → FAIL.
- [ ] **Step 4: Реализовать.**
- [ ] **Step 5:** Run `npx vitest run src/lib/abandoned-checkout.test.ts src/lib/onboarding-notifications.test.ts` → PASS; `npm run typecheck && npm run lint` → чисто.
- [ ] **Step 6: Commit** `feat: причина брошенной оплаты и ссылки на тот же заказ`

---

### Task 2: Новое сообщение об отменённой оплате и «тот же заказ» на сайте и в мини-приложении

**Files:**
- Modify: `src/lib/notifications.ts` (`notifyPaymentCanceled`), `src/lib/notifications.test.ts`
- Modify: `src/app/dashboard/plans/page.tsx` и компонент оформления (`src/components/dashboard/plan-card.tsx` / его контейнер): параметры `devices` и `checkout=1` — выбран тариф, число устройств и сразу открыто окно оформления (на телефоне — лист оформления, на компьютере — подтверждение)
- Modify: `src/components/miniapp/mini-app.tsx`: параметр `devices` предзаполняет число устройств в листе оформления, открытом по `plan`

**Interfaces:**
- Consumes: Task 1 (`isAbandonableCheckout`, `resolveRetryOrder`, `buildRetryUrls`, `ABANDON_REASON_CODES`).
- Для подходящих платежей (`isAbandonableCheckout`) новое сообщение, `dedupeKey` прежний `payment-canceled:<id>`:
  - заголовок «Оплата не завершена», текст «Заказ «<тариф>», <N устройств> сохранён — можно оплатить в один шаг. Что помешало?» (число устройств — только если `deviceLimit` задан);
  - Telegram-кнопки (`telegramBotButtons`), по строке на кнопку: `{ label: '💳 Оплатить заново', data: 'avp:retry:<paymentId>' }`, `{ label: 'Дорого', data: 'avp:why:<id>:exp' }`, `{ label: 'Нет подходящего способа оплаты', data: 'avp:why:<id>:method' }`, `{ label: 'Ошибка при оплате', data: 'avp:why:<id>:error' }`, `{ label: 'Передумал', data: 'avp:why:<id>:no' }`;
  - в приложении: `actionHref` = `buildRetryUrls(...).web` (путь без домена), `actionLabel: 'Оплатить заново'`;
  - письмо: кнопка «Оплатить заново» на `web`-ссылку и четыре ссылки-причины на `/dashboard/payments/feedback?payment=<id>&reason=<code>`.
- Остальные платежи (автосписание, допы) — прежнее сообщение без изменений. Уведомление админу и событие платежа — без изменений.

- [ ] **Step 1: Падающие тесты:** ручная оплата тарифа → новое сообщение с пятью кнопками в указанном порядке и web-ссылкой с `plan`, `devices`, `checkout=1`; автосписание → прежний текст; повторный вызов → тот же dedupeKey (Review Focus 4); использованный промокод → ссылка без `promo` (Review Focus 1).
- [ ] **Step 2:** Run `npx vitest run src/lib/notifications.test.ts` → FAIL.
- [ ] **Step 3: Реализовать** сообщение и приём `devices`/`checkout` на сайте и `devices` в мини-приложении (число вне допустимого для тарифа — игнорировать, взять начальное).
- [ ] **Step 4:** Run `npx vitest run src/lib/notifications.test.ts src/components src/app/dashboard` (существующие тесты) → PASS; `npm run typecheck && npm run lint` → чисто.
- [ ] **Step 5: Commit** `feat: сообщение о брошенной оплате с вопросом и кнопкой на тот же заказ`

---

### Task 3: Ответы на «Что помешало?» и «Оплатить заново» в боте и на сайте

**Files:**
- Modify: `src/lib/miniapp/bot.ts` (обработка `retry:` и `why:` в callback), `src/lib/miniapp/rich-screens.ts` (экраны ответов), тесты рядом (`src/lib/miniapp/*.test.ts`)
- Create: `src/app/dashboard/payments/feedback/page.tsx` (серверная страница: требует вход, записывает причину, показывает ответ)
- Test: `src/lib/abandoned-checkout.test.ts` (общие ответы), тест бота

**Interfaces:**
- Consumes: Task 1 (`findOwnAbandonedPayment`, `recordAbandonReason`, `resolveRetryOrder`, `buildRetryUrls`, `cheapestMonthlyPlan`, `parseAbandonReasonCode`); `createTicketFromBot` (src/lib/miniapp/support-bot.ts) — для сайта создать обращение тем же путём (вынести общую часть, если нужно, без дублирования).
- Produces: `abandonReasonReply(input: { userId; paymentId; reason }): Promise<{ text: string; ticketId?: string; cheapest?: { planId; name; monthlyRubles } }>` в `abandoned-checkout.ts` — общий ответ для бота и сайта.
- Ответы (точные тексты):
  - «Дорого»: «Выгоднее всего — «<тариф>»: <N> ₽/мес.» + кнопки «💳 Оформить «<тариф>»» (`avp:pay:<planId>` / сайт `/dashboard/plans?plan=<id>&checkout=1`) и «💎 Все тарифы».
  - «Нет подходящего способа оплаты»: «Через ЮKassa можно оплатить картой, SberPay, через СБП и ЮMoney. Если ничего не подходит — напишите нам, подберём способ.» + «🛟 Написать в поддержку» (`avp:sup:new` / `/dashboard/support`).
  - «Ошибка при оплате»: создаётся обращение категории `payment` с текстом «Ошибка при оплате. Тариф: <тариф>, устройств: <N>, сумма: <X ₽>, время: <дата МСК>, платёж: <id>.»; ответ «Создали обращение, поддержка ответит здесь.» + кнопка на обращение (в боте — экран обращения; на сайте — `/dashboard/support?ticket=<id>`). Повторное нажатие не создаёт второе обращение по тому же платежу (найти по тексту/метке или записать id обращения в событие платежа — выбрать простое и проверяемое).
  - «Передумал»: «Спасибо, что ответили. Больше не напомним об этом заказе.»
- `avp:retry:<paymentId>` в боте: экран оплаты того же заказа (`getBotPaymentScreen(planId, promo)`); число устройств передаётся дальше в мини-приложение (параметр `devices` в ссылке/гранте оплаты — найти, где бот собирает ссылку в мини-приложение, и добавить).
- Чужой или неотменённый платёж → «Заказ не найден» (бот — экран тарифов с этим уведомлением; сайт — то же на странице), ничего не пишется (Review Focus 3).

- [ ] **Step 1: Падающие тесты:** четыре причины → запись и ответ; «Ошибка при оплате» дважды → одно обращение; чужой `paymentId` → `NOT_FOUND` без записи; `retry` → экран оплаты с тем же тарифом и промокодом, если он действует; страница feedback без входа → редирект на вход с возвратом.
- [ ] **Step 2:** Run focused tests → FAIL.
- [ ] **Step 3: Реализовать.**
- [ ] **Step 4:** Run focused tests and `npx vitest run src/lib/miniapp` → PASS; `npm run typecheck && npm run lint` → чисто.
- [ ] **Step 5: Commit** `feat: ответы на «Что помешало?» и повтор заказа в боте и на сайте`

---

### Task 4: Сводка причин в админке

**Files:**
- Modify: `src/lib/product-analytics.ts`, `src/lib/product-analytics.test.ts`, `src/app/dashboard/admin/analytics/page.tsx`

**Interfaces:**
- Produces: `getAbandonedCheckoutSummary(since: Date): Promise<{ abandoned: number; answered: number; reasons: Array<{ reason: CheckoutAbandonReason; count: number }>; recovered: number }>` — `abandoned` = отменённые ручные оплаты тарифа за период; `answered` = с причиной; `recovered` = из брошенных те, чей пользователь после отмены оплатил любой тариф (успешная оплата > 0 позже `updatedAt` отмены).
- Блок «Брошенные оплаты» на странице аналитики (период — из селектора): «Брошено · Ответили · Вернулись и оплатили» и список причин с подписями «Дорого», «Нет способа оплаты», «Ошибка при оплате», «Передумал».

- [ ] **Step 1: Падающий тест** с 5 платежами (2 с причиной, 1 вернувшийся, 1 автосписание — не считается).
- [ ] **Step 2:** FAIL → **Step 3:** реализовать → **Step 4:** PASS, `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: сводка брошенных оплат и причин в аналитике`

---

### Task 5: Одно напоминание через 24 часа

**Files:**
- Modify: `src/lib/abandoned-checkout.ts`, `src/lib/abandoned-checkout.test.ts`
- Modify: `scripts/payment-reconciler.ts` (`runTask('abandoned_checkout.batch_failed', …)` рядом с `onboarding`)

**Interfaces:**
- Produces: `reconcileAbandonedCheckoutReminders(options?: { now?: Date; batchSize?: number; shouldStop?: () => boolean }): Promise<{ sent: number }>`.
- Кандидаты: отменённые ручные оплаты тарифа, отменённые (`updatedAt`) в окне `[24 ч; 30 ч)` назад, `abandonReason` пуст, `abandonReminderSentAt` пуст. Пропуск, если: у пользователя после отмены есть успешная оплата тарифа > 0 или PENDING-оплата; есть активная оплаченная подписка (`getPayingStatus(userId).paying`); по этому пользователю уже ушло напоминание за последние 24 ч по другому заказу (берём самый свежий брошенный заказ пользователя).
- Сообщение: заголовок «Заказ ещё ждёт вас», текст «Тариф «<тариф>» сохранён — оплатить можно в один шаг.»; Telegram-кнопки — две: `💳 Оплатить заново` (`avp:retry:<id>`) и «Передумал» (`avp:why:<id>:no`); в приложении/письме — web-ссылка. `dedupeKey: abandoned-reminder:<paymentId>`. После отправки — `abandonReminderSentAt = now` (условным `updateMany` по `abandonReminderSentAt: null`, чтобы два воркера не отправили дважды). Без скидок.
- Пагинация кандидатов курсором, `try/catch` на каждого с `logWarn('abandoned_checkout.candidate_failed', …)` (как в онбординге).

- [ ] **Step 1: Падающие тесты** — все условия пропуска из Review Focus 2, окно (23 ч — нет, 25 ч — да, 31 ч — нет), одно напоминание на пользователя при двух брошенных заказах, повторный тик не шлёт второй раз.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать и подключить в воркере → **Step 4:** `npx vitest run src/lib/abandoned-checkout.test.ts scripts/payment-reconciler.test.ts` PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: напоминание о брошенной оплате через сутки`

---

### Task 6: Повтор создания платежа при сетевом сбое

**Files:**
- Modify: `src/lib/payment-checkout.ts` (вызов `createPayment` ЮKassa), тест рядом (`src/app/api/payment/create/route.test.ts` или тест `payment-checkout`)

**Interfaces:**
- Produces: `isTransientProviderError(error: unknown): boolean` — `true` для сетевых ошибок без ответа провайдера (`fetch failed`, `ECONNRESET`, `ETIMEDOUT`, `UND_ERR_*`, `AbortError` таймаута); `false`, если у ошибки есть HTTP-статус/тело ответа ЮKassa.
- Поведение: при `isTransientProviderError` — одна повторная попытка через 500 мс с тем же `idempotenceKey` (`localPayment.id`, ЮKassa вернёт тот же платёж, а не создаст второй); второй сбой → прежняя ветка `cancelFailedLocalPayment` и прежний ответ клиенту. Событие платежа `provider-checkout-retry` при повторе.

- [ ] **Step 1: Падающие тесты:** первый вызов бросает `TypeError('fetch failed')`, второй успешен → платёж создан, `createPayment` вызван дважды с одинаковым `idempotenceKey`; оба сбоя → один `cancelFailedLocalPayment` и прежний код ошибки; ответ ЮKassa 400 → без повтора (Review Focus 5).
- [ ] **Step 2:** FAIL → **Step 3:** реализовать → **Step 4:** PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `fix: повторить создание платежа ЮKassa при сетевом сбое`

---

### До и после выката (делает владелец)

- [ ] Выключить Platega в админке (ТЗ 7.1), если ещё не выключена.
- [ ] Через 2–3 недели посмотреть блок «Брошенные оплаты» в аналитике.
