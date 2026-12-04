# Допродажа устройств — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Цель:** дать докупить устройство в мини-приложении и боте и один раз за оплаченный период предлагать его тем, у кого заняты все места.

**Архитектура.** Цена допа и тип платежа `DEVICE_LIMIT_ADDON` уже есть на сайте (`calculateDeviceLimitAddon`, `createPaymentForUser`). Мы открываем этот путь для мини-приложения и бота:
- сервер считает предложение одним хелпером `getDeviceAddonQuote`;
- мини-приложение платит через `/api/miniapp/checkout`;
- бот ведёт в мини-приложение со свежим `botCheckoutGrant`, как при оплате тарифа.

Сигнал «все места заняты» отправляет новая задача воркера `payment-reconciler`. Она раз в 6 часов синхронизирует устройства из Remnawave и вызывает `notifyUser`. Учёт отправленных предложений и покупок после них показывается в админ-аналитике продукта (задача 5).

**Стек:** Next.js 16 (App Router), Prisma/Postgres, Vitest, Telegram-бот (`src/lib/miniapp/*`).

**ТЗ:** `docs/superpowers/specs/2026-12-01-revenue-growth-design.md`, раздел «12. Допродажа устройств» и «Общие ограничения».

## Общие ограничения

- **Одинаково в трёх местах.** Покупка допа работает на сайте (уже есть, `home-device-addon.tsx`), в мини-приложении (`mini-app.tsx`) и в боте (`src/lib/miniapp/bot.ts`). Расчёт цены и создание платежа — только на сервере: `calculateDeviceLimitAddon` и `createPaymentForUser` с `purchaseType: 'DEVICE_LIMIT_ADDON'`. Клиент передаёт только `planId`, новый `deviceLimit`, способ оплаты и `idempotencyKey`.
- **Две кнопки оплаты (п. 6) здесь не нужны:** доп продлевается вместе с подпиской. Автопродление, промокоды и Stars для допа не применяются.
- **Кому предлагаем.** Активная подписка (ACTIVE/LIMITED), `accessType = PAID`, тариф с `deviceAddonEnabled`, `extraDevicePriceKopecks > 0`, `deviceLimit` задан и меньше `maxDeviceLimit`. Это условия `buildDeviceAddonOffer` из `src/lib/subscription-addon-offers.ts` плюс `accessType = PAID`.
- **Сигнал «все места заняты»:**
  - число устройств, только что синхронизированных из Remnawave, `>= deviceLimit`;
  - подписка заканчивается не раньше чем через 3 дня;
  - временное устройство из рулетки сейчас не действует (`activeRewardDeviceSlots(sub, now) === 0`);
  - не чаще одного раза за оплаченный период: `dedupeKey = device-full:<subscriptionId>:<expireAt ISO>`.
- **Текст сигнала:**
  - заголовок «Заняты все устройства»;
  - тело «Занято N из N устройств. Добавить ещё одно — X ₽ до конца подписки.», где X — цена +1 устройства по `calculateDeviceLimitAddon`.
  - Telegram-кнопка `➕ Добавить устройство` → `avp:addev`. На сайте и в приложении — действие «Добавить устройство» → `/dashboard#device-addon`.
- **Каналы.** Только через `notifyUser` (Telegram, в приложении, письмо, с учётом настроек), с новым типом `NotificationType.DEVICE_LIMIT_REACHED`. Тексты короткие, на «вы».
- **Связь с рулеткой (п. 12.4)** уже сделана в #65: `reward-device-reconcile.ts` и `notifyRewardDeviceEnding/Ended`. В этом плане её не трогаем.
- **Владелец в админке ничего не настраивает.** Никаких новых настроек и переменных окружения: интервал задачи — константа 6 часов.
- **Миграция.** Одна схема-миграция `20261206000000_device_limit_offer`: `ALTER TYPE "NotificationType" ADD VALUE 'DEVICE_LIMIT_REACHED'`. Данных не меняет.
- **Тесты.** Vitest рядом с модулями. Полный прогон: `npx vitest run --exclude ".claude/**"`. Перед коммитом: `npm run typecheck && npm run lint`. Нельзя запускать dev-сервер, воркеры, e2e, `prisma migrate dev`/`db push`, трогать БД и внешние API: в `.env` боевые секреты. `npx prisma generate` можно.

## Состояние в проде (снято 2026-12-04, только чтение)

- **Доп включён на тарифах:**
  - «Доступ 30 дн.» — 8 активных подписок, у 7 заняты все места по локальным данным;
  - «Доступ 90 дн.» — 9, у 6 заняты, одна уже на максимуме 10;
  - «Доступ 180 дн.» — 1, занята;
  - «Premium 90 дн.» — 4, у 3 заняты.
- **Цена устройства за полный период:** 100 / 250 / 400 / 300 ₽.
- **Без допа:** Light, Premium 8, Unlimited, Старт. Им предложение не уходит.
- **Покупок `DEVICE_LIMIT_ADDON` за всё время — 3.** Локальная таблица `Device` обновляется, только когда пользователь открывает устройства, поэтому задача сначала синхронизирует устройства из Remnawave (~22 запроса за проход).

## Review Focus

1. **Устаревшие локальные устройства.** Если синхронизация из Remnawave упала, предложение не отправляется: решение не принимается по старым данным. Проход логирует ошибку и идёт дальше (задача 4).
2. **Временное устройство из рулетки действует.** Предложение не уходит, пока действует награда: её окончание само предлагает оставить устройство (задача 4). При покупке допа во время награды цена считается от оплаченного лимита (задача 1).
3. **Подписка продлена.** Новый `expireAt` — новый период, предложение может прийти снова. Покупка допа период не меняет, повтора нет (задача 4).
4. **Оплата допа Stars или чужим грантом.** Stars для допа — 400 с понятным текстом. `botCheckoutGrant` другого тарифа — 403 (задача 1).
5. **Доп недоступен** (максимум устройств, тариф без допа, подписка кончилась или не платная). В мини-приложении нет карточки, в боте нет кнопки покупки, а экран `addev` объясняет, почему докупить нельзя (задачи 2–3).

---

### Задача 1: Серверное предложение допа и оплата из Telegram

**Файлы:**
- Создать: `src/lib/device-addon-quote.ts`, `src/lib/device-addon-quote.test.ts`.
- Изменить:
  - `src/lib/payment-checkout.ts`: условие `options.telegramBot` около строк 99–106;
  - `src/app/api/miniapp/checkout/route.ts`: строка 28.
- Тесты: `src/app/api/miniapp/checkout/route.test.ts` и существующие тесты `payment-checkout`.

**Интерфейсы:**
- Использует:
  - `buildDeviceAddonOffer` из `src/lib/subscription-addon-offers.ts`;
  - `calculateDeviceLimitAddon` из `src/lib/device-limit-addon.ts`;
  - `activeRewardDeviceSlots` из `src/lib/reward-device-slots.ts`.
- Даёт:
  ```ts
  export type DeviceAddonQuote = {
    planId: string
    subscriptionId: string
    currentLimit: number            // оплаченный лимит, без устройства из рулетки
    maxLimit: number
    expireAt: string                // ISO
    options: Array<{ targetLimit: number; priceKopecks: number }>  // currentLimit+1 … min(maxLimit, currentLimit+5)
  }
  export async function getDeviceAddonQuote(userId: string, now?: Date): Promise<DeviceAddonQuote | null>
  export function quoteDeviceAddon(subscription: DeviceAddonQuoteSubscription, now: Date): DeviceAddonQuote | null  // чистая, для задач 2–4
  ```
  `DeviceAddonQuoteSubscription` — строка подписки с `plan`, `accessType`, `status`, `expireAt`, `deviceLimit`, полями награды. `getDeviceAddonQuote` берёт активную подписку пользователя с самым поздним `expireAt`.

- [ ] **Шаг 1. Падающие тесты `device-addon-quote.test.ts`:**
  - «Доступ 30 дн.» (`durationDays` 30, 10000 коп., `deviceLimit` 2, max 10), до конца 15 дней → `options[0]` = `{ targetLimit: 3, priceKopecks: 5000 }`, вариантов 5 (3…7).
  - `deviceLimit` 9 при max 10 → один вариант (10).
  - Возвращается `null`, если:
    - `accessType` FREE;
    - `deviceAddonEnabled` false;
    - `extraDevicePriceKopecks` 0;
    - `deviceLimit` = max;
    - `status` EXPIRED;
    - `expireAt <= now`.
  - Действует временное устройство (`rewardDeviceSlots` 1, `rewardDeviceExpireAt` в будущем) → `currentLimit` остаётся оплаченным (2), а не 3.
- [ ] **Шаг 2. Падающие тесты оплаты:**
  - `/api/miniapp/checkout`:
    - `{ provider: 'YOOKASSA', purchaseType: 'DEVICE_LIMIT_ADDON', planId, deviceLimit: 3, paymentMethodType: 'bank_card' }` из мини-приложения доходит до `createPaymentForUser` с `channel: 'MINIAPP'`;
    - `{ provider: 'TELEGRAM_STARS', purchaseType: 'DEVICE_LIMIT_ADDON' }` → 400 «Для Stars доступна покупка подписки без автопродления и дополнений»;
    - `purchaseType: 'WHITELIST_ADDON'` по-прежнему 400;
    - `botCheckoutGrant`, подписанный на другой `planId`, → 403.
  - `createPaymentForUser` с `options.telegramBot: true`, `provider: 'YOOKASSA'`, `purchaseType: 'DEVICE_LIMIT_ADDON'`:
    - без промокода и автопродления — проходит дальше (платёж создаётся, как на сайте);
    - с `promoCode` или `autoRenewalConsent` — 400 «Этот способ покупки недоступен в боте».
- [ ] **Шаг 3. Запустить, убедиться, что падают:**
  ```bash
  npx vitest run src/lib/device-addon-quote.test.ts src/app/api/miniapp/checkout/route.test.ts --exclude ".claude/**"
  ```
- [ ] **Шаг 4. Реализовать:**
  - `quoteDeviceAddon` / `getDeviceAddonQuote` — поверх `buildDeviceAddonOffer` (usable = активная и не истёкшая) и `calculateDeviceLimitAddon` для каждого варианта, плюс проверка `accessType === 'PAID'`.
  - В `payment-checkout.ts` разрешить в Telegram `provider === 'YOOKASSA' && purchaseType === 'DEVICE_LIMIT_ADDON' && !promoCode && !autoRenewalConsent && !whitelistAddon`.
  - В маршруте мини-приложения: `purchaseType` = `SUBSCRIPTION` или `DEVICE_LIMIT_ADDON`. Для `DEVICE_LIMIT_ADDON` — только `YOOKASSA`.
  - Цена в предложении считается от локального `expireAt`. Окончательную сумму считает `createPaymentForUser` от `expireAt` из Remnawave. Расхождение возможно не больше чем на день, это допустимо.
- [ ] **Шаг 5. Тесты зелёные**, затем `npm run typecheck && npm run lint`.
- [ ] **Шаг 6. Коммит:** `feat: докупка устройства из мини-приложения и бота на сервере`.

### Задача 2: Мини-приложение — карточка «Добавить устройство»

**Файлы:**
- Изменить:
  - `src/lib/miniapp/model.ts`: `MiniAppOverview.deviceAddon?: DeviceAddonQuote | null`;
  - `src/lib/miniapp/overview.ts`;
  - `src/components/miniapp/mini-app.tsx`: вкладка `devices`, разбор параметров запуска около строк 105–150, лист оплаты.
- Тест: `src/lib/miniapp/overview.test.ts` (существующий или новый рядом).

**Интерфейсы:**
- Использует `quoteDeviceAddon` из задачи 1 и `/api/miniapp/checkout` из задачи 1.
- Даёт параметр запуска мини-приложения `deviceAddon=1`. С `plan=<planId>&botCheckout=<grant>` его использует бот (задача 3).

- [ ] **Шаг 1. Падающие тесты `overview`:**
  - у платящего на «Доступ 30 дн.» с лимитом 2 в `deviceAddon` первый вариант `{ targetLimit: 3, priceKopecks: … }`;
  - на «Unlimited» и при лимите = max — `deviceAddon: null`.
- [ ] **Шаг 2. FAIL → реализовать в `overview.ts`** через `quoteDeviceAddon(локальная подписка, now)`.
- [ ] **Шаг 3. Мини-приложение:**
  - Во вкладке «Устройства», когда `data.deviceAddon` есть, — карточка:
    - «Нужно больше устройств?»;
    - выбор нового лимита (кнопки `+1…`, как выбор устройств у тарифа);
    - строка «Новый лимит: N · X ₽ до конца подписки»;
    - кнопка «Добавить устройство».
  - Кнопка открывает тот же лист выбора способа оплаты, что у тарифа: способы из `data.botCheckout?.methods` (если грант на этот `planId`) или `data.rublePaymentMethods`.
  - Затем запрос `POST /api/miniapp/checkout` с телом `{ provider: 'YOOKASSA', purchaseType: 'DEVICE_LIMIT_ADDON', planId, deviceLimit, paymentMethodType, idempotencyKey, botCheckoutGrant? }`. Дальше переход на `confirmationUrl`, как у тарифа.
  - Параметр запуска `deviceAddon=1` открывает вкладку «Устройства» с этой карточкой. С `plan` и `botCheckout` грант сохраняется так же, как для оплаты тарифа. После разбора параметр удаляется из URL вместе с остальными.
  - Если способов оплаты нет — «Оплата временно недоступна».
- [ ] **Шаг 4.** Сфокусированные тесты зелёные, затем `npm run typecheck && npm run lint`.
- [ ] **Шаг 5. Коммит:** `feat: докупка устройства в мини-приложении`.

### Задача 3: Бот — кнопка и экран докупки

**Файлы:**
- Изменить:
  - `src/lib/miniapp/rich-screens.ts`: экран `devices` около строк 146–158, новый `buildDeviceAddonScreen`;
  - `src/lib/miniapp/bot-screens.ts`: новый `getBotDeviceAddonScreen`;
  - `src/lib/miniapp/bot.ts`: обработка `avp:addev` рядом с `pay:`;
  - `RichScreenInput`: добавить `deviceAddon`, если его там нет, — берётся из обзора задачи 2.
- Тесты: `src/lib/miniapp/rich-screens.test.ts`, `bot-screens` / `bot` тесты рядом.

**Интерфейсы:**
- Использует `MiniAppOverview.deviceAddon` (задача 2), `createBotCheckoutGrant(userId, planId)`, `telegramRubleMethods('bot')` и `isYookassaConfigured()`.
- Даёт:
  - callback `avp:addev`, который задача 4 ставит на кнопку уведомления;
  - `export async function getBotDeviceAddonScreen(telegramId: number): Promise<string>`.

- [ ] **Шаг 1. Падающие тесты:**
  - Экран `devices` с `deviceAddon` (+1 за 50 ₽) содержит кнопку `➕ Добавить устройство — 50 ₽` → `addev`. Прежняя кнопка «➕ Добавить устройство» → `connect` переименована в `📲 Подключить устройство`.
  - Без `deviceAddon` кнопки покупки нет.
  - `buildDeviceAddonScreen` с грантом:
    - текст «Ещё одно устройство — 50 ₽ до конца подписки. Новый лимит: 3.»;
    - кнопка `web_app` «💳 Выбрать способ оплаты» на URL мини-приложения с `deviceAddon=1`, `plan=<planId>`, `botCheckout=<grant>`, `devices=3`;
    - кнопка «◀️ К устройствам» → `devices`.
  - Без гранта (ЮKassa не настроена) — ссылка «🌐 Оплата на сайте» на `/dashboard#device-addon`.
  - Без `deviceAddon` — текст «Сейчас докупить устройство нельзя: тариф не поддерживает доп или достигнут максимум.» и кнопка «◀️ К устройствам».
- [ ] **Шаг 2. FAIL → реализовать.** `getBotDeviceAddonScreen` строится по образцу `getBotPaymentScreen`: экран `devices` + свежий грант. В `bot.ts` действие `addev` показывает этот экран через `displayCallbackScreen`.
- [ ] **Шаг 3.** Если мини-приложение пришло с `devices=3`, лист открывается с этим лимитом (задача 2 читает `devices` для допа так же, как для тарифа). Проверить это тестом разбора параметров, если такой тест есть, иначе — пунктом отчёта.
- [ ] **Шаг 4.** Тесты зелёные, затем `npm run typecheck && npm run lint`.
- [ ] **Шаг 5. Коммит:** `feat: докупка устройства в боте`.

### Задача 4: Сигнал «все места заняты»

**Файлы:**
- Создать:
  - `prisma/migrations/20261206000000_device_limit_offer/migration.sql`;
  - `src/lib/device-limit-offers.ts`;
  - `src/lib/device-limit-offers.test.ts`.
- Изменить:
  - `prisma/schema.prisma`: `NotificationType` + `DEVICE_LIMIT_REACHED`;
  - `src/lib/notifications.ts`: `notifyDeviceLimitReached`;
  - `src/lib/notification-presentation.ts` и любые `Record<NotificationType, …>`, на которые укажет typecheck;
  - `scripts/payment-reconciler.ts`: `runTask` + интервал 6 ч;
  - `src/components/dashboard/home-device-addon.tsx`: `id="device-addon"` на секции.
- Тесты: `device-limit-offers.test.ts`, тест уведомления рядом с `notifications`.

**Интерфейсы:**
- Использует:
  - `quoteDeviceAddon` (задача 1);
  - `syncLocalDevicesFromRemnawave` из `src/lib/remnawave-device-sync.ts`;
  - `hasRemnawaveUserReference` и `remnawaveUserReference` из `src/lib/remnawave.ts`;
  - `activeRewardDeviceSlots`.
- Даёт:
  ```ts
  export function deviceLimitOfferDedupeKey(subscriptionId: string, expireAt: Date): string  // `device-full:${id}:${expireAt.toISOString()}`
  export async function reconcileDeviceLimitOffers(input: { now?: Date; batchSize?: number; shouldStop?: () => boolean }): Promise<{ checked: number; offered: number; failed: number }>
  export async function notifyDeviceLimitReached(input: { userId: string; subscriptionId: string; expireAt: Date; deviceCount: number; deviceLimit: number; priceKopecks: number }): Promise<void>  // в notifications.ts
  ```

- [ ] **Шаг 1. Миграция и схема.** Добавить значение enum, затем `npx prisma generate`. Исправить места, на которые укажет typecheck: подпись и иконка типа в `notification-presentation.ts` — «Устройства», значок как у устройств.
- [ ] **Шаг 2. Падающие тесты `device-limit-offers.test.ts`** (prisma, Remnawave и уведомления замоканы):
  - **Отправляет.** «Доступ 30 дн.», лимит 2, до конца 20 дней, после синхронизации 2 устройства → `notifyDeviceLimitReached` с `deviceCount: 2`, `deviceLimit: 2`, ценой +1 из `quoteDeviceAddon`; результат `offered: 1`.
  - **Не отправляет:**
    - устройств 1 из 2;
    - до конца 2 дня;
    - `accessType` FREE;
    - тариф без допа;
    - лимит = max;
    - действует награда из рулетки;
    - запись уведомления с этим `dedupeKey` уже есть.

    Подписка с уже отправленным предложением исключается до синхронизации, Remnawave для неё не вызывается.
  - **Продление — новый период.** Есть запись с ключом для старого `expireAt`, а подписка продлена (новый `expireAt`), места снова заняты → предложение уходит с новым ключом.
  - **Ошибка синхронизации.** `syncLocalDevicesFromRemnawave` бросает → уведомления нет, `failed: 1`, следующая подписка обрабатывается.
  - **Нет ссылки на Remnawave** → пропуск без синхронизации.
  - **`batchSize`** ограничивает число синхронизаций за проход. `shouldStop` прерывает проход.
- [ ] **Шаг 3. Падающий тест `notifyDeviceLimitReached`:**
  - `type: 'DEVICE_LIMIT_REACHED'`;
  - `dedupeKey` = `deviceLimitOfferDedupeKey(...)`;
  - заголовок «Заняты все устройства»;
  - тело «Занято 2 из 2 устройств. Добавить ещё одно — 50 ₽ до конца подписки.»;
  - `actionHref: '/dashboard#device-addon'`, `actionLabel: 'Добавить устройство'`;
  - `telegramBotButtons: [{ label: '➕ Добавить устройство', data: 'avp:addev' }]`;
  - `telegramText` экранирован `escapeTelegramHtml`.
- [ ] **Шаг 4. FAIL → реализовать:**
  - **Отбор кандидатов в БД:** ACTIVE/LIMITED, `accessType` PAID, `expireAt > now + 3 дня`, тариф с допом, `deviceLimit` не null.
  - **Отсев:** `quoteDeviceAddon` не null; награда не действует; нет записи `UserNotification`/`NotificationLog` с ключом `DEVICE_LIMIT_REACHED:<dedupeKey>`. Формат хранения ключа проверить по `notifyUser`.
  - **Дальше:** синхронизация из Remnawave, подсчёт `prisma.device.count({ where: { userId } })`, уведомление.
  - **Воркер:** `runTask('device_limit_offers.batch_failed', reconcileDeviceLimitOffersIfDue)`, интервал `6 * 60 * 60 * 1000` в памяти, как у `syncVpnConnectionsIfDue`. Передаётся `shouldStop`. `logInfo('device_limit_offers.completed', result)` — только если `offered > 0` или `failed > 0`.
  - **`id="device-addon"`** на секции `HomeDeviceAddon`.
- [ ] **Шаг 5.** Тесты зелёные, полный прогон, затем `npm run typecheck && npm run lint`.
- [ ] **Шаг 6. Коммит:** `feat: предложение докупить устройство, когда заняты все места`.

### Задача 5: Учёт в админке

**Файлы:**
- Изменить:
  - `src/lib/product-analytics.ts`: новая `getDeviceUpsellFunnel`;
  - страница админ-аналитики, где показан `getProductAnalytics`. Найти по импорту `getProductAnalytics` в `src/app/dashboard/admin/**`.
- Тест: `src/lib/product-analytics.test.ts`.

**Интерфейсы:**
- Использует ключ `DEVICE_LIMIT_REACHED:device-full:…` из задачи 4.
- Даёт:
  ```ts
  export type DeviceUpsellFunnel = { offersSent: number; purchasesAfterOffer: number; revenueKopecks: number; purchasesTotal: number }
  export async function getDeviceUpsellFunnel(since: Date, now?: Date): Promise<DeviceUpsellFunnel>
  ```

- [ ] **Шаг 1. Падающие тесты:**
  - `offersSent` — число различных пар (userId, dedupeKey) с префиксом `DEVICE_LIMIT_REACHED:device-full:` в `UserNotification` и `NotificationLog` с `createdAt >= since`. Одна и та же пара в обеих таблицах считается один раз.
  - `purchasesAfterOffer` — успешные платежи `DEVICE_LIMIT_ADDON` того же пользователя, созданные в течение 14 дней после его предложения.
  - `revenueKopecks` — сумма `amountKopecks` по этим платежам.
  - `purchasesTotal` — все успешные `DEVICE_LIMIT_ADDON` с `since`.
  - Покупка раньше предложения или позже 14 дней в «после предложения» не входит.
- [ ] **Шаг 2. FAIL → реализовать** и вывести блок на странице аналитики за выбранный там период: «Допы устройств: предложений N · куплено после предложения M (X ₽) · всего докупок K».
- [ ] **Шаг 3.** Тесты зелёные, полный прогон, затем `npm run typecheck && npm run lint`.
- [ ] **Шаг 4. Коммит:** `feat: учёт предложений и покупок допа устройств`.

---

### После выката (делает владелец)

- [ ] `npm run prisma:deploy`: миграция этой ветки плюс невыкаченные из предыдущих PR.
- [ ] Проверить в боте: «Мои устройства» → «➕ Добавить устройство — X ₽» → оплата открывается в мини-приложении.
- [ ] Через 2–4 недели посмотреть блок «Допы устройств» в аналитике.
