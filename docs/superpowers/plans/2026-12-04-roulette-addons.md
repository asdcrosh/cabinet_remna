# Рулетка: допы вместо дней — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Рулетка перестаёт раздавать платящим дни подписки и вместо этого выдаёт скидку на продление, временное устройство, короткие белые списки и шансы. Тем, у кого нет оплаченной подписки, остаются дни (до 7) и скидка на покупку.

**Architecture:**
- **Аудитория приза.** Новое поле `BonusBoxPrize.audience` (`ALL` / `PAYING` / `NON_PAYING`). Аудиторию пользователя определяем в момент вращения. Один общий фильтр призов используют и барабан (`getBonusBoxOverview`), и розыгрыш (`openBonusBox`).
- **Новые типы призов.**
  - `NEXT_PURCHASE_DISCOUNT` выдаёт существующую скидку на следующую покупку сроком на 60 дней.
  - `DEVICE_SLOT_DAYS` временно даёт +1 устройство. Хранится отдельно от оплаченного лимита: `Subscription.rewardDeviceSlots` и `rewardDeviceExpireAt`. В Remnawave уходит `deviceLimit + rewardDeviceSlots`.
  - Окончание временного устройства обрабатывает воркер платежей.
- **Раскладка призов.** Владелец ничего не настраивает, поэтому раскладку по аудиториям, выключение лишних призов и добавление новых делает миграция с данными.

**Tech Stack:** Next.js 16 (App Router), Prisma/Postgres, Vitest, Remnawave API, Telegram (миниапп-бот).

**Spec:** `docs/superpowers/specs/2026-12-01-revenue-growth-design.md`, раздел «8. Рулетка: допы вместо дней» и «Общие понятия».

## Global Constraints

- **Платящий для рулетки.** Это активная подписка (ACTIVE/LIMITED, `expireAt > now`), у которой:
  - `accessType = PAID` и есть успешный платёж > 0 (`isPayingSubscription` из `src/lib/paying-user.ts`),
  - или `accessType` FREE или TEST: бесплатные Unlimited и тестовые считаются платящими (п. 8.4).
- **Без оплаченной подписки.** Все остальные: пробный период (PAID без оплаты) и вообще без активной подписки (приветственное вращение). Правило «без активной подписки крутится только приветственное вращение» не меняется.
- **Аудитория приза.** Барабан показывает и разыгрывает только призы с `audience = ALL` или совпадающей с аудиторией пользователя.
- **Скидка из рулетки.**
  - Выдаётся через `grantNextPurchaseDiscount`: одна на пользователя, заменяет текущую только если больше, просроченная не применяется.
  - Срок 60 дней от выигрыша.
  - Текст: «Скидка N% на следующее продление до <дата>» (для платящих), «Скидка N% на покупку до <дата>» (без оплаты).
- **+1 устройство на 7 дней.**
  - Не выпадает, если на тарифе выключен доп устройств (`plan.extraDevicePriceKopecks <= 0`), если устройства безлимитные (`plan.unlimitedDevices` или `deviceLimit` null/0) или если временное устройство уже действует.
  - Заканчивается не позже подписки.
- **Удаление лишних устройств** по окончании — существующим `trimUserDevicesToLimit` (как при обычном снижении лимита).
- **Дни подписки** без оплаченной подписки — максимум 7. Платящим дни подписки, белые списки 14/30 дней и промокоды не выпадают.
- **Не меняем:** еженедельные и платёжные вращения, механику `pity`, сезонные события.
- **Сообщения** — через `notifyUser` с `dedupeKey`. Telegram-кнопки — через `telegramBotButtons` (миниапп-бот: `avp:devices`, `avp:subscription`). Тексты короткие, на «вы».
- **Миграции.** Две миграции: в первой схема и новые значения enum, во второй данные. Postgres не даёт использовать новое значение enum в той же транзакции, где его добавили.
- **Тесты.** Vitest рядом с модулями (`src/lib/*.test.ts`). Полный прогон: `npx vitest run --exclude ".claude/**"`. Перед коммитом: `npm run lint && npm run typecheck`. Не запускать dev-сервер, воркеры, e2e, `prisma migrate dev`/`db push` и не трогать БД и внешние API: в `.env` боевые секреты. `npx prisma generate` можно.

## Состояние в проде (снято 2026-12-04, только чтение)

- **Активные призы (13):**
  - дни 3/7/14/30 (веса 300/80/20/4);
  - промокоды 5/15/20/50% (280/70/30/6);
  - «+1 шанс» (40);
  - белые списки 3/7/14/30 дн. (70/50/20/10).

  Выключены «1 день», «Промокод 10%», «Промокод 30%», «Не повезло». У всех призов `estimatedCostKopecks` = 0. Активных сезонных событий нет. Открытий около 45 в месяц.
- **Как миграция разложит призы:**
  - выключит 4 приза: 14 и 30 дней, белые списки 14 и 30;
  - выключит «Промокод 50%»;
  - отдаст 5 призов `NON_PAYING`: дни 3/7, промокоды 5/15/20;
  - отдаст 2 приза `PAYING`: белые списки 3/7;
  - «+1 шанс» оставит `ALL`.

  Пул платящего — около 650 веса. Пул без оплаты — около 900. В обоих пулах есть призы редкости RARE и выше, поэтому гарант `pity` работает.
- **Подписки.** Все 42 активные подписки имеют `accessType = PAID`: владелец ещё не отметил FREE/TEST. Доп устройств включён на тарифах «Доступ 30/90/180/365 дн.» (100/250/400/900 ₽ за устройство). На «Premium 8» и «Unlimited» он выключен, там приз «+1 устройство» не выпадет. У 6 подписок `deviceLimit` null, приз им тоже не выпадет.

## Review Focus

1. **Синхронизация не делает временное +1 постоянным.** Синхронизация из Remnawave (`remnawave-local-sync.ts`) получает `hwidDeviceLimit = deviceLimit + 1`, пока действует награда. Локальный `deviceLimit` при этом должен остаться оплаченным, без +1. Иначе после окончания устройство останется навсегда.
2. **Покупка допа или продление во время награды.** Если пользователь купил доп устройств или продлил подписку, пока действует временное устройство, +1 сохраняется до конца срока. По окончании в Remnawave уходит новый оплаченный `deviceLimit`, и купленное устройство не теряется.
3. **Подписка кончилась раньше 7 дней.** Награда снимается вместе с подпиской, без сообщения «оставьте устройство» и без ошибок на истёкшем пользователе Remnawave.
4. **Аудитория на границах.**
   - Пробный (PAID без оплаты) получает набор «без оплаты».
   - FREE и TEST получают набор «платящих».
   - Без подписки (приветственное вращение) получает набор «без оплаты».
   - Барабан на странице совпадает с пулом розыгрыша.
5. **Скидка из рулетки при уже действующей большей скидке.** Действующая не уменьшается, и пользователь видит фактическую скидку и её срок, а не выигранную.

---

## Task 1: Схема, аудитория пользователя, раскладка призов

**Files:**
- Modify: `prisma/schema.prisma`
  - enum `BonusBoxPrizeAudience { ALL PAYING NON_PAYING }`;
  - `BonusBoxPrize.audience BonusBoxPrizeAudience @default(ALL)`;
  - в `BonusBoxPrizeType` добавить `NEXT_PURCHASE_DISCOUNT`, `DEVICE_SLOT_DAYS`;
  - `BonusBoxOpening.audience BonusBoxPrizeAudience?`;
  - `Subscription.rewardDeviceSlots Int @default(0)`, `Subscription.rewardDeviceExpireAt DateTime?`, плюс `@@index([rewardDeviceExpireAt])`.
- Create migrations:
  - `prisma/migrations/20261205000000_roulette_addons/migration.sql` — схема;
  - `prisma/migrations/20261205000100_roulette_addons_prizes/migration.sql` — данные.
- Create: `src/lib/bonus-box-audience.ts`, `src/lib/bonus-box-audience.test.ts`.

**Interfaces:**
- Produces:
  - `type BonusBoxAudience = 'PAYING' | 'NON_PAYING'`
  - `bonusBoxAudienceFor(input: { subscription: { accessType: SubscriptionAccessType; status: SubscriptionStatus; expireAt: Date } | null; hasPaidPayment: boolean }, now?: Date): BonusBoxAudience`
  - `prizeMatchesAudience(prize: { audience: BonusBoxPrizeAudience }, audience: BonusBoxAudience): boolean`

**Данные (вторая миграция), по типу и значению, не по названию:**
- Выключить (`"isActive" = false`):
  - `SUBSCRIPTION_DAYS` со `value > 7` («14 дней», «30 дней»);
  - `WHITELIST_DAYS` со `value >= 14`;
  - `PROMO_CODE_PERCENT` со `value >= 50`.
- `audience = 'NON_PAYING'`: все `SUBSCRIPTION_DAYS` и `PROMO_CODE_PERCENT`.
- `audience = 'PAYING'`: все `WHITELIST_DAYS`.
- Остальные типы остаются `ALL`.
- Вставить новые призы с фиксированными `id` через `ON CONFLICT ("id") DO NOTHING`. Поля: `isActive true`, `eventOnly false`, `winsCount 0`, `"createdAt"`/`"updatedAt"` = `NOW()`.

| id | title | type | value | audience | rarity | weight | estimatedCostKopecks |
|---|---|---|---:|---|---|---:|---:|
| `roulette-renewal-discount-10` | Скидка 10% на продление | NEXT_PURCHASE_DISCOUNT | 10 | PAYING | COMMON | 250 | 4000 |
| `roulette-renewal-discount-15` | Скидка 15% на продление | NEXT_PURCHASE_DISCOUNT | 15 | PAYING | RARE | 120 | 6000 |
| `roulette-renewal-discount-20` | Скидка 20% на продление | NEXT_PURCHASE_DISCOUNT | 20 | PAYING | EPIC | 40 | 8000 |
| `roulette-extra-device-7d` | +1 устройство на 7 дней | DEVICE_SLOT_DAYS | 7 | PAYING | RARE | 80 | 0 |
| `roulette-purchase-discount-15` | Скидка 15% на покупку | NEXT_PURCHASE_DISCOUNT | 15 | NON_PAYING | RARE | 100 | 6000 |

- [ ] **Step 1: Падающие тесты** `bonus-box-audience.test.ts`. `bonusBoxAudienceFor` возвращает:
  - PAID + оплата → `PAYING`;
  - PAID без оплаты (пробный) → `NON_PAYING`;
  - FREE без оплаты → `PAYING`;
  - TEST → `PAYING`;
  - подписка истекла или `null` → `NON_PAYING`;
  - статус `EXPIRED` → `NON_PAYING`.

  `prizeMatchesAudience`: `ALL` подходит обоим, `PAYING` только `PAYING`.
- [ ] **Step 2:** FAIL → **Step 3:** схема, две миграции (первую сгенерировать по схеме, вторую написать руками), `npx prisma generate`, реализация. Для PAID переиспользовать `isPayingSubscription`.
- [ ] **Step 4:** `npx vitest run src/lib/bonus-box-audience.test.ts` PASS; `npm run typecheck && npm run lint`. Новые значения enum могут потребовать веток в существующих `switch`/`Record` по `BonusBoxPrizeType`. Там, где это нужно только для компиляции, поставить безопасную заглушку; поведение придёт в Task 2–5.
- [ ] **Step 5: Commit** `feat: аудитория призов рулетки и новые типы призов`

## Task 2: Розыгрыш и барабан по аудитории

**Files:**
- Modify: `src/lib/bonus-box.ts`: `openBonusBoxLocked`, `getBonusBoxOverview`, `isPrizeApplicable`, `makePrizeSnapshot`.
- Test: `src/lib/bonus-box.test.ts`.

**Interfaces:**
- Consumes: `bonusBoxAudienceFor`, `prizeMatchesAudience` (Task 1).
- Produces:
  - `type BonusBoxPrizeContext = { audience: BonusBoxAudience; hasActiveSubscription: boolean; trafficLimitBytes: bigint | null; deviceSlotAvailable: boolean }`
  - `loadBonusBoxPrizeContext(db, userId, now): Promise<BonusBoxPrizeContext>`. Работает и с транзакцией, и с `prisma`. Читает активную подписку с `accessType`, `deviceLimit`, `rewardDeviceSlots`, `rewardDeviceExpireAt`, план (`extraDevicePriceKopecks`, `unlimitedDevices`), наличие успешного платежа > 0.
  - `isPrizeApplicable(prize, context: BonusBoxPrizeContext)`. Это один фильтр для барабана и розыгрыша.
  - `deviceSlotAvailable = true` только если:
    - есть активная подписка;
    - `plan.extraDevicePriceKopecks > 0`;
    - не `plan.unlimitedDevices`;
    - `deviceLimit > 0`;
    - нет действующего временного устройства (`rewardDeviceSlots === 0` или `rewardDeviceExpireAt <= now`).
  - `DEVICE_SLOT_DAYS` применим только при `deviceSlotAvailable`. `NEXT_PURCHASE_DISCOUNT` применим всегда.
  - `BonusBoxOpening.audience` записывается при создании.

- [ ] **Step 1: Падающие тесты** в `bonus-box.test.ts`:
  - **Пул розыгрыша платящего.** Платящий с призами `SUBSCRIPTION_DAYS(NON_PAYING)`, `NEXT_PURCHASE_DISCOUNT(PAYING)`, `BONUS_ATTEMPTS(ALL)`: в `expectedDistribution` открытия нет `SUBSCRIPTION_DAYS`.
  - **Пул розыгрыша пробного.** Пробный пользователь: нет `PAYING`-призов.
  - **Барабан.** `getBonusBoxOverview` отдаёт в `prizes` тот же набор, что и пул розыгрыша для этого пользователя.
  - **Временное устройство.** `DEVICE_SLOT_DAYS` не попадает в пул, если:
    - `extraDevicePriceKopecks = 0`;
    - `unlimitedDevices`;
    - временное устройство уже действует.
  - **Аудитория в открытии.** В созданном открытии `audience` = `PAYING` (или `NON_PAYING`).
- [ ] **Step 2:** FAIL → **Step 3:** реализовать. Порядок фильтров прежний: `eventOnly` → `maxWins` → `isPrizeApplicable` → веса событий. `pity` и экономию не трогать.
- [ ] **Step 4:** `npx vitest run src/lib/bonus-box.test.ts` PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: рулетка показывает и разыгрывает призы своей аудитории`

## Task 3: Приз «скидка» — выдача и показ

**Files:**
- Modify: `src/lib/user-discounts.ts`. В `grantNextPurchaseDiscount` добавить необязательный третий параметр `db` (транзакция или `prisma`, по умолчанию `prisma`), поведение не менять.
- Modify: `src/lib/bonus-box.ts` (`applyPrizeInTransaction`, результат открытия, обзор), `src/lib/bonus-box-overview.ts` (`prizeValueLabel`, `scoreOpening`).
- Modify: `src/components/bonus-box/bonus-box-types.ts`, `bonus-box-display.ts`, `bonus-box-client.tsx`.
- Modify: `src/app/dashboard/billing/page.tsx` («Платежи»).
- Test: `src/lib/bonus-box.test.ts`, `src/lib/user-discounts.test.ts`.

**Interfaces:**
- Produces:
  - `BONUS_BOX_DISCOUNT_DAYS = 60` в `bonus-box.ts`.
  - В результате открытия и в обзоре появляется `activeDiscount: { percent: number; expiresAt: string } | null`. Это фактическая скидка пользователя после выдачи: `nextPurchaseDiscountPercent` и срок, если не просрочена.
  - Подписи:
    - `prizeValueLabel` для `NEXT_PURCHASE_DISCOUNT` = `−${value}% на продление`;
    - в UI-утилите `bonus-box-display.ts` та же подпись;
    - текст под результатом и на странице рулетки: «Скидка ${percent}% на следующее продление до ${dd.mm.yyyy}». Если аудитория `NON_PAYING`: «Скидка ${percent}% на покупку до ${dd.mm.yyyy}».
  - «Платежи» (`billing/page.tsx`): при действующей скидке на следующую покупку строка «Скидка ${percent}% на следующее продление до ${дата}».

- [ ] **Step 1: Падающие тесты:**
  - **Выдача скидки.** Выигрыш `NEXT_PURCHASE_DISCOUNT` 15 вызывает выдачу через транзакцию с `percent 15` и `expiresAt = now + 60 дней`.
  - **Большая скидка уже есть.** При действующей 20% `activeDiscount.percent === 20` с её сроком (Review Focus 5).
  - **Выдача без транзакции.** `grantNextPurchaseDiscount` с переданным `db` вызывает `db.user.updateMany`, а не глобальный `prisma`.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать. Скидка выдаётся внутри транзакции открытия. `remoteUpdate` у этого приза нет.
- [ ] **Step 4:** `npx vitest run src/lib/bonus-box.test.ts src/lib/user-discounts.test.ts` PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: приз «скидка на продление» в рулетке`

## Task 4: Приз «+1 устройство на 7 дней» — выдача и согласованность лимита

**Files:**
- Create: `src/lib/reward-device-slots.ts`, `src/lib/reward-device-slots.test.ts`.
- Modify:
  - `src/lib/bonus-box.ts`: применение приза; `remoteUpdate` типа `DEVICE_SLOT_DAYS`; `syncPrizeToRemnawave` и `retryPendingBonusBoxSyncsForUser` для этого типа.
  - `src/lib/remnawave-local-sync.ts`: чтение лимита.
  - `src/lib/device-limit-addon.ts`: provision и revoke.
  - `src/lib/subscription.ts`: продление пишет `hwidDeviceLimit`.
  - `src/lib/subscription-health.ts`: ожидаемый лимит и починка.
- Tests: рядом с каждым изменённым модулем.

**Interfaces:**
- Produces (`reward-device-slots.ts`):
  - `activeRewardDeviceSlots(sub: { rewardDeviceSlots: number; rewardDeviceExpireAt: Date | null; expireAt: Date }, now?: Date): number`. Возвращает `rewardDeviceSlots`, если `rewardDeviceExpireAt > now` и `expireAt > now`, иначе 0.
  - `remnawaveDeviceLimitFor(deviceLimit: number, sub, now?): number`. Возвращает `deviceLimit + activeRewardDeviceSlots(sub, now)`. 0 (безлимит) остаётся 0.
  - `localDeviceLimitFromRemote(remoteLimit: number | null, sub | null, now?): number | null`. Вычитает действующие слоты из удалённого лимита, не опускаясь ниже 1. `null`/0 оставляет как есть.
- **Выдача приза:**
  - в транзакции: `rewardDeviceSlots = 1`, `rewardDeviceExpireAt = min(now + value дней, subscription.expireAt)`;
  - `remoteUpdate = { type: 'DEVICE_SLOT_DAYS', subscriptionId, hwidDeviceLimit: deviceLimit + 1 }`;
  - повтор синка при сбое — как у остальных призов.

- [ ] **Step 1: Падающие тесты:**
  - **Чистые функции.** `activeRewardDeviceSlots`: 1 до срока, 0 после срока, 0 после окончания подписки. `remnawaveDeviceLimitFor(3, active) === 4`. `localDeviceLimitFromRemote(4, active) === 3`. `localDeviceLimitFromRemote(4, expired) === 4`.
  - **Синхронизация из Remnawave.** `remnawave-local-sync` с удалённым `hwidDeviceLimit 4` и действующей наградой сохраняет `deviceLimit 3` (Review Focus 1).
  - **Покупка допа во время награды.** `provisionDeviceLimitAddon` с 3→4 при действующей награде отправляет в Remnawave 5 и сохраняет `deviceLimit 4` (Review Focus 2).
  - **Продление.** Продление при действующей награде отправляет `plan.deviceLimit + 1`.
  - **Проверка здоровья подписки.** `subscription-health` не помечает `PLAN_DEVICE_MISMATCH`, если в Remnawave `deviceLimit + 1` при действующей награде.
  - **Открытие рулетки.** Выигрыш `DEVICE_SLOT_DAYS` 7 при подписке до +3 дней ставит `rewardDeviceExpireAt = expireAt` подписки.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать. Все места, которые пишут `hwidDeviceLimit` из локального лимита, должны проходить через `remnawaveDeviceLimitFor`. Найти их: `grep -rn "hwidDeviceLimit" src/lib`.
- [ ] **Step 4:** `npx vitest run src/lib/reward-device-slots.test.ts src/lib/bonus-box.test.ts src/lib/device-limit-addon.test.ts src/lib/remnawave-device-sync.test.ts src/lib/subscription-health.test.ts` и тесты `subscription`/`remnawave-local-sync`, если есть, PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: временное устройство из рулетки не смешивается с оплаченным лимитом`

## Task 5: Окончание временного устройства и белых списков из рулетки

**Files:**
- Modify: `src/lib/reward-device-slots.ts`. Функция `reconcileRewardDeviceSlots`.
- Modify: `src/lib/notifications.ts`: `notifyRewardDeviceEnding`, `notifyRewardDeviceEnded`, `notifyWhitelistRewardEnded`.
- Modify: `src/lib/whitelist-addon.ts` (`reconcileExpiredWhitelistAddons`), `scripts/payment-reconciler.ts` (вызов).
- Tests: `src/lib/reward-device-slots.test.ts`, `src/lib/whitelist-addon.test.ts`, `src/lib/notifications*.test.ts`.

**Interfaces:**
- Produces: `reconcileRewardDeviceSlots(options?: { now?: Date; batchSize?: number }): Promise<{ warned: number; ended: number }>`.
- **За 2 дня до конца** (`rewardDeviceExpireAt` в пределах `now..now+48ч`, подписка активна), `notifyRewardDeviceEnding`:
  - `dedupeKey`: `reward-device:ending:<subscriptionId>:<rewardDeviceExpireAt ISO>`;
  - заголовок «Дополнительное устройство — ещё 2 дня»;
  - текст: «Устройство из рулетки работает до <дата>. Оставить его — <цена> до конца подписки.». Если у пользователя локальных устройств (`Device`) больше `deviceLimit`, добавить: «Если не оставить, лишнее устройство отключится.»;
  - цена: `calculateDeviceLimitAddon` для `deviceLimit → deviceLimit + 1` по плану подписки;
  - кнопки: «📱 Оставить устройство» (`avp:devices`); на сайте ссылка на покупку устройств на главной (`home-device-addon`).
- **По окончании** (`rewardDeviceExpireAt <= now`, подписка ещё активна):
  - в Remnawave отправить `hwidDeviceLimit = deviceLimit` (текущий оплаченный, Review Focus 2);
  - обнулить `rewardDeviceSlots` и `rewardDeviceExpireAt`;
  - вызвать `trimUserDevicesToLimit({ localUserId, deviceLimit })`;
  - `notifyRewardDeviceEnded`: `dedupeKey` `reward-device:ended:<subscriptionId>:<ISO>`, заголовок «Дополнительное устройство отключено», текст «Срок устройства из рулетки закончился. Вернуть его можно за <цена> до конца подписки.», те же кнопки.
- **Подписка уже закончилась:** только обнулить поля, без Remnawave и без сообщения (Review Focus 3).
- **Сбой Remnawave:** поля не обнулять, логировать `logError`. Следующий проход повторит.
- **Белые списки из рулетки.** `reconcileExpiredWhitelistAddons`: когда заканчиваются белые списки без оплаты (`whitelistAddonPaymentId` null, награда из рулетки), вызвать `notifyWhitelistRewardEnded`:
  - `dedupeKey` `whitelist-reward:ended:<subscriptionId>:<expireAt ISO>`;
  - заголовок «Белые списки закончились»;
  - текст «Подключить их снова можно в подписке.»;
  - кнопка «🔑 Открыть подписку» (`avp:subscription`), ссылка на сайте `/dashboard?whitelistAddon=renew`.

  Сбой отправки не мешает окончанию.
- **Вызов.** В `scripts/payment-reconciler.ts` добавить `runTask('reward_device_slots.batch_failed', () => reconcileRewardDeviceSlots())` рядом с белыми списками.

- [ ] **Step 1: Падающие тесты:**
  - **За 2 дня до конца.** Срок через 30 ч → одно предупреждение с ценой. Срок через 5 дней → ничего.
  - **Окончание.** Срок прошёл → `updateUser({ hwidDeviceLimit: deviceLimit })`, поля обнулены, `trimUserDevicesToLimit` вызван, сообщение отправлено.
  - **Купили доп во время награды.** `deviceLimit` стал 4 → в Remnawave уходит 4.
  - **Подписка истекла.** Поля обнулены, без `updateUser` и без сообщения.
  - **Сбой `updateUser`.** Поля не тронуты.
  - **Белые списки из рулетки.** Окончание наградных белых списков → `notifyWhitelistRewardEnded`. Оплаченные → нет.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать → **Step 4:** focused-тесты PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: окончание устройства и белых списков из рулетки с предложением купить`

## Task 6: Админка призов — аудитория и стоимость раздачи

**Files:**
- Modify: `src/lib/auth/validation.ts` (схемы приза: `type` с новыми значениями, `audience`), `src/app/api/admin/bonus-box/prizes/**` (сохранение `audience`).
- Modify: `src/components/admin/bonus-box-prize-utils.ts`, `bonus-box-prizes-admin.tsx`: тип, подписи «Скидка на продление, %» / «Срок устройства, дней», поле «Аудитория»: «Все» / «Платящие» / «Без оплаченной подписки».
- Modify: `src/lib/bonus-box-admin.ts`, `src/app/dashboard/admin/bonus-box/page.tsx`: блок стоимости.
- Test: `src/lib/bonus-box-admin.test.ts`, тесты валидации/роутов призов.

**Interfaces:**
- Produces: `getBonusBoxCostByAudience(now?: Date): Promise<Array<{ audience: 'PAYING' | 'NON_PAYING' | 'UNKNOWN'; openings: number; costKopecks: number }>>`.
  - Считает открытия за последние 30 дней по `BonusBoxOpening.audience`; `null` → `UNKNOWN`, это открытия до выката.
  - `costKopecks` = сумма `prize.estimatedCostKopecks`.
  - На странице: «Стоимость раздачи за 30 дней: платящим … · без оплаты … · до разделения …».
- Валидация:
  - `NEXT_PURCHASE_DISCOUNT`: `value` 1..99;
  - `DEVICE_SLOT_DAYS`: `value` 1..30;
  - `audience` по умолчанию `ALL`.

- [ ] **Step 1: Падающие тесты:**
  - **Стоимость по аудиториям.** `getBonusBoxCostByAudience` группирует открытия по аудитории и суммирует стоимость, не берёт старше 30 дней.
  - **Создание приза.** Валидация принимает `audience: 'PAYING'` и `type: 'DEVICE_SLOT_DAYS'` (value 7). Отклоняет `NEXT_PURCHASE_DISCOUNT` со `value` 100.
  - **Обновление приза.** Роут обновления сохраняет `audience`.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать → **Step 4:** focused-тесты PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: аудитория призов и стоимость раздачи в админке рулетки`

---

### После выката (делает владелец)

- [ ] `npm run prisma:deploy`: две миграции этой ветки (плюс невыкаченные из предыдущих PR).
- [ ] Открыть админку рулетки и проверить раскладку:
  - выключены «14 дней», «30 дней», белые списки 14/30, «Промокод 50%»;
  - появились скидки на продление 10/15/20%, «+1 устройство на 7 дней», «Скидка 15% на покупку».
- [ ] Через 2–4 недели посмотреть «Стоимость раздачи за 30 дней» по аудиториям.
