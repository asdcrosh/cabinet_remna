-- CreateEnum
CREATE TYPE "BonusBoxPrizeAudience" AS ENUM ('ALL', 'PAYING', 'NON_PAYING');

-- AlterEnum
ALTER TYPE "BonusBoxPrizeType" ADD VALUE 'NEXT_PURCHASE_DISCOUNT';
ALTER TYPE "BonusBoxPrizeType" ADD VALUE 'DEVICE_SLOT_DAYS';

-- AlterTable
ALTER TABLE "BonusBoxOpening" ADD COLUMN     "audience" "BonusBoxPrizeAudience";

-- AlterTable
ALTER TABLE "BonusBoxPrize" ADD COLUMN     "audience" "BonusBoxPrizeAudience" NOT NULL DEFAULT 'ALL';

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "rewardDeviceExpireAt" TIMESTAMP(3),
ADD COLUMN     "rewardDeviceSlots" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "Subscription_rewardDeviceExpireAt_idx" ON "Subscription"("rewardDeviceExpireAt");
