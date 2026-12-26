-- Add owner-configurable bot behavior settings. Safe to apply repeatedly.
ALTER TABLE "Bot"
  ADD COLUMN IF NOT EXISTS "welcomeMessage" VARCHAR(1000) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "instructions" VARCHAR(4000) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS "autoReplyEnabled" BOOLEAN NOT NULL DEFAULT false;
