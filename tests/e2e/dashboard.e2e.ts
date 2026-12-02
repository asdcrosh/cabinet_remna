import { expect, test } from '@playwright/test'
import { expectNoHorizontalOverflow, login } from './helpers'
import { E2E_BONUS_PRIZE_IDS, E2E_USERS } from './test-data'

test('главная показывает подписку и быстрые действия в обеих темах', async ({ page }, testInfo) => {
  await login(page, E2E_USERS.active.email)
  await page.getByRole('button', { name: 'Закрыть уведомление' }).click()

  const overview = page.getByTestId('subscription-overview')
  await expect(overview.getByRole('heading', { name: 'E2E Стандарт' })).toBeVisible()
  await expect(overview.getByRole('link', { name: /Подключить устройство|Управлять подключением/ })).toBeVisible()
  const actions = page.getByRole('region', { name: 'Быстрые действия' })
  await expect(actions.getByRole('link', { name: /Подключить VPN/ })).toHaveAttribute('href', '/dashboard/subscription')
  await expect(actions.getByRole('link', { name: /Подписка и оплата/ })).toHaveAttribute('href', '/dashboard/billing')
  await expect(actions.getByRole('link', { name: /Нужна помощь/ })).toHaveAttribute('href', '/dashboard/support')

  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => document.documentElement.classList.toggle('dark', value === 'dark'), theme)
    await expectNoHorizontalOverflow(page)
    await page.screenshot({ path: testInfo.outputPath(`home-${theme}.png`), fullPage: true, animations: 'disabled' })
  }
  await actions.getByRole('link', { name: /Подключить VPN/ }).click()
  await expect(page).toHaveURL(/\/dashboard\/subscription(?:\?|$)/)
})

test('главная без подписки предлагает выбрать тариф', async ({ page }) => {
  await login(page, E2E_USERS.basic.email)
  await expect(page.getByTestId('subscription-overview')).toHaveCount(0)
  const actions = page.getByRole('region', { name: 'Быстрые действия' })
  await actions.getByRole('link', { name: /Выбрать подписку/ }).click()
  await expect(page).toHaveURL(/\/dashboard\/plans(?:\?|$)/)
  await expect(page.getByRole('heading', { name: 'Тарифы' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('истёкшая подписка не показывает отрицательные дни', async ({ page }) => {
  await login(page, E2E_USERS.expired.email)

  const subscriptionOverview = page.getByTestId('subscription-overview')
  await expect(subscriptionOverview.getByRole('heading', { name: 'E2E Стандарт' })).toBeVisible()
  await expect(subscriptionOverview.getByText('-2 дн.', { exact: true })).toHaveCount(0)
  await expect(subscriptionOverview.getByText('Истекла', { exact: true }).first()).toBeVisible()

  await expect(subscriptionOverview.getByText('Осталось', { exact: true })).toBeVisible()
  await expect(subscriptionOverview.getByRole('link', { name: 'Возобновить доступ' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('мобильная навигация переносит второстепенные разделы вниз', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'Проверка предназначена для mobile viewport')
  await login(page, E2E_USERS.basic.email)

  await expect(page.locator('.dashboard-topbar')).toBeHidden()
  const navigation = page.getByRole('navigation', { name: 'Основная мобильная навигация' })
  await expect(navigation).toBeVisible()
  await expect(navigation.getByRole('link')).toHaveCount(4)
  await expect(navigation.getByRole('link', { name: 'Главная' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'VPN' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Тариф' })).toBeVisible()
  await expect(navigation.getByRole('link', { name: 'Помощь' })).toBeVisible()
  await navigation.getByRole('button', { name: 'Открыть ещё разделы' }).click()

  const moreMenu = page.getByRole('dialog', { name: 'Ещё' })
  await expect(moreMenu.getByRole('link', { name: 'Уведомления' })).toBeVisible()
  await expect(moreMenu.getByRole('link', { name: 'Бонусы' })).toBeVisible()
  await expect(moreMenu.getByRole('link', { name: 'Настройки' })).toBeVisible()
  await expect(moreMenu.getByRole('link', { name: 'Админка', exact: true })).toHaveCount(0)
  await moreMenu.getByRole('link', { name: 'Настройки' }).click()

  await expect(page).toHaveURL(/\/dashboard\/settings(?:\?|$)/)
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  await expect(page.locator('#profile-name')).toBeEnabled()
  const welcomeToast = page.getByRole('button', { name: 'Закрыть уведомление' })
  if (await welcomeToast.isVisible()) await welcomeToast.click()
  const settingsTabs = page.getByRole('tablist', { name: 'Разделы настроек' })
  await expect(settingsTabs.getByRole('tab')).toHaveCount(5)
  await expect(settingsTabs.getByRole('tab', { name: 'Профиль' })).toBeVisible()
  await settingsTabs.getByRole('tab', { name: 'Безопасность' }).click()
  await expect(page.getByRole('heading', { name: 'Сеансы аккаунта' })).toBeVisible()
  await settingsTabs.getByRole('tab', { name: 'Telegram' }).click()
  await expect(page.getByRole('heading', { name: 'Telegram' }).first()).toBeVisible()
  await settingsTabs.getByRole('tab', { name: 'Уведомления' }).click()
  await expect(page.getByText('Колокольчик и история событий')).toBeVisible()
  await settingsTabs.getByRole('tab', { name: 'Данные' }).click()
  await expect(page.getByRole('heading', { name: 'Документы' })).toBeVisible()
  expect(await settingsTabs.locator('..').evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await expectNoHorizontalOverflow(page)

  await settingsTabs.getByRole('tab', { name: 'Безопасность' }).click()
  await page.getByRole('button', { name: 'Выйти', exact: true }).click()
  await expect(page).toHaveURL(/\/login(?:\?|$)/)
})

test('свайп переключает основные разделы кабинета', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'Проверка предназначена для mobile viewport')
  await login(page, E2E_USERS.basic.email)

  await page.locator('#dashboard-content').evaluate((content) => {
    const makeTouch = (x: number) => new Touch({
      identifier: 1,
      target: content,
      clientX: x,
      clientY: 240,
      screenX: x,
      screenY: 240,
      pageX: x,
      pageY: 240,
      radiusX: 2,
      radiusY: 2,
      force: 1,
    })
    const start = makeTouch(320)
    const end = makeTouch(90)
    content.dispatchEvent(new TouchEvent('touchstart', {
      bubbles: true,
      cancelable: true,
      touches: [start],
      targetTouches: [start],
      changedTouches: [start],
    }))
    content.dispatchEvent(new TouchEvent('touchend', {
      bubbles: true,
      cancelable: true,
      touches: [],
      targetTouches: [],
      changedTouches: [end],
    }))
  })

  await expect(page).toHaveURL(/\/dashboard\/subscription(?:\?|$)/)
  await expect(page.getByRole('heading', { name: 'Подписки пока нет' })).toBeVisible()
})

test('мобильный выбор тарифа открывает оплату отдельным окном', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'Проверка предназначена для mobile viewport')
  await login(page, E2E_USERS.basic.email)
  await page.goto('/dashboard/plans')

  await expect(page.getByRole('heading', { name: 'Тарифы' })).toBeVisible()
  const catalog = page.getByRole('region', { name: 'Выбор тарифа' })
  const period = catalog.locator('article').filter({ hasText: 'E2E Стандарт' }).first()
  await period.scrollIntoViewIfNeeded()
  await expect(period.getByText('7 дней', { exact: false })).toBeVisible()
  await period.getByRole('button', { name: 'Выбрать', exact: true }).click()

  const checkout = page.getByRole('dialog', { name: 'Оформление подписки' })
  await expect(checkout).toBeVisible()
  await expect(checkout.getByRole('heading', { name: 'E2E Стандарт' })).toBeVisible()
  const deviceSelector = checkout.getByRole('region', { name: 'Количество устройств' })
  const deviceLimit = deviceSelector.getByRole('spinbutton', { name: 'Количество устройств, от 5 до 20' })
  await expect(deviceLimit).toHaveValue('5')
  await expect(checkout.getByText('Включено 5, далее +100 ₽ за устройство на весь срок')).toBeVisible()
  await deviceLimit.fill('8')
  await deviceLimit.press('Enter')
  await expect(deviceLimit).toHaveValue('8')
  await expect(checkout.getByText('130 ₽ + 300 ₽ за 3 доп.')).toBeVisible()
  await expect(deviceSelector.getByText('430 ₽', { exact: true })).toBeVisible()
  const paymentProviders = checkout.getByRole('radiogroup', { name: 'Способ оплаты' })
  await expect(paymentProviders.getByRole('radio', { name: 'ЮKassa' })).toBeVisible()
  await expect(paymentProviders.getByRole('radio', { name: 'PayAnyWay' })).toBeVisible()
  await paymentProviders.getByRole('radio', { name: 'PayAnyWay' }).click()
  await expect(paymentProviders.getByRole('radio', { name: 'PayAnyWay' })).toHaveAttribute('aria-checked', 'true')
  await expect(checkout.getByRole('button', { name: /^Оплатить с автопродлением/ })).toHaveCount(0)
  const payButton = checkout.getByRole('button', { name: /^Оплатить(?! с автопродлением| один раз)/ })
  await expect(payButton).toBeVisible()
  const payButtonBox = await payButton.boundingBox()
  expect(payButtonBox).not.toBeNull()
  expect(payButtonBox!.y + payButtonBox!.height).toBeLessThanOrEqual(page.viewportSize()!.height)
  await expectNoHorizontalOverflow(page)
})

test('истёкшее подключение показывает только продление', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'Проверка предназначена для mobile viewport')
  await login(page, E2E_USERS.expired.email)
  await page.goto('/dashboard/subscription')

  await expect(page.getByRole('heading', { name: 'Подключение' })).toBeVisible()
  await expect(page.locator('h2:visible', { hasText: 'Подписка истекла' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Продлить' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'HAPP', exact: true })).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test('Rabbit Hole импортирует подписку через Telegram и доступен только на поддерживаемых системах', async ({ page }, testInfo) => {
  // Telegram подставляем после входа: на странице входа initData запускает вход
  // через Mini App, а в CI нет TELEGRAM_BOT_TOKEN — обычный вход тогда не проходит.
  await login(page, E2E_USERS.active.email)
  await page.addInitScript(() => {
    Object.assign(window, { Telegram: { WebApp: {
      initData: 'test',
      openLink: (url: string) => Reflect.set(window, '__openedAppUrl', url),
    } } })
  })
  await page.goto('/dashboard/subscription')
  const device = page.getByLabel('Система этого устройства')
  await expect(device).toBeEnabled()
  for (const platform of ['ios', 'macos']) {
    await device.selectOption(platform)
    await expect(page.getByRole('heading', { name: 'Установите Rabbit Hole' })).toBeVisible()
    await expect(page.getByRole('link', { name: /Установить (INCY|HAPP)/ })).toHaveCount(0)
    await expect(page.getByRole('radio', { name: /INCY|HAPP/ })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Установить Rabbit Hole', exact: true })).toHaveAttribute('href', 'https://apps.apple.com/app/rabbithole-vpn-client/id6683309629')
    await expectNoHorizontalOverflow(page)
  }
  await page.screenshot({ path: testInfo.outputPath('rabbit-hole.png'), fullPage: true })
  await page.getByRole('button', { name: 'Уже установлено' }).click()
  await page.getByRole('button', { name: 'Добавить в Rabbit Hole', exact: true }).click()
  const bridge = new URL(await page.evaluate(() => Reflect.get(window, '__openedAppUrl')))
  expect(bridge.pathname).toBe('/open-app')
  expect(bridge.searchParams.get('app')).toBe('Rabbit Hole')
  expect(bridge.searchParams.get('url')).toMatch(/^rabbithole:\/\/add\/https?:\/\//)
  await expect(page.getByText('VPN работает', { exact: true })).toHaveCount(0)
  for (const platform of ['android', 'windows', 'desktop']) {
    await device.selectOption(platform)
    await expect(page.getByRole('radio', { name: /Rabbit Hole/ })).toHaveCount(0)
  }
})

test('активное подключение показывает установку даже при наличии другого устройства', async ({ page }, testInfo) => {
  await login(page, E2E_USERS.active.email)
  await page.goto('/dashboard/subscription')
  const connection = page.getByRole('region', { name: /Установите/ })
  await expect(page.getByLabel('Система этого устройства')).toBeEnabled()
  await expect(page.getByRole('heading', { name: /Установите/ })).toBeVisible()
  const welcomeToast = page.getByRole('button', { name: 'Закрыть уведомление' })
  if (await welcomeToast.isVisible()) await welcomeToast.click()
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: testInfo.outputPath('connection.png'), fullPage: true, caret: 'initial' })
  await connection.getByRole('button', { name: 'Уже установлено' }).click()
  await expect(page.getByRole('button', { name: /^Добавить в/ })).toBeVisible()
  await page.getByText('Не получается?', { exact: true }).click()
  await page.getByRole('button', { name: 'Подписка добавлена вручную' }).click()
  await expect(page.getByRole('button', { name: 'Вернуться к добавлению' })).toBeVisible()
  await expect(page.getByText('VPN работает', { exact: true })).toHaveCount(0)
  await page.getByLabel('Система этого устройства').selectOption('ios')
  await expect(page.getByRole('heading', { name: /Установите/ })).toBeVisible()
  await page.getByText('Срок доступа и трафик', { exact: true }).click()
  await expect(page.getByTestId('subscription-access').getByRole('heading', { name: 'Подписка активна' })).toBeVisible()
  await page.getByText('Как подключить другое устройство', { exact: true }).click()
  await expect(page.getByText(/войдите в тот же аккаунт/)).toBeVisible()
  await page.getByRole('link', { name: 'Мои устройства' }).click()
  await expect(page.getByRole('heading', { name: 'Устройства', level: 1 })).toBeVisible()
  await expect(page.getByText(/Pixel 8/).first()).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('подписка и оплата объединяет цену продления и управление картой', async ({ page }, testInfo) => {
  await login(page, E2E_USERS.active.email)
  await page.goto('/dashboard/billing')
  const overview = page.getByTestId('billing-overview')
  await expect(overview.getByRole('heading', { name: 'E2E Стандарт' })).toBeVisible()
  await expect(overview.getByText('130 ₽ за 7 дн.', { exact: true })).toBeVisible()
  const autoRenewal = page.getByRole('region', { name: 'Автопродление' })
  await expect(autoRenewal.getByText('Работает', { exact: true })).toBeVisible()
  await expect(autoRenewal.getByText('130 ₽ · 7 дн.', { exact: true })).toBeVisible()
  await expect(autoRenewal.getByText('VISA •••• 4567', { exact: true })).toBeVisible()
  await autoRenewal.getByRole('button', { name: 'Отключить и отвязать карту' }).click()
  const cancelDialog = page.getByRole('dialog', { name: 'Отвязать карту' })
  await expect(cancelDialog.getByText('VISA •••• 4567')).toBeVisible()
  await expect(cancelDialog.getByText(/Карта будет отвязана от аккаунта/)).toBeVisible()
  await expect(cancelDialog.getByText(/Доступ сохранится до/)).toBeVisible()
  await cancelDialog.getByRole('button', { name: 'Оставить включённым' }).click()
  const welcomeToast = page.getByRole('button', { name: 'Закрыть уведомление' })
  if (await welcomeToast.isVisible()) await welcomeToast.click()
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => document.documentElement.classList.toggle('dark', value === 'dark'), theme)
    await expectNoHorizontalOverflow(page)
    await page.screenshot({ path: testInfo.outputPath(`billing-${theme}.png`), fullPage: true, caret: 'initial' })
  }
  await overview.getByRole('link', { name: 'Подключить VPN' }).click()
  await expect(page.getByLabel('Система этого устройства')).toBeEnabled()
})

test('старый платёж проверяется без повторной оплаты, ошибка позволяет повторить проверку', async ({ page }) => {
  await login(page, E2E_USERS.active.email)
  await page.goto('/dashboard/billing')
  const payment = page.locator('article').filter({ hasText: 'Не завершён' })
  await expect(payment.getByRole('link', { name: 'Продолжить оплату' })).toHaveCount(0)
  await payment.getByText('Номер платежа', { exact: true }).click()
  await expect(payment.getByText('e2e-stale-payment', { exact: true })).toBeVisible()
  let checks = 0
  await page.route('**/api/payment/status', async (route) => {
    checks += 1
    if (checks === 1) await route.fulfill({ status: 503, json: { error: 'Проверка временно недоступна' } })
    else await route.fulfill({ json: { status: 'canceled' } })
  })
  await payment.getByRole('link', { name: 'Проверить статус', exact: true }).click()
  const banner = page.locator('#payment-status')
  await banner.getByRole('button', { name: 'Проверить сейчас' }).click()
  await expect(banner.getByRole('button', { name: 'Проверить сейчас' })).toBeEnabled()
  await banner.getByRole('button', { name: 'Проверить сейчас' }).click()
  await expect(banner.getByRole('link', { name: 'Выбрать тариф' })).toBeVisible()
  expect(checks).toBe(2)
  await expectNoHorizontalOverflow(page)
})

test('рулетка отправляет только один запрос и показывает результат', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await login(page, E2E_USERS.active.email)

  let openRequests = 0
  const prize = {
    id: E2E_BONUS_PRIZE_IDS.epic,
    title: 'E2E скидка 25%',
    description: 'Проверка редкого исхода',
    type: 'PROMO_CODE_PERCENT',
    value: 25,
    weight: 20,
    rarity: 'EPIC',
    chance: 0.2,
  }
  const commonPrize = {
    id: E2E_BONUS_PRIZE_IDS.common,
    title: 'E2E ещё один ход',
    description: 'Проверка обычного исхода',
    type: 'BONUS_ATTEMPTS',
    value: 1,
    weight: 80,
    rarity: 'COMMON',
    chance: 0.8,
  }

  await page.route('**/api/bonus-box', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue()
      return
    }
    openRequests += 1
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 'e2e-opening-result',
        prize,
        reel: [commonPrize, prize],
        winningIndex: 1,
        stopOffsetRatio: 0.5,
        promoCode: 'E2EPROMO25',
        promoCodeExpiresAt: '2099-12-31T00:00:00.000Z',
        remainingAttempts: 2,
        remoteSynced: true,
      }),
    })
  })

  await page.goto('/dashboard/bonus-box')
  const hub = page.getByRole('button', { name: /Получить подарок/ })
  await hub.click({ clickCount: 2 })

  await expect(page.getByRole('status').filter({ hasText: 'E2E скидка 25%' })).toBeVisible()
  expect(openRequests).toBe(1)
  await expectNoHorizontalOverflow(page)
})

test('рулетка сохраняет ограничение после обновления страницы', async ({ page }) => {
  await login(page, E2E_USERS.active.email)
  await page.route('**/api/bonus-box', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue()
      return
    }
    await route.fulfill({
      status: 429,
      headers: { 'Retry-After': '1' },
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Слишком много открытий. Попробуйте позже.', retryAfter: 1 }),
    })
  })

  await page.goto('/dashboard/bonus-box')
  await page.getByRole('button', { name: /Получить подарок/ }).click()

  const cooldown = page.getByRole('status').filter({ hasText: 'Следующий запуск через' })
  await expect(cooldown).toContainText(/0:59|1:00/)
  await expect(page.getByRole('button', { name: /Повтор через/ })).toBeDisabled()

  await page.reload()

  await expect(page.getByRole('status').filter({ hasText: 'Следующий запуск через' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Повтор через/ })).toBeDisabled()
  await page.evaluate((key) => window.localStorage.removeItem(key), 'bonus-roulette-cooldown-until:v1')
})

test('администратор видит карту вероятностей призов', async ({ page }) => {
  await login(page, E2E_USERS.admin.email)
  await page.goto('/dashboard/admin/bonus-box')
  await page.getByRole('tab', { name: 'Призы и история' }).click()

  const board = page.getByTestId('bonus-probability-board')
  await expect(board.getByRole('heading', { name: 'Карта выпадения' })).toBeVisible()
  await expect(board.getByText('E2E скидка 25%')).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('админская навигация не смешивается с личным кабинетом', async ({ page }, testInfo) => {
  await login(page, E2E_USERS.admin.email)

  if (testInfo.project.name === 'mobile-chromium') {
    await expect(page.locator('.dashboard-topbar')).toBeHidden()
    let navigation = page.getByRole('navigation', { name: 'Основная мобильная навигация' })
    await navigation.getByRole('button', { name: 'Открыть ещё разделы' }).click()
    const cabinetMoreMenu = page.getByRole('dialog', { name: 'Ещё' })
    await expect(cabinetMoreMenu.getByRole('link', { name: 'Кабинет', exact: true })).toBeVisible()
    await cabinetMoreMenu.getByRole('link', { name: 'Админка', exact: true }).click()

    await expect(page).toHaveURL(/\/dashboard\/admin(?:\?|$)/)
    navigation = page.getByRole('navigation', { name: 'Основная мобильная навигация' })
    await expect(navigation.getByRole('link', { name: 'Обзор' })).toBeVisible()
    await expect(navigation.getByRole('link', { name: 'Пользователи' })).toBeVisible()
    await expect(navigation.getByRole('link', { name: 'Платежи' })).toBeVisible()
    await expect(navigation.getByRole('link', { name: 'Главная' })).toHaveCount(0)
    await navigation.getByRole('button', { name: 'Открыть ещё разделы' }).click()
    const adminMoreMenu = page.getByRole('dialog', { name: 'Разделы админки' })
    await expect(adminMoreMenu.getByRole('link', { name: 'Кабинет', exact: true })).toBeVisible()
    await expect(adminMoreMenu.getByRole('link', { name: 'Админка', exact: true })).toBeVisible()
  } else {
    await page.goto('/dashboard/admin')
    const sidebar = page.locator('.dashboard-sidebar')
    await expect(sidebar.getByRole('link', { name: 'Кабинет', exact: true })).toBeVisible()
    await expect(sidebar.getByRole('link', { name: 'Админка', exact: true })).toBeVisible()
    await expect(sidebar.getByRole('link', { name: 'Главная' })).toHaveCount(0)
  }
})

test('главная админки быстро находит пользователя или платёж', async ({ page }) => {
  await login(page, E2E_USERS.admin.email)
  await page.goto('/dashboard/admin')

  const search = page.getByRole('search', { name: 'Быстрый поиск в админке' })
  await search.getByLabel('Пользователь или платёж').fill(E2E_USERS.basic.email)
  await search.getByRole('radio', { name: 'Платежи' }).click()
  await search.getByRole('button', { name: 'Найти' }).click()

  await expect(page).toHaveURL(new RegExp(`/dashboard/admin/payments\\?q=${encodeURIComponent(E2E_USERS.basic.email)}`))
  await expect(page.getByRole('heading', { level: 1, name: 'Платежи' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('поиск пользователей учитывает Telegram username и ID', async ({ page }) => {
  await login(page, E2E_USERS.admin.email)

  for (const query of [
    E2E_USERS.telegram.telegramUsername,
    `@${E2E_USERS.telegram.telegramUsername}`,
    E2E_USERS.telegram.telegramId.toString(),
  ]) {
    await page.goto(`/dashboard/admin/users?q=${encodeURIComponent(query)}`)
    const user = page.locator('article').filter({ hasText: E2E_USERS.telegram.email })
    await expect(user).toHaveCount(1)
    await expect(user.locator('span:visible').filter({ hasText: `@${E2E_USERS.telegram.telegramUsername}` })).toHaveCount(1)
  }

  await expectNoHorizontalOverflow(page)
})

test('массовая синхронизация показывает один список ошибок', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Сценарий достаточно проверить один раз')
  await login(page, E2E_USERS.admin.email)
  await page.route('**/api/admin/users/*/sync', async (route) => {
    await route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({ error: 'Remnawave временно недоступен' }),
    })
  })
  await page.goto(`/dashboard/admin/users?q=${encodeURIComponent(E2E_USERS.basic.email)}`)

  await page.getByRole('button', { name: /^Синхронизировать \(1\)$/ }).click()
  const confirmation = page.getByRole('dialog', { name: 'Синхронизировать показанных пользователей?' })
  await confirmation.getByRole('button', { name: 'Запустить синхронизацию' }).click()

  const result = page.getByRole('dialog', { name: 'Не все аккаунты синхронизированы' })
  await expect(result).toBeVisible()
  await expect(result.getByText(E2E_USERS.basic.email)).toBeVisible()
  await expect(result.getByRole('button', { name: 'Повторить ошибки' })).toBeVisible()
})

test('массовое начисление прокруток позволяет выбрать получателя и проверить итог', async ({ page }) => {
  await login(page, E2E_USERS.admin.email)
  await page.goto('/dashboard/admin/bonus-box')

  await page.getByRole('tab', { name: 'Призы и история' }).click()
  await page.getByText('Настройки рулетки', { exact: true }).click()

  const grantPanel = page.getByTestId('bonus-attempt-grant-panel')
  await expect(grantPanel).toBeVisible()
  await grantPanel.getByRole('button', { name: /Выбрать/ }).click()
  await grantPanel.getByLabel('Найти пользователя').fill(E2E_USERS.basic.email)

  const recipient = grantPanel.getByRole('button', { name: new RegExp(E2E_USERS.basic.email) })
  await expect(recipient).toBeVisible()
  await recipient.click()
  await grantPanel.getByRole('button', { name: '3', exact: true }).click()
  await expect(grantPanel.getByLabel('Количество прокруток каждому')).toHaveValue('3')
  await grantPanel.getByRole('button', { name: 'Начислить', exact: true }).click()

  const confirmation = page.getByRole('dialog', { name: 'Подтвердить начисление' })
  await expect(confirmation).toBeVisible()
  await expect(confirmation.getByText('Получателей')).toBeVisible()
  await expect(confirmation.getByText('Всего прокруток')).toBeVisible()
  await confirmation.getByRole('button', { name: 'Отмена' }).click()
  await expectNoHorizontalOverflow(page)
})

test('настройки рефералов задают условие и награды обеим сторонам', async ({ page }) => {
  await login(page, E2E_USERS.admin.email)
  await page.goto('/dashboard/admin/referrals')

  await expect(page.getByRole('heading', { name: 'Реферальная программа' })).toBeVisible()
  const panel = page.getByTestId('referral-settings')
  const trigger = panel.getByRole('radiogroup', { name: 'Момент начисления' })
  await expect(trigger.getByRole('radio')).toHaveCount(2)
  const registrationTrigger = trigger.getByRole('radio', { name: /После регистрации/ })
  const minimumPayment = panel.getByLabel('Минимальная сумма первой оплаты')
  await registrationTrigger.click()
  await expect(registrationTrigger).toBeChecked()
  await expect(minimumPayment).toBeDisabled()

  const promotionEnd = panel.getByLabel('Акция действует до')
  await promotionEnd.evaluate((element) => {
    const input = element as HTMLInputElement
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    if (!valueSetter) throw new Error('Native date input setter is unavailable')
    valueSetter.call(input, '2099-12-31')
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await expect(panel.getByText(/До 31 дек/)).toBeVisible()

  const referrerReward = panel.getByRole('region', { name: 'Пригласившему' })
  const referredReward = panel.getByRole('region', { name: 'Новому пользователю' })
  await referrerReward.getByLabel('Дней подписки').fill('10')
  await referredReward.getByLabel('Прокруток').fill('3')
  await expect(panel.getByRole('button', { name: 'Сохранить условия' })).toBeEnabled()
  await expectNoHorizontalOverflow(page)
})

test('фильтры списков применяются без отдельной кнопки', async ({ page }, testInfo) => {
  await login(page, E2E_USERS.admin.email)
  await page.goto('/dashboard/admin/payments')

  if (testInfo.project.name === 'mobile-chromium') {
    await page.getByRole('button', { name: 'Поиск и фильтры' }).click()
  }
  const filters = page.getByRole('form', { name: 'Фильтры списка' })
  await expect(filters.getByRole('button', { name: /Применить|Найти|Искать/ })).toHaveCount(0)

  await filters.getByLabel('Провайдер').selectOption('PLATEGA')
  await expect(page).toHaveURL(/provider=PLATEGA/)

  await filters.getByLabel('Поиск платежей').fill('e2e')
  await expect(page).toHaveURL(/q=e2e/)
})

test('действия пользователя открывают формы и не закрываются вместе с меню', async ({ page }) => {
  await login(page, E2E_USERS.admin.email)
  await page.goto(`/dashboard/admin/users?q=${encodeURIComponent(E2E_USERS.basic.email)}`)

  const label = `Действия: ${E2E_USERS.basic.email}`
  const userCard = page.locator('article').filter({ hasText: E2E_USERS.basic.email })
  const openUserAction = async (name: string) => {
    await userCard.getByRole('button', { name: label }).click()
    await page.getByRole('dialog', { name: label }).getByRole('button', { name }).click()
  }
  const closeDialog = async (name: string) => {
    const dialog = page.getByRole('dialog', { name })
    await expect(dialog).toBeVisible()
    await dialog.getByRole('button', { name: 'Закрыть' }).click()
  }

  await openUserAction('Открыть пользователя')
  await closeDialog(E2E_USERS.basic.email)
  await openUserAction('Начислить подарок')
  await closeDialog('Начислить открытия')
  await page.route(`**/api/admin/users/${E2E_USERS.basic.id}/plan`, (route) => route.fulfill({
    json: { autoRenewalStatus: 'PAUSED' },
  }))
  await openUserAction('Назначить тариф')
  const planDialog = page.getByRole('dialog', { name: 'Назначить тариф' })
  await planDialog.getByRole('radio', { name: /E2E Стандарт/ }).check()
  const limit = planDialog.getByRole('spinbutton', { name: 'Количество устройств' })
  await expect(limit).toHaveValue('5')
  await limit.fill('8')
  const grantRequest = page.waitForRequest((request) => request.url().endsWith(`/users/${E2E_USERS.basic.id}/plan`))
  await planDialog.getByRole('button', { name: 'Назначить', exact: true }).click()
  expect((await grantRequest).postDataJSON()).toMatchObject({ mode: 'EXTEND', deviceLimit: 8 })
  await expect(planDialog).toBeHidden()
  await expect(page.getByRole('status').filter({ hasText: 'Автопродление на паузе' })).toBeVisible()
  await openUserAction('Редактировать профиль')
  await closeDialog('Профиль пользователя')
})

test('мобильные уведомления доступны через меню «Ещё»', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-chromium', 'Проверка предназначена для mobile viewport')
  await login(page, E2E_USERS.basic.email)

  const navigation = page.getByRole('navigation', { name: 'Основная мобильная навигация' })
  await navigation.getByRole('button', { name: 'Открыть ещё разделы' }).click()
  const moreMenu = page.getByRole('dialog', { name: 'Ещё' })
  await moreMenu.getByRole('link', { name: 'Уведомления' }).click()

  await expect(page).toHaveURL(/\/dashboard\/notifications(?:\?|$)/)
  await expect(page.getByRole('heading', { name: 'Уведомления' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('уведомления объединяются, сортируются по важности и имеют быстрые действия', async ({ page }) => {
  await login(page, E2E_USERS.basic.email)
  await page.goto('/dashboard/notifications')

  await expect(page.getByRole('heading', { name: 'Требуют действия' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Обратите внимание' })).toBeVisible()
  await expect(page.getByText('2 похожих')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Проверить оплату' })).toHaveAttribute('href', '/dashboard/billing')
  await expect(page.getByRole('link', { name: 'Открыть ответ' })).toHaveAttribute('href', '/dashboard/support')

  await page.getByRole('button', { name: /^Новости/ }).click()
  await expect(page.getByText('В разделе «Новости» ничего нет')).toBeVisible()
  await page.getByRole('button', { name: 'Показать все' }).click()
  await expect(page.getByText('2 похожих')).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('настройки и уведомления помещаются на маленьком телефоне и планшете', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Одна проверка охватывает оба дополнительных viewport')
  await login(page, E2E_USERS.basic.email)

  await page.setViewportSize({ width: 320, height: 720 })
  await page.goto('/dashboard/settings?section=notifications')
  await expect(page.getByRole('tab', { name: 'Уведомления' })).toHaveAttribute('aria-selected', 'true')
  await expectNoHorizontalOverflow(page)

  await page.setViewportSize({ width: 820, height: 1024 })
  await page.goto('/dashboard/notifications')
  await expect(page.getByRole('heading', { name: 'Требуют действия' })).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('настройки сохраняют черновик между разделами и предупреждают перед уходом', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Сценарий достаточно проверить один раз')
  await login(page, E2E_USERS.basic.email)
  await page.goto('/dashboard/settings?section=notifications')

  const notificationSwitch = page.getByRole('switch', { name: /в кабинете/i })
  const initialState = await notificationSwitch.isChecked()
  await notificationSwitch.locator('..').click()
  await page.getByRole('tab', { name: 'Безопасность' }).click()
  await expect(page).toHaveURL(/section=security/)
  await page.goBack()
  await expect(page.getByRole('tab', { name: 'Уведомления' })).toHaveAttribute('aria-selected', 'true')
  await expect(notificationSwitch).toHaveJSProperty('checked', !initialState)

  const dialogPromise = page.waitForEvent('dialog')
  const navigationAttempt = page.getByRole('link', { name: 'Главная', exact: true }).first().click()
  const dialog = await dialogPromise
  expect(dialog.message()).toContain('несохранённые изменения')
  await dialog.dismiss()
  await navigationAttempt
  await expect(page).toHaveURL(/\/dashboard\/settings\?section=notifications/)

  await notificationSwitch.locator('..').click()
  await page.getByRole('link', { name: 'Главная', exact: true }).first().click()
  await expect(page).toHaveURL(/\/dashboard(?:\?|$)/)
})

test('настройки уведомлений сохраняются после перезагрузки', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Сценарий достаточно проверить один раз')
  await login(page, E2E_USERS.basic.email)
  await page.goto('/dashboard/settings?section=notifications')

  const notificationSwitch = page.getByRole('switch', { name: /в кабинете/i })
  const initialState = await notificationSwitch.isChecked()
  await notificationSwitch.locator('..').click()
  const saveResponse = page.waitForResponse((response) =>
    response.url().endsWith('/api/notifications/preferences') && response.request().method() === 'PATCH'
  )
  await page.getByRole('button', { name: 'Сохранить изменения' }).click()
  await expect((await saveResponse).ok()).toBe(true)
  await page.reload()
  await expect(page.getByRole('switch', { name: /в кабинете/i })).toHaveJSProperty('checked', !initialState)

  await notificationSwitch.locator('..').click()
  const restoreResponse = page.waitForResponse((response) =>
    response.url().endsWith('/api/notifications/preferences') && response.request().method() === 'PATCH'
  )
  await page.getByRole('button', { name: 'Сохранить изменения' }).click()
  await expect((await restoreResponse).ok()).toBe(true)
})

test('каталог тарифов использует компактные строки с понятными действиями', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Проверка предназначена для desktop viewport')
  await login(page, E2E_USERS.admin.email)
  await page.goto('/dashboard/admin/plans')

  await expect(page.getByRole('heading', { name: 'Тарифы' })).toBeVisible()
  const grid = page.getByTestId('admin-plan-grid')
  const card = page.getByTestId('admin-plan-card').filter({ hasText: 'E2E Стандарт' })
  await expect(card).toHaveCount(1)
  const actionsTrigger = card.getByRole('button', { name: 'Действия: E2E Стандарт' })
  await actionsTrigger.click()
  await expect(actionsTrigger).toHaveAttribute('aria-expanded', 'true')
  const actions = page.getByRole('dialog', { name: 'Действия: E2E Стандарт' })
  await expect(actions).toBeVisible()
  await actions.getByRole('button', { name: 'Изменить тариф E2E Стандарт' }).click()
  const editor = page.getByRole('dialog', { name: /Редактировать «E2E Стандарт»/ })
  await expect(editor).toBeVisible()
  await expect(editor.getByRole('spinbutton', { name: 'Включено устройств' })).toHaveValue('5')
  await expect(editor.getByRole('spinbutton', { name: 'Максимум устройств' })).toHaveValue('20')
  await expect(editor.getByRole('spinbutton', { name: 'Доплата за устройство, ₽' })).toHaveValue('100')
  await editor.getByText('Разрешить покупку дополнения', { exact: true }).click()

  const editorFooter = editor.getByTestId('admin-modal-footer')
  await expect(editorFooter).toBeVisible()
  expect(await editor.evaluate((element) => element.scrollTop)).toBe(0)
  const [editorBox, footerBox] = await Promise.all([editor.boundingBox(), editorFooter.boundingBox()])
  expect(editorBox).not.toBeNull()
  expect(footerBox).not.toBeNull()
  expect(Math.abs(footerBox!.y + footerBox!.height - (editorBox!.y + editorBox!.height))).toBeLessThanOrEqual(2)
  await editor.getByRole('button', { name: 'Закрыть' }).click()

  let toggleIsActive: boolean | undefined
  await page.route(/\/api\/admin\/plans\/[^/]+$/, async (route) => {
    if (route.request().method() !== 'PATCH') {
      await route.continue()
      return
    }
    toggleIsActive = (route.request().postDataJSON() as { isActive?: boolean }).isActive
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' })
  })
  await card.getByRole('button', { name: 'Действия: E2E Стандарт' }).click()
  await actions.getByRole('button', { name: 'Скрыть тариф E2E Стандарт' }).click()
  await expect.poll(() => toggleIsActive).toBe(false)

  const lastCard = page.getByTestId('admin-plan-card').last()
  await lastCard.scrollIntoViewIfNeeded()
  await lastCard.getByRole('button', { name: /^Действия:/ }).click()
  const lastMenu = page.getByRole('dialog', { name: /^Действия:/ })
  await expect(lastMenu).toBeVisible()
  const menuBox = await lastMenu.boundingBox()
  expect(menuBox).not.toBeNull()
  expect(menuBox!.y).toBeGreaterThanOrEqual(8)
  expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(page.viewportSize()!.height - 8)
  await page.keyboard.press('Escape')

  const [gridBox, cardBox] = await Promise.all([grid.boundingBox(), card.boundingBox()])
  expect(gridBox).not.toBeNull()
  expect(cardBox).not.toBeNull()
  expect(cardBox!.width).toBeGreaterThan(gridBox!.width * 0.9)
  expect(cardBox!.height).toBeLessThan(240)
  await expectNoHorizontalOverflow(page)
})

test('фильтры промокодов помещаются без скрытой прокрутки', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-chromium', 'Проверка предназначена для desktop viewport')
  await login(page, E2E_USERS.admin.email)
  await page.goto('/dashboard/admin/promo-codes')

  await expect(page.getByRole('heading', { level: 1, name: 'Промокоды' })).toBeVisible()
  const statusFilter = page.getByTestId('promo-status-filter')
  const originFilter = page.getByTestId('promo-origin-filter')
  await expect(statusFilter).toHaveCount(1)
  await expect(originFilter).toHaveCount(1)
  await expect(statusFilter.getByRole('button')).toHaveCount(3)
  await expect(originFilter).toHaveValue('ALL')
  await expect(originFilter.locator('option')).toHaveCount(4)
  expect(await statusFilter.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  expect(await originFilter.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
  await expect(page.getByRole('button', { name: 'Удалить выбранные' })).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
})

test('экраны админки не создают горизонтальную прокрутку', async ({ page }) => {
  await login(page, E2E_USERS.admin.email)

  const screens = [
    ['/dashboard/admin', 'Обзор'],
    ['/dashboard/admin/payments', 'Платежи'],
    ['/dashboard/admin/support', 'Поддержка'],
    ['/dashboard/admin/duplicates', 'Возможные дубли'],
    ['/dashboard/admin/audit', 'История действий'],
    ['/dashboard/admin/recovery', 'Контроль подписок'],
    ['/dashboard/admin/bonus-box', 'Подарки'],
    ['/dashboard/admin/notifications', 'Уведомления'],
    ['/dashboard/admin/broadcasts', 'Рассылки'],
    ['/dashboard/admin/remnashop-sync', 'Remnashop'],
    ['/dashboard/admin/system', 'Настройки'],
  ] as const

  for (const [href, title] of screens) {
    await page.goto(href)
    await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
    await expectNoHorizontalOverflow(page)
  }
})

test('функции кабинета управляются из системного раздела', async ({ page }) => {
  await login(page, E2E_USERS.admin.email)
  await page.goto('/dashboard/admin/system')
  await page.getByRole('tab', { name: 'Функции' }).click()

  const features = page.getByRole('main').getByTestId('feature-settings')
  await expect(features).toBeVisible()
  await expect(features.getByRole('switch')).toHaveCount(5)
  await expect(features.getByText('Рефералы', { exact: true })).toBeVisible()
  await expect(features.getByText('Подарки', { exact: true })).toBeVisible()
  await expect(features.getByText('Поддержка', { exact: true })).toBeVisible()
  await expect(features.getByText('Рассылки', { exact: true })).toBeVisible()
  await expect(features.getByText('Новый дизайн', { exact: true })).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('рассылка собирается в компактном редакторе', async ({ page }) => {
  await login(page, E2E_USERS.admin.email)
  await page.goto('/dashboard/admin/broadcasts')

  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { level: 1, name: 'Рассылки' })).toBeVisible()
  await main.getByLabel('Шаблон').selectOption({ index: 1 })
  await expect(main.getByPlaceholder('Короткое сообщение для пользователя')).not.toHaveValue('')

  await main.getByRole('button', { name: /Аудитория/ }).click()
  await expect(main.getByRole('combobox', { name: /^Аудитория/ })).toBeVisible()
  await main.getByRole('button', { name: 'Посчитать и проверить' }).click()
  await expect(main.getByTestId('broadcast-recipient-total')).toContainText(/Получатели\d+/)
  await expect(main.getByText('Предпросмотр', { exact: true })).toBeVisible()
  await expectNoHorizontalOverflow(page)
})

test('уведомления используют компактные фильтры', async ({ page }) => {
  await login(page, E2E_USERS.admin.email)
  await page.goto('/dashboard/admin/notifications')

  const main = page.getByRole('main')
  await expect(main.getByRole('heading', { level: 1, name: 'Уведомления' })).toBeVisible()
  await main.getByLabel('Тип уведомлений').selectOption('payment')
  await main.getByRole('button', { name: 'Только непрочитанные' }).click()
  await expect(main.getByRole('button', { name: 'Только непрочитанные' })).toHaveAttribute('aria-pressed', 'true')
  await expectNoHorizontalOverflow(page)
})
