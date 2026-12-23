ALTER TABLE "Conversation"
ADD COLUMN "visibility" VARCHAR(10) NOT NULL DEFAULT 'PRIVATE';

ALTER TABLE "Conversation"
ADD CONSTRAINT "Conversation_visibility_check"
CHECK ("visibility" IN ('PRIVATE', 'PUBLIC'));
