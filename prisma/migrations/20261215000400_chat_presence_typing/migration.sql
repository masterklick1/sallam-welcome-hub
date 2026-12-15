CREATE TABLE "TypingState" (
  "id" UUID NOT NULL,
  "conversationId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "TypingState_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "TypingState_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TypingState_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "TypingState_conversationId_userId_key" ON "TypingState"("conversationId", "userId");
CREATE INDEX "TypingState_conversationId_expiresAt_idx" ON "TypingState"("conversationId", "expiresAt");
CREATE INDEX "TypingState_userId_expiresAt_idx" ON "TypingState"("userId", "expiresAt");
