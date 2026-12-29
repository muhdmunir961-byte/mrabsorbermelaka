-- Stock item details requested by the workshop:
-- vehicle plate, part position (FRT/RR), supplier and service label.
ALTER TABLE "InventoryItem" ADD COLUMN "vehiclePlate" TEXT;
ALTER TABLE "InventoryItem" ADD COLUMN "partPosition" TEXT;
ALTER TABLE "InventoryItem" ADD COLUMN "supplierName" TEXT;
ALTER TABLE "InventoryItem" ADD COLUMN "serviceName" TEXT;
