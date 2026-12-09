-- AlterTable
ALTER TABLE "User" ADD COLUMN "acquisitionSource" TEXT,
ADD COLUMN "acquisitionSourceAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "User_acquisitionSource_idx" ON "User"("acquisitionSource");
