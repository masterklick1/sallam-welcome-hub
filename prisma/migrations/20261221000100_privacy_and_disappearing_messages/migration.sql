-- Privacy choices and disappearing messages.
-- Only adds columns with safe defaults; no existing row or value is changed.

-- Who may see "online" / "last seen": EVERYONE, CONTACTS or NOBODY.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "showOnlineTo" VARCHAR(16) NOT NULL DEFAULT 'EVERYONE';
-- Who may start a new chat with this person: EVERYONE, CONTACTS or NOBODY.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "messagesFrom" VARCHAR(16) NOT NULL DEFAULT 'EVERYONE';

-- Lifetime of new messages in a chat, in seconds. NULL keeps messages forever.
ALTER TABLE "Conversation" ADD COLUMN IF NOT EXISTS "disappearAfterSeconds" INTEGER;
-- Moment after which a message is no longer shown and is then erased. NULL = never.
ALTER TABLE "Message" ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "Message_expiresAt_idx" ON "Message"("expiresAt");
