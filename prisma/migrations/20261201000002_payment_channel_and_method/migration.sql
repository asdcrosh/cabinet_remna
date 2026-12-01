-- CreateEnum
CREATE TYPE "PurchaseChannel" AS ENUM ('WEB', 'MOBILE_APP', 'MINIAPP', 'BOT', 'ADMIN');

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "providerPaymentMethodSaved" BOOLEAN,
ADD COLUMN     "providerPaymentMethodType" TEXT,
ADD COLUMN     "purchaseChannel" "PurchaseChannel";

-- CreateIndex
CREATE INDEX "Payment_purchaseChannel_status_createdAt_idx" ON "Payment"("purchaseChannel", "status", "createdAt");

