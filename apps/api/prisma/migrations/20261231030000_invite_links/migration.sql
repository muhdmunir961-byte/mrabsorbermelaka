-- Self-service sign-up links: Google sign-in, the person picks their own role,
-- sets a PIN and enrols their face with mandatory AI analysis.
CREATE TABLE IF NOT EXISTS "InviteLink" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "token" TEXT NOT NULL,
  "label" TEXT,
  "roleChoices" TEXT NOT NULL,
  "branchCode" TEXT NOT NULL DEFAULT 'MELAKA_UTAMA',
  "maxUses" INTEGER NOT NULL DEFAULT 1,
  "usedCount" INTEGER NOT NULL DEFAULT 0,
  "expiresAt" DATETIME NOT NULL,
  "revokedAt" DATETIME,
  "createdById" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "InviteLink_token_key" ON "InviteLink"("token");
CREATE INDEX IF NOT EXISTS "InviteLink_expiresAt_idx" ON "InviteLink"("expiresAt");

-- Employees who sign up through a link pick their own role after Google login.
ALTER TABLE "Employee" ADD COLUMN "inviteId" TEXT;
ALTER TABLE "Employee" ADD COLUMN "roleChosenAt" DATETIME;
-- Existing accounts already have a role, so none of them is "pending choice".
UPDATE "Employee" SET "roleChosenAt" = CURRENT_TIMESTAMP WHERE "roleChosenAt" IS NULL AND "inviteId" IS NULL;
