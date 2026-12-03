-- AlterTable
ALTER TABLE "ReferralSetting" ADD COLUMN     "referredDiscountHoursAfterTrial" INTEGER NOT NULL DEFAULT 48,
ADD COLUMN     "referredDiscountPercent" INTEGER NOT NULL DEFAULT 20,
ADD COLUMN     "referredTrialDays" INTEGER NOT NULL DEFAULT 7;

-- CreateTable
CREATE TABLE "ReferralLinkVisit" (
    "id" TEXT NOT NULL,
    "referrerId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "referredUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ReferralLinkVisit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReferralLinkVisit_referrerId_createdAt_idx" ON "ReferralLinkVisit"("referrerId", "createdAt");

-- CreateIndex
CREATE INDEX "ReferralLinkVisit_createdAt_idx" ON "ReferralLinkVisit"("createdAt");

-- AddForeignKey
ALTER TABLE "ReferralLinkVisit" ADD CONSTRAINT "ReferralLinkVisit_referrerId_fkey" FOREIGN KEY ("referrerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
