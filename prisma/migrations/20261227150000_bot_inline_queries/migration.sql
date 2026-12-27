-- Short-lived inline query receipts and first answers for Bot API Inline Mode.
-- Additive and safe to apply repeatedly.
CREATE TABLE IF NOT EXISTS "BotInlineQuery" (
  "id" UUID NOT NULL,
  "botId" UUID NOT NULL,
  "queryId" VARCHAR(64) NOT NULL,
  "requesterUserId" UUID NOT NULL,
  "query" VARCHAR(256) NOT NULL,
  "offset" VARCHAR(64) NOT NULL DEFAULT '',
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "answeredAt" TIMESTAMP(3),
  "results" JSONB,
  "cacheTime" INTEGER NOT NULL DEFAULT 0,
  "isPersonal" BOOLEAN NOT NULL DEFAULT false,
  "nextOffset" VARCHAR(64),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BotInlineQuery_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "BotInlineQuery_queryId_key" ON "BotInlineQuery"("queryId");
CREATE INDEX IF NOT EXISTS "BotInlineQuery_botId_expiresAt_idx" ON "BotInlineQuery"("botId", "expiresAt");
CREATE INDEX IF NOT EXISTS "BotInlineQuery_requesterUserId_createdAt_idx" ON "BotInlineQuery"("requesterUserId", "createdAt");
DO $$ BEGIN
  ALTER TABLE "BotInlineQuery" ADD CONSTRAINT "BotInlineQuery_botId_fkey"
    FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "BotInlineQuery" ADD CONSTRAINT "BotInlineQuery_requesterUserId_fkey"
    FOREIGN KEY ("requesterUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
