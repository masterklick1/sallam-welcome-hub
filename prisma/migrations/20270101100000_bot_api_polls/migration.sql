-- Bot API polls and votes. Additive and safe to re-run.
CREATE TABLE IF NOT EXISTS "BotPoll" (
  "id" UUID NOT NULL,
  "botId" UUID NOT NULL,
  "conversationId" UUID NOT NULL,
  "messageId" UUID NOT NULL,
  "question" VARCHAR(300) NOT NULL,
  "options" JSONB NOT NULL,
  "isAnonymous" BOOLEAN NOT NULL DEFAULT true,
  "allowsMultipleAnswers" BOOLEAN NOT NULL DEFAULT false,
  "isClosed" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closedAt" TIMESTAMP(3),
  CONSTRAINT "BotPoll_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "BotPollVote" (
  "id" UUID NOT NULL,
  "pollId" UUID NOT NULL,
  "voterUserId" UUID NOT NULL,
  "optionIds" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BotPollVote_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "BotPoll_messageId_key" ON "BotPoll"("messageId");
CREATE INDEX IF NOT EXISTS "BotPoll_botId_createdAt_idx" ON "BotPoll"("botId", "createdAt");
CREATE INDEX IF NOT EXISTS "BotPoll_conversationId_createdAt_idx" ON "BotPoll"("conversationId", "createdAt");
CREATE UNIQUE INDEX IF NOT EXISTS "BotPollVote_pollId_voterUserId_key" ON "BotPollVote"("pollId", "voterUserId");
CREATE INDEX IF NOT EXISTS "BotPollVote_voterUserId_updatedAt_idx" ON "BotPollVote"("voterUserId", "updatedAt");

DO $$ BEGIN
  ALTER TABLE "BotPoll" ADD CONSTRAINT "BotPoll_botId_fkey"
    FOREIGN KEY ("botId") REFERENCES "Bot"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "BotPoll" ADD CONSTRAINT "BotPoll_conversationId_fkey"
    FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "BotPoll" ADD CONSTRAINT "BotPoll_messageId_fkey"
    FOREIGN KEY ("messageId") REFERENCES "Message"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "BotPollVote" ADD CONSTRAINT "BotPollVote_pollId_fkey"
    FOREIGN KEY ("pollId") REFERENCES "BotPoll"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "BotPollVote" ADD CONSTRAINT "BotPollVote_voterUserId_fkey"
    FOREIGN KEY ("voterUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
