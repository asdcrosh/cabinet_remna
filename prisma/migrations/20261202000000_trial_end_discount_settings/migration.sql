-- AlterTable
ALTER TABLE "WelcomeBonusSetting" ADD COLUMN     "trialEndDiscountHours" INTEGER NOT NULL DEFAULT 48,
ADD COLUMN     "trialEndDiscountPercent" INTEGER NOT NULL DEFAULT 20;
