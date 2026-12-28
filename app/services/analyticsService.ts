import { and, asc, desc, eq, gte, lt, sql, type SQL } from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import { db } from "~/db";
import {
  coupons,
  courseRatings,
  courses,
  enrollments,
  lessonProgress,
  lessons,
  LessonProgressStatus,
  modules,
  purchases,
  quizzes,
  users,
} from "~/db/schema";
import { getUnansweredQuestions } from "~/services/commentService";
import { getQuizStats } from "~/services/quizScoringService";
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
import { BIGGEST_DROPS, STALLED_AFTER_DAYS } from "~/lib/analytics-engagement";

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

// The two event streams the overview totals and charts: sales (summing the
// amount paid, by purchase date) and enrollments (counted, by enrollment date).
const SALES: EventStream = {
  table: purchases,
  courseId: purchases.courseId,
  at: purchases.createdAt,
  total: sql<number>`coalesce(sum(${purchases.amountPaid}), 0)`,
};
const ENROLLMENTS: EventStream = {
  table: enrollments,
  courseId: enrollments.courseId,
  at: enrollments.enrolledAt,
  total: sql<number>`count(*)`,
};
type EventStream = {
  table: SQLiteTable;
  courseId: SQLiteColumn;
  at: SQLiteColumn;
  total: SQL<number>;
};

/** The instructor's courses, or just the selected one. */
function ownCourses(instructorId: number, courseId: number | null) {
  return and(
    eq(courses.instructorId, instructorId),
    courseId === null ? undefined : eq(courses.id, courseId)
  );
}

/** Keeps the stream to the instructor's courses (or one of them) inside the window. */
function inScope(
  stream: EventStream,
  instructorId: number,
  window: TimeWindow,
  courseId: number | null = null
) {
  return and(ownCourses(instructorId, courseId), inWindow(stream.at, window));
}

function totalIn(stream: EventStream, instructorId: number, window: TimeWindow) {
  const row = db
    .select({ total: stream.total })
    .from(stream.table)
    .innerJoin(courses, eq(stream.courseId, courses.id))
    .where(inScope(stream, instructorId, window))
    .get();
  return row?.total ?? 0;
}

/** Runs a metric over the period before the range; null for all-time. */
function forPreviousPeriod<T>(
  range: AnalyticsRange,
  now: Date,
  metric: (window: TimeWindow) => T
): T | null {
  const window = previousRangeWindow(range, now);
  return window ? metric(window) : null;
}

function earningsIn(instructorId: number, window: TimeWindow) {
  const gross = totalIn(SALES, instructorId, window);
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
  return forPreviousPeriod(range, now, (window) => earningsIn(instructorId, window));
}

/** Enrollments in the instructor's courses made inside the range. */
export function getEnrollmentCount(
  instructorId: number,
  range: AnalyticsRange,
  now: Date
) {
  return totalIn(ENROLLMENTS, instructorId, rangeWindow(range, now));
}

/** Enrollments for the period before the range, or null for all-time. */
export function getPreviousEnrollmentCount(
  instructorId: number,
  range: AnalyticsRange,
  now: Date
) {
  return forPreviousPeriod(range, now, (window) =>
    totalIn(ENROLLMENTS, instructorId, window)
  );
}

/**
 * The stream's totals per chart period across the range, zero-filling gaps.
 * Totals are summed per UTC day in SQL, then folded into weeks or months.
 */
function seriesFor(
  stream: EventStream,
  instructorId: number,
  range: AnalyticsRange,
  now: Date
) {
  const day = sql<string>`substr(${stream.at}, 1, 10)`;
  const days = db
    .select({ day, total: stream.total })
    .from(stream.table)
    .innerJoin(courses, eq(stream.courseId, courses.id))
    .where(inScope(stream, instructorId, rangeWindow(range, now)))
    .groupBy(day)
    .orderBy(day)
    .all();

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
  return seriesFor(SALES, instructorId, range, now).map(({ period, total }) => ({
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
  return seriesFor(ENROLLMENTS, instructorId, range, now).map(({ period, total }) => ({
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

  const engagementBy = engagementByCourse(instructorId, now);

  return owned.map(({ id }) => {
    const gross = salesBy.get(id)?.gross ?? 0;
    const rating = ratingsBy.get(id);
    const engagement = engagementBy.get(id);
    return {
      courseId: id,
      gross,
      net: netFromGross(gross),
      buyers: salesBy.get(id)?.buyers ?? 0,
      students: studentsBy.get(id) ?? 0,
      averageRating: rating?.averageRating ?? null,
      ratingCount: rating?.ratingCount ?? 0,
      unansweredQuestions: unanswered.get(id) ?? 0,
      completionRate: engagement?.completionRate ?? null,
      averageProgress: engagement?.averageProgress ?? null,
      stalled: engagement?.stalled ?? 0,
    };
  });
}

// ─── Buyers, PPP, countries and team seats ───
// These metrics filter to one course when `courseId` is given. The caller has
// already checked that the course belongs to the instructor.

/** Coupons on the purchase row: its team seats, zero if it wasn't for a team. */
const teamSeats = sql<number>`(select count(*) from ${coupons} where ${coupons.purchaseId} = ${purchases.id})`;

/** Seats the purchase paid for: one per team coupon, or one for a solo purchase. */
const paidSeats = sql<number>`max(1, ${teamSeats})`;

/** Share of the list value a purchase didn't pay; null for a free course. */
const pppDiscount = sql<number>`1 - ${purchases.amountPaid} * 1.0 / nullif(${purchases.listPrice} * ${paidSeats}, 0)`;

/** Purchases of the instructor's courses (or one of them) in the range. */
function salesInRange(
  instructorId: number,
  range: AnalyticsRange,
  now: Date,
  courseId: number | null
) {
  return inScope(SALES, instructorId, rangeWindow(range, now), courseId);
}

/**
 * Revenue PPP discounts cost: list price × seats − amount paid, summed over
 * purchases in the range, and as a share of what they would have paid at list
 * price. Share is null when there were no sales.
 */
export function getPppLoss(
  instructorId: number,
  range: AnalyticsRange,
  now: Date,
  courseId: number | null = null
) {
  const row = db
    .select({
      listValue: sql<number>`coalesce(sum(${purchases.listPrice} * ${paidSeats}), 0)`,
      paid: sql<number>`coalesce(sum(${purchases.amountPaid}), 0)`,
    })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(salesInRange(instructorId, range, now, courseId))
    .get();
  const listValue = row?.listValue ?? 0;
  const loss = listValue - (row?.paid ?? 0);
  return { loss, listValue, share: listValue > 0 ? loss / listValue : null };
}

/**
 * Purchases, gross, net and average PPP discount per country for purchases
 * in the range, highest gross first. A purchase with no country is grouped
 * under `null`. The discount is a fraction averaged per purchase, and is null
 * when every purchase was of a free course.
 */
export function getRevenueByCountry(
  instructorId: number,
  range: AnalyticsRange,
  now: Date,
  courseId: number | null = null
) {
  const gross = sql<number>`sum(${purchases.amountPaid})`;
  return db
    .select({
      country: purchases.country,
      purchases: sql<number>`count(*)`,
      gross,
      averageDiscount: sql<number | null>`avg(${pppDiscount})`,
    })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(salesInRange(instructorId, range, now, courseId))
    .groupBy(purchases.country)
    .orderBy(desc(gross), purchases.country)
    .all()
    .map((row) => ({ ...row, net: netFromGross(row.gross) }));
}

/**
 * Team seats bought but not yet redeemed, all-time: the total, plus one row
 * per team purchase that still has unused seats, newest first. Teams have no
 * name, so each row carries the purchaser who bought for the team.
 */
export function getUnusedTeamSeats(instructorId: number, courseId: number | null = null) {
  const redeemed = sql<number>`count(${coupons.redeemedByUserId})`;
  const rows = db
    .select({
      purchaseId: purchases.id,
      teamId: coupons.teamId,
      buyerName: users.name,
      buyerEmail: users.email,
      courseId: courses.id,
      courseTitle: courses.title,
      purchasedAt: purchases.createdAt,
      bought: sql<number>`count(*)`,
      redeemed,
    })
    .from(coupons)
    .innerJoin(purchases, eq(coupons.purchaseId, purchases.id))
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .innerJoin(users, eq(purchases.userId, users.id))
    .where(ownCourses(instructorId, courseId))
    .groupBy(purchases.id, coupons.teamId)
    .having(sql`count(*) > ${redeemed}`)
    .orderBy(desc(purchases.createdAt), desc(purchases.id))
    .all()
    .map((row) => ({ ...row, unused: row.bought - row.redeemed }));

  return {
    unused: rows.reduce((total, row) => total + row.unused, 0),
    purchases: rows,
  };
}

const TOP_BUYERS_LIMIT = 10;

/**
 * The buyers who paid the most for the instructor's courses in the range:
 * total paid, number of purchases, and team seats bought (coupons on their
 * purchases; zero for buyers who only bought for themselves).
 */
export function getTopBuyers(
  instructorId: number,
  range: AnalyticsRange,
  now: Date,
  courseId: number | null = null
) {
  const totalSpent = sql<number>`sum(${purchases.amountPaid})`;
  return db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      totalSpent,
      purchases: sql<number>`count(*)`,
      teamSeats: sql<number>`sum(${teamSeats})`,
    })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .innerJoin(users, eq(purchases.userId, users.id))
    .where(salesInRange(instructorId, range, now, courseId))
    .groupBy(users.id)
    .orderBy(desc(totalSpent), users.name)
    .limit(TOP_BUYERS_LIMIT)
    .all();
}

/**
 * Buying and studying counted apart. Buyers are distinct purchasers by
 * purchase date; students are distinct enrolled users by enrollment date.
 * A buyer counts as not enrolled if they bought a course in the range and
 * have no enrollment in that course at all, as team purchasers often do. A
 * student joined through a team seat if they redeemed a coupon for the course
 * they enrolled in.
 */
export function getBuyersAndStudents(
  instructorId: number,
  range: AnalyticsRange,
  now: Date,
  courseId: number | null = null
) {
  const enrolledInPurchase = db
    .select({ id: enrollments.id })
    .from(enrollments)
    .where(
      and(eq(enrollments.userId, purchases.userId), eq(enrollments.courseId, purchases.courseId))
    );
  const buyerCounts = db
    .select({
      buyers: sql<number>`count(distinct ${purchases.userId})`,
      buyersNeverEnrolled: sql<number>`count(distinct case when not exists ${enrolledInPurchase} then ${purchases.userId} end)`,
    })
    .from(purchases)
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(salesInRange(instructorId, range, now, courseId))
    .get();

  const redeemedSeat = db
    .select({ id: coupons.id })
    .from(coupons)
    .where(
      and(
        eq(coupons.redeemedByUserId, enrollments.userId),
        eq(coupons.courseId, enrollments.courseId)
      )
    );
  const studentCounts = db
    .select({
      students: sql<number>`count(distinct ${enrollments.userId})`,
      teamSeatStudents: sql<number>`count(distinct case when exists ${redeemedSeat} then ${enrollments.userId} end)`,
    })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(inScope(ENROLLMENTS, instructorId, rangeWindow(range, now), courseId))
    .get();

  return {
    buyers: buyerCounts?.buyers ?? 0,
    students: studentCounts?.students ?? 0,
    buyersNeverEnrolled: buyerCounts?.buyersNeverEnrolled ?? 0,
    teamSeatStudents: studentCounts?.teamSeatStudents ?? 0,
  };
}

// ─── Engagement ───
// Completion, progress, the drop-off funnel and stalled students. These are
// all-time in v1, whatever range is selected.

/**
 * The enrolled student's completed-lesson rows in the enrollment's course, as
 * a correlated subquery selecting `value`. There is at most one row per
 * student and lesson.
 */
function completionsInCourse(value: SQL) {
  return db
    .select({ value })
    .from(lessonProgress)
    .innerJoin(lessons, eq(lessonProgress.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(
      and(
        eq(modules.courseId, enrollments.courseId),
        eq(lessonProgress.userId, enrollments.userId),
        eq(lessonProgress.status, LessonProgressStatus.Completed)
      )
    );
}

/**
 * Every enrollment in the instructor's courses (or one of them), with its
 * completed lessons and last activity: the latest lesson completion, or the
 * enrollment date if there is none.
 */
function enrollmentActivity(instructorId: number, courseId: number | null = null) {
  const latestCompletion = completionsInCourse(sql`max(${lessonProgress.completedAt})`);
  return db
    .select({
      enrollmentId: enrollments.id,
      courseId: enrollments.courseId,
      userId: enrollments.userId,
      name: users.name,
      email: users.email,
      completedAt: enrollments.completedAt,
      completedLessons: sql<number>`${completionsInCourse(sql`count(*)`)}`,
      lastActivityAt: sql<string>`coalesce(${latestCompletion}, ${enrollments.enrolledAt})`,
    })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .innerJoin(users, eq(enrollments.userId, users.id))
    .where(ownCourses(instructorId, courseId))
    .all();
}

/** Lessons per course for the instructor's courses (or one of them); quizzes aren't lessons. */
function lessonCounts(instructorId: number, courseId: number | null = null) {
  const rows = db
    .select({ courseId: modules.courseId, lessons: sql<number>`count(*)` })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(ownCourses(instructorId, courseId))
    .groupBy(modules.courseId)
    .all();
  return new Map(rows.map((row) => [row.courseId, row.lessons]));
}

const DAY_MS = 24 * 60 * 60 * 1000;

function msSinceActivity(enrollment: { lastActivityAt: string }, now: Date) {
  return now.getTime() - new Date(enrollment.lastActivityAt).getTime();
}

/** An unfinished enrollment whose last activity is more than 14 days before `now`. */
function isStalled(
  enrollment: { completedAt: string | null; lastActivityAt: string },
  now: Date
) {
  return (
    enrollment.completedAt === null &&
    msSinceActivity(enrollment, now) > STALLED_AFTER_DAYS * DAY_MS
  );
}

/**
 * Completion rate (completed enrollments ÷ enrollments), stalled enrollments
 * and average progress
 * (mean share of the course's lessons completed, every lesson weighted
 * equally) per course. Courses without enrollments are left out; average
 * progress is null for a course with no lessons.
 */
function engagementByCourse(instructorId: number, now: Date) {
  const lessonsBy = lessonCounts(instructorId);
  const totals = new Map<
    number,
    { enrollments: number; completed: number; stalled: number; lessonsDone: number }
  >();
  for (const row of enrollmentActivity(instructorId)) {
    const total = totals.get(row.courseId) ?? {
      enrollments: 0,
      completed: 0,
      stalled: 0,
      lessonsDone: 0,
    };
    total.enrollments += 1;
    if (row.completedAt !== null) total.completed += 1;
    if (isStalled(row, now)) total.stalled += 1;
    total.lessonsDone += row.completedLessons;
    totals.set(row.courseId, total);
  }
  return new Map(
    [...totals].map(([courseId, total]) => {
      const lessonTotal = lessonsBy.get(courseId) ?? 0;
      return [
        courseId,
        {
          completionRate: total.completed / total.enrollments,
          stalled: total.stalled,
          averageProgress:
            lessonTotal > 0 ? total.lessonsDone / (total.enrollments * lessonTotal) : null,
        },
      ];
    })
  );
}

/**
 * The course's lessons in funnel order: by module position, then lesson
 * position. Ids break ties, so modules sharing a position stay whole.
 */
function lessonsInOrder(instructorId: number, courseId: number) {
  return db
    .select({
      lessonId: lessons.id,
      title: lessons.title,
      moduleId: modules.id,
      moduleTitle: modules.title,
    })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(ownCourses(instructorId, courseId))
    .orderBy(asc(modules.position), asc(modules.id), asc(lessons.position), asc(lessons.id))
    .all();
}

/**
 * The course's lessons in funnel order, plus each enrolled student's reach:
 * the index (in `order`) of their furthest completed lesson. Students who
 * completed nothing are absent from `furthest`.
 */
function courseReach(instructorId: number, courseId: number) {
  const order = lessonsInOrder(instructorId, courseId);
  return { order, furthest: furthestLessonIndexes(courseId, order) };
}

function furthestLessonIndexes(courseId: number, order: { lessonId: number }[]) {
  const indexOf = new Map(order.map((lesson, index) => [lesson.lessonId, index]));
  const completions = db
    .select({ userId: enrollments.userId, lessonId: lessonProgress.lessonId })
    .from(enrollments)
    .innerJoin(lessonProgress, eq(lessonProgress.userId, enrollments.userId))
    .innerJoin(lessons, eq(lessonProgress.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(
      and(
        eq(enrollments.courseId, courseId),
        eq(modules.courseId, courseId),
        eq(lessonProgress.status, LessonProgressStatus.Completed)
      )
    )
    .all();

  const furthest = new Map<number, number>();
  for (const { userId, lessonId } of completions) {
    const index = indexOf.get(lessonId);
    if (index === undefined) continue;
    furthest.set(userId, Math.max(furthest.get(userId) ?? -1, index));
  }
  return furthest;
}

/**
 * The drop-off funnel, all-time. Each lesson's bar is the share of enrolled
 * students whose furthest completed lesson is at or beyond it, so skipped
 * lessons count as passed and the bars never go up. Lessons are grouped by
 * module, with reach at the module's first and last lesson and the drop
 * between them. A lesson's drop is from the lesson before it; the first
 * lesson has none. The 3 biggest drops are flagged (earlier lessons win
 * ties, and a zero drop never counts), as are the modules holding them.
 * Shares are 0 when nobody is enrolled.
 */
export function getLessonFunnel(instructorId: number, courseId: number) {
  const { order, furthest } = courseReach(instructorId, courseId);
  const enrolledRow = db
    .select({ enrolled: sql<number>`count(distinct ${enrollments.userId})` })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(ownCourses(instructorId, courseId))
    .get();
  const enrolled = enrolledRow?.enrolled ?? 0;
  const shareOf = (count: number) => (enrolled > 0 ? count / enrolled : 0);

  // reachedAt[i] = students whose reach is at or beyond lesson i.
  const reachedAt = new Array<number>(order.length).fill(0);
  for (const index of furthest.values()) reachedAt[index] += 1;
  for (let i = order.length - 2; i >= 0; i--) reachedAt[i] += reachedAt[i + 1];

  const drops = order.map((_, index) =>
    index === 0 ? null : shareOf(reachedAt[index - 1] - reachedAt[index])
  );
  const biggestDrops = new Set(
    drops
      .map((drop, index) => ({ drop: drop ?? 0, index }))
      .filter(({ drop }) => drop > 0)
      .sort((a, b) => b.drop - a.drop || a.index - b.index)
      .slice(0, BIGGEST_DROPS)
      .map(({ index }) => index)
  );

  const byModule = new Map<number, { title: string; indexes: number[] }>();
  order.forEach((lesson, index) => {
    const mod = byModule.get(lesson.moduleId) ?? { title: lesson.moduleTitle, indexes: [] };
    mod.indexes.push(index);
    byModule.set(lesson.moduleId, mod);
  });

  const funnelModules = [...byModule].map(([moduleId, { title, indexes }]) => {
    const first = reachedAt[indexes[0]];
    const last = reachedAt[indexes[indexes.length - 1]];
    return {
      moduleId,
      title,
      firstShare: shareOf(first),
      lastShare: shareOf(last),
      drop: shareOf(first - last),
      hasBiggestDrop: indexes.some((index) => biggestDrops.has(index)),
      lessons: indexes.map((index) => ({
        lessonId: order[index].lessonId,
        title: order[index].title,
        reached: reachedAt[index],
        share: shareOf(reachedAt[index]),
        drop: drops[index],
        isBiggestDrop: biggestDrops.has(index),
      })),
    };
  });

  return { enrolled, modules: funnelModules };
}

/**
 * Stalled students on the course (see `isStalled`), longest inactive first,
 * with their furthest completed lesson (null if none) and whole days since
 * their last activity.
 */
export function getStalledStudents(instructorId: number, courseId: number, now: Date) {
  const stalled = enrollmentActivity(instructorId, courseId).filter((row) => isStalled(row, now));
  if (stalled.length === 0) return [];

  const { order, furthest } = courseReach(instructorId, courseId);

  return stalled
    .map((row) => {
      const index = furthest.get(row.userId);
      return {
        enrollmentId: row.enrollmentId,
        userId: row.userId,
        name: row.name,
        email: row.email,
        furthestLesson: index === undefined ? null : order[index].title,
        daysInactive: Math.floor(msSinceActivity(row, now) / DAY_MS),
      };
    })
    .sort((a, b) => b.daysInactive - a.daysInactive || a.name.localeCompare(b.name));
}

// ─── Quizzes ───
// Per-quiz results for the course deep dive. All-time, like engagement,
// whatever range is selected.

/**
 * The course's quizzes in lesson order (module position, then lesson
 * position), each with its all-time stats judged by every student's best
 * attempt (see `getQuizStats`). Average score and pass rate are null for a
 * quiz nobody has attempted, so it doesn't read as a 0% failure.
 */
export function getQuizStatsForCourse(instructorId: number, courseId: number) {
  return db
    .select({
      quizId: quizzes.id,
      title: quizzes.title,
      lessonTitle: lessons.title,
      moduleTitle: modules.title,
    })
    .from(quizzes)
    .innerJoin(lessons, eq(quizzes.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(ownCourses(instructorId, courseId))
    .orderBy(
      asc(modules.position),
      asc(modules.id),
      asc(lessons.position),
      asc(lessons.id),
      asc(quizzes.id)
    )
    .all()
    .map((quiz) => {
      const stats = getQuizStats(quiz.quizId);
      const attempted = stats.students > 0;
      return {
        ...quiz,
        attempts: stats.attempts,
        students: stats.students,
        averageScore: attempted ? stats.averageScore : null,
        passRate: attempted ? stats.passRate : null,
      };
    });
}
