ALTER TABLE "Conversation"
  ADD COLUMN IF NOT EXISTS "description" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "inviteCode" VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS "Conversation_inviteCode_key"
  ON "Conversation"("inviteCode");
