ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "isForwarded" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Conversation" ADD COLUMN IF NOT EXISTS "pinnedMessageId" UUID;
DO $$
BEGIN
  ALTER TABLE "Conversation"
    ADD CONSTRAINT "Conversation_pinnedMessageId_fkey"
    FOREIGN KEY ("pinnedMessageId") REFERENCES "Message"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;