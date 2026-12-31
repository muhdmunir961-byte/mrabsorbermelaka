-- Stock detail: purchase cost (stock value), shelf location and free-form part details.
ALTER TABLE "InventoryItem" ADD COLUMN "costSen" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "InventoryItem" ADD COLUMN "location" TEXT;
ALTER TABLE "InventoryItem" ADD COLUMN "details" TEXT;
