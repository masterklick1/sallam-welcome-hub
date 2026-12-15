CREATE SEQUENCE IF NOT EXISTS sallam_go_number_seq AS BIGINT MINVALUE 100000000 MAXVALUE 999999999 START WITH 100000000 NO CYCLE;

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "sallamGoNumber" VARCHAR(16);

DO $$
DECLARE
  user_row RECORD;
  allocated BIGINT;
BEGIN
  FOR user_row IN SELECT "id" FROM "User" WHERE "sallamGoNumber" IS NULL ORDER BY "createdAt", "id" LOOP
    allocated := nextval('sallam_go_number_seq');
    UPDATE "User" SET "sallamGoNumber" = '+999' || lpad(allocated::text, 9, '0') WHERE "id" = user_row."id";
  END LOOP;
END $$;

ALTER TABLE "User" ALTER COLUMN "sallamGoNumber" SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "User_sallamGoNumber_key" ON "User"("sallamGoNumber");
