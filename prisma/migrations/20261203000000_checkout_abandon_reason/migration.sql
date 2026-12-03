-- CreateEnum
CREATE TYPE "CheckoutAbandonReason" AS ENUM ('EXPENSIVE', 'NO_METHOD', 'PAYMENT_ERROR', 'CHANGED_MIND');

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "abandonReason" "CheckoutAbandonReason",
ADD COLUMN     "abandonReasonAt" TIMESTAMP(3),
ADD COLUMN     "abandonReminderSentAt" TIMESTAMP(3),
ADD COLUMN     "abandonedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Payment_abandonedAt_idx" ON "Payment"("abandonedAt");

-- CreateIndex
CREATE INDEX "Payment_abandonReason_abandonReasonAt_idx" ON "Payment"("abandonReason", "abandonReasonAt");
