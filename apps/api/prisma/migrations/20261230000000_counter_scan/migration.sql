-- Counter rating QR per branch (token authorises the branch) + mechanic tagged on each review.
ALTER TABLE "Branch" ADD COLUMN "counterToken" TEXT;
CREATE UNIQUE INDEX "Branch_counterToken_key" ON "Branch"("counterToken");

ALTER TABLE "BranchReview" ADD COLUMN "mechanicId" TEXT;
ALTER TABLE "BranchReview" ADD COLUMN "mechanicName" TEXT;
