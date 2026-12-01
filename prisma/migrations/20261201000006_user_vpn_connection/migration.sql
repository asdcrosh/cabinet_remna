-- AlterTable
ALTER TABLE "User" ADD COLUMN     "vpnConnectionSyncedAt" TIMESTAMP(3),
ADD COLUMN     "vpnFirstConnectedAt" TIMESTAMP(3),
ADD COLUMN     "vpnLastOnlineAt" TIMESTAMP(3);

