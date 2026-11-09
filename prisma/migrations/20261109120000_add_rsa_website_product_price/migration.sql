ALTER TABLE "product_catalog_items"
  ADD COLUMN "websiteInputPrice" DECIMAL(24,6) NOT NULL DEFAULT 0,
  ADD COLUMN "websiteProfitPercent" DECIMAL(7,3),
  ADD COLUMN "websitePriceIrr" DECIMAL(24,0) NOT NULL DEFAULT 0;

ALTER TABLE "product_price_histories"
  ADD COLUMN "websiteInputPrice" DECIMAL(24,6) NOT NULL DEFAULT 0,
  ADD COLUMN "websiteProfitPercent" DECIMAL(7,3),
  ADD COLUMN "websitePriceIrr" DECIMAL(24,0) NOT NULL DEFAULT 0;

UPDATE "product_catalog_items"
SET "websiteInputPrice" = "inPersonInputPrice",
    "websiteProfitPercent" = "inPersonProfitPercent",
    "websitePriceIrr" = "inPersonPriceIrr";

UPDATE "product_price_histories"
SET "websiteInputPrice" = "inPersonInputPrice",
    "websiteProfitPercent" = "inPersonProfitPercent",
    "websitePriceIrr" = "inPersonPriceIrr";
