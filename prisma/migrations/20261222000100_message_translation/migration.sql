-- Additive translation metadata; existing messages remain unchanged.
ALTER TABLE "Message" ADD COLUMN "originalText" TEXT, ADD COLUMN "translatedFrom" VARCHAR(8), ADD COLUMN "translatedTo" VARCHAR(8);
