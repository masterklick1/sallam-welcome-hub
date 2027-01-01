-- Additive, idempotent storage for multilingual bot knowledge embeddings.
CREATE TABLE IF NOT EXISTS "BotKnowledgeEmbedding" (
  "chunkId" UUID NOT NULL,
  "botId" UUID NOT NULL,
  "model" VARCHAR(120) NOT NULL,
  "dimensions" INTEGER NOT NULL,
  "vector" BYTEA NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BotKnowledgeEmbedding_pkey" PRIMARY KEY ("chunkId")
);

CREATE INDEX IF NOT EXISTS "BotKnowledgeEmbedding_botId_model_idx"
  ON "BotKnowledgeEmbedding"("botId", "model");

DO $$ BEGIN
  ALTER TABLE "BotKnowledgeEmbedding"
    ADD CONSTRAINT "BotKnowledgeEmbedding_chunkId_fkey"
    FOREIGN KEY ("chunkId") REFERENCES "BotKnowledgeChunk"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
