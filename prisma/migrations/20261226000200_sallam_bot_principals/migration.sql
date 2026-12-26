-- Additive bot principal foundation. No existing human rows are changed.
-- The commands column is introduced here (not by editing the preceding
-- native-bots migration) so stacked PRs remain safe when that migration has
-- already been applied.
ALTER TABLE "Bot"
  ADD COLUMN IF NOT EXISTS "commands" JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "isBot" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE "Bot"
  ADD COLUMN IF NOT EXISTS "runtimeUserId" UUID;

CREATE UNIQUE INDEX IF NOT EXISTS "Bot_runtimeUserId_key"
  ON "Bot"("runtimeUserId");

DO $$ BEGIN
  ALTER TABLE "Bot" ADD CONSTRAINT "Bot_runtimeUserId_fkey"
    FOREIGN KEY ("runtimeUserId") REFERENCES "User"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
