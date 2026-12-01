import { ChequeStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { conflict, notFound, ok, parseBody, route } from "@/lib/api";
import { requireManager } from "@/lib/authz";
import { chequeReturnSchema } from "@/lib/validation";
import { syncPurchaseOrderPaymentState } from "@/lib/ledger";

/**
 * PATCH /api/cheques/return — record a supplier cheque as bounced.
 *
 * A bounce means the money never actually moved, so the original
 * SupplierPayment must be undone. This writes a reversing (negative) payment
 * rather than deleting the original, keeping both events in the ledger, then
 * re-derives the purchase order's payment status.
 *
 * Previously this flipped the status enum and nothing else, so a bounced cheque
 * silently erased a real liability and the supplier still appeared paid.
 */
export const PATCH = route("PATCH /api/cheques/return", async (req) => {
  await requireManager();
  const body = await parseBody(req, chequeReturnSchema);

  const cheque = await prisma.supplierCheque.findUnique({
    where: { id: body.chequeId },
    include: {
      supplierPayment: {
        select: {
          id: true,
          amount: true,
          supplierId: true,
          purchaseOrderId: true,
          method: true,
          chequeGroup: true,
        },
      },
    },
  });

  if (!cheque) throw notFound("Cheque not found.");

  if (cheque.status === ChequeStatus.BOUNCED) {
    throw conflict(`Cheque ${cheque.chequeNumber} is already marked bounced.`);
  }

  if (cheque.status === ChequeStatus.CANCELLED) {
    throw conflict(`Cheque ${cheque.chequeNumber} was cancelled.`);
  }

  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.supplierCheque.updateMany({
      where: { id: cheque.id, status: cheque.status },
      data: { status: ChequeStatus.BOUNCED },
    });

    if (!updated.count) throw conflict("Cheque status changed. Refresh before processing it again.");

    const original = cheque.supplierPayment;

    const allocations = original.chequeGroup
      ? await tx.supplierPayment.findMany({ where: { chequeGroup: original.chequeGroup }, orderBy: { purchaseOrderId: "asc" } })
      : [original];
    for (const payment of allocations) {
      await tx.supplierPayment.create({
        data: {
          purchaseOrderId: payment.purchaseOrderId, supplierId: payment.supplierId,
          amount: payment.amount.negated(), method: payment.method,
          reference: `Reversal of bounced cheque ${cheque.chequeNumber}`, reversesId: payment.id,
        },
      });
      await syncPurchaseOrderPaymentState(tx, payment.purchaseOrderId);
    }
    const state = await tx.purchaseOrder.findUniqueOrThrow({ where: { id: original.purchaseOrderId } });

    return {
      chequeNumber: cheque.chequeNumber,
      reversedAmount: Number(cheque.amount),
      purchaseOrderId: original.purchaseOrderId,
      paymentStatus: state.paymentStatus,
      amountPaid: Number(state.amountPaid),
    };
  });

  return ok({
    ...result,
    message:
      `Cheque ${result.chequeNumber} marked bounced. Rs. ${result.reversedAmount.toFixed(2)} ` +
      `has been reinstated as owed to the supplier.`,
  });
});
