-- SALLAM registration persistence.
-- Idempotent by design: the SALLAM production database was inspected before this
-- migration was authored and already contains these exact tables, enum values,
-- foreign key and indexes. This migration also supports fresh environments.

DO $$ BEGIN
  CREATE TYPE "VerificationChannel" AS ENUM ('EMAIL', 'SMS');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "VerificationPurpose" AS ENUM ('REGISTRATION', 'PASSWORD_RESET', 'CHANGE_EMAIL', 'CHANGE_PHONE');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TYPE "VerificationChannel" ADD VALUE IF NOT EXISTS 'EMAIL';
ALTER TYPE "VerificationChannel" ADD VALUE IF NOT EXISTS 'SMS';
ALTER TYPE "VerificationPurpose" ADD VALUE IF NOT EXISTS 'REGISTRATION';
ALTER TYPE "VerificationPurpose" ADD VALUE IF NOT EXISTS 'PASSWORD_RESET';
ALTER TYPE "VerificationPurpose" ADD VALUE IF NOT EXISTS 'CHANGE_EMAIL';
ALTER TYPE "VerificationPurpose" ADD VALUE IF NOT EXISTS 'CHANGE_PHONE';

CREATE TABLE IF NOT EXISTS "RegistrationAttempt" (
  "id" UUID NOT NULL,
  "username" VARCHAR(32) NOT NULL,
  "displayName" VARCHAR(80) NOT NULL,
  "email" VARCHAR(254) NOT NULL,
  "phone" VARCHAR(20) NOT NULL,
  "passwordHash" TEXT NOT NULL,
  "emailVerifiedAt" TIMESTAMP(3),
  "phoneVerifiedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "completedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RegistrationAttempt_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "VerificationChallenge" (
  "id" UUID NOT NULL,
  "registrationId" UUID,
  "target" TEXT NOT NULL,
  "channel" "VerificationChannel" NOT NULL,
  "purpose" "VerificationPurpose" NOT NULL,
  "codeMac" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "consumedAt" TIMESTAMP(3),
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "lastSentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "VerificationChallenge_pkey" PRIMARY KEY ("id")
);

DO $$ BEGIN
  ALTER TABLE "VerificationChallenge"
    ADD CONSTRAINT "VerificationChallenge_registrationId_fkey"
    FOREIGN KEY ("registrationId") REFERENCES "RegistrationAttempt"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS "RegistrationAttempt_email_expiresAt_idx"
  ON "RegistrationAttempt"("email", "expiresAt");
CREATE INDEX IF NOT EXISTS "RegistrationAttempt_phone_expiresAt_idx"
  ON "RegistrationAttempt"("phone", "expiresAt");
CREATE INDEX IF NOT EXISTS "RegistrationAttempt_expiresAt_idx"
  ON "RegistrationAttempt"("expiresAt");
CREATE INDEX IF NOT EXISTS "VerificationChallenge_target_purpose_expiresAt_idx"
  ON "VerificationChallenge"("target", "purpose", "expiresAt");
CREATE INDEX IF NOT EXISTS "VerificationChallenge_registrationId_channel_consumedAt_idx"
  ON "VerificationChallenge"("registrationId", "channel", "consumedAt");
