-- Раскладка призов рулетки по аудиториям (по типу и значению, не по названию).

-- Выключаем призы, которые платящим и новичкам больше не нужны.
UPDATE "BonusBoxPrize" SET "isActive" = false, "updatedAt" = NOW()
WHERE ("type" = 'SUBSCRIPTION_DAYS' AND "value" > 7)
   OR ("type" = 'WHITELIST_DAYS' AND "value" >= 14)
   OR ("type" = 'PROMO_CODE_PERCENT' AND "value" >= 50);

-- Дни подписки и промокоды достаются тем, кто ещё не платил.
UPDATE "BonusBoxPrize" SET "audience" = 'NON_PAYING'
WHERE "type" IN ('SUBSCRIPTION_DAYS', 'PROMO_CODE_PERCENT');

-- Белые списки достаются платящим.
UPDATE "BonusBoxPrize" SET "audience" = 'PAYING'
WHERE "type" = 'WHITELIST_DAYS';

-- Новые призы: скидки и временное устройство.
INSERT INTO "BonusBoxPrize" ("id", "title", "type", "value", "audience", "rarity", "weight", "estimatedCostKopecks", "isActive", "eventOnly", "winsCount", "createdAt", "updatedAt")
VALUES
  ('roulette-renewal-discount-10', 'Скидка 10% на продление', 'NEXT_PURCHASE_DISCOUNT', 10, 'PAYING', 'COMMON', 250, 4000, true, false, 0, NOW(), NOW()),
  ('roulette-renewal-discount-15', 'Скидка 15% на продление', 'NEXT_PURCHASE_DISCOUNT', 15, 'PAYING', 'RARE', 120, 6000, true, false, 0, NOW(), NOW()),
  ('roulette-renewal-discount-20', 'Скидка 20% на продление', 'NEXT_PURCHASE_DISCOUNT', 20, 'PAYING', 'EPIC', 40, 8000, true, false, 0, NOW(), NOW()),
  ('roulette-extra-device-7d', '+1 устройство на 7 дней', 'DEVICE_SLOT_DAYS', 7, 'PAYING', 'RARE', 80, 0, true, false, 0, NOW(), NOW()),
  ('roulette-purchase-discount-15', 'Скидка 15% на покупку', 'NEXT_PURCHASE_DISCOUNT', 15, 'NON_PAYING', 'RARE', 100, 6000, true, false, 0, NOW(), NOW())
ON CONFLICT ("id") DO NOTHING;
