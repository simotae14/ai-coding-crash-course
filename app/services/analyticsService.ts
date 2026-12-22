import { and, eq, gte, lt, sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { db } from "~/db";
import { courseRatings, courses, enrollments, purchases } from "~/db/schema";
import { getUnansweredQuestions } from "~/services/commentService";
import { netFromGross } from "~/lib/revenue";
import {
  bucketOf,
  bucketUnit,
  previousRangeWindow,
  rangePeriods,
  rangeWindow,
  type AnalyticsRange,
  type TimeWindow,
} from "~/lib/analytics-range";

// ─── Analytics Service ───
// Aggregate queries for the instructor analytics page, one function per metric.
// Amounts are USD cents. Uses positional parameters (project convention).

/** Conditions keeping a timestamp column inside a window. */
function inWindow(column: SQLiteColumn, window: TimeWindow): SQL | undefined {
  return and(
    window.start ? gte(column, window.start) : undefined,
    window.end ? lt(column, window.end) : undefined
  );
}

function earningsIn(instructorId: number, window: TimeWindow) {
  const row = db
    .select({ gross: sql<number>`coalesce(sum(${purchases.amountPaid}), 0)` })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(
      and(
        eq(courses.instructorId, instructorId),
        inWindow(purchases.createdAt, window)
      )
    )
    .get();

  const gross = row?.gross ?? 0;
  return { gross, net: netFromGross(gross) };
}

/** Gross revenue and the instructor's net share for purchases in the range. */
export function getEarnings(
  instructorId: number,
  range: AnalyticsRange,
  now: Date
) {
  return earningsIn(instructorId, rangeWindow(range, now));
}

/** Earnings for the period before the range, or null for all-time. */
export function getPreviousEarnings(
  instructorId: number,
  range: AnalyticsRange,
  now: Date
) {
  const window = previousRangeWindow(range, now);
  return window ? earningsIn(instructorId, window) : null;
}

function enrollmentsIn(instructorId: number, window: TimeWindow) {
  const row = db
    .select({ count: sql<number>`count(*)` })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(
      and(
        eq(courses.instructorId, instructorId),
        inWindow(enrollments.enrolledAt, window)
      )
    )
    .get();
  return row?.count ?? 0;
}

/** Enrollments in the instructor's courses made inside the range. */
export function getEnrollmentCount(
  instructorId: number,
  range: AnalyticsRange,
  now: Date
) {
  return enrollmentsIn(instructorId, rangeWindow(range, now));
}

/** Enrollments for the period before the range, or null for all-time. */
export function getPreviousEnrollmentCount(
  instructorId: number,
  range: AnalyticsRange,
  now: Date
) {
  const window = previousRangeWindow(range, now);
  return window ? enrollmentsIn(instructorId, window) : null;
}

/**
 * Spreads per-day totals over the range's chart periods, zero-filling gaps.
 * `days` must be sorted by day.
 */
function toPeriods(
  range: AnalyticsRange,
  now: Date,
  days: { day: string; total: number }[]
) {
  const unit = bucketUnit(range);
  const totals = new Map<string, number>();
  for (const { day, total } of days) {
    const period = bucketOf(day, unit);
    totals.set(period, (totals.get(period) ?? 0) + total);
  }
  return rangePeriods(range, now, days[0]?.day ?? null).map((period) => ({
    period,
    total: totals.get(period) ?? 0,
  }));
}

/** Gross and net revenue per chart period across the range. */
export function getRevenueSeries(
  instructorId: number,
  range: AnalyticsRange,
  now: Date
) {
  const day = sql<string>`substr(${purchases.createdAt}, 1, 10)`;
  const days = db
    .select({ day, total: sql<number>`sum(${purchases.amountPaid})` })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(
      and(
        eq(courses.instructorId, instructorId),
        inWindow(purchases.createdAt, rangeWindow(range, now))
      )
    )
    .groupBy(day)
    .orderBy(day)
    .all();

  return toPeriods(range, now, days).map(({ period, total }) => ({
    period,
    gross: total,
    net: netFromGross(total),
  }));
}

/** Enrollments per chart period across the range. */
export function getEnrollmentSeries(
  instructorId: number,
  range: AnalyticsRange,
  now: Date
) {
  const day = sql<string>`substr(${enrollments.enrolledAt}, 1, 10)`;
  const days = db
    .select({ day, total: sql<number>`count(*)` })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(
      and(
        eq(courses.instructorId, instructorId),
        inWindow(enrollments.enrolledAt, rangeWindow(range, now))
      )
    )
    .groupBy(day)
    .orderBy(day)
    .all();

  return toPeriods(range, now, days).map(({ period, total }) => ({
    period,
    enrollments: total,
  }));
}

/**
 * One row per course the instructor owns, whatever its status. Revenue and
 * buyers use the purchase date, students the enrollment date; ratings and
 * unanswered questions are all-time. A team purchase is one row, so it counts
 * once at its full amount and its purchaser as one buyer.
 */
export function getCourseBreakdown(
  instructorId: number,
  range: AnalyticsRange,
  now: Date
) {
  const window = rangeWindow(range, now);
  const ownCourse = eq(courses.instructorId, instructorId);

  const owned = db
    .select({ id: courses.id })
    .from(courses)
    .where(ownCourse)
    .all();

  const sales = db
    .select({
      courseId: purchases.courseId,
      gross: sql<number>`sum(${purchases.amountPaid})`,
      buyers: sql<number>`count(distinct ${purchases.userId})`,
    })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(and(ownCourse, inWindow(purchases.createdAt, window)))
    .groupBy(purchases.courseId)
    .all();

  const students = db
    .select({
      courseId: enrollments.courseId,
      students: sql<number>`count(distinct ${enrollments.userId})`,
    })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(and(ownCourse, inWindow(enrollments.enrolledAt, window)))
    .groupBy(enrollments.courseId)
    .all();

  const ratings = db
    .select({
      courseId: courseRatings.courseId,
      averageRating: sql<number>`avg(${courseRatings.rating})`,
      ratingCount: sql<number>`count(*)`,
    })
    .from(courseRatings)
    .innerJoin(courses, eq(courseRatings.courseId, courses.id))
    .where(ownCourse)
    .groupBy(courseRatings.courseId)
    .all();

  const unanswered = new Map<number, number>();
  for (const question of getUnansweredQuestions(instructorId)) {
    unanswered.set(question.courseId, (unanswered.get(question.courseId) ?? 0) + 1);
  }

  const salesBy = new Map(sales.map((row) => [row.courseId, row]));
  const studentsBy = new Map(students.map((row) => [row.courseId, row.students]));
  const ratingsBy = new Map(ratings.map((row) => [row.courseId, row]));

  return owned.map(({ id }) => {
    const gross = salesBy.get(id)?.gross ?? 0;
    const rating = ratingsBy.get(id);
    return {
      courseId: id,
      gross,
      net: netFromGross(gross),
      buyers: salesBy.get(id)?.buyers ?? 0,
      students: studentsBy.get(id) ?? 0,
      averageRating: rating?.averageRating ?? null,
      ratingCount: rating?.ratingCount ?? 0,
      unansweredQuestions: unanswered.get(id) ?? 0,
    };
  });
}
