# Фундамент роста выручки — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Дать кабинету данные и механизмы, на которых строятся пункты 6–14 ТЗ: тип доступа и ручная оплата, скидка на следующую покупку со сроком, фактический способ оплаты и место покупки в платеже, данные о подключении к VPN из Remnawave.

**Architecture:** Четыре независимых изменения схемы Prisma с узкими модулями в `src/lib/` и минимальными правками в местах вызова. Ручная оплата встраивается в существующую выдачу тарифа админом (`/api/admin/users/[id]/plan`) и проходит через `ensureRemnawaveSubscription` с `paymentId`, поэтому продление и пометка «выдано» идут той же дорогой, что у обычной оплаты. Подключения забираются постранично из Remnawave в существующем воркере `scripts/payment-reconciler.ts`.

**Tech Stack:** Next.js 16 (App Router), TypeScript, Prisma + PostgreSQL, Vitest, Remnawave API.

**Spec:** `docs/superpowers/specs/2026-12-01-revenue-growth-design.md` — разделы «Общие понятия», «Порядок работ», пп. 6.6, 10.3, 14.

## Global Constraints

- Стиль кода: 2 пробела, одинарные кавычки, без точек с запятой; компоненты — функции React; файлы компонентов в kebab-case.
- Тесты — Vitest рядом с модулем (`src/lib/*.test.ts`, тесты роутов рядом с роутом). Перед PR — `npm run validate`.
- Каждое изменение Prisma — отдельная миграция (`npx prisma migrate dev --name <name>` на локальной БД из `docker-compose.local.yml`).
- Новые переменные окружения проверяются в `scripts/check-env.mjs`.
- Тексты для людей — короткие, на «вы».
- Платящий — активная подписка (`status` ACTIVE/LIMITED, `expireAt > now`) с `accessType = PAID` и хотя бы один успешный платёж с `amountKopecks > 0` (включая ручной `LOCAL`). Пробный период — не платящий.
- Скидка на следующую покупку одна: новая заменяет текущую, только если она больше действующей; просроченная не применяется.
- Поле `Payment.yookassaPaymentMethodType` хранит способ, **выбранный клиентом** до оплаты, и участвует в поиске повторного заказа (`payment-checkout.ts`, `findFirst` по pending). Фактический способ — в новых полях, это поле не трогать.

## Review Focus

1. Админ записывает ручную оплату, пока воркер обрабатывает тот же платёж → подписка продлевается один раз (блокировка `payment-provisioning:<userId>` + идемпотентность `ensureRemnawaveSubscription` по `paymentId`). Тест в Task 3.
2. Скидка истекла, но интерфейс ещё показывает её → при оформлении она не применяется и не «съедается». Тест в Task 5.
3. Выдаётся скидка меньше действующей → остаётся бо́льшая; больше, но действующая просрочена → заменяется. Тест в Task 5.
4. Пользователь Remnawave без `userTraffic`, с `onlineAt: null` или не связанный с кабинетом → синхронизация пропускает его без ошибки. Тест в Task 6.
5. Бесплатный (`FREE`) пользователь оплатил тариф онлайн → становится `PAID`. Тест в Task 1.

---

### Task 0: Настройки в админке без кода (делает владелец)

Не код — чек-лист для владельца, отметить перед началом.

- [ ] Админка → Платёжные системы: выключить Platega (ТЗ п. 7.1).
- [ ] Админка → Тарифы: «Доступ 90 дн.» отметить выделенным (ТЗ п. 9.1).
- [ ] Админка → Рефералы: пригласившему 30 дней, минимальная оплата 400 ₽, условие «первая оплата» (ТЗ п. 11.2).

---

### Task 1: Тип доступа у подписки и признак «платящий»

**Files:**
- Modify: `prisma/schema.prisma` (model `Subscription`, новый enum)
- Create: миграция `prisma/migrations/<ts>_subscription_access_type/`
- Create: `src/lib/paying-user.ts`
- Create: `src/lib/paying-user.test.ts`
- Modify: `src/lib/subscription.ts:286-295` (блок `if (input.paymentId)` в транзакции)
- Test: `src/lib/subscription.test.ts`

**Interfaces:**
- Produces:
  - enum `SubscriptionAccessType { PAID FREE TEST }`; поля `Subscription.accessType SubscriptionAccessType @default(PAID)`, `Subscription.accessReason String?`, `Subscription.accessUntil DateTime?`
  - `isPayingSubscription(input: { accessType: SubscriptionAccessType; status: SubscriptionStatus; expireAt: Date; hasPaidPayment: boolean }, now?: Date): boolean`
  - `getPayingStatus(userId: string, now?: Date): Promise<{ paying: boolean; accessType: SubscriptionAccessType | null; subscriptionId: string | null }>` — берёт самую позднюю по `expireAt` активную подписку и наличие успешного платежа с суммой > 0.

- [ ] **Step 1: Добавить enum и поля в схему, создать миграцию**

Run: `npx prisma migrate dev --name subscription_access_type`
Expected: миграция создана, `prisma generate` прошёл; у существующих строк `accessType = 'PAID'`.

- [ ] **Step 2: Написать падающие тесты `src/lib/paying-user.test.ts`**

```ts
const now = new Date('2026-12-01T12:00:00Z')
const future = new Date('2026-12-20T00:00:00Z')

it('counts an active paid subscription with a real payment', () => {
  expect(isPayingSubscription({ accessType: 'PAID', status: 'ACTIVE', expireAt: future, hasPaidPayment: true }, now)).toBe(true)
})
it('does not count a trial without payments', () => {
  expect(isPayingSubscription({ accessType: 'PAID', status: 'ACTIVE', expireAt: future, hasPaidPayment: false }, now)).toBe(false)
})
it('does not count free and test access', () => {
  expect(isPayingSubscription({ accessType: 'FREE', status: 'ACTIVE', expireAt: future, hasPaidPayment: true }, now)).toBe(false)
  expect(isPayingSubscription({ accessType: 'TEST', status: 'ACTIVE', expireAt: future, hasPaidPayment: true }, now)).toBe(false)
})
it('does not count expired or disabled subscriptions', () => {
  expect(isPayingSubscription({ accessType: 'PAID', status: 'ACTIVE', expireAt: new Date('2026-11-30T00:00:00Z'), hasPaidPayment: true }, now)).toBe(false)
  expect(isPayingSubscription({ accessType: 'PAID', status: 'DISABLED', expireAt: future, hasPaidPayment: true }, now)).toBe(false)
})
it('counts LIMITED as active', () => {
  expect(isPayingSubscription({ accessType: 'PAID', status: 'LIMITED', expireAt: future, hasPaidPayment: true }, now)).toBe(true)
})
```

Для `getPayingStatus` — тест с замоканным `prisma` (как в `src/lib/user-discounts.test.ts`/роут-тестах): пользователь без подписок → `{ paying: false, accessType: null, subscriptionId: null }`.

- [ ] **Step 3: Запустить — падают**

Run: `npx vitest run src/lib/paying-user.test.ts`
Expected: FAIL, модуль не найден.

- [ ] **Step 4: Реализовать `isPayingSubscription` и `getPayingStatus` в `src/lib/paying-user.ts`**

`getPayingStatus`: один `prisma.subscription.findFirst` (status ACTIVE/LIMITED, `expireAt > now`, `orderBy expireAt desc`) и один `prisma.payment.count` (`status SUCCEEDED`, `amountKopecks > 0`).

- [ ] **Step 5: Запустить — проходят**

Run: `npx vitest run src/lib/paying-user.test.ts`
Expected: PASS.

- [ ] **Step 6: Падающий тест «оплата делает подписку платной» в `src/lib/subscription.test.ts`**

Сценарий: `ensureRemnawaveSubscription({ paymentId: 'pay-1', ... })`, где платёж `pay-1` имеет `amountKopecks: 40000`, а подписка пользователя `accessType: 'FREE'` → в транзакции вызывается `tx.subscription.update` с `data: { accessType: 'PAID', accessReason: null, accessUntil: null }` для `row.id`. И обратный: платёж с `amountKopecks: 0` (пробный) → `accessType` не меняется. Следовать существующим мокам файла.

- [ ] **Step 7: Реализовать в `src/lib/subscription.ts`**

В блоке `if (input.paymentId)` транзакции: прочитать `amountKopecks` платежа (тот же `tx.payment.update` вернёт его через `select`) и при `> 0` выставить подписке `row.id` `accessType: 'PAID'`, `accessReason: null`, `accessUntil: null`.

- [ ] **Step 8: Запустить тесты модуля**

Run: `npx vitest run src/lib/subscription.test.ts src/lib/paying-user.test.ts`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add prisma/schema.prisma prisma/migrations src/lib/paying-user.ts src/lib/paying-user.test.ts src/lib/subscription.ts src/lib/subscription.test.ts
git commit -m "feat: тип доступа у подписки и признак платящего"
```

---

### Task 2: Фактический способ оплаты и место покупки в платеже

**Files:**
- Modify: `prisma/schema.prisma` (enum `PurchaseChannel { WEB MOBILE_APP MINIAPP BOT ADMIN }`; `Payment.purchaseChannel PurchaseChannel?`, `Payment.providerPaymentMethodType String?`, `Payment.providerPaymentMethodSaved Boolean?`, индекс `@@index([purchaseChannel, status, createdAt])`)
- Create: миграция `prisma/migrations/<ts>_payment_channel_and_method/`
- Create: `src/lib/payment-method-record.ts`, `src/lib/payment-method-record.test.ts`
- Modify: `src/lib/payment-checkout.ts:49-53` (опция `channel`), `:513`, `:641` (запись `purchaseChannel`)
- Modify: `src/app/api/payment/create/route.ts:22`, `src/app/api/miniapp/checkout/route.ts:51`, `src/lib/miniapp/bot.ts:1028`, `src/app/api/bot/whitelist/route.ts:85`
- Modify: `src/app/api/webhook/yookassa/route.ts:139,154`, `src/lib/payment-sync.ts:322`

**Interfaces:**
- Produces:
  - `createPaymentForUser(req, userId, options: { telegramBot?: boolean; returnUrl?: string; mobileApp?: boolean; paymentMethodType?: 'bank_card' | 'sbp'; channel?: PurchaseChannel })`
  - Каналы вызовов: `payment/create` → `isMobileSession(session) ? 'MOBILE_APP' : 'WEB'`; `miniapp/checkout` → `'MINIAPP'`; `bot.ts` → `'BOT'`; `bot/whitelist` → `'BOT'`.
  - `recordProviderPaymentMethod(localPaymentId: string, providerPayment: YooPayment): Promise<boolean>` — если `payment_method.type` есть, пишет `providerPaymentMethodType = type`, `providerPaymentMethodSaved = saved === true`; возвращает, было ли обновление. Ошибки ловит и логирует (`logError('payment.provider_method_record_failed', ...)`), наружу не бросает.

- [ ] **Step 1: Схема и миграция**

Run: `npx prisma migrate dev --name payment_channel_and_method`
Expected: миграция создана.

- [ ] **Step 2: Падающие тесты `src/lib/payment-method-record.test.ts`**

- `payment_method: { type: 'sberbank', saved: true }` → `prisma.payment.update` с `{ providerPaymentMethodType: 'sberbank', providerPaymentMethodSaved: true }`, результат `true`;
- `payment_method` отсутствует → `update` не вызывается, `false`;
- `update` бросает → результат `false`, исключение не выходит наружу.

- [ ] **Step 3:** Run `npx vitest run src/lib/payment-method-record.test.ts` → FAIL.
- [ ] **Step 4: Реализовать `recordProviderPaymentMethod`.**
- [ ] **Step 5:** Run тот же тест → PASS.
- [ ] **Step 6: Падающий тест канала** в `src/app/api/payment/create/route.test.ts` и `src/app/api/miniapp/checkout/route.test.ts` (если нет — создать по образцу первого): вызов `createPaymentForUser` получает `channel: 'WEB'` / `'MOBILE_APP'` / `'MINIAPP'`.
- [ ] **Step 7: Реализовать** опцию `channel` и запись `purchaseChannel: options.channel ?? null` в обоих `tx.payment.create`; передать канал во всех четырёх местах вызова; вызвать `recordProviderPaymentMethod` рядом с каждым `captureSavedPaymentMethodBestEffort` (webhook — оба места, `payment-sync.ts:322`). Поле `yookassaPaymentMethodType` не трогать (Global Constraints).
- [ ] **Step 8:** Run `npx vitest run src/lib/payment-method-record.test.ts src/app/api/payment/create/route.test.ts src/app/api/miniapp/checkout src/lib/payment-sync.test.ts` → PASS.
- [ ] **Step 9:** Run `npm run typecheck && npm run lint` → без ошибок.
- [ ] **Step 10: Commit**

```bash
git add prisma src/lib/payment-method-record.ts src/lib/payment-method-record.test.ts src/lib/payment-checkout.ts src/app/api/payment/create src/app/api/miniapp/checkout src/lib/miniapp/bot.ts src/app/api/bot/whitelist src/app/api/webhook/yookassa/route.ts src/lib/payment-sync.ts
git commit -m "feat: сохранять способ оплаты и канал покупки"
```

---

### Task 3: Ручная оплата и тип доступа при выдаче тарифа админом

**Files:**
- Modify: `prisma/schema.prisma` (enum `AuditAction`: `ADMIN_MANUAL_PAYMENT_RECORDED`, `ADMIN_ACCESS_TYPE_CHANGED`)
- Create: миграция `prisma/migrations/<ts>_manual_payment_audit/`
- Create: `src/lib/manual-payment.ts`
- Create: `src/lib/manual-payment.test.ts`
- Modify: `src/app/api/admin/users/[id]/plan/route.ts`
- Modify: `src/app/api/admin/users/[id]/plan/route.test.ts`
- Create: `src/app/api/admin/users/[id]/access/route.ts`
- Create: `src/app/api/admin/users/[id]/access/route.test.ts`
- Modify: `src/components/admin/user-plan-button.tsx`
- Modify: `src/app/dashboard/admin/users/[id]/page.tsx` (показ типа доступа и кнопка смены)

**Interfaces:**
- Consumes: `SubscriptionAccessType` (Task 1); `PurchaseChannel` и `Payment.purchaseChannel` (Task 2); `ensureRemnawaveSubscription(input: EnsureSubscriptionInput)` с `paymentId`; `buildPlanPurchaseSnapshot`, `calculatePlanPurchase` из `src/lib/plan-purchase.ts`; `writeAuditLog`.
- Produces:
  - `type ManualPaymentMethod = 'TRANSFER' | 'CASH' | 'OTHER'`
  - `createManualPaymentRecord(input: { userId: string; plan: Plan; deviceLimit: number; amountKopecks: number; method: ManualPaymentMethod; paidAt: Date }): Promise<{ paymentId: string }>` — создаёт `Payment` с `provider: 'LOCAL'`, `status: 'SUCCEEDED'`, `amountKopecks`, `originalAmountKopecks: amountKopecks`, `paidAt`, `providerStatus: 'manual_transfer' | 'manual_cash' | 'manual_other'`, `purchaseChannel: 'ADMIN'`, `deviceLimit`, `planSnapshot`; **без** `subscriptionProvisionedAt`.
  - `validateManualPayment(input: { amountKopecks: number; paidAt: Date }, now?: Date): string | null` — текст ошибки или `null`.
  - Тело `POST /api/admin/users/[id]/plan` дополнительно принимает: `accessType?: 'PAID' | 'FREE' | 'TEST'` (по умолчанию `PAID`), `accessReason?: string` (до 200 символов), `accessUntil?: string` (ISO-дата), `payment?: { amountKopecks: number; method: ManualPaymentMethod; paidAt: string; notifyUser?: boolean }`.
  - `PATCH /api/admin/users/[id]/access` с телом `{ accessType, accessReason?, accessUntil? }` — меняет тип у текущей активной подписки (по `getPayingStatus().subscriptionId`), пишет `ADMIN_ACCESS_TYPE_CHANGED`.

- [ ] **Step 1: Схема и миграция**

Run: `npx prisma migrate dev --name manual_payment_audit`
Expected: миграция создана.

- [ ] **Step 2: Падающие тесты `src/lib/manual-payment.test.ts`**

```ts
const now = new Date('2026-12-01T12:00:00Z')
it('rejects amounts below 1 ruble', () => {
  expect(validateManualPayment({ amountKopecks: 99, paidAt: now }, now)).toBe('Сумма должна быть не меньше 1 ₽')
})
it('rejects a payment date in the future', () => {
  expect(validateManualPayment({ amountKopecks: 40000, paidAt: new Date('2026-12-02T12:00:00Z') }, now)).toBe('Дата оплаты не может быть в будущем')
})
it('accepts a past payment', () => {
  expect(validateManualPayment({ amountKopecks: 40000, paidAt: new Date('2026-11-20T00:00:00Z') }, now)).toBeNull()
})
it('creates a succeeded LOCAL payment without provisioning mark', async () => {
  // prisma.payment.create замокан; проверяем data:
  // provider 'LOCAL', status 'SUCCEEDED', amountKopecks 40000, providerStatus 'manual_transfer',
  // purchaseChannel 'ADMIN', subscriptionProvisionedAt отсутствует
})
```

- [ ] **Step 3: Запустить — падают**

Run: `npx vitest run src/lib/manual-payment.test.ts`
Expected: FAIL.

- [ ] **Step 4: Реализовать `src/lib/manual-payment.ts`**

- [ ] **Step 5: Запустить — проходят**

Run: `npx vitest run src/lib/manual-payment.test.ts`
Expected: PASS.

- [ ] **Step 6: Падающие тесты роута `plan/route.test.ts`**

- с `payment` → внутри блокировки сначала `createManualPaymentRecord`, затем `ensureRemnawaveSubscription` вызван с `paymentId` этого платежа и `periodMode: mode`; `writeAuditLog` вызван дважды: `ADMIN_PLAN_ASSIGNED` и `ADMIN_MANUAL_PAYMENT_RECORDED` (в metadata — `paymentId`, `amountKopecks`, `method`);
- с `payment` и `accessType: 'FREE'` → 422, «Оплаченная подписка не может быть бесплатной»;
- с `payment.amountKopecks: 50` → 400 с текстом из `validateManualPayment`;
- без `payment`, `accessType: 'FREE'`, `accessReason: 'Свои'` → после выдачи `prisma.subscription.update` для выданной подписки с `{ accessType: 'FREE', accessReason: 'Свои', accessUntil: null }`;
- повторный вызов с тем же платежом (`ensureRemnawaveSubscription` вернул `idempotent: true`) → подписка не продлевается второй раз (Review Focus 1);
- для `SUPER_ADMIN`-цели от не-суперадмина → 403, платёж не создаётся.

- [ ] **Step 7: Реализовать в `plan/route.ts`**

Расширить `schema` (zod) полями из Interfaces; валидировать `payment` через `validateManualPayment`; внутри существующего `withDistributedLock` создать платёж, передать `paymentId` в `ensureRemnawaveSubscription`, после выдачи выставить `accessType/accessReason/accessUntil` выданной подписке. Уведомление клиенту — только при `payment.notifyUser === true`, через существующее уведомление об успешной оплате (`notifyPaymentSuccess` или его аналог в `src/lib/notifications.ts`).

- [ ] **Step 8: Тесты и роут `access/route.ts`**

Тесты: смена на `TEST` с причиной → `subscription.update` и аудит `ADMIN_ACCESS_TYPE_CHANGED`; нет активной подписки → 404 «Нет активной подписки»; не админ → 403 (через `requireAdmin`).

Run: `npx vitest run "src/app/api/admin/users/[id]/plan/route.test.ts" "src/app/api/admin/users/[id]/access/route.test.ts"`
Expected: PASS.

- [ ] **Step 9: Интерфейс**

`user-plan-button.tsx`: под выбором тарифа — переключатель «Тип доступа» (Платный / Бесплатный / Тестовый), при «Бесплатный» — поля «Причина» и «До (необязательно)»; блок «Записать оплату» (галочка) с полями «Сумма, ₽», «Способ» (Перевод / Наличные / Другое), «Дата оплаты» (по умолчанию сегодня), галочка «Сообщить клиенту» (по умолчанию выключена). При включённой оплате тип доступа фиксируется на «Платный».
Страница пользователя: рядом с подпиской метка типа доступа («Бесплатно: <причина>», «Тест») и кнопка «Сменить тип доступа» → `PATCH /access`.

- [ ] **Step 10: Проверка типов и линтера**

Run: `npm run typecheck && npm run lint`
Expected: без ошибок.

- [ ] **Step 11: Commit**

```bash
git add prisma src/lib/manual-payment.ts src/lib/manual-payment.test.ts "src/app/api/admin/users/[id]" src/components/admin/user-plan-button.tsx "src/app/dashboard/admin/users/[id]/page.tsx"
git commit -m "feat: ручная оплата и тип доступа при выдаче тарифа"
```

---

### Task 4: Обзор бесплатных и тестовых подписок в админке

**Files:**
- Create: `src/lib/free-access-overview.ts`
- Create: `src/lib/free-access-overview.test.ts`
- Modify: `src/app/dashboard/admin/users/page.tsx` (фильтр «Тип доступа»)

**Interfaces:**
- Consumes: `SubscriptionAccessType` (Task 1).
- Produces: `listFreeAccess(now?: Date): Promise<Array<{ userId: string; name: string | null; telegramUsername: string | null; accessType: 'FREE' | 'TEST'; accessReason: string | null; accessUntil: Date | null; overdue: boolean; deviceCount: number; expireAt: Date }>>` — активные подписки с типом FREE/TEST; `overdue = accessUntil != null && accessUntil < now`; `deviceCount` — число записей `Device` пользователя.

- [ ] **Step 1: Падающий тест** — две подписки (FREE с прошедшим `accessUntil`, TEST без срока) → первая `overdue: true`, вторая `false`; подписка PAID в список не попадает.
- [ ] **Step 2:** Run `npx vitest run src/lib/free-access-overview.test.ts` → FAIL.
- [ ] **Step 3: Реализовать `listFreeAccess`.**
- [ ] **Step 4:** Run тот же тест → PASS.
- [ ] **Step 5: Интерфейс.** В списке пользователей админки — фильтр «Тип доступа: все / платный / бесплатный / тестовый»; при «бесплатный»/«тестовый» — колонки «Причина», «До» (просроченное выделено), «Устройств».
- [ ] **Step 6:** Run `npm run typecheck && npm run lint` → без ошибок.
- [ ] **Step 7: Commit**

```bash
git add src/lib/free-access-overview.ts src/lib/free-access-overview.test.ts src/app/dashboard/admin/users/page.tsx
git commit -m "feat: обзор бесплатных и тестовых подписок в админке"
```

---

### Task 5: Скидка на следующую покупку со сроком

**Files:**
- Modify: `prisma/schema.prisma` (model `User`: `nextPurchaseDiscountExpiresAt DateTime?`)
- Create: миграция `prisma/migrations/<ts>_next_purchase_discount_expiry/`
- Modify: `src/lib/user-discounts.ts`, `src/lib/user-discounts.test.ts`
- Modify (добавить `nextPurchaseDiscountExpiresAt: true` в `select` и передавать в расчёт): `src/lib/payment-checkout.ts:610-640`, `src/lib/plan-catalog.ts:51,238`, `src/lib/miniapp/bot-screens.ts:194`, `src/lib/promo-reminder-checkout.ts:39`, `src/app/api/mobile/checkout/quote/route.ts:59`
- Modify: `src/app/api/admin/users/[id]/profile/route.ts:88` (ручная установка процента админом → срок `null`)
- Modify: `src/lib/admin-user-merge.ts:83-86` (при слиянии берётся скидка с бо́льшим действующим процентом вместе с её сроком)
- Modify: `src/app/dashboard/admin/users/[id]/page.tsx:174` и `src/app/dashboard/admin/users/page.tsx:245` (показ «до <дата>» и скрытие просроченной)

**Interfaces:**
- Produces:
  - `effectiveNextPurchaseDiscountPercent(user: { nextPurchaseDiscountPercent: number; nextPurchaseDiscountExpiresAt?: Date | null }, now?: Date): number` — 0, если срок есть и `<= now`.
  - `calculateUserDiscount(amountKopecks, discounts: { personalDiscountPercent: number; nextPurchaseDiscountPercent?: number; nextPurchaseDiscountExpiresAt?: Date | null }, now?: Date)` — внутри использует `effectiveNextPurchaseDiscountPercent`.
  - `grantNextPurchaseDiscount(input: { userId: string; percent: number; expiresAt: Date | null }, now?: Date): Promise<{ applied: boolean }>` — условный `prisma.user.updateMany` с `where: { id, OR: [{ nextPurchaseDiscountPercent: { lt: percent } }, { nextPurchaseDiscountExpiresAt: { lte: now } }] }`, `data: { nextPurchaseDiscountPercent: percent, nextPurchaseDiscountExpiresAt: expiresAt }`; `applied = count > 0`. Используется в пп. 8, 10, 11.
  - Списание при оплате (`payment-checkout.ts`) по-прежнему ставит процент в 0; срок не трогает. `restoreNextPurchaseDiscount` не меняется.

- [ ] **Step 1: Схема и миграция**

Run: `npx prisma migrate dev --name next_purchase_discount_expiry`
Expected: миграция создана.

- [ ] **Step 2: Падающие тесты в `src/lib/user-discounts.test.ts`**

```ts
const now = new Date('2026-12-01T12:00:00Z')
it('ignores an expired next-purchase discount', () => {
  expect(calculateUserDiscount(40_000, {
    personalDiscountPercent: 0,
    nextPurchaseDiscountPercent: 20,
    nextPurchaseDiscountExpiresAt: new Date('2026-12-01T11:59:59Z'),
  }, now)).toBeNull()
})
it('applies a next-purchase discount before its expiry', () => {
  expect(calculateUserDiscount(40_000, {
    personalDiscountPercent: 0,
    nextPurchaseDiscountPercent: 20,
    nextPurchaseDiscountExpiresAt: new Date('2026-12-03T12:00:00Z'),
  }, now)?.finalAmountKopecks).toBe(32_000)
})
it('treats a discount without expiry as permanent', () => {
  expect(effectiveNextPurchaseDiscountPercent({ nextPurchaseDiscountPercent: 15, nextPurchaseDiscountExpiresAt: null }, now)).toBe(15)
})
it('grants a larger discount and keeps a larger active one', async () => {
  // prisma.user.updateMany замокан: проверить where.OR из Interfaces и что applied = count > 0
})
```

- [ ] **Step 3:** Run `npx vitest run src/lib/user-discounts.test.ts` → FAIL.
- [ ] **Step 4: Реализовать** `effectiveNextPurchaseDiscountPercent`, параметр `now` и срок в `calculateUserDiscount`, `grantNextPurchaseDiscount`.
- [ ] **Step 5:** Run `npx vitest run src/lib/user-discounts.test.ts` → PASS.
- [ ] **Step 6: Падающий тест оформления (Review Focus 2)** в тестах `payment-checkout` (рядом с существующими тестами `src/app/api/payment/create/route.test.ts`): у пользователя `nextPurchaseDiscountPercent: 20` с истёкшим сроком → платёж создаётся на полную сумму, `prisma.user.updateMany` со сбросом процента **не** вызывается.
- [ ] **Step 7: Обновить места чтения** из списка Files: добавить поле срока в `select` и передавать его в `calculateUserDiscount`; в `plan-catalog.ts:238` отдавать клиенту `effectiveNextPurchaseDiscountPercent(user)`; в админском `profile/route.ts` при изменении процента писать `nextPurchaseDiscountExpiresAt: null`; в `admin-user-merge.ts` выбирать пару «процент+срок» с бо́льшим действующим процентом.
- [ ] **Step 8:** Run `npx vitest run src/lib/user-discounts.test.ts src/app/api/payment/create/route.test.ts src/lib/admin-user-merge.test.ts src/lib/plan-catalog.test.ts` → PASS.
- [ ] **Step 9:** Run `npm run typecheck && npm run lint` → без ошибок.
- [ ] **Step 10: Commit**

```bash
git add prisma src/lib/user-discounts.ts src/lib/user-discounts.test.ts src/lib/payment-checkout.ts src/lib/plan-catalog.ts src/lib/miniapp/bot-screens.ts src/lib/promo-reminder-checkout.ts src/app/api/mobile/checkout/quote/route.ts "src/app/api/admin/users/[id]/profile/route.ts" src/lib/admin-user-merge.ts src/app/dashboard/admin/users
git commit -m "feat: срок действия скидки на следующую покупку"
```

---

### Task 6: Подключение к VPN из Remnawave

**Files:**
- Modify: `prisma/schema.prisma` (model `User`: `vpnFirstConnectedAt DateTime?`, `vpnLastOnlineAt DateTime?`, `vpnConnectionSyncedAt DateTime?`)
- Create: миграция `prisma/migrations/<ts>_user_vpn_connection/`
- Modify: `src/lib/remnawave.ts` (тип `UserResponse`, метод списка)
- Create: `src/lib/vpn-connection-sync.ts`, `src/lib/vpn-connection-sync.test.ts`
- Modify: `scripts/payment-reconciler.ts` (новая задача по интервалу, по образцу `syncSubscriptionHealthIfDue`)
- Modify: `scripts/check-env.mjs` (список целочисленных переменных: `VPN_CONNECTION_SYNC_INTERVAL_SECONDS`, по умолчанию 900)

**Interfaces:**
- Produces:
  - `UserResponse.userTraffic?: { usedTrafficBytes?: string; lifetimeUsedTrafficBytes?: string; onlineAt?: string | null; firstConnectedAt?: string | null; lastConnectedNodeUuid?: string | null }` (так отвечает панель: проверено на проде 2026-12-01, `GET /api/users?start&size` → `{ total, users }`, у пользователя есть `id`, `username`, `userTraffic`; поля `uuid` в списке нет).
  - `remnawave.listUsers(input: { start: number; size: number }): Promise<{ total: number; users: UserResponse[] }>`
  - `parseConnectionTimes(user: Pick<UserResponse, 'userTraffic'>): { firstConnectedAt: Date | null; lastOnlineAt: Date | null }`
  - `syncVpnConnections(options?: { pageSize?: number; shouldStop?: () => boolean; now?: Date }): Promise<{ scanned: number; matched: number; updated: number }>` — постранично (по умолчанию 100) читает всех пользователей панели; сопоставляет с `User` по `remnawaveId` (= `id` панели), иначе по `remnawaveUsername` (= `username`); обновляет три поля, только если значения изменились (`vpnConnectionSyncedAt = now` при любом изменении).
  - Пп. 10 и 11 читают `User.vpnFirstConnectedAt` / `vpnLastOnlineAt`.

- [ ] **Step 1: Схема и миграция**

Run: `npx prisma migrate dev --name user_vpn_connection`
Expected: миграция создана.

- [ ] **Step 2: Падающие тесты `src/lib/vpn-connection-sync.test.ts`**

```ts
it('parses connection times', () => {
  expect(parseConnectionTimes({ userTraffic: { onlineAt: '2026-11-30T10:00:00.000Z', firstConnectedAt: '2026-11-01T09:00:00.000Z' } }))
    .toEqual({ firstConnectedAt: new Date('2026-11-01T09:00:00.000Z'), lastOnlineAt: new Date('2026-11-30T10:00:00.000Z') })
})
it('handles missing traffic and nulls', () => {
  expect(parseConnectionTimes({})).toEqual({ firstConnectedAt: null, lastOnlineAt: null })
  expect(parseConnectionTimes({ userTraffic: { onlineAt: null, firstConnectedAt: 'not-a-date' } })).toEqual({ firstConnectedAt: null, lastOnlineAt: null })
})
it('matches by remnawave id, then by username, and skips unknown users', async () => {
  // listUsers замокан: 3 пользователя панели (id 13, username 'rs_1'; id 99 без пары; id 7 c username 'rs_7');
  // в кабинете: User{remnawaveId: 13}, User{remnawaveId: null, remnawaveUsername: 'rs_7'}.
  // Ожидаем: matched 2, updated 2, для id 99 update не вызывается.
})
it('does not write when nothing changed', async () => {
  // у пользователя кабинета уже те же даты → prisma.user.update не вызывается, updated 0
})
it('pages until all users are read', async () => {
  // total 250, pageSize 100 → listUsers вызван со start 0, 100, 200
})
```

- [ ] **Step 3:** Run `npx vitest run src/lib/vpn-connection-sync.test.ts` → FAIL.
- [ ] **Step 4: Реализовать** тип `userTraffic`, `listUsers` (запрос `GET /api/users?start=&size=` через существующий `request`), `parseConnectionTimes`, `syncVpnConnections` (пользователи кабинета подгружаются одним запросом по списку `id`/`username` страницы).
- [ ] **Step 5:** Run `npx vitest run src/lib/vpn-connection-sync.test.ts src/lib/remnawave.test.ts` → PASS.
- [ ] **Step 6: Воркер** — в `scripts/payment-reconciler.ts` добавить `syncVpnConnectionsIfDue` (интервал из `VPN_CONNECTION_SYNC_INTERVAL_SECONDS`, по умолчанию 900, через `readPositiveInt`), вызвать в `runOnce` через `runTask('vpn_connection_sync.batch_failed', ...)`, логировать результат `logInfo('vpn_connection_sync.completed', result)` при `updated > 0`. Добавить `VPN_CONNECTION_SYNC_INTERVAL_SECONDS` в список целочисленных переменных `scripts/check-env.mjs` рядом с `BROADCAST_WORKER_INTERVAL_SECONDS`.
- [ ] **Step 7:** Run `npx vitest run scripts/payment-reconciler.test.ts` → PASS (существующие тесты не сломаны).
- [ ] **Step 8:** Run `npm run validate` → без ошибок.
- [ ] **Step 9: Commit**

```bash
git add prisma src/lib/remnawave.ts src/lib/vpn-connection-sync.ts src/lib/vpn-connection-sync.test.ts scripts/payment-reconciler.ts scripts/check-env.mjs
git commit -m "feat: синхронизировать подключение к VPN из Remnawave"
```

---

### После выката (делает владелец, ТЗ п. 14.3)

- [ ] Отметить ручные оплаты (4 клиента) через «Записать оплату» — по желанию с суммами задним числом.
- [ ] Отметить 2 тестовых и ~12 бесплатных подписок типом доступа.
- [ ] Отключить одну подписку, бесплатный доступ к которой прекращается.

## Следующие планы

Отдельными документами после этого этапа, в порядке ТЗ: п. 6 (автопродление, включая долю автопродлений по способам и каналам в аналитике) → п. 10 (онбординг: разовая выдача и обновление подключения при открытии кабинета/мини-приложения поверх `syncVpnConnections`) → п. 7 → п. 11 → п. 8 → п. 12 → п. 13 → п. 9. Механики пп. 8, 10, 11, 12, 13 опираются на `getPayingStatus` и `grantNextPurchaseDiscount` из этого плана.
