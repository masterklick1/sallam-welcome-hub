-- Allow multiple message attachments to reference the same immutable R2 object.
DROP INDEX IF EXISTS "Attachment_storageKey_key";
CREATE INDEX IF NOT EXISTS "Attachment_storageKey_idx" ON "Attachment"("storageKey");
