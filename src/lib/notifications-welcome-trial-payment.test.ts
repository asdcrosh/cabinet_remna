import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  paymentFindUnique: vi.fn(),
  paymentCount: vi.fn(),
  userFindUnique: vi.fn(),
  createAdminNotification: vi.fn(),
  recordPaymentEvent: vi.fn(),
}))

vi.mock('./prisma', () => ({
  prisma: {
    payment: { findUnique: mocks.paymentFindUnique, count: mocks.paymentCount },
    user: { findUnique: mocks.userFindUnique },
  },
}))
vi.mock('./admin-notifications', () => ({ createAdminNotification: mocks.createAdminNotification }))
vi.mock('./payment-events', () => ({ recordPaymentEvent: mocks.recordPaymentEvent }))
vi.mock('./app-url', () => ({ getAppUrl: () => 'https://cabinet.example.test' }))
vi.mock('./branding', () => ({ getBrandName: () => 'Cabinet' }))
vi.mock('./email-template', () => ({ renderActionEmail: () => '<p>Email</p>' }))
vi.mock('./remnawave', () => ({ remnawave: {} }))

import { notifyPaymentSucceeded } from './notifications'

function trialPayment(promoCodeSnapshot: unknown) {
  return {
    id: 'payment-1',
    userId: 'user-1',
    purchaseType: 'PLAN',
    amountKopecks: 0,
    provider: 'LOCAL',
    providerStatus: 'succeeded',
    externalPaymentId: null,
    promoCodeSnapshot,
    planSnapshot: null,
    deviceLimit: 1,
    createdAt: new Date('2026-12-02T10:00:00.000Z'),
    paidAt: new Date('2026-12-02T10:00:00.000Z'),
    user: { id: 'user-1', name: 'Иван', email: 'user@example.test', telegramUsername: null, remnawaveUsername: null },
    plan: { name: 'Пробный', durationDays: 3, unlimitedDuration: false, trafficLimitGb: null, deviceLimit: 1, unlimitedDevices: false },
    subscription: { startAt: new Date('2026-12-02T10:00:00.000Z'), expireAt: new Date('2026-12-05T10:00:00.000Z'), deviceLimit: 1 },
  }
}

describe('payment success for a welcome trial', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.paymentCount.mockResolvedValue(0)
    mocks.userFindUnique.mockResolvedValue(null)
  })

  it('does not send the user «активирован» — the «VPN готов» notice replaces it; admin still notified', async () => {
    mocks.paymentFindUnique.mockResolvedValue(trialPayment({ type: 'welcome_trial', offerId: 'default', planId: 'plan-1' }))

    await notifyPaymentSucceeded('payment-1')

    expect(mocks.userFindUnique).not.toHaveBeenCalled()
    expect(mocks.createAdminNotification).toHaveBeenCalledWith(expect.objectContaining({
      dedupeKey: 'admin:payment-success:payment-1',
      title: 'Оплата прошла',
    }))
    expect(mocks.recordPaymentEvent).toHaveBeenCalledWith(expect.objectContaining({ stage: 'NOTIFICATION' }))
  })

  it('still notifies the user about other free plans', async () => {
    mocks.paymentFindUnique.mockResolvedValue(trialPayment(null))

    await notifyPaymentSucceeded('payment-1')

    expect(mocks.userFindUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'user-1' } }))
    expect(mocks.createAdminNotification).toHaveBeenCalled()
  })
})
