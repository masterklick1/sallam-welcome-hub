-- Device-scoped public E2E keys and per-device encrypted message envelopes.
-- Private keys are never stored in PostgreSQL.
ALTER TABLE "Device"
  ADD COLUMN IF NOT EXISTS "e2ePublicKey" VARCHAR(256),
  ADD COLUMN IF NOT EXISTS "e2eKeyVersion" INTEGER,
  ADD COLUMN IF NOT EXISTS "e2eKeyPublishedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "MessageEnvelope" (
  "id" UUID NOT NULL,
  "messageId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "encryptionVersion" INTEGER NOT NULL,
  "ciphertext" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MessageEnvelope_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MessageEnvelope_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "MessageEnvelope_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "MessageEnvelope_messageId_deviceId_key" ON "MessageEnvelope"("messageId", "deviceId");
CREATE INDEX IF NOT EXISTS "MessageEnvelope_deviceId_createdAt_idx" ON "MessageEnvelope"("deviceId", "createdAt");
