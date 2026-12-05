// Zod-схемы для валидации входных данных в API-роутах.
// Проверяем на сервере, не доверяем клиенту.

import { z } from 'zod'
import { AUTO_RENEWAL_CONSENT_VERSION } from '@/lib/auto-renewal-consent'

// PATCH requests must preserve omitted fields instead of applying create defaults.
function partialWithoutDefaults<T extends Record<string, z.ZodType>>(schema: z.ZodObject<T>) {
  const shape = Object.fromEntries(Object.entries(schema.shape).map(([key, field]) => [
    key,
    z.optional(field instanceof z.ZodDefault ? field.removeDefault() : field),
  ])) as { [Key in keyof T]: z.ZodOptional<T[Key]> }
  return z.object(shape)
}

const nameSchema = z
  .string()
  .trim()
  .transform((value) => value.replace(/\s+/g, ' '))
  .refine((value) => value.length === 0 || value.length >= 2, 'Минимум 2 символа')
  .refine((value) => value.length <= 40, 'Максимум 40 символов')
  .refine(
    (value) => value.length === 0 || /^[\p{L}][\p{L}\s.'-]*[\p{L}]$/u.test(value),
    'Только буквы, пробел, дефис, точка и апостроф'
  )
  .refine((value) => !/[-.'\s]{2,}/.test(value), 'Уберите повторяющиеся разделители')

export const newPasswordSchema = z
  .string()
  .min(8, 'Минимум 8 символов')
  .max(128, 'Максимум 128 символов')
  .regex(/[A-Za-z]/, 'Должна быть хотя бы одна латинская буква')
  .regex(/[0-9]/, 'Должна быть хотя бы одна цифра')

export const registerSchema = z.object({
  email: z.string().email('Некорректный email').max(255).toLowerCase().trim(),
  password: newPasswordSchema,
  name: nameSchema.optional(),
  referralCode: z
    .string()
    .trim()
    .min(3)
    .max(32)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional()
    .or(z.literal('')),
  agreeToTerms: z.literal(true, {
    error: 'Нужно согласиться с условиями',
  }),
  agreeToPersonalData: z.literal(true, {
    error: 'Нужно дать согласие на обработку персональных данных',
  }),
  next: z.string().trim().max(512).optional(),
})

export const loginSchema = z.object({
  email: z.string().email().toLowerCase().trim(),
  password: z.string().min(1).max(128),
})

export const telegramMiniAppEmailSchema = z.object({
  email: z.string().email('Некорректный email').max(255).toLowerCase().trim(),
  password: z.string().min(1, 'Введите пароль').max(128, 'Максимум 128 символов'),
  agreeToTerms: z.literal(true, {
    error: 'Нужно согласиться с условиями',
  }),
  agreeToPersonalData: z.literal(true, {
    error: 'Нужно дать согласие на обработку персональных данных',
  }),
})

export const forgotPasswordSchema = z.object({
  email: z.string().email('Некорректный email').toLowerCase().trim(),
  next: z.string().trim().max(512).optional(),
})

export const resendVerificationSchema = registerSchema.pick({ email: true, next: true })

export const resetPasswordSchema = z.object({
  token: z.string().min(16).max(256),
  password: newPasswordSchema,
})

export const changePasswordSchema = z
  .object({
    oldPassword: z.string().min(1).max(128),
    newPassword: z
      .string()
      .min(8)
      .max(128)
      .regex(/[A-Za-z]/)
      .regex(/[0-9]/),
  })
  .strict()

export const createPaymentSchema = z.object({
  planId: z.string().min(1).max(64),
  purchaseType: z.enum(['SUBSCRIPTION', 'WHITELIST_ADDON', 'DEVICE_LIMIT_ADDON']).default('SUBSCRIPTION'),
  deviceLimit: z.coerce.number().int().min(1).max(100).optional(),
  promoCode: z.string().trim().min(1).max(64).optional(),
  provider: z.enum(['YOOKASSA', 'PAYANYWAY', 'PLATEGA', 'TELEGRAM_STARS']).default('YOOKASSA'),
  idempotencyKey: z.string().uuid(),
  autoRenewalConsent: z.boolean().optional().default(false),
  autoRenewalConsentVersion: z.string().max(100).optional(),
  // Клиент нажал «Оплатить один раз», когда рядом была кнопка с автопродлением: карту не сохраняем.
  oneTimeChoice: z.boolean().optional().default(false),
  whitelistAddon: z.boolean().optional().default(false),
  // Только приложение StealthNet: ключ телефона для пробного периода (см. mobile-trial.ts).
  deviceKey: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).superRefine((value, context) => {
  if (value.purchaseType !== 'SUBSCRIPTION') {
    if (value.promoCode || value.autoRenewalConsent || value.whitelistAddon) {
      context.addIssue({
        code: 'custom',
        path: ['purchaseType'],
        message: 'Промокоды и автопродление для дополнений недоступны',
      })
    }
    return
  }
  if (!value.autoRenewalConsent) return
  if (value.autoRenewalConsentVersion !== AUTO_RENEWAL_CONSENT_VERSION) {
    context.addIssue({
      code: 'custom',
      path: ['autoRenewalConsentVersion'],
      message: 'Подтвердите актуальные условия автопродления',
    })
  }
})

export const validatePromoCodeSchema = z.object({
  planId: z.string().min(1).max(64),
  deviceLimit: z.coerce.number().int().min(1).max(100).optional(),
  promoCode: z.string().trim().min(1).max(64),
})

const adminPromoCodeBaseSchema = z.object({
  code: z
    .string()
    .trim()
    .min(3, 'Минимум 3 символа')
    .max(32, 'Максимум 32 символа')
    .regex(/^[A-Za-z0-9_-]+$/, 'Только латиница, цифры, дефис и подчёркивание'),
  discountPercent: z.coerce.number().int().min(1).max(99),
  audience: z.enum(['ALL', 'NEW_USERS', 'NO_ACTIVE_SUBSCRIPTION', 'PERSONAL']).default('ALL'),
  purchaseScope: z.enum(['ANY', 'RENEWAL_ONLY']).default('ANY'),
  allowedEmails: z.array(z.string().trim().email()).max(10_000).default([]),
  isActive: z.boolean().default(true),
  startsAt: z.string().datetime().optional().nullable(),
  expiresAt: z.string().datetime().optional().nullable(),
  maxUses: z.coerce.number().int().min(1).optional().nullable(),
  maxUsesPerUser: z.coerce.number().int().min(1).default(1),
  planIds: z.array(z.string().min(1).max(64)).default([]),
})

function startsBeforeExpires(value: { startsAt?: string | null; expiresAt?: string | null }) {
  if (!value.startsAt || !value.expiresAt) return true
  return new Date(value.startsAt) < new Date(value.expiresAt)
}

export const adminPromoCodeSchema = adminPromoCodeBaseSchema.refine(startsBeforeExpires, {
  path: ['expiresAt'],
  message: 'Дата окончания должна быть позже даты начала',
}).refine((value) => value.audience !== 'PERSONAL' || value.allowedEmails.length > 0, {
  path: ['allowedEmails'],
  message: 'Для персонального промокода укажите хотя бы одного пользователя',
}).refine(
  (value) => value.purchaseScope !== 'RENEWAL_ONLY'
    || !['NEW_USERS', 'NO_ACTIVE_SUBSCRIPTION'].includes(value.audience),
  {
    path: ['purchaseScope'],
    message: 'Промокод на продление доступен только всем или выбранным пользователям',
  }
)

export const updateAdminPromoCodeSchema = partialWithoutDefaults(adminPromoCodeBaseSchema).refine(startsBeforeExpires, {
  path: ['expiresAt'],
  message: 'Дата окончания должна быть позже даты начала',
}).refine((value) => value.audience !== 'PERSONAL' || value.allowedEmails == null || value.allowedEmails.length > 0, {
  path: ['allowedEmails'],
  message: 'Для персонального промокода укажите хотя бы одного пользователя',
})

const adminBonusBoxPrizeBaseSchema = z.object({
  title: z.string().trim().min(2, 'Минимум 2 символа').max(80, 'Максимум 80 символов'),
  description: z.string().trim().max(180, 'Максимум 180 символов').optional().nullable(),
  type: z.enum(['SUBSCRIPTION_DAYS', 'TRAFFIC_GB', 'PROMO_CODE_PERCENT', 'BONUS_ATTEMPTS', 'NO_PRIZE', 'WHITELIST_DAYS', 'NEXT_PURCHASE_DISCOUNT', 'DEVICE_SLOT_DAYS']),
  audience: z.enum(['ALL', 'PAYING', 'NON_PAYING']).default('ALL'),
  internalSquads: z.array(z.string().uuid('Некорректный UUID сквада')).max(100).transform((ids) => [...new Set(ids)]).default([]),
  value: z.coerce.number().int().min(0).max(10_000),
  weight: z.coerce.number().int().min(1).max(100_000),
  rarity: z.enum(['COMMON', 'RARE', 'EPIC', 'LEGENDARY']).default('COMMON'),
  isActive: z.boolean().default(true),
  maxWins: z.coerce.number().int().min(1).optional().nullable(),
  promoExpiresInDays: z.coerce.number().int().min(1).max(365).optional().nullable(),
  estimatedCostKopecks: z.coerce.number().int().min(0).max(100_000_000).default(0),
  eventOnly: z.boolean().default(false),
})

export const adminBonusBoxPrizeSchema = adminBonusBoxPrizeBaseSchema.refine(
  (value) => value.type !== 'WHITELIST_DAYS' || value.internalSquads.length > 0,
  { path: ['internalSquads'], message: 'Выберите сквады для награды «Белые списки»' }
).refine(
  (value) => value.type === 'NO_PRIZE' || value.value >= 1,
  {
    path: ['value'],
    message: 'Значение подарка должно быть больше 0',
  }
).refine(
  (value) => value.type !== 'NO_PRIZE' || value.value === 0,
  {
    path: ['value'],
    message: 'Для исхода без подарка значение должно быть 0',
  }
).refine(
  (value) => value.type !== 'NO_PRIZE' || value.rarity === 'COMMON',
  {
    path: ['rarity'],
    message: 'Исход без подарка должен быть базовым',
  }
).refine(
  (value) => value.type !== 'PROMO_CODE_PERCENT' || value.value <= 99,
  {
    path: ['value'],
    message: 'Скидка должна быть от 1% до 99%',
  }
).refine(
  (value) => value.type !== 'BONUS_ATTEMPTS' || value.value <= 100,
  {
    path: ['value'],
    message: 'Количество открытий должно быть от 1 до 100',
  }
).refine(
  (value) => value.type !== 'NEXT_PURCHASE_DISCOUNT' || value.value <= 99,
  {
    path: ['value'],
    message: 'Скидка на продление должна быть от 1% до 99%',
  }
).refine(
  (value) => value.type !== 'DEVICE_SLOT_DAYS' || value.value <= 30,
  {
    path: ['value'],
    message: 'Срок устройства должен быть от 1 до 30 дней',
  }
)

export const updateAdminBonusBoxPrizeSchema = partialWithoutDefaults(adminBonusBoxPrizeBaseSchema).refine(
  (value) => value.type === 'NO_PRIZE' || value.value == null || value.value >= 1,
  {
    path: ['value'],
    message: 'Значение подарка должно быть больше 0',
  }
).refine(
  (value) => value.type !== 'NO_PRIZE' || value.value == null || value.value === 0,
  {
    path: ['value'],
    message: 'Для исхода без подарка значение должно быть 0',
  }
).refine(
  (value) => value.type !== 'NO_PRIZE' || value.rarity == null || value.rarity === 'COMMON',
  {
    path: ['rarity'],
    message: 'Исход без подарка должен быть базовым',
  }
).refine(
  (value) => value.type !== 'PROMO_CODE_PERCENT' || value.value == null || value.value <= 99,
  {
    path: ['value'],
    message: 'Скидка должна быть от 1% до 99%',
  }
).refine(
  (value) => value.type !== 'BONUS_ATTEMPTS' || value.value == null || value.value <= 100,
  {
    path: ['value'],
    message: 'Количество открытий должно быть от 1 до 100',
  }
).refine(
  (value) => value.type !== 'NEXT_PURCHASE_DISCOUNT' || value.value == null || value.value <= 99,
  {
    path: ['value'],
    message: 'Скидка на продление должна быть от 1% до 99%',
  }
).refine(
  (value) => value.type !== 'DEVICE_SLOT_DAYS' || value.value == null || value.value <= 30,
  {
    path: ['value'],
    message: 'Срок устройства должен быть от 1 до 30 дней',
  }
)

export const adminBonusBoxSettingsSchema = z.object({
  pityEnabled: z.boolean().default(true),
  pityOpenings: z.coerce.number().int().min(2, 'Минимум 2 открытия').max(100, 'Максимум 100 открытий'),
  showBestRecentOpening: z.boolean().default(true),
  activePromoRewardsLimit: z.coerce.number().int().min(0).max(12, 'Максимум 12 промокодов'),
  promoMergeEnabled: z.boolean().default(true),
  promoMergeCoefficient: z.coerce.number().int().min(10, 'Минимум 10%').max(100, 'Максимум 100%').default(70),
  promoMergeCapPercent: z.coerce.number().int().min(5, 'Минимум 5%').max(99, 'Максимум 99%').default(30),
  weeklyReminderEnabled: z.boolean().default(true),
})

const adminPlanBaseSchema = z.object({
  name: z.string().trim().min(2, 'Минимум 2 символа').max(80, 'Максимум 80 символов'),
  description: z.string().trim().max(240, 'Максимум 240 символов').optional().nullable(),
  priceKopecks: z.coerce.number().int().min(0).max(10_000_000),
  durationDays: z.coerce.number().int().min(1).max(3650),
  unlimitedDuration: z.boolean().default(false),
  trafficLimitGb: z.coerce.number().int().min(1).max(1_000_000).optional().nullable(),
  deviceLimit: z.coerce.number().int().min(1).max(100),
  unlimitedDevices: z.boolean().default(false),
  maxDeviceLimit: z.coerce.number().int().min(1).max(100),
  deviceAddonEnabled: z.boolean().default(false),
  extraDevicePriceKopecks: z.coerce.number().int().min(0).max(10_000_000),
  activeInternalSquads: z.array(z.string().trim().uuid()).default([]),
  whitelistAddonEnabled: z.boolean().default(false),
  whitelistAddonPriceKopecks: z.coerce.number().int().min(0).max(10_000_000).default(0),
  whitelistAddonInternalSquads: z.array(z.string().trim().uuid()).default([]),
  availability: z.enum(['ALL', 'NEW', 'EXISTING', 'INVITED', 'ALLOWED', 'LINK']).default('ALL'),
  allowedEmails: z.array(z.string().trim().email()).max(10_000).default([]),
  allowedTelegramIds: z.array(z.string().trim().regex(/^\d+$/, 'Telegram ID должен состоять из цифр')).max(10_000).default([]),
  isPromo: z.boolean(),
  promoCodesEnabled: z.boolean().default(true),
  isFeatured: z.boolean().default(false),
  isActive: z.boolean(),
})

export const adminPlanSchema = adminPlanBaseSchema.superRefine((value, context) => {
  if (value.priceKopecks <= 0 && !value.isPromo) {
    context.addIssue({
      code: 'custom',
      path: ['priceKopecks'],
      message: 'Бесплатный тариф должен быть промо-тарифом',
    })
  }
  if (value.maxDeviceLimit < value.deviceLimit) {
    context.addIssue({
      code: 'custom',
      path: ['maxDeviceLimit'],
      message: 'Максимум устройств не может быть меньше включённого количества',
    })
  }
  if (value.deviceAddonEnabled && value.maxDeviceLimit <= value.deviceLimit) {
    context.addIssue({
      code: 'custom',
      path: ['maxDeviceLimit'],
      message: 'Максимум устройств должен быть больше включённого количества',
    })
  }
  if (value.unlimitedDevices && value.deviceAddonEnabled) {
    context.addIssue({
      code: 'custom',
      path: ['deviceAddonEnabled'],
      message: 'Для безлимитных устройств докупка не требуется',
    })
  }
  if (value.deviceAddonEnabled && value.extraDevicePriceKopecks <= 0) {
    context.addIssue({
      code: 'custom',
      path: ['extraDevicePriceKopecks'],
      message: 'Укажите стоимость дополнительного устройства',
    })
  }
  if (value.whitelistAddonEnabled && value.whitelistAddonPriceKopecks <= 0) {
    context.addIssue({
      code: 'custom',
      path: ['whitelistAddonPriceKopecks'],
      message: 'Укажите цену дополнения',
    })
  }
  if (value.whitelistAddonEnabled && value.whitelistAddonInternalSquads.length === 0) {
    context.addIssue({
      code: 'custom',
      path: ['whitelistAddonInternalSquads'],
      message: 'Выберите хотя бы одну группу для дополнения',
    })
  }
})

export const updateAdminPlanSchema = partialWithoutDefaults(adminPlanBaseSchema)

export const updateProfileSchema = z.object({
  name: nameSchema.optional().nullable(),
})

export type RegisterInput = z.infer<typeof registerSchema>
export type LoginInput = z.infer<typeof loginSchema>
export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>
export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>
export type CreatePaymentInput = z.infer<typeof createPaymentSchema>
export type ValidatePromoCodeInput = z.infer<typeof validatePromoCodeSchema>
export type AdminPromoCodeInput = z.infer<typeof adminPromoCodeSchema>
export type UpdateAdminPromoCodeInput = z.infer<typeof updateAdminPromoCodeSchema>
export type AdminBonusBoxPrizeInput = z.infer<typeof adminBonusBoxPrizeSchema>
export type UpdateAdminBonusBoxPrizeInput = z.infer<typeof updateAdminBonusBoxPrizeSchema>
export type AdminPlanInput = z.infer<typeof adminPlanSchema>
export type UpdateAdminPlanInput = z.infer<typeof updateAdminPlanSchema>
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>
