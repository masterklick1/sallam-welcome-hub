-- Additive E2EE device-key registry and encrypted delivery queue.
-- No existing message rows or plaintext paths are changed.
-- Protocol device slots are assigned by the server, never chosen by clients.
ALTER TABLE "Device" ADD COLUMN IF NOT EXISTS "protocolDeviceId" INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS "Device_userId_protocolDeviceId_key"
  ON "Device"("userId", "protocolDeviceId");

CREATE TABLE IF NOT EXISTS "DeviceKeyBundle" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "protocolVersion" INTEGER NOT NULL,
  "registrationId" INTEGER NOT NULL,
  "publicBundle" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "DeviceKeyBundle_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DeviceKeyBundle_userId_deviceId_fkey"
    FOREIGN KEY ("userId", "deviceId") REFERENCES "Device"("userId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "DeviceKeyBundle_deviceId_key" ON "DeviceKeyBundle"("deviceId");
CREATE UNIQUE INDEX IF NOT EXISTS "DeviceKeyBundle_userId_deviceId_key" ON "DeviceKeyBundle"("userId", "deviceId");

DO $$ BEGIN
  CREATE TYPE "DevicePreKeyType" AS ENUM ('EC', 'KEM');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "DeviceOneTimePreKey" (
  "id" UUID NOT NULL,
  "deviceId" UUID NOT NULL,
  "type" "DevicePreKeyType" NOT NULL,
  "keyId" INTEGER NOT NULL,
  "publicKey" BYTEA NOT NULL,
  "signature" BYTEA,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "consumedAt" TIMESTAMP(3),
  CONSTRAINT "DeviceOneTimePreKey_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "DeviceOneTimePreKey_deviceId_fkey"
    FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "DeviceOneTimePreKey_deviceId_type_keyId_key"
  ON "DeviceOneTimePreKey"("deviceId", "type", "keyId");
CREATE INDEX IF NOT EXISTS "DeviceOneTimePreKey_deviceId_type_consumedAt_keyId_idx"
  ON "DeviceOneTimePreKey"("deviceId", "type", "consumedAt", "keyId");

CREATE TABLE IF NOT EXISTS "E2EEEnvelope" (
  "id" UUID NOT NULL,
  "clientEnvelopeId" VARCHAR(128) NOT NULL,
  "conversationId" UUID NOT NULL,
  "senderUserId" UUID NOT NULL,
  "senderDeviceId" UUID NOT NULL,
  "senderProtocolDeviceId" INTEGER NOT NULL,
  "recipientUserId" UUID NOT NULL,
  "recipientDeviceId" UUID NOT NULL,
  "protocolVersion" INTEGER NOT NULL,
  "ciphertext" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "deliveredAt" TIMESTAMP(3),
  "acknowledgedAt" TIMESTAMP(3),
  CONSTRAINT "E2EEEnvelope_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "E2EEEnvelope_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "E2EEEnvelope_senderUserId_senderDeviceId_fkey"
    FOREIGN KEY ("senderUserId", "senderDeviceId") REFERENCES "Device"("userId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "E2EEEnvelope_recipientUserId_recipientDeviceId_fkey"
    FOREIGN KEY ("recipientUserId", "recipientDeviceId") REFERENCES "Device"("userId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "E2EEEnvelope_senderDeviceId_conversationId_clientEnvelopeId_recipientDeviceId_key"
  ON "E2EEEnvelope"("senderDeviceId", "conversationId", "clientEnvelopeId", "recipientDeviceId");
CREATE INDEX IF NOT EXISTS "E2EEEnvelope_recipientDeviceId_acknowledgedAt_createdAt_idx"
  ON "E2EEEnvelope"("recipientDeviceId", "acknowledgedAt", "createdAt");
CREATE INDEX IF NOT EXISTS "E2EEEnvelope_conversationId_createdAt_idx"
  ON "E2EEEnvelope"("conversationId", "createdAt");
