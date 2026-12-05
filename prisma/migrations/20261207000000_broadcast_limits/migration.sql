-- AlterTable
ALTER TABLE "User" ADD COLUMN "telegramBlockedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "BroadcastCampaign" ADD COLUMN "service" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "frequencySkipped" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "BonusBoxSetting" ADD COLUMN "weeklyReminderEnabled" BOOLEAN NOT NULL DEFAULT true;

-- Backfill: последняя попытка в Telegram закончилась отказом «бот заблокирован» или «чат не найден».
WITH last AS (
  SELECT DISTINCT ON ("userId") "userId", status, error, "createdAt"
  FROM "NotificationLog"
  WHERE channel = 'TELEGRAM' AND status IN ('SENT', 'FAILED')
  ORDER BY "userId", "createdAt" DESC
)
UPDATE "User" u SET "telegramBlockedAt" = last."createdAt"
FROM last
WHERE last."userId" = u.id AND last.status = 'FAILED'
  AND (last.error LIKE 'Telegram failed: 403%' OR last.error ILIKE '%chat not found%');
