-- Durable, retryable webhook delivery without holding database transactions open
-- across external HTTP requests. Safe to apply repeatedly.
ALTER TABLE "BotUpdate"
  ADD COLUMN IF NOT EXISTS "deliveryAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "nextAttemptAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "deliveryLeaseToken" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "deliveryLeaseExpiresAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "lastDeliveryError" VARCHAR(500);

CREATE INDEX IF NOT EXISTS "BotUpdate_botId_updateId_nextAttemptAt_deliveryLeaseExpiresAt_idx"
  ON "BotUpdate" ("botId", "updateId", "nextAttemptAt", "deliveryLeaseExpiresAt");
 
-- Bot-token authentication performs a prefix lookup on every API request.
CREATE INDEX IF NOT EXISTS "Bot_apiTokenPrefix_idx"
  ON "Bot" ("apiTokenPrefix");
