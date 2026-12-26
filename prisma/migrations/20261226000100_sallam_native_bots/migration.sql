CREATE TABLE IF NOT EXISTS "Bot" (
  "id" UUID NOT NULL,
  "ownerUserId" UUID NOT NULL,
  "username" VARCHAR(32) NOT NULL,
  "displayName" VARCHAR(80) NOT NULL,
  "about" VARCHAR(500) NOT NULL DEFAULT '',
  "isActive" BOOLEAN NOT NULL DEFAULT TRUE,
  "apiTokenHash" TEXT,
  "apiTokenPrefix" VARCHAR(16),
  "apiTokenRevokedAt" TIMESTAMP(3),
  "webhookUrl" VARCHAR(2048),
  "webhookSecretHash" TEXT,
  "webhookLastStatus" INTEGER,
  "webhookLastError" VARCHAR(500),
  "webhookLastDeliveryAt" TIMESTAMP(3),
  "nextUpdateId" INTEGER NOT NULL DEFAULT 1,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Bot_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "Bot_username_key" ON "Bot"("username");
CREATE UNIQUE INDEX IF NOT EXISTS "Bot_apiTokenHash_key" ON "Bot"("apiTokenHash");
CREATE INDEX IF NOT EXISTS "Bot_ownerUserId_createdAt_idx" ON "Bot"("ownerUserId","createdAt");
DO $$ BEGIN
  ALTER TABLE "Bot" ADD CONSTRAINT "Bot_ownerUserId_fkey"
  FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE TABLE IF NOT EXISTS "BotUpdate" (
  "id" UUID NOT NULL,
  "botId" UUID NOT NULL,
  "updateId" INTEGER NOT NULL,
  "type" VARCHAR(32) NOT NULL,
  "payload" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BotUpdate_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "BotUpdate_botId_updateId_key" ON "BotUpdate"("botId","updateId");
CREATE INDEX IF NOT EXISTS "BotUpdate_botId_createdAt_idx" ON "BotUpdate"("botId","createdAt");
DO $$ BEGIN
  ALTER TABLE "BotUpdate" ADD CONSTRAINT "BotUpdate_botId_fkey"
  FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "Bot" ADD COLUMN IF NOT EXISTS "commands" JSONB NOT NULL DEFAULT '[]'::jsonb;
