ALTER TABLE "BillItem" ADD COLUMN "refundedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0;
-- Earlier versions credited the gross sale price for each unit returned.
UPDATE "BillItem" SET "refundedAmount" = ROUND("returnedQty" * "unitPrice", 2)
WHERE "returnedQty" > 0 AND "quantity" > 0;

CREATE TABLE "MoneyDeletion" (
    "transactionId" TEXT PRIMARY KEY,
    "deletedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedBy" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "entry" JSONB NOT NULL
);

-- Full returns identify all covered units unambiguously. Earlier partial
-- returns lack serial selections, so their warranties need individual review.
UPDATE "Warranty" w SET status = 'VOID', "updatedAt" = CURRENT_TIMESTAMP
WHERE w.status <> 'VOID' AND (
    EXISTS (SELECT 1 FROM "BillItem" l WHERE l.id = w."billItemId"
            AND l.quantity > 0 AND l."returnedQty" >= l.quantity)
    OR EXISTS (SELECT 1 FROM "WarrantyClaim" c WHERE c."warrantyId" = w.id
               AND c.status = 'RESOLVED' AND c.resolution IN ('REFUND','REPLACE'))
);

ALTER TABLE "SupplierPayment" ADD COLUMN "chequeGroup" TEXT;
CREATE INDEX "SupplierPayment_chequeGroup_idx" ON "SupplierPayment"("chequeGroup");
