-- Operations upgrade: per-branch attendance, overtime, device binding, stock details,
-- job stock checkout, customer portal reviews and appointments.
ALTER TABLE "Employee" ADD COLUMN "authorizedDeviceId" TEXT;
ALTER TABLE "Employee" ADD COLUMN "deviceName" TEXT;

ALTER TABLE "AttendanceRecord" ADD COLUMN "branchId" TEXT;
ALTER TABLE "AttendanceRecord" ADD COLUMN "coverMode" TEXT;
ALTER TABLE "AttendanceRecord" ADD COLUMN "overtimeMinutes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AttendanceRecord" ADD COLUMN "faceImageEnc" TEXT;
ALTER TABLE "AttendanceRecord" ADD COLUMN "deviceId" TEXT;

ALTER TABLE "InventoryItem" ADD COLUMN "imageData" TEXT;
ALTER TABLE "InventoryItem" ADD COLUMN "batchNo" TEXT;
ALTER TABLE "InventoryItem" ADD COLUMN "seriesNo" TEXT;
ALTER TABLE "InventoryItem" ADD COLUMN "stockDate" TEXT;
ALTER TABLE "InventoryItem" ADD COLUMN "priceSen" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "InventoryItem" ADD COLUMN "qrToken" TEXT;
CREATE UNIQUE INDEX "InventoryItem_qrToken_key" ON "InventoryItem"("qrToken");

ALTER TABLE "StockMovement" ADD COLUMN "jobId" TEXT;

ALTER TABLE "CustomerRating" ADD COLUMN "photoData" TEXT;
ALTER TABLE "CustomerRating" ADD COLUMN "branchId" TEXT;

ALTER TABLE "Appointment" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'STAFF';
ALTER TABLE "Appointment" ADD COLUMN "customerEmail" TEXT;

CREATE TABLE "CustomerAccount" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "googleSub" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "CustomerAccount_email_key" ON "CustomerAccount"("email");
CREATE UNIQUE INDEX "CustomerAccount_googleSub_key" ON "CustomerAccount"("googleSub");

CREATE TABLE "BranchReview" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "branchId" TEXT NOT NULL,
    "customerId" TEXT,
    "customerEmail" TEXT,
    "customerName" TEXT,
    "stars" INTEGER NOT NULL,
    "feedback" TEXT,
    "photoData" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BranchReview_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "BranchReview_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "CustomerAccount" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "BranchReview_branchId_createdAt_idx" ON "BranchReview"("branchId", "createdAt");
