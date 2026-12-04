import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = join(process.cwd(), 'prisma/migrations')
const schemaSql = readFileSync(join(dir, '20261205000000_roulette_addons/migration.sql'), 'utf8')
const dataSql = readFileSync(join(dir, '20261205000100_roulette_addons_prizes/migration.sql'), 'utf8')
const flat = (s: string) => s.replace(/\s+/g, ' ')

describe('миграция схемы рулетки', () => {
  it('добавляет enum, значения типов, колонки и индекс', () => {
    const sql = flat(schemaSql)
    expect(sql).toContain(`CREATE TYPE "BonusBoxPrizeAudience" AS ENUM ('ALL', 'PAYING', 'NON_PAYING')`)
    expect(sql).toContain(`ALTER TYPE "BonusBoxPrizeType" ADD VALUE 'NEXT_PURCHASE_DISCOUNT'`)
    expect(sql).toContain(`ALTER TYPE "BonusBoxPrizeType" ADD VALUE 'DEVICE_SLOT_DAYS'`)
    expect(sql).toContain(`ALTER TABLE "BonusBoxPrize" ADD COLUMN "audience" "BonusBoxPrizeAudience" NOT NULL DEFAULT 'ALL'`)
    expect(sql).toContain(`ALTER TABLE "BonusBoxOpening" ADD COLUMN "audience" "BonusBoxPrizeAudience"`)
    expect(sql).toContain(`"rewardDeviceSlots" INTEGER NOT NULL DEFAULT 0`)
    expect(sql).toContain(`"rewardDeviceExpireAt" TIMESTAMP(3)`)
    expect(sql).toContain(`CREATE INDEX "Subscription_rewardDeviceExpireAt_idx" ON "Subscription"("rewardDeviceExpireAt")`)
  })
  it('не использует новые значения enum в той же миграции', () => {
    expect(schemaSql).not.toMatch(/INSERT|UPDATE/)
  })
})

describe('миграция данных рулетки', () => {
  const sql = flat(dataSql)
  it('выключает призы по типу и значению', () => {
    expect(sql).toContain(`"isActive" = false`)
    expect(sql).toContain(`("type" = 'SUBSCRIPTION_DAYS' AND "value" > 7)`)
    expect(sql).toContain(`("type" = 'WHITELIST_DAYS' AND "value" >= 14)`)
    expect(sql).toContain(`("type" = 'PROMO_CODE_PERCENT' AND "value" >= 50)`)
    expect(sql).not.toMatch(/"title"\s*(=|LIKE)/)
  })
  it('раскладывает аудитории', () => {
    expect(sql).toContain(`SET "audience" = 'NON_PAYING' WHERE "type" IN ('SUBSCRIPTION_DAYS', 'PROMO_CODE_PERCENT')`)
    expect(sql).toContain(`SET "audience" = 'PAYING' WHERE "type" = 'WHITELIST_DAYS'`)
  })
  it.each([
    ['roulette-renewal-discount-10', 'NEXT_PURCHASE_DISCOUNT', 10, 'PAYING', 'COMMON', 250, 4000],
    ['roulette-renewal-discount-15', 'NEXT_PURCHASE_DISCOUNT', 15, 'PAYING', 'RARE', 120, 6000],
    ['roulette-renewal-discount-20', 'NEXT_PURCHASE_DISCOUNT', 20, 'PAYING', 'EPIC', 40, 8000],
    ['roulette-extra-device-7d', 'DEVICE_SLOT_DAYS', 7, 'PAYING', 'RARE', 80, 0],
    ['roulette-purchase-discount-15', 'NEXT_PURCHASE_DISCOUNT', 15, 'NON_PAYING', 'RARE', 100, 6000],
  ])('вставляет приз %s', (id, type, value, audience, rarity, weight, cost) => {
    expect(sql).toMatch(
      new RegExp(`\\('${id}', '[^']+', '${type}', ${value}, '${audience}', '${rarity}', ${weight}, ${cost}, true, false, 0, NOW\\(\\), NOW\\(\\)\\)`)
    )
  })
  it('вставка идемпотентна', () => {
    expect(sql).toContain(`ON CONFLICT ("id") DO NOTHING`)
  })
})
