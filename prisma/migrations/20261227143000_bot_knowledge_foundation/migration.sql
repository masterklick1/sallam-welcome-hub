-- Additive, idempotent storage for per-bot knowledge sources and extracted chunks.
CREATE TABLE IF NOT EXISTS "BotKnowledgeDocument" (
  "id" UUID NOT NULL,
  "botId" UUID NOT NULL,
  "storageKey" VARCHAR(512) NOT NULL,
  "fileName" VARCHAR(180) NOT NULL,
  "mimeType" VARCHAR(127) NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'PENDING',
  "errorMessage" VARCHAR(500),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BotKnowledgeDocument_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BotKnowledgeDocument_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "BotKnowledgeDocument_storageKey_key" ON "BotKnowledgeDocument"("storageKey");
CREATE INDEX IF NOT EXISTS "BotKnowledgeDocument_botId_createdAt_idx" ON "BotKnowledgeDocument"("botId", "createdAt");
CREATE INDEX IF NOT EXISTS "BotKnowledgeDocument_botId_status_idx" ON "BotKnowledgeDocument"("botId", "status");

CREATE TABLE IF NOT EXISTS "BotKnowledgeChunk" (
  "id" UUID NOT NULL,
  "documentId" UUID NOT NULL,
  "botId" UUID NOT NULL,
  "chunkIndex" INTEGER NOT NULL,
  "content" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BotKnowledgeChunk_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BotKnowledgeChunk_documentId_fkey" FOREIGN KEY ("documentId") REFERENCES "BotKnowledgeDocument"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "BotKnowledgeChunk_botId_fkey" FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "BotKnowledgeChunk_documentId_chunkIndex_key" ON "BotKnowledgeChunk"("documentId", "chunkIndex");
CREATE INDEX IF NOT EXISTS "BotKnowledgeChunk_botId_documentId_idx" ON "BotKnowledgeChunk"("botId", "documentId");
