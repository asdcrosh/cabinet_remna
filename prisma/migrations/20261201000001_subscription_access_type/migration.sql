-- CreateEnum
CREATE TYPE "SubscriptionAccessType" AS ENUM ('PAID', 'FREE', 'TEST');

-- AlterTable
ALTER TABLE "Subscription" ADD COLUMN     "accessReason" TEXT,
ADD COLUMN     "accessType" "SubscriptionAccessType" NOT NULL DEFAULT 'PAID',
ADD COLUMN     "accessUntil" TIMESTAMP(3);

