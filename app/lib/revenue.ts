// ─── Revenue ───
// The instructor's share of every sale. The platform keeps the rest. This is the
// single source of truth: per-instructor or per-course shares are out of scope.
export const INSTRUCTOR_REVENUE_SHARE = 0.8;

/**
 * The instructor's net earnings from a gross total, in cents. Apply it to the
 * summed gross, never per purchase, so rounding happens once.
 */
export function netFromGross(grossCents: number): number {
  return Math.floor(grossCents * INSTRUCTOR_REVENUE_SHARE);
}

const usdFormatter = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

export function formatUsd(cents: number): string {
  return usdFormatter.format(cents / 100);
}
