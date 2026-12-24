DO $$ BEGIN
  CREATE TYPE "CallMediaType" AS ENUM ('AUDIO', 'VIDEO');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "CallStatus" AS ENUM ('MISSED', 'REJECTED', 'CANCELLED', 'COMPLETED', 'FAILED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "Call" (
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

CREATE INDEX IF NOT EXISTS "Call_conversationId_startedAt_idx" ON "Call"("conversationId", "startedAt");
CREATE INDEX IF NOT EXISTS "Call_callerId_startedAt_idx" ON "Call"("callerId", "startedAt");
CREATE INDEX IF NOT EXISTS "Call_calleeId_startedAt_idx" ON "Call"("calleeId", "startedAt");

DO $$ BEGIN
  ALTER TABLE "Call"
    ADD CONSTRAINT "Call_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "Call"
    ADD CONSTRAINT "Call_callerId_fkey"
    FOREIGN KEY ("callerId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER TABLE "Call"
    ADD CONSTRAINT "Call_calleeId_fkey"
    FOREIGN KEY ("calleeId") REFERENCES "User"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
