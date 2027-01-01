CREATE TABLE IF NOT EXISTS "BotDailyStat" (
  "id" UUID NOT NULL,
  "botId" UUID NOT NULL,
  "day" DATE NOT NULL,
  "webhookDelivered" INTEGER NOT NULL DEFAULT 0,
  "webhookFailed" INTEGER NOT NULL DEFAULT 0,
  "webhookLatencyMsSum" BIGINT NOT NULL DEFAULT 0,
  "webhookLatencyCount" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BotDailyStat_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "BotDailyStat_botId_day_key"
  ON "BotDailyStat"("botId", "day");

CREATE INDEX IF NOT EXISTS "BotDailyStat_botId_day_idx"
  ON "BotDailyStat"("botId", "day");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'BotDailyStat_botId_fkey'
  ) THEN
    ALTER TABLE "BotDailyStat"
      ADD CONSTRAINT "BotDailyStat_botId_fkey"
      FOREIGN KEY ("botId") REFERENCES "Bot"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
