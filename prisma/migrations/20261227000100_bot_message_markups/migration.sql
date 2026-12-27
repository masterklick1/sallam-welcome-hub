-- Durable inline keyboard metadata for bot-authored messages.
-- Additive and safe to apply repeatedly.
CREATE TABLE IF NOT EXISTS "BotMessageMarkup" (
  "id" UUID NOT NULL,
  "messageId" UUID NOT NULL,
  "conversationId" UUID NOT NULL,
  "botId" UUID NOT NULL,
  "replyMarkup" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BotMessageMarkup_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "BotMessageMarkup_messageId_key"
  ON "BotMessageMarkup"("messageId");
CREATE INDEX IF NOT EXISTS "BotMessageMarkup_botId_createdAt_idx"
  ON "BotMessageMarkup"("botId", "createdAt");
CREATE INDEX IF NOT EXISTS "BotMessageMarkup_conversationId_createdAt_idx"
  ON "BotMessageMarkup"("conversationId", "createdAt");

DO $$ BEGIN
  ALTER TABLE "BotMessageMarkup"
    ADD CONSTRAINT "BotMessageMarkup_messageId_fkey"
    FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "BotMessageMarkup"
    ADD CONSTRAINT "BotMessageMarkup_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "BotMessageMarkup"
    ADD CONSTRAINT "BotMessageMarkup_botId_fkey"
    FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
