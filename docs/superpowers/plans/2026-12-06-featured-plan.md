# Выделенный тариф 90 дней и цена за месяц — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Цель:** подтолкнуть к более длинному периоду. Выделенный тариф («Доступ 90 дн.») стоит первым после текущего и помечен «Выгодно» на сайте, в мини-приложении и в боте. У каждого периода видна цена за месяц и экономия к месячному тарифу: «333 ₽/мес · −17%».

**Архитектура.**
- **Расчёт и порядок в одном месте.** Новый модуль `src/lib/plan-showcase.ts` с чистыми функциями: цена за месяц, экономия к 30-дневному тарифу той же линейки, текст подсказки и порядок витрины. `buildPlanCatalog` применяет их, поэтому сайт, мини-приложение (через `overview.ts`) и бот получают один и тот же порядок и одни и те же цифры.
- **Каналы только отображают.** Сайт: `mobile-plan-picker.tsx`, `plan-card.tsx`. Мини-приложение: `mini-app.tsx`. Бот: экран `plans` в `rich-screens.ts`.
- **Сам выделенный тариф** отмечается флагом `Plan.isFeatured`, он уже есть в схеме и в админке. Миграции нет.

**Стек:** Next.js 16 (App Router), Prisma/Postgres, Vitest, Telegram-бот (`src/lib/miniapp/*`).

**ТЗ:** `docs/superpowers/specs/2026-12-01-revenue-growth-design.md`, раздел «9. Выделенный тариф на 90 дней» и «Общие ограничения».

## Общие ограничения

- **Цены не меняются.** Меняется только показ.
- **Три канала одинаково.** Сайт (`plan-card.tsx` и витрина `mobile-plan-picker.tsx`), мини-приложение (`mini-app.tsx`), бот (`src/lib/miniapp/*`).
- **Метка — «Выгодно».** Она заменяет «Популярный» везде, где показывается выделенный тариф, включая главную страницу и админку.
- **Порядок витрины:** текущий тариф пользователя (если есть), затем выделенный, затем остальные по `sortOrder`. Если выделенный и есть текущий, он один раз стоит первым.
- **Цена за месяц.**
  - Число месяцев: `max(1, round(durationDays / 30))`. Цена за месяц: `price / месяцев`, округление до целого рубля.
  - Показывается для платных тарифов со сроком от 30 дней. Не показывается для пробных, бессрочных и короче 30 дней.
  - Проверочные числа (прод): 30 дн. 400 ₽ → 400 ₽/мес; 90 дн. 1000 ₽ → 333 ₽/мес; 180 дн. 1900 ₽ → 317 ₽/мес; 365 дн. 3500 ₽ → 292 ₽/мес.
- **Экономия.**
  - Считается к 30-дневному тарифу той же линейки (`remnashopPlanId`; тарифы без него — одна общая линейка). Если 30-дневного нет, опорный — самый короткий платный тариф линейки.
  - `round((1 − месячная / месячная опорного) × 100)`, не меньше 0. Показывается, только если больше 0.
  - Проверочные числа: 90 дн. → −17%, 180 дн. → −21%, 365 дн. → −27%, 30 дн. → без процента.
- **Формат подсказки:** `333 ₽/мес · −17%`, без экономии — `400 ₽/мес`. Знак минуса — `−` (U+2212), как в ТЗ.
- **Тексты короткие, на «вы».**
- **Тесты.**
  - Vitest рядом с модулями. Полный прогон: `npx vitest run --exclude ".claude/**"`. Перед коммитом: `npm run typecheck && npm run lint`.
  - Нельзя запускать dev-сервер, воркеры, e2e, `prisma migrate dev`/`db push`, трогать БД и внешние API: в `.env` боевые секреты.

## Состояние в проде (снято 2026-12-06, только чтение)

- **Линейка «Доступ»** (`remnashopPlanId = 12`, `availability = ALL`): 30 дн. — 400 ₽, 90 дн. — 1000 ₽, 180 дн. — 1900 ₽, 365 дн. — 3500 ₽. Порядок `sortOrder` 1070–1100.
- **Другие тарифы:**
  - пробные «Старт 3 дн.» и «Приглашение от Вики 5 дн.»;
  - закрытые (`ALLOWED`): «Premium 8» 7/30/90 дн. и тестовый «Unlimited» 1 дн. за 1 ₽.
- **Выделенного тарифа нет** (`isFeatured` ни у кого).

## Review Focus

1. **Пользователь с текущим тарифом «Доступ 365 дн.»** Порядок: 365 (текущий), 90 (выделенный), затем остальные. 90 дней не теряет метку «Выгодно» (задача 1).
2. **Закрытая линейка «Premium 8»** у пользователя с доступом. Экономия считается к «Premium 8 30 дн.», а не к «Доступ 30 дн.» и не к «Unlimited 1 дн.» за 1 ₽. У 7-дневного тарифа нет «/мес» (задача 1).
3. **Промокод в боте.** Цена за месяц считается от цены со скидкой, процент экономии периода остаётся прежним (задача 3).
4. **Выделенный тариф недоступен пользователю** (не та аудитория). Порядок без него, никакой пустой метки (задача 1).
5. **Ссылка на конкретный тариф (`?plan=…`) или напоминание с промокодом.** Выбранным и первым остаётся тариф из ссылки, как сейчас (задача 2).

## После выката (делаю я вместе с деплоем)

- В админке тарифов включить «Выгодно» у «Доступ 90 дн.». Это одно действие: флаг `isFeatured`, слот `featuredSlot = 1`.
- Проверить в трёх каналах, что 90 дней стоит первым с меткой, а у периодов видна цена за месяц.

---

### Task 1: Расчёт цены за месяц, экономии и порядок витрины

**Файлы:**
- Создать: `src/lib/plan-showcase.ts`, `src/lib/plan-showcase.test.ts`.
- Изменить: `src/lib/plan-catalog.ts`. Это расчёт `monthlyPrice` и `savingsPercent` около строк 151–158 и 200–206, а также порядок `planViews`.

**Интерфейсы:**
- Создаёт в `src/lib/plan-showcase.ts`. Это листовой модуль: импортирует только `formatPrice` из `@/lib/format`.
  - `type ShowcasePlan = { id: string; priceKopecks: number; durationDays: number; unlimitedDuration: boolean; isPromo: boolean; remnashopPlanId: number | null }`
  - `planMonths(durationDays: number): number`
  - `planMonthlyPriceKopecks(priceKopecks: number, durationDays: number): number` — округлено до целого рубля (кратно 100).
  - `showsMonthlyPrice(plan: Pick<ShowcasePlan, 'priceKopecks' | 'durationDays' | 'unlimitedDuration' | 'isPromo'>): boolean`
  - `planSavingsPercents(plans: ShowcasePlan[]): Map<string, number>` — экономия по линейкам, только для тех, у кого показывается цена за месяц.
  - `formatMonthlyHint(monthlyPriceKopecks: number, savingsPercent: number): string`
  - `orderShowcasePlans<T extends { id: string; current: boolean; popular: boolean }>(plans: T[]): T[]` — стабильный порядок: текущий, выделенный, остальные в исходном порядке.
- Элемент каталога (`PlanCatalogItem`) получает:
  - `monthlyPriceKopecks: number | null`;
  - `monthlyHint: string | null` — `formatMonthlyHint(...)` или `null`, если цена за месяц не показывается.
  - `monthlyPrice` (строка) и `savingsPercent` остаются: их читают `plan-card.tsx` и `/api/mobile/checkout`. `savingsPercent` теперь считается по новым правилам.
- `buildPlanCatalog` возвращает `plans` уже в порядке `orderShowcasePlans`.

- [ ] **Step 1: Написать падающие тесты** `plan-showcase.test.ts`.
  - `planMonthlyPriceKopecks`: (40000, 30) → 40000; (100000, 90) → 33300; (190000, 180) → 31700; (350000, 365) → 29200.
  - `showsMonthlyPrice`: `false` для пробного, бессрочного, 7 дней и цены 0; `true` для 30 дней.
  - `planSavingsPercents` на линейке «Доступ» (`remnashopPlanId: 12`): 30 → 0, 90 → 17, 180 → 21, 365 → 27.
  - Линейки раздельно. «Premium 8» (`remnashopPlanId: 11`: 7 дн. 35000, 30 дн. 110000, 90 дн. 300000) вместе с «Unlimited» (`remnashopPlanId: 4`, 1 дн., 100) и линейкой «Доступ»: у «Premium 8 90 дн.» — 9, у 7 дн. записи нет, у «Unlimited» записи нет.
  - Без 30-дневного в линейке: опорный — самый короткий платный от 30 дней (линейка 90/180 → у 90 дней 0, у 180 дней экономия к 90-дневному).
  - `formatMonthlyHint(33300, 17) === '333 ₽/мес · −17%'`; `formatMonthlyHint(40000, 0) === '400 ₽/мес'`.
  - `orderShowcasePlans`:
    - `[trial, a30, a90★, a180, a365●]` (★ выделенный, ● текущий) → `[a365, a90, trial, a30, a180]`;
    - без текущего → `[a90, trial, a30, a180, a365]`;
    - выделенный и текущий — один тариф → он первый, один раз;
    - без выделенного и текущего → исходный порядок.

- [ ] **Step 2: Запустить тесты и убедиться, что падают.**
  Команда: `npx vitest run src/lib/plan-showcase.test.ts --exclude ".claude/**"`. Ожидается: FAIL, модуля нет.

- [ ] **Step 3: Реализовать модуль и подключить к каталогу.**
  - В `buildPlanCatalog` убрать `referencePlan` и `referenceDailyPrice`.
  - `savingsPercent` брать из `planSavingsPercents(visiblePlans)` (0, если записи нет).
  - `monthlyPriceKopecks` и `monthlyHint` заполнять, если `showsMonthlyPrice`.
  - `monthlyPrice` — `formatPrice(planMonthlyPriceKopecks(...))`.
  - Отсортировать `planViews` через `orderShowcasePlans`.

- [ ] **Step 4: Прогнать тесты и проверки.** Тесты из шага 2 и тесты, которые используют каталог (`npx vitest run src/lib src/app/api/mobile --exclude ".claude/**"`), — PASS. `npm run typecheck && npm run lint` — без ошибок.

- [ ] **Step 5: Коммит.**

```bash
git add src/lib/plan-showcase.ts src/lib/plan-showcase.test.ts src/lib/plan-catalog.ts
git commit -m "feat: цена за месяц, экономия по линейке и порядок витрины тарифов"
```

### Task 2: Сайт — «Выгодно» и цена за месяц

**Файлы:**
- Изменить:
  - `src/components/dashboard/mobile-plan-picker.tsx`: `PlanOptionPrice` и `dailyRateLabel` около строк 206–246, метка в `PlanOptionDetails` около строки 185;
  - `src/components/dashboard/plan-card.tsx`: метка «Популярный» около строки 631, тип пропсов около строки 45;
  - `src/app/page.tsx`: метка «Популярный выбор» около строки 171;
  - `src/components/admin/plans-admin.tsx`: тег около строки 591 и переключатель около строки 872.
- Тест: `src/components/dashboard/mobile-plan-picker.test.tsx` (создать, если нет; по образцу `plan-purchase-outcome.test.tsx`).

**Интерфейсы:**
- Использует из задачи 1 поля каталога `monthlyHint`, `monthlyPriceKopecks`, `savingsPercent`, `popular` и порядок `plans`.

- [ ] **Step 1: Написать падающий тест** витрины.
  - Каталог из трёх тарифов «Доступ», 90 дней выделен: у 90 дней есть метка «Выгодно» и текст «333 ₽/мес · −17%».
  - У 30 дней — «400 ₽/мес».
  - Нет слова «Популярный».

- [ ] **Step 2: Запустить и убедиться, что падает.** Команда: `npx vitest run src/components/dashboard --exclude ".claude/**"`. Ожидается: FAIL.

- [ ] **Step 3: Реализовать.**
  - **Подпись цены в списке.** Подпись под ценой (`<small>`) показывает подсказку о месяце, если тариф её даёт.
    - Без скидки пользователя — `plan.monthlyHint`.
    - Со скидкой пользователя (`discountedPlanPriceKopecks(plan) < plan.priceKopecks`) — `formatMonthlyHint(planMonthlyPriceKopecks(скидочная цена, durationDays), plan.savingsPercent)`.
    - Иначе прежняя подпись `dailyRateLabel`: пробный, бессрочный, короче 30 дней.
  - **Метки.**
    - `PlanPickerBadge` и `plan-card.tsx`: «Популярный» → «Выгодно».
    - Главная: «Популярный выбор» → «Выгодно».
  - **Админка.** Тег «Популярный» → «Выгодно». У переключателя подпись «Выгодно», описание «Метка и первое место в списке тарифов».
  - Порядок на сайте не менять: каталог уже упорядочен, а `featuredId` в витрине (`initialPlanId` → текущий → выделенный) остаётся как есть.

- [ ] **Step 4: Прогнать тесты и проверки.** Тест из шага 2 — PASS. `npm run typecheck && npm run lint` — без ошибок.

- [ ] **Step 5: Коммит.**

```bash
git add src/components/dashboard src/app/page.tsx src/components/admin/plans-admin.tsx
git commit -m "feat: метка «Выгодно» и цена за месяц на сайте"
```

### Task 3: Мини-приложение и бот

**Файлы:**
- Изменить:
  - `src/lib/miniapp/overview.ts`: элементы `plans` около строк 49–55;
  - `src/components/miniapp/mini-app.tsx`: тип тарифа, карточка тарифа около строк 493–500, порядок около строк 433–435;
  - стили мини-приложения: модуль `styles` у `mini-app.tsx`, класс для метки рядом с `currentPlan`;
  - `src/lib/miniapp/rich-screens.ts`: экран `plans` около строк 114–134.
- Тесты: тест экрана `plans` в `src/lib/miniapp/*.test.ts` (рядом с `bot-payment-screen.test.ts` или `miniapp.test.ts`), тест `overview` (если есть).

**Интерфейсы:**
- Использует из задачи 1 порядок каталога, `popular`, `monthlyHint`, `savingsPercent`, `planMonthlyPriceKopecks`, `formatMonthlyHint`, `showsMonthlyPrice`.
- Элемент `overview.plans` получает `popular: boolean`, `monthlyHint: string | null`, `savingsPercent: number`.

- [ ] **Step 1: Написать падающие тесты.**
  - **`overview`:** выделенный тариф приходит с `popular: true` и `monthlyHint: '333 ₽/мес · −17%'`, порядок — как у каталога.
  - **Бот, экран `plans`,** выделен «Доступ 90 дн.»:
    - заголовок тарифа — `💎 Доступ 90 дн. · 🔥 Выгодно`;
    - строка цены — `💰 1 000 ₽ · 333 ₽/мес · −17%` (пробел в «1 000» — тот, что даёт `formatPrice`);
    - у 30 дней — `💰 400 ₽ · 400 ₽/мес`.
  - **Бот с промокодом 20%:** у 90 дней `💰 <s>1 000 ₽</s> <b>800 ₽</b> · 267 ₽/мес · −17%`.
  - **Бот, текущий тариф выделен:** заголовок `✅ Ваш тариф · Доступ 90 дн. · 🔥 Выгодно`.

- [ ] **Step 2: Запустить и убедиться, что падают.** Команда: `npx vitest run src/lib/miniapp --exclude ".claude/**"`. Ожидается: FAIL.

- [ ] **Step 3: Реализовать.**
  - **`overview.ts`:** пробросить три поля.
  - **Бот.**
    - Метка ` · 🔥 Выгодно` идёт в конце заголовка, если `plan.popular`.
    - К строке цены добавляется ` · <подсказка>`:
      - без промокода — `plan.monthlyHint`;
      - с промокодом — `formatMonthlyHint(planMonthlyPriceKopecks(discounted, plan.days), plan.savingsPercent)`, если `showsMonthlyPrice`.
  - **Мини-приложение.**
    - Метка «Выгодно» рядом с «Ваш тариф», в том же стиле, но акцентным цветом.
    - Под ценой (`<strong>`) мелкой строкой `plan.monthlyHint`.
    - Порядок: если тариф из ссылки (`requestedPlanId`), он первый, как сейчас. Иначе — порядок с сервера, без перестановки текущего (каталог уже ставит его первым).

- [ ] **Step 4: Прогнать тесты и проверки.**
  - Тесты из шага 2 — PASS.
  - Полный прогон `npx vitest run --exclude ".claude/**"` — PASS.
  - `npm run typecheck && npm run lint` — без ошибок.

- [ ] **Step 5: Коммит.**

```bash
git add src/lib/miniapp src/components/miniapp
git commit -m "feat: «Выгодно» и цена за месяц в мини-приложении и боте"
```
