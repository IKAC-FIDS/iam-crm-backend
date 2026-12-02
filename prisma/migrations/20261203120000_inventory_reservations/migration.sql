ALTER TABLE "opportunity_line_items"
 ADD COLUMN "inventoryRequestId" TEXT,
 ADD COLUMN "reserveStock" BOOLEAN NOT NULL DEFAULT false,
 ADD COLUMN "stockDeducted" DECIMAL(18,2) NOT NULL DEFAULT 0,
 ADD COLUMN "stockDelivered" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "opportunity_line_items_inventoryRequestId_key" ON "opportunity_line_items"("inventoryRequestId");
ALTER TABLE "pipeline_stages" ADD COLUMN "releaseStockReservations" BOOLEAN NOT NULL DEFAULT false;
-- Bootstrap existing configured stop stages once; runtime uses the configurable flag.
UPDATE "pipeline_stages" SET "releaseStockReservations" = true
 WHERE "terminalType" = 'LOST' OR ("terminalType" = 'ON_HOLD' AND "code" <> 'HOLD_FOLLOW');
CREATE TABLE "inventory_balances" (
 "id" TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL, "productId" TEXT NOT NULL,
 "available" DECIMAL(18,2) NOT NULL DEFAULT 0 CHECK ("available" >= 0), "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "inventory_balance_product_fk" FOREIGN KEY ("productId") REFERENCES "product_catalog_items"("id") ON DELETE RESTRICT,
 CONSTRAINT "inventory_balance_org_fk" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE RESTRICT
);
CREATE UNIQUE INDEX "inventory_balances_organizationId_productId_key" ON "inventory_balances"("organizationId", "productId");
CREATE TABLE "inventory_movements" (
 "id" TEXT PRIMARY KEY, "organizationId" TEXT NOT NULL, "productId" TEXT NOT NULL,
 "opportunityId" TEXT, "actorId" TEXT NOT NULL, "delta" DECIMAL(18,2) NOT NULL,
 "reason" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "inventory_movements_organizationId_productId_createdAt_idx" ON "inventory_movements"("organizationId", "productId", "createdAt");
INSERT INTO "permissions" ("id", "action", "name", "description", "group", "isSystem", "isActive", "updatedAt") VALUES
 (gen_random_uuid()::text, 'inventory:manage', 'مدیریت موجودی انبار', 'افزایش و کاهش موجودی قابل تخصیص کالاها', 'inventory', true, true, CURRENT_TIMESTAMP) ON CONFLICT ("action") DO NOTHING;
