# Автопродление (п. 6) — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** клиент продлевается сам: при оплате тарифа через ЮKassa на сайте, в мини-приложении и в чат-боте две кнопки — «Оплатить с автопродлением» (главная) и «Оплатить один раз», а в админке видна доля оплат с автопродлением.

**Architecture:** один чистый модуль `src/lib/checkout-actions.ts` решает, какие кнопки показать, и даёт тексты; его используют сайт (`plan-card.tsx`), мини-приложение (`mini-app.tsx`) и экран оплаты бота (`rich-screens.ts`). Сервер (`createPaymentForUser`) начинает принимать согласие из мини-приложения/бота при оплате картой; после успешной оплаты с согласием, но без сохранённого способа, клиент получает уведомление. Учёт способа оплаты и канала уже есть с фундамента (`Payment.providerPaymentMethodType/Saved`, `Payment.purchaseChannel`) — здесь только отчёт в аналитике.

**Tech Stack:** Next.js 16, TypeScript, Prisma, Vitest (мок prisma).

**Spec:** `docs/superpowers/specs/2026-12-01-revenue-growth-design.md`, раздел «6. Автопродление» и «Общие ограничения».

## Global Constraints

- Согласие на регулярные списания — только явное действие клиента. Никаких заранее отмеченных галочек (ЗоЗПП ст. 16, требования ЮKassa). Нажатие «Оплатить с автопродлением» = согласие; фиксируем `AUTO_RENEWAL_CONSENT_VERSION` (как сейчас).
- Всё, что меняется в покупке, одинаково в трёх местах: сайт (`plan-card.tsx`), мини-приложение (`mini-app.tsx`), чат-бот (экран оплаты `src/lib/miniapp/rich-screens.ts` → оплата в мини-приложении).
- Платёжная логика на сервере (`src/lib/payment-checkout.ts`); клиент передаёт только выбор (`autoRenewalConsent`, `autoRenewalConsentVersion`).
- Тексты короткие, на «вы». Точные тексты кнопок: «Оплатить с автопродлением», «Оплатить один раз», «Оплатить через СБП (без автопродления)»; подсказка «Автопродление доступно при оплате картой или SberPay».
- Без миграций Prisma в этом плане.
- Не входит: скидки/бонусы за автопродление; автоплатежи по СБП (исключение `sbp` в `payment-checkout.ts` остаётся); мобильное приложение StealthNet; изменение отключения автопродления (п. 6.5 — «как сейчас»).
- Тесты: Vitest рядом с модулями. Полный прогон: `npx vitest run --exclude ".claude/**"`.

## Review Focus

1. Клиент нажал «с автопродлением», получил ошибку (например `YOOKASSA_AUTOPAYMENTS_UNAVAILABLE`), затем нажал «один раз» → оплата должна создаться, а не упасть с `PAYMENT_IDEMPOTENCY_CONFLICT` (на сайте ключ идемпотентности свой для каждого выбора). Тест — Task 3.
2. В мини-приложении/боте выбран СБП и пришло согласие → сервер отвечает 422 и не создаёт платёж. Тест — Task 2.
3. Оплата с согласием прошла, но ЮKassa не сохранила способ (`saved: false`, например SberPay без автоплатежей) → одно уведомление «Автопродление не подключилось…», даже если вебхук и сверка пришли оба; при разовой оплате — никакого уведомления. Тест — Task 2.
4. Бессрочный тариф или автопродление уже включено для этого тарифа → одна кнопка «Оплатить», согласие не отправляется. Тест — Task 1.
5. Сумма в строке под главной кнопкой — цена следующего списания (тариф + доп. устройства − персональная скидка, без промокода), а не сумма текущей оплаты. Тест — Task 1 (функция цены) и Task 4 (мини-приложение передаёт персональную скидку).

---

### Task 1: Общая логика кнопок оплаты

**Files:**
- Create: `src/lib/checkout-actions.ts`, `src/lib/checkout-actions.test.ts`

Модуль должен импортироваться в клиентские компоненты: без prisma и серверных импортов.

**Interfaces:**
- Produces:
  ```ts
  export type CheckoutActionKind = 'AUTO_RENEWAL' | 'ONE_TIME'
  export type CheckoutAction = { kind: CheckoutActionKind; label: string; primary: boolean }
  export function getCheckoutActions(input: {
    provider: 'YOOKASSA' | 'PAYANYWAY' | 'PLATEGA' | 'TELEGRAM_STARS'
    paymentMethodType?: 'bank_card' | 'sbp' // заранее выбранный способ (мини-приложение/бот); на сайте не задан
    unlimitedDuration: boolean
    autoRenewalActiveForPlan: boolean        // у пользователя автопродление не DISABLED и на этот же тариф
    oneTimeOnly?: boolean                    // бот: кнопка «Оплатить один раз»
  }): { actions: CheckoutAction[]; hint: string | null }
  export function autoRenewalTermsLine(price: string, durationDays: number): string
  ```
  Правила `getCheckoutActions`:
  - автопродление возможно = `provider === 'YOOKASSA' && !unlimitedDuration && !autoRenewalActiveForPlan && !oneTimeOnly`;
  - возможно и способ не `sbp` → `[{AUTO_RENEWAL, 'Оплатить с автопродлением', primary}, {ONE_TIME, 'Оплатить один раз', secondary}]`, `hint: null`;
  - возможно и способ `sbp` → `[{ONE_TIME, 'Оплатить через СБП (без автопродления)', primary}]`, `hint: 'Автопродление доступно при оплате картой или SberPay'`;
  - иначе одна `ONE_TIME` primary с подписью `'Оплатить картой'` для `bank_card`, `'Оплатить по СБП'` для `sbp`, `'Оплатить'` без способа; `hint: null`.
  - `autoRenewalTermsLine('499 ₽', 30)` → `'Дальше 499 ₽ раз в 30 дн. Отключить можно в любой момент.'` (ссылку «Условия автоплатежа» → `/offer` каждый интерфейс рисует сам рядом со строкой).

- [ ] **Step 1: Падающие тесты** — по одному на каждое правило выше, плюс:
  ```ts
  it('offers a single pay button for an unlimited plan', () => {
    expect(getCheckoutActions({ provider: 'YOOKASSA', unlimitedDuration: true, autoRenewalActiveForPlan: false }))
      .toEqual({ actions: [{ kind: 'ONE_TIME', label: 'Оплатить', primary: true }], hint: null })
  })
  it('offers a single pay button when auto-renewal is already on for this plan', () => { /* autoRenewalActiveForPlan: true → один ONE_TIME 'Оплатить' */ })
  it('never offers auto-renewal for Stars, Platega or PayAnyWay', () => { /* три провайдера → нет AUTO_RENEWAL */ })
  it('one-time preset hides auto-renewal', () => { /* oneTimeOnly + bank_card → [ONE_TIME 'Оплатить картой'] */ })
  ```
- [ ] **Step 2:** `npx vitest run src/lib/checkout-actions.test.ts` → FAIL (модуля нет).
- [ ] **Step 3:** Реализовать.
- [ ] **Step 4:** тот же запуск → PASS; `npm run typecheck`.
- [ ] **Step 5: Commit** `feat: общая логика кнопок оплаты с автопродлением`

---

### Task 2: Сервер — согласие из мини-приложения и бота, уведомление о несохранённом способе

**Files:**
- Modify: `src/lib/payment-checkout.ts` (проверки в начале `createPaymentForUser`, ~84–110)
- Modify: `src/lib/auto-renewal.ts` (новая функция)
- Modify: `src/app/api/webhook/yookassa/route.ts`, `src/lib/payment-sync.ts` (места, где вызывается `captureSavedPaymentMethodBestEffort` для успешного платежа)
- Test: существующие тесты `createPaymentForUser` (найти по `createPaymentForUser` в `*.test.ts`), `src/app/api/miniapp/checkout/route.test.ts`, `src/lib/auto-renewal.test.ts`

**Interfaces:**
- Consumes: `AUTO_RENEWAL_CONSENT_VERSION` (`src/lib/auto-renewal-consent.ts`), `notifyUser` (`src/lib/notifications.ts`, поле `dedupeKey` обязательно).
- Produces:
  - `createPaymentForUser(..., { telegramBot: true, paymentMethodType: 'bank_card', channel })` принимает `autoRenewalConsent: true` для `provider: 'YOOKASSA'`, `purchaseType: 'SUBSCRIPTION'`, без `whitelistAddon` (сейчас бот/мини-приложение такое отклоняют).
  - `notifyAutoRenewalNotSavedBestEffort(localPaymentId: string, providerPayment: YooPayment): Promise<void>` в `src/lib/auto-renewal.ts`.

- [ ] **Step 1: Падающие тесты**
  - мини-приложение/бот, YooKassa, `paymentMethodType: 'bank_card'`, согласие с текущей версией → платёж создаётся, в ЮKassa уходит `savePaymentMethod: true`, в `Payment` записаны `autoRenewalConsentAcceptedAt` и версия;
  - любой канал, `paymentMethodType: 'sbp'`, согласие → 422, `error: 'Автопродление доступно при оплате картой или SberPay'`, ЮKassa не вызывается;
  - Stars + согласие → по-прежнему 400 (существующий тест не ломается);
  - `notifyAutoRenewalNotSavedBestEffort`: платёж с `autoRenewalConsentAcceptedAt`, `purchaseType: 'SUBSCRIPTION'`, `providerPayment.status === 'succeeded'`, `payment_method.saved !== true` → `notifyUser` вызван один раз с
    `{ type: 'PAYMENT_SUCCESS', dedupeKey: 'auto-renewal-not-saved:<localPaymentId>', title: 'Автопродление не подключилось', body: 'Оплата прошла, подписка продлена. Автопродление не подключилось — включить его можно в разделе «Платежи».', actionHref: '/dashboard/billing', actionLabel: 'Открыть платежи' }`;
  - без согласия, или `saved: true`, или статус не `succeeded` → `notifyUser` не вызывается; ошибка `notifyUser` не пробрасывается.
- [ ] **Step 2:** запустить эти тесты → FAIL.
- [ ] **Step 3:** Реализовать. В `createPaymentForUser`: условие `miniAppCardSubscription` допускает согласие, если `options.paymentMethodType === 'bank_card'`; проверка «согласие + `sbp`» — до создания локального платежа. Новую функцию вызывать сразу после `captureSavedPaymentMethodBestEffort` в обоих местах для успешного платежа, когда захват вернул `false`; повторы гасит `dedupeKey`.
- [ ] **Step 4:** тесты → PASS; `npm run typecheck`.
- [ ] **Step 5: Commit** `feat: согласие на автопродление из мини-приложения и бота, уведомление о несохранённой карте`

---

### Task 3: Сайт — две кнопки вместо галочки

**Files:**
- Modify: `src/components/dashboard/plan-card.tsx` (`AutoRenewalChoice` ~1168, кнопка оплаты в инлайн-оформлении и в модальном окне подтверждения, `buy` ~300–330, `PurchaseSummary`)

**Interfaces:**
- Consumes: `getCheckoutActions`, `autoRenewalTermsLine`, `CheckoutActionKind` (Task 1).

- [ ] **Step 1:** Заменить галочку автопродления кнопками из `getCheckoutActions({ provider: selectedProvider, unlimitedDuration, autoRenewalActiveForPlan: autoRenewalTermsCurrent })` там, где сейчас одна кнопка оплаты (инлайн-оформление и модальное окно). `buy(kind)`: `AUTO_RENEWAL` отправляет `autoRenewalConsent: true` + `AUTO_RENEWAL_CONSENT_VERSION`, `ONE_TIME` — без них. Главная кнопка — стиль `btn-primary`, второстепенная — вторичный стиль проекта.
- [ ] **Step 2:** Под главной кнопкой (только когда есть `AUTO_RENEWAL`) — `autoRenewalTermsLine(renewalTotalPrice, durationDays)` и ссылка «Условия автоплатежа» на `/offer` (`target="_blank"`). Если автопродление уже включено для тарифа — оставить существующий текст «Уже включено для этого тарифа…». `PurchaseSummary` показывает «Следующее автопродление», только если автопродление уже включено (выбор теперь — кнопкой); состояние `autoRenewalRequested` и `Checkbox` удалить.
- [ ] **Step 3:** Ключ идемпотентности свой для каждого выбора (Review Focus 1): хранить два UUID (`AUTO_RENEWAL`, `ONE_TIME`) и сбрасывать их там же, где сейчас сбрасывается один (`resetFailedCheckoutAttempt` и после смены тарифа/параметров). Ответ с кодом `YOOKASSA_AUTOPAYMENTS_UNAVAILABLE` — показать toast «Автопродление сейчас недоступно. Оплатите один раз — включить его можно позже в «Платежах».»
- [ ] **Step 4:** `npm run typecheck && npm run lint`; `npx vitest run src/components src/lib/checkout-actions.test.ts` → PASS. Проверить в браузере (`npm run dev`, страница тарифов): ЮKassa — две кнопки и строка условий; Platega/бессрочный — одна «Оплатить». Если дев-сервер без БД не поднимается — написать об этом в отчёте.
- [ ] **Step 5: Commit** `feat: две кнопки оплаты с автопродлением на сайте`

---

### Task 4: Мини-приложение и чат-бот

**Files:**
- Modify: `src/lib/miniapp/model.ts` (`MiniAppOverview`: `personalDiscountPercent: number`, демо-данные)
- Modify: сборщик overview мини-приложения (найти по `MiniAppOverview` в `src/lib/miniapp/*.ts` / `src/app/api/miniapp/overview/route.ts`) — заполнить `personalDiscountPercent` из `User.personalDiscountPercent`
- Modify: `src/components/miniapp/mini-app.tsx` (лист оплаты ~514–540, `payInTelegram` ~263, чтение параметров URL ~100–125)
- Modify: `src/lib/miniapp/rich-screens.ts` (`buildRichPaymentScreen` ~507), `src/lib/miniapp/bot-screens.ts` (~198, передать, доступна ли карта: `telegramRubleMethods('bot').includes('bank_card')`)
- Test: тесты `rich-screens`/`bot-screens` (рядом), тест сборщика overview

**Interfaces:**
- Consumes: `getCheckoutActions`, `autoRenewalTermsLine` (Task 1); `calculateRenewalPricing(plan, deviceLimit, personalDiscountPercent)` (`src/lib/renewal-pricing.ts`); сервер из Task 2.
- Produces: параметр URL мини-приложения `renew=0` — «только разовая оплата» (бот, кнопка «Оплатить один раз»); снимается из URL вместе с остальными параметрами оформления.

- [ ] **Step 1: Падающие тесты**
  - `buildRichPaymentScreen` с грантом, тариф не бессрочный, карта доступна → две web_app-кнопки: «🔁 Оплатить с автопродлением» (style `success`, URL как сейчас) и «💳 Оплатить один раз» (тот же URL + `renew=0`); под ними строка `autoRenewalTermsLine(<цена следующего списания>, plan.days)`, где цена — `calculateRenewalPricing` для `initialDevices` и `personalDiscountPercent` из overview;
  - бессрочный тариф, или карта в боте выключена, или нет гранта → экран как сейчас (одна кнопка);
  - overview отдаёт `personalDiscountPercent` пользователя.
- [ ] **Step 2:** запустить → FAIL.
- [ ] **Step 3: Лист оплаты мини-приложения.** Для каждого способа из `methodsForPlan(plan.id)` — кнопки из `getCheckoutActions({ provider: 'YOOKASSA', paymentMethodType: method, unlimitedDuration: plan.unlimited, autoRenewalActiveForPlan: <автопродление не DISABLED и на этот тариф>, oneTimeOnly: <в URL был renew=0> })`. `payInTelegram(plan, method, kind)`: `AUTO_RENEWAL` добавляет `autoRenewalConsent: true` и `autoRenewalConsentVersion`. Под главной кнопкой — `autoRenewalTermsLine` с ценой `calculateRenewalPricing({ priceKopecks, deviceLimit: devices, maxDeviceLimit: maxDevices, extraDevicePriceKopecks }, checkoutLimit, data.personalDiscountPercent)` и ссылка «Условия автоплатежа» (открывать `<appUrl>/offer` через `Telegram.WebApp.openLink`, как `openBrowserCheckout`). `hint` — одной строкой под кнопками СБП. Ответ `YOOKASSA_AUTOPAYMENTS_UNAVAILABLE` — та же фраза, что в Task 3.
- [ ] **Step 4:** тесты → PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: автопродление при оплате в мини-приложении и чат-боте`

---

### Task 5: Доля автопродлений в админ-аналитике

**Files:**
- Modify: `src/lib/product-analytics.ts`, его тест (рядом)
- Modify: `src/app/dashboard/admin/analytics/page.tsx`

**Interfaces:**
- Produces:
  ```ts
  type AutoRenewalShareRow = { key: string; total: number; withConsent: number; saved: number }
  export async function getAutoRenewalCheckoutShare(since: Date): Promise<{
    total: number; withConsent: number; saved: number
    byMethod: AutoRenewalShareRow[]   // key = providerPaymentMethodType ?? 'unknown'
    byChannel: AutoRenewalShareRow[]  // key = purchaseChannel ?? 'unknown'
  }>
  ```
  Выборка: `status: 'SUCCEEDED'`, `origin: 'MANUAL'`, `purchaseType: 'SUBSCRIPTION'`, `provider: 'YOOKASSA'`, `amountKopecks > 0`, `paidAt >= since`; `withConsent` — `autoRenewalConsentAcceptedAt != null`; `saved` — `providerPaymentMethodSaved === true`. Один `findMany` с нужными полями, подсчёт в коде; строки отсортированы по `total` убыванием.

- [ ] **Step 1: Падающий тест** — 4 платежа (карта с согласием и `saved: true` из WEB; SberPay с согласием и `saved: false` из MINIAPP; СБП без согласия из BOT; карта без согласия с `purchaseChannel: null`) → `total 4, withConsent 2, saved 1`; `byMethod` содержит `{ key: 'bank_card', total: 2, withConsent: 1, saved: 1 }` и `{ key: 'sberbank', total: 1, withConsent: 1, saved: 0 }`; `byChannel` содержит `{ key: 'unknown', total: 1, withConsent: 0, saved: 0 }`; проверить `where` запроса.
- [ ] **Step 2:** → FAIL. **Step 3:** реализовать. **Step 4:** → PASS.
- [ ] **Step 5: Страница.** Блок «Автопродление при оплате · 30 дней»: строка «С автопродлением: {withConsent} из {total} ({%}) · способ сохранён: {saved}» и две разбивки существующим компонентом `Breakdown` — по способам (`bank_card` «Карта», `sberbank` «SberPay», `sbp` «СБП», `yoo_money` «ЮMoney», `unknown` «Не указан») и по каналам (`WEB` «Сайт», `MOBILE_APP` «Приложение», `MINIAPP` «Мини-приложение», `BOT` «Чат-бот», `ADMIN` «Админ», `unknown` «Не указан»); значение строки — «{withConsent} из {total}». Пусто — «Оплат через ЮKassa за 30 дней нет».
- [ ] **Step 6:** `npm run lint && npm run typecheck && npm run check:env && npx vitest run --exclude ".claude/**"` → всё зелёное.
- [ ] **Step 7: Commit** `feat: доля оплат с автопродлением в аналитике`

---

### После выката (делает владелец)

- [ ] Оплатить тариф SberPay кнопкой «с автопродлением» и проверить, что в «Платежах» способ сохранён (`saved: true`), а затем — что следующее списание прошло (ТЗ 6, «Проверить на запуске»).
- [ ] Если ЮKassa позже подтвердит автоплатежи по СБП — отдельной задачей снять исключение `sbp` в `payment-checkout.ts`.
