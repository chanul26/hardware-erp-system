// Allocate whole cents by cumulative weight. Adjacent slices share a boundary,
// so their rounded credits add up to exactly the original amount.
export function allocatedCents(cents: number, before: number, after: number, total: number) {
  if (!total) return 0;
  const denominator = BigInt(total);
  const boundary = (weight: number) =>
    (BigInt(cents) * BigInt(weight) + denominator / BigInt(2)) / denominator;
  return Number(boundary(after) - boundary(before));
}

type SaleLine = { id: string; quantity: unknown; totalPrice: unknown };

export function refundableLines(lines: SaleLine[], discount: number) {
  const sales = lines.filter(line => Number(line.quantity) > 0).sort((a, b) => a.id.localeCompare(b.id));
  const cents = (line: SaleLine) => Math.round(Number(line.totalPrice) * 100);
  const gross = sales.reduce((sum, line) => sum + cents(line), 0);
  const net = Math.max(0, gross - Math.round(discount * 100));
  const result = new Map<string, number>();
  let before = 0;
  for (const line of sales) {
    const after = before + cents(line);
    result.set(line.id, allocatedCents(net, before, after, gross));
    before = after;
  }
  return result;
}

export function returnCredit(lineCents: number, sold: number, returned: number, requested: number, refundedAmount: number) {
  const before = Math.round(returned * 1000);
  const entitlement = allocatedCents(lineCents, 0, before + Math.round(requested * 1000), Math.round(sold * 1000));
  return Math.max(0, entitlement - Math.round(refundedAmount * 100)) / 100;
}
