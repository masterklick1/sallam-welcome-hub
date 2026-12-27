-- Short-lived callback query receipts for Bot API answerCallbackQuery.
-- Additive and safe to apply repeatedly.
CREATE TABLE IF NOT EXISTS "BotCallbackQuery" (
  "id" UUID NOT NULL,
  "botId" UUID NOT NULL,
  "callbackQueryId" VARCHAR(64) NOT NULL,
  "messageId" UUID NOT NULL,
  "conversationId" UUID NOT NULL,
  "requesterUserId" UUID NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "answeredAt" TIMESTAMP(3),
  "answerText" VARCHAR(200),
  "showAlert" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BotCallbackQuery_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "BotCallbackQuery_callbackQueryId_key"
  ON "BotCallbackQuery"("callbackQueryId");
CREATE INDEX IF NOT EXISTS "BotCallbackQuery_botId_expiresAt_idx"
  ON "BotCallbackQuery"("botId", "expiresAt");
CREATE INDEX IF NOT EXISTS "BotCallbackQuery_requesterUserId_createdAt_idx"
  ON "BotCallbackQuery"("requesterUserId", "createdAt");

DO $$ BEGIN
  ALTER TABLE "BotCallbackQuery"
    ADD CONSTRAINT "BotCallbackQuery_botId_fkey"
    FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
