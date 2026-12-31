-- AI analysis of customer reviews: sentiment, tags, summary and a suggested reply.
ALTER TABLE "BranchReview" ADD COLUMN "sentiment" TEXT;
ALTER TABLE "BranchReview" ADD COLUMN "aiTags" TEXT;
ALTER TABLE "BranchReview" ADD COLUMN "aiSummary" TEXT;
ALTER TABLE "BranchReview" ADD COLUMN "aiReply" TEXT;
ALTER TABLE "BranchReview" ADD COLUMN "analysedAt" DATETIME;
ALTER TABLE "CustomerRating" ADD COLUMN "sentiment" TEXT;
ALTER TABLE "CustomerRating" ADD COLUMN "aiTags" TEXT;
ALTER TABLE "CustomerRating" ADD COLUMN "aiSummary" TEXT;
ALTER TABLE "CustomerRating" ADD COLUMN "aiReply" TEXT;
ALTER TABLE "CustomerRating" ADD COLUMN "analysedAt" DATETIME;
