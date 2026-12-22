import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "~/db";
import { courses, purchases } from "~/db/schema";
import { netFromGross } from "~/lib/revenue";
import { rangeStart, type AnalyticsRange } from "~/lib/analytics-range";

// ─── Analytics Service ───
// Aggregate queries for the instructor analytics page, one function per metric.
// Amounts are USD cents. Uses positional parameters (project convention).

/** Gross revenue and the instructor's net share for purchases in the range. */
export function getEarnings(
  instructorId: number,
  range: AnalyticsRange,
  now: Date
) {
  const since = rangeStart(range, now);
  const row = db
    .select({ gross: sql<number>`coalesce(sum(${purchases.amountPaid}), 0)` })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(
      and(
        eq(courses.instructorId, instructorId),
        since ? gte(purchases.createdAt, since) : undefined
      )
    )
    .get();

  const gross = row?.gross ?? 0;
  return { gross, net: netFromGross(gross) };
}
