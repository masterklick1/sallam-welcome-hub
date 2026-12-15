ALTER TYPE "DevicePlatform" ADD VALUE IF NOT EXISTS 'IOS';

CREATE TABLE "DeviceLinkChallenge" (
  "id" UUID NOT NULL,
  "secretHash" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "approvedByUserId" UUID,
  "approvedAt" TIMESTAMP(3),
  "consumedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DeviceLinkChallenge_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeviceLinkChallenge_secretHash_key" ON "DeviceLinkChallenge"("secretHash");
CREATE INDEX "DeviceLinkChallenge_expiresAt_idx" ON "DeviceLinkChallenge"("expiresAt");
CREATE INDEX "DeviceLinkChallenge_approvedByUserId_consumedAt_idx" ON "DeviceLinkChallenge"("approvedByUserId", "consumedAt");
