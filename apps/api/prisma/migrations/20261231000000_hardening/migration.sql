-- Hardening: review tied to a job plate, stock scan undo.
ALTER TABLE "BranchReview" ADD COLUMN "jobId" TEXT;
ALTER TABLE "BranchReview" ADD COLUMN "plateNumber" TEXT;
ALTER TABLE "StockMovement" ADD COLUMN "reversedAt" DATETIME;
ALTER TABLE "BranchReview" ADD COLUMN "ipHash" TEXT;
ALTER TABLE "BranchReview" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'PUBLIC';
