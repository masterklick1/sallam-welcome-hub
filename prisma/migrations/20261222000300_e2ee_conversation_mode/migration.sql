CREATE TYPE "ConversationEncryptionMode" AS ENUM ('PLAINTEXT', 'E2EE');

ALTER TABLE "Conversation"
  ADD COLUMN "encryptionMode" "ConversationEncryptionMode" NOT NULL DEFAULT 'PLAINTEXT';

ALTER TABLE "ConversationMember"
  ADD COLUMN "e2eeAcceptedAt" TIMESTAMP(3);

ALTER TABLE "E2EEEnvelope"
  ADD COLUMN "messageId" UUID;

CREATE INDEX "E2EEEnvelope_messageId_idx" ON "E2EEEnvelope"("messageId");

ALTER TABLE "E2EEEnvelope"
  ADD CONSTRAINT "E2EEEnvelope_messageId_fkey"
  FOREIGN KEY ("messageId") REFERENCES "Message"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
