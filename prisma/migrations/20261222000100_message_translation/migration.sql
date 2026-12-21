-- Additive translation metadata; existing messages remain unchanged.
ALTER TABLE "Message"
  ADD COLUMN IF NOT EXISTS "originalText" TEXT,
  ADD COLUMN IF NOT EXISTS "translatedFrom" VARCHAR(8),
  ADD COLUMN IF NOT EXISTS "translatedTo" VARCHAR(8);
