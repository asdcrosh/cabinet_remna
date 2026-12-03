# Рефералка «месяц за друга» (п. 11) — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** приглашённый по ссылке получает 7 дней пробного и −20% на первую покупку, пригласивший — 30 дней после первой оплаты друга от цены месяца; приглашение предлагается после оплаты, после первого подключения и в меню; в админке видна воронка.

**Architecture:** пригласивший запоминается в `User.referredById` и для новых Telegram-аккаунтов (сейчас — только сайт и Яндекс; в Telegram ссылка `/start ref_КОД` работает лишь для акции «вступи в канал»). Условия для приглашённого — новые поля `ReferralSetting`; пробный выдаёт существующий `grantWelcomeTrial` с увеличенным сроком, скидка — `grantNextPurchaseDiscount`. Награда пригласившему — существующий `referral-rewards.ts` (порог считается по цене до скидок) + сообщение. Переходы по ссылкам пишутся в новую таблицу `ReferralLinkVisit`. Экран «Пригласить друга» в боте и мини-приложении показывает новую программу, ссылку и кнопку «Поделиться».

**Tech Stack:** Next.js 16, TypeScript, Prisma, Vitest (мок prisma).

**Spec:** `docs/superpowers/specs/2026-12-01-revenue-growth-design.md`, раздел «11. Рефералка: месяц за друга», «Общие понятия», «Общие ограничения».

## Global Constraints

- Приглашённым считается только **новый** аккаунт, созданный по ссылке. Существующий пользователь, открывший чужую ссылку, приглашённым не становится. Себя пригласить нельзя.
- Скидка на следующую покупку — одна на пользователя (`grantNextPurchaseDiscount`): новая заменяет текущую, только если больше; просроченная не применяется. Скидки не суммируются.
- Пробный и скидка приглашённого — только если включена функция `referrals` (`isFeatureEnabled('referrals')`) и пробный вообще выдаётся (настройки п. 10).
- Тексты короткие, на «вы». Числа в текстах — из настроек, не из констант.
- Сообщения — через `notifyUser` с `dedupeKey`; Telegram-кнопки — через `telegramBotButtons` (миниапп-бот).
- Одна миграция Prisma — в Task 1; заметка в PR.
- Не входит: денежные выплаты, многоуровневые рефералы, процент с продлений; акция «вступи в канал» (`channel-referrals.ts`) остаётся как есть и работает параллельно.
- Тесты: Vitest рядом с модулями. Полный прогон: `npx vitest run --exclude ".claude/**"`. Перед коммитом — `npm run lint && npm run typecheck`.

## Review Focus

1. Включение «первого подключения» после выката: синхронизация впервые заполнит `vpnFirstConnectedAt` у всех старых клиентов → нельзя разослать всем «Пригласите друга». Приглашение после подключения уходит, только если найденное время первого подключения не старше 48 ч. Тест — Task 6.
2. Друг оплатил месяц со скидкой −20% (400 ₽ → 320 ₽) → пригласивший всё равно получает 30 дней: порог `minimumPaymentKopecks` сравнивается с ценой до скидок (`originalAmountKopecks`, если есть), а не с суммой оплаты. 7‑дневная покупка за 150 ₽ награду не даёт. Тест — Task 4.
3. Пробный приглашённого 7 дней → напоминания п. 10 о конце пробного и скидка после пробного считаются от реального окончания подписки (7 дней), а не от срока пробного тарифа (3 дня). Тест — Task 3.
4. Существующий пользователь или аккаунт, созданный без ссылки, потом открывает `/start ref_КОД` → `referredById` не меняется, переход считается в статистике. Тест — Task 2.
5. Повторная оплата друга и повторное применение награды → одно сообщение пригласившему «Друг оплатил подписку — вам +30 дней». Тест — Task 4.

---

### Task 1: Настройки приглашённого, таблица переходов, админка настроек

**Files:**
- Modify: `prisma/schema.prisma` — `ReferralSetting`: `referredTrialDays Int @default(7)`, `referredDiscountPercent Int @default(20)`, `referredDiscountHoursAfterTrial Int @default(48)`; новая модель `ReferralLinkVisit { id String @id @default(cuid()); referrerId String; channel String; referredUserId String?; createdAt DateTime @default(now()) }` со связью на `User` (onDelete: Cascade) и индексами `[referrerId, createdAt]`, `[createdAt]`
- Create: миграция `prisma/migrations/<ts>_referral_month/` (SQL вручную в стиле соседних)
- Modify: `src/lib/referral-settings.ts` (тип `ReferralSettings`, нормализация, `STANDARD_REFERRAL_SETTINGS` и значения без строки в БД: 7 / 20 / 48), `src/app/api/admin/referrals/settings/route.ts`, `src/components/admin/referral-settings-admin.tsx` (три поля: «Пробный по приглашению, дней», «Скидка приглашённому, %», «Скидка действует после пробного, ч»)
- Test: `src/lib/referral-settings.test.ts`

**Interfaces:**
- Produces: `ReferralSettings.referredTrialDays: number` (1–30), `referredDiscountPercent: number` (0–99, 0 — без скидки), `referredDiscountHoursAfterTrial: number` (1–720); модель `ReferralLinkVisit`.

- [ ] **Step 1: Падающие тесты:** значения по умолчанию 7/20/48 без строки в БД; значение вне диапазона (дни 0 или 31, процент 100, часы 0) → значение по умолчанию, как у соседних полей; сохранение через `updateReferralSettings` пишет три поля.
- [ ] **Step 2:** `npx vitest run src/lib/referral-settings.test.ts` → FAIL.
- [ ] **Step 3: Схема, миграция, настройки, API и форма админки.**
- [ ] **Step 4:** тесты PASS; `npx prisma validate && npx prisma generate`; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: настройки приглашённого и учёт переходов по реферальным ссылкам`

---

### Task 2: Пригласивший для новых Telegram-аккаунтов и учёт переходов

**Files:**
- Create: `src/lib/referral-attribution.ts`, `src/lib/referral-attribution.test.ts`
- Modify: `src/lib/telegram-miniapp-login.ts` (`upsertTelegramUser`: при создании нового пользователя — `referredById`), `src/lib/miniapp/bot.ts` (`/start ref_КОД` — запись перехода для любого пользователя), `src/app/register/page.tsx` или его серверная часть (переход по `?ref=` — запись перехода), `src/lib/auth/password-register.ts` и `src/app/api/auth/yandex/callback/route.ts` (только связать переход с созданным пользователем, если это просто; иначе не трогать)

**Interfaces:**
- Produces:
  - `resolveReferrer(code: unknown, newUser: { id?: string; telegramId?: bigint | null }): Promise<{ id: string; name: string } | null>` — код `^[A-Z0-9]{6,8}$` (после `normalizeReferralCode`), функция `referrals` включена, пользователь с таким `referralCode` есть, это не сам новый пользователь и не тот же Telegram. `name` — `name` → `telegramUsername` → «друг».
  - `recordReferralVisit(input: { code: unknown; channel: 'bot' | 'site'; referredUserId?: string | null }): Promise<void>` — пишет `ReferralLinkVisit`, если код валиден и функция включена; ошибки только логирует (`logWarn`), не бросает.
- `upsertTelegramUser`: новый аккаунт с валидным кодом получает `referredById` в том же `create`. Существующий — не меняется (Review Focus 4). `captureChannelReferral` остаётся как есть.

- [ ] **Step 1: Падающие тесты:** новый Telegram-пользователь с кодом → `referredById` = пригласивший; с собственным кодом / несуществующим / мусором / при выключенной функции → `null`; существующий пользователь с кодом → `referredById` не меняется, переход записан; `recordReferralVisit` при сбое БД не бросает.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать → **Step 4:** `npx vitest run src/lib/referral-attribution.test.ts src/lib/miniapp` PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: приглашение по ссылке в Telegram запоминает пригласившего`

---

### Task 3: 7 дней пробного и −20% приглашённому, экран «Вас пригласил»

**Files:**
- Modify: `src/lib/welcome-trial.ts`, `src/lib/welcome-trial.test.ts`
- Modify (проверить и при необходимости поправить): `src/lib/onboarding-notifications.ts` — конец пробного берётся из `expireAt` подписки, а не из `plan.durationDays` (Review Focus 3)

**Interfaces:**
- Consumes: `getEffectiveReferralSettings()` (Task 1), `grantNextPurchaseDiscount` (`src/lib/user-discounts.ts`), `isFeatureEnabled('referrals')`.
- Produces:
  - `grantWelcomeTrial` для пользователя с `referredById` (функция `referrals` включена): срок = `max(plan.durationDays, settings.referredTrialDays)`; этот срок уходит в `provisionPaymentSubscription` и в результат `{ status: 'granted', durationDays }`. Остальное (проверки, платёж 0 ₽, `promoCodeSnapshot.type = 'welcome_trial'`) — без изменений; в снимок добавить `referred: true`.
  - Сразу после выдачи (статусы `granted` и `provisioning`): `grantNextPurchaseDiscount({ userId, percent: settings.referredDiscountPercent, expiresAt: trialStart + срок + referredDiscountHoursAfterTrial ч })` при `percent > 0`.
  - `referralWelcomeText(input: { referrerName: string; trialDays: number; discountPercent: number }): string` — точный текст: `Вас пригласил ${referrerName}: ${pluralDays(trialDays)} бесплатно и −${discountPercent}% на первую покупку`; без скидки (0%) — без части «и −…%».
  - `grantWelcomeTrialOnLogin` для приглашённого возвращает в `notice` этот текст (вместо обычного «VPN готов…»); письмо/сообщение «VPN готов» (`notifyWelcomeTrialReady`) — с реальным сроком.

- [ ] **Step 1: Падающие тесты:** приглашённый — подписка на 7 дней при тарифе на 3 дня; скидка 20% с `expiresAt` = начало + 7 дн. + 48 ч; `notice` = «Вас пригласил Иван: 7 дней бесплатно и −20% на первую покупку»; не приглашённый — как раньше (3 дня, без скидки, прежний текст); функция `referrals` выключена — как не приглашённый; тест п. 10: напоминание о конце пробного для 7‑дневного пробного не уходит на 3‑й день.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать → **Step 4:** `npx vitest run src/lib/welcome-trial.test.ts src/lib/onboarding-notifications.test.ts` PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: приглашённому 7 дней пробного и скидка на первую покупку`

---

### Task 4: Награда пригласившему от цены месяца и сообщение

**Files:**
- Modify: `src/lib/referral-rewards.ts`, тест `src/lib/referral-rewards.test.ts`
- Modify: `src/lib/referral-overview.ts` (счётчик «оплатили» — тот же порог по цене до скидок)

**Interfaces:**
- Порог: `grantReferralRewardForPayment` сравнивает `minimumPaymentKopecks` с `payment.originalAmountKopecks ?? payment.amountKopecks`; `amountKopecks > 0` по-прежнему обязательно (Review Focus 2).
- Сообщение: когда сторона пригласившего применена (`applyDaysReward`, `side: 'referrer'`, успех) — `notifyUser({ userId: referrerId, type: 'BONUS_GRANTED', dedupeKey: 'referral-reward:<rewardId>', title: 'Друг оплатил подписку — вам +<N дней>', ... })`, `N` — `bonusDays`, склонение `pluralDays`; кнопка в приложении «Подписка» → `/dashboard/subscription`. Ошибка отправки не откатывает начисление (логировать).

- [ ] **Step 1: Падающие тесты:** оплата 320 ₽ при `originalAmountKopecks` 40000 и пороге 40000 → награда создана; оплата 150 ₽ (`originalAmountKopecks` 15000) → `minimum_payment_not_reached`; платёж без `originalAmountKopecks` — сравнение по `amountKopecks`; применение награды → одно сообщение с текстом «Друг оплатил подписку — вам +30 дней»; повторное применение → тот же `dedupeKey`.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать → **Step 4:** PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: 30 дней пригласившему от цены месяца и сообщение о награде`

---

### Task 5: «Пригласить друга» в боте и мини-приложении

**Files:**
- Create: `src/lib/referral-invite.ts`, `src/lib/referral-invite.test.ts`
- Modify: `src/lib/miniapp/bot-screens.ts` (экран `referrals`), `src/lib/miniapp/rich-screens.ts` (экран `referrals`), `src/app/api/miniapp/referrals/route.ts`, `src/components/miniapp/mini-app.tsx` (вкладка «Друзья» и плашка на главной)

**Interfaces:**
- Consumes: `getEffectiveReferralSettings()` (Task 1), `ensureUserReferralCode`, `channelCampaign()`.
- Produces: `getReferralInvite(userId: string): Promise<{ url: string; shareUrl: string; condition: string; invited: number; paid: number; bonusDays: number } | null>` — `null`, если функция `referrals` выключена.
  - `url` = `https://t.me/<бот мини-приложения>?start=ref_<код>` (тот же бот и проверка имени, что сейчас в `api/miniapp/referrals`).
  - `shareUrl` = `https://t.me/share/url?url=<url>&text=<текст>`, текст: `Попробуйте VPN: ${pluralDays(referredTrialDays)} бесплатно и −${referredDiscountPercent}% на первую покупку`.
  - `condition` = `Друг получает ${pluralDays(referredTrialDays)} бесплатно и −${referredDiscountPercent}% на первую покупку, вы — ${pluralDays(referrerBonusDays)} после его первой оплаты.`
  - `invited` — пользователи с `referredById = userId`; `paid` — из них оплатившие от порога (как `referral-overview.ts`); `bonusDays` — сумма `bonusDays` применённых наград пригласившего.
- Бот: экран `referrals` — заголовок «🤝 Пригласите друга — получите месяц», `condition`, таблица «Приглашено / Оплатили / Начислено дней», кнопки «📤 Поделиться» (url-кнопка на `shareUrl`) и «📋 Скопировать ссылку». Блок акции канала показывается ниже, если `channelCampaign()` включена (как сейчас).
- Мини-приложение: вкладка «Друзья» — то же содержимое; «Поделиться» открывает `shareUrl` через `Telegram.WebApp.openTelegramLink`; плашка на главной — «Пригласите друга — получите месяц».

- [ ] **Step 1: Падающие тесты** `referral-invite.test.ts`: точные `url`, `shareUrl` (кодирование), `condition` при 7/20/30; `null` при выключенной функции; счётчики. Тест бота: экран `referrals` содержит кнопку «📤 Поделиться» с `shareUrl`.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать → **Step 4:** `npx vitest run src/lib/referral-invite.test.ts src/lib/miniapp` PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: «Пригласить друга» с готовой ссылкой и кнопкой «Поделиться»`

---

### Task 6: Предложение пригласить после оплаты и после первого подключения

**Files:**
- Modify: `src/lib/notifications.ts` (`notifyPaymentSucceeded`), `src/components/dashboard/payment-success-banner.tsx`, экран успеха в `src/components/miniapp/mini-app.tsx` (параметр `paid`)
- Modify: `src/lib/vpn-connection-sync.ts` (`refreshUserVpnConnection`, `syncVpnConnections`), тесты рядом
- Modify: `src/lib/referral-invite.ts` (функция отправки)

**Interfaces:**
- Consumes: `getReferralInvite` (Task 5).
- Produces: `notifyReferralInviteAfterConnection(userId: string, firstConnectedAt: Date, now?: Date): Promise<void>` — отправляет, только если функция включена, `now - firstConnectedAt ≤ 48 ч` (Review Focus 1) и у пользователя есть оплата > 0 или активная подписка; `dedupeKey: referral-invite:connected:<userId>`; заголовок «VPN работает — пригласите друга», текст = `condition` из Task 5; Telegram-кнопки `📤 Поделиться` (url `shareUrl`) и `🤝 Пригласить друга` (экран `referrals` бота).
- После оплаты: в `notifyPaymentSucceeded` для оплаты тарифа > 0 добавить строку «Пригласите друга — получите <N дней>.» и Telegram-кнопку «🤝 Пригласить друга» (экран `referrals`), если функция включена. На сайте баннер успешной оплаты и в мини-приложении экран успеха — ссылка/кнопка «Пригласить друга» (сайт → `/dashboard/referrals`, мини-приложение → вкладка «Друзья»).
- Вызов: в `vpn-connection-sync.ts` при переходе `vpnFirstConnectedAt` из `null` в значение — `notifyReferralInviteAfterConnection`; сбой не ломает синхронизацию.

- [ ] **Step 1: Падающие тесты:** первое подключение 2 ч назад → одно сообщение; первое подключение 10 дней назад (старый клиент при первой синхронизации) → нет; повтор → тот же `dedupeKey`; функция выключена → нет; сообщение об оплате тарифа содержит кнопку «🤝 Пригласить друга», об оплате 0 ₽ (пробный) — нет.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать → **Step 4:** `npx vitest run src/lib/referral-invite.test.ts src/lib/vpn-connection-sync.test.ts src/lib/notifications.test.ts` PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: предложение пригласить друга после оплаты и первого подключения`

---

### Task 7: Воронка рефералки в админке

**Files:**
- Modify: `src/lib/product-analytics.ts`, `src/lib/product-analytics.test.ts`, `src/app/dashboard/admin/referrals/page.tsx`

**Interfaces:**
- Produces: `getReferralFunnel(since: Date, now?: Date): Promise<{ visits: number; registered: number; trials: number; paid: number; rewards: number; rewardDays: number }>`:
  - `visits` — `ReferralLinkVisit` за период;
  - `registered` — пользователи с `referredById`, созданные за период;
  - `trials` — из них получившие пробный (`trialPlanRedemptions`);
  - `paid` — из них оплатившие тариф от порога (по цене до скидок, как Task 4);
  - `rewards` / `rewardDays` — применённые награды пригласившим за период (`appliedAt`) и сумма их `bonusDays`.
- Блок на странице админки рефералки с выбором периода (7 / 30 / 90 дней, как на странице аналитики): «Перешли по ссылке · Зарегистрировались · Получили пробный · Оплатили · Начислено наград (дней)».

- [ ] **Step 1: Падающий тест** с переходами, приглашёнными (с пробным и без), оплатами выше/ниже порога и наградами внутри/вне периода.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать → **Step 4:** PASS; `npm run typecheck && npm run lint`.
- [ ] **Step 5: Commit** `feat: воронка реферальной программы в админке`

---

### До и после выката (делает владелец)

- [ ] В админке рефералки: «Дней пригласившему» = 30, «Минимальная оплата» = 400 ₽ (`minimumPaymentKopecks` = 40000), условие — первая оплата; проверить «Пробный по приглашению» = 7, скидка 20%, 48 ч.
- [ ] Функция `referrals` включена; приветственный бонус с пробным включён (п. 10).
- [ ] Через 2–3 недели посмотреть воронку в админке рефералки.
