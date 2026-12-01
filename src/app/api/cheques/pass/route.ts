import { ChequeStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { badRequest, conflict, notFound, ok, parseBody, route } from "@/lib/api";
import { requireManager } from "@/lib/authz";
import { chequePassSchema } from "@/lib/validation";

/**
 * PATCH /api/cheques/pass — mark a supplier cheque as cleared by the bank.
 *
 * No ledger change: the SupplierPayment was recorded when the cheque was
 * issued, and clearing merely confirms it. Only a bounce moves money back
 * (see ../return).
 */
export const PATCH = route("PATCH /api/cheques/pass", async (req) => {
  await requireManager();
  const body = await parseBody(req, chequePassSchema);

  const passedDate = new Date(body.passedDate);
  const endOfToday = new Date();
  endOfToday.setHours(23, 59, 59, 999);
  if (passedDate > endOfToday) throw badRequest("Clearing date cannot be in the future.");

  const cheque = await prisma.supplierCheque.findUnique({
    where: { id: body.chequeId },
    select: { id: true, status: true, chequeNumber: true },
  });

  if (!cheque) throw notFound("Cheque not found.");

  if (cheque.status !== ChequeStatus.PENDING) {
    throw conflict(
      `Cheque ${cheque.chequeNumber} is already marked ${cheque.status.toLowerCase()}.`
    );
  }

  const updated = await prisma.supplierCheque.updateMany({
    where: { id: body.chequeId, status: ChequeStatus.PENDING },
    data: { status: ChequeStatus.CLEARED, passedDate: new Date(body.passedDate) },

  });

  if (!updated.count) throw conflict("Cheque status changed. Refresh and try again.");
  return ok({ id: cheque.id, chequeNumber: cheque.chequeNumber, status: ChequeStatus.CLEARED, passedDate });
});
