CREATE TYPE "CallMediaType" AS ENUM ('AUDIO', 'VIDEO');
CREATE TYPE "CallStatus" AS ENUM ('MISSED', 'REJECTED', 'CANCELLED', 'COMPLETED', 'FAILED');

CREATE TABLE "Call" (
  "id" UUID NOT NULL,
  "conversationId" UUID NOT NULL,
  "callerId" UUID NOT NULL,
  "calleeId" UUID NOT NULL,
  "mediaType" "CallMediaType" NOT NULL,
  "status" "CallStatus" NOT NULL,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "answeredAt" TIMESTAMP(3),
  "endedAt" TIMESTAMP(3),
  "durationSeconds" INTEGER,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Call_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Call_conversationId_startedAt_idx" ON "Call"("conversationId", "startedAt");
CREATE INDEX "Call_callerId_startedAt_idx" ON "Call"("callerId", "startedAt");
CREATE INDEX "Call_calleeId_startedAt_idx" ON "Call"("calleeId", "startedAt");

ALTER TABLE "Call"
  ADD CONSTRAINT "Call_conversationId_fkey"
  FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Call"
  ADD CONSTRAINT "Call_callerId_fkey"
  FOREIGN KEY ("callerId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Call"
  ADD CONSTRAINT "Call_calleeId_fkey"
  FOREIGN KEY ("calleeId") REFERENCES "User"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
