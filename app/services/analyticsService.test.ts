import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { eq } from "drizzle-orm";
import * as schema from "~/db/schema";
import type { AnalyticsRange } from "~/lib/analytics-range";
import { isPassingScore } from "~/lib/quiz";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

import {
  getBuyersAndStudents,
  getCourseBreakdown,
  getEarnings,
  getEnrollmentCount,
  getPreviousEarnings,
  getEnrollmentSeries,
  getLessonFunnel,
  getQuizStatsForCourse,
  getStalledStudents,
  getPppLoss,
  getRevenueByCountry,
  getPreviousEnrollmentCount,
  getRevenueSeries,
  getTopBuyers,
  getUnusedTeamSeats,
} from "./analyticsService";

const NOW = new Date("2026-06-30T12:00:00.000Z");

function daysAgo(days: number) {
  return new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

type PurchaseOptions = { listPrice?: number; country?: string | null };

function addPurchase(
  courseId: number,
  amountPaid: number,
  createdAt: string,
  userId = base.user.id,
  { listPrice = amountPaid, country = "US" }: PurchaseOptions = {}
) {
  return testDb
    .insert(schema.purchases)
    .values({ userId, courseId, amountPaid, listPrice, country, createdAt })
    .returning()
    .get();
}

/** A team purchase: one purchase row with a coupon per seat, the first `redeemed` taken. */
function addTeamPurchase(
  courseId: number,
  amountPaid: number,
  seats: number,
  createdAt: string,
  { userId = base.user.id, redeemed = 0, ...options }: PurchaseOptions & {
    userId?: number;
    redeemed?: number;
  } = {}
) {
  const purchase = addPurchase(courseId, amountPaid, createdAt, userId, options);
  const team = testDb.insert(schema.teams).values({}).returning().get();
  for (let seat = 0; seat < seats; seat++) {
    const redeemer = seat < redeemed ? addStudent().id : null;
    testDb
      .insert(schema.coupons)
      .values({
        teamId: team.id,
        courseId,
        code: `TEAM-${purchase.id}-${seat}`,
        purchaseId: purchase.id,
        redeemedByUserId: redeemer,
        redeemedAt: redeemer ? createdAt : null,
      })
      .run();
  }
  return { purchase, team };
}

/** Redeems the next free team seat on the course for the user. */
function redeemSeat(courseId: number, userId: number) {
  const seat = testDb
    .select()
    .from(schema.coupons)
    .all()
    .find((coupon) => coupon.courseId === courseId && coupon.redeemedByUserId === null);
  if (!seat) throw new Error("No free seat");
  testDb
    .update(schema.coupons)
    .set({ redeemedByUserId: userId, redeemedAt: NOW.toISOString() })
    .where(eq(schema.coupons.id, seat.id))
    .run();
}

let courseCounter = 0;
let studentCounter = 0;

function addStudent() {
  studentCounter += 1;
  const email = `student${studentCounter}@example.com`;
  return testDb
    .insert(schema.users)
    .values({ name: `Student ${studentCounter}`, email, role: schema.UserRole.Student })
    .returning()
    .get();
}

function addEnrollment(courseId: number, enrolledAt: string, userId = addStudent().id) {
  return testDb
    .insert(schema.enrollments)
    .values({ userId, courseId, enrolledAt })
    .returning()
    .get();
}

function addInstructor(email: string) {
  return testDb
    .insert(schema.users)
    .values({ name: email, email, role: schema.UserRole.Instructor })
    .returning()
    .get();
}

function addCourse(instructorId: number, status: schema.CourseStatus) {
  courseCounter += 1;
  return testDb
    .insert(schema.courses)
    .values({
      title: `Course ${courseCounter}`,
      slug: `course-${courseCounter}`,
      description: "A course",
      salesCopy: "Sales copy",
      instructorId,
      categoryId: base.category.id,
      status,
    })
    .returning()
    .get();
}

/** A module at the given position, with one lesson per entry in `lessonPositions`. */
function addModuleWithLessons(courseId: number, position: number, lessonPositions: number[]) {
  const mod = testDb
    .insert(schema.modules)
    .values({ courseId, title: `Module ${position}`, position })
    .returning()
    .get();
  return lessonPositions.map((lessonPosition) =>
    testDb
      .insert(schema.lessons)
      .values({
        moduleId: mod.id,
        title: `Lesson ${position}.${lessonPosition}`,
        position: lessonPosition,
      })
      .returning()
      .get()
  );
}

function completeLesson(userId: number, lessonId: number, completedAt = daysAgo(1)) {
  testDb
    .insert(schema.lessonProgress)
    .values({ userId, lessonId, status: schema.LessonProgressStatus.Completed, completedAt })
    .run();
}

function addQuiz(lessonId: number, title: string, passingScore = 0.7) {
  return testDb
    .insert(schema.quizzes)
    .values({ lessonId, title, passingScore })
    .returning()
    .get();
}

function recordAttempt(
  quiz: { id: number; passingScore: number },
  userId: number,
  score: number
) {
  testDb
    .insert(schema.quizAttempts)
    .values({
      quizId: quiz.id,
      userId,
      score,
      passed: isPassingScore(score, quiz.passingScore),
      attemptedAt: daysAgo(1),
    })
    .run();
}

function markEnrollmentComplete(enrollmentId: number) {
  testDb
    .update(schema.enrollments)
    .set({ completedAt: daysAgo(1) })
    .where(eq(schema.enrollments.id, enrollmentId))
    .run();
}

describe("analyticsService", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
    courseCounter = 0;
    studentCounter = 0;
  });

  describe("getEarnings", () => {
    it("returns gross revenue and the instructor's 80% net share", () => {
      addPurchase(base.course.id, 4999, daysAgo(1));

      expect(getEarnings(base.instructor.id, "30d", NOW)).toEqual({
        gross: 4999,
        net: 3999,
      });
    });

    it("only counts purchases inside the selected range", () => {
      addPurchase(base.course.id, 100, daysAgo(6));
      addPurchase(base.course.id, 200, daysAgo(8));
      addPurchase(base.course.id, 400, daysAgo(29));
      addPurchase(base.course.id, 800, daysAgo(31));
      addPurchase(base.course.id, 1600, daysAgo(89));
      addPurchase(base.course.id, 3200, daysAgo(91));
      addPurchase(base.course.id, 6400, daysAgo(400));

      expect(getEarnings(base.instructor.id, "7d", NOW).gross).toBe(100);
      expect(getEarnings(base.instructor.id, "30d", NOW).gross).toBe(700);
      expect(getEarnings(base.instructor.id, "90d", NOW).gross).toBe(3100);
      expect(getEarnings(base.instructor.id, "all", NOW).gross).toBe(12700);
    });

    it("includes a purchase made exactly at the start of the range", () => {
      // NOW minus exactly 7 days, written out so it doesn't share rangeStart's maths.
      addPurchase(base.course.id, 500, "2026-06-23T12:00:00.000Z");

      expect(getEarnings(base.instructor.id, "7d", NOW).gross).toBe(500);
    });

    it("floors the net share on the summed gross, not per purchase", () => {
      // Per purchase: floor(2.4) × 3 = 6. On the sum: floor(7.2) = 7.
      addPurchase(base.course.id, 3, daysAgo(1));
      addPurchase(base.course.id, 3, daysAgo(2));
      addPurchase(base.course.id, 3, daysAgo(3));

      expect(getEarnings(base.instructor.id, "30d", NOW)).toEqual({
        gross: 9,
        net: 7,
      });
    });

    it("counts sales of draft and archived courses", () => {
      const archived = addCourse(base.instructor.id, schema.CourseStatus.Archived);
      const draft = addCourse(base.instructor.id, schema.CourseStatus.Draft);
      addPurchase(archived.id, 1000, daysAgo(1));
      addPurchase(draft.id, 2000, daysAgo(1));

      expect(getEarnings(base.instructor.id, "30d", NOW).gross).toBe(3000);
    });

    it("excludes other instructors' sales", () => {
      const other = addInstructor("other@example.com");
      const otherCourse = addCourse(other.id, schema.CourseStatus.Published);
      addPurchase(base.course.id, 1000, daysAgo(1));
      addPurchase(otherCourse.id, 9000, daysAgo(1));

      expect(getEarnings(base.instructor.id, "30d", NOW).gross).toBe(1000);
      expect(getEarnings(other.id, "30d", NOW).gross).toBe(9000);
    });

    it("returns zeros for an instructor with no courses", () => {
      const newcomer = addInstructor("newcomer@example.com");
      addPurchase(base.course.id, 1000, daysAgo(1));

      expect(getEarnings(newcomer.id, "all", NOW)).toEqual({ gross: 0, net: 0 });
    });

    it("returns zeros for an instructor whose courses have no sales", () => {
      expect(getEarnings(base.instructor.id, "all", NOW)).toEqual({
        gross: 0,
        net: 0,
      });
    });
  });
  describe("getPreviousEarnings", () => {
    it("sums the period of the same length just before the range", () => {
      addPurchase(base.course.id, 100, daysAgo(3)); // current 7d
      addPurchase(base.course.id, 200, daysAgo(10)); // previous 7d
      addPurchase(base.course.id, 400, daysAgo(13)); // previous 7d
      addPurchase(base.course.id, 800, daysAgo(15)); // before both

      expect(getPreviousEarnings(base.instructor.id, "7d", NOW)).toEqual({
        gross: 600,
        net: 480,
      });
    });

    it("puts a purchase exactly at the range start in the current period only", () => {
      // NOW minus exactly 7 and 14 days.
      addPurchase(base.course.id, 500, "2026-06-23T12:00:00.000Z");
      addPurchase(base.course.id, 70, "2026-06-16T12:00:00.000Z");

      expect(getEarnings(base.instructor.id, "7d", NOW).gross).toBe(500);
      expect(getPreviousEarnings(base.instructor.id, "7d", NOW)?.gross).toBe(70);
    });

    it("uses 30 and 90 day previous periods for those ranges", () => {
      addPurchase(base.course.id, 100, daysAgo(45)); // previous 30d, current 90d
      addPurchase(base.course.id, 200, daysAgo(100)); // previous 90d
      addPurchase(base.course.id, 400, daysAgo(181)); // before both

      expect(getPreviousEarnings(base.instructor.id, "30d", NOW)?.gross).toBe(100);
      expect(getPreviousEarnings(base.instructor.id, "90d", NOW)?.gross).toBe(200);
    });

    it("splits 30d and 90d at their exact boundaries", () => {
      // NOW minus exactly 30, 60, 90 and 180 days.
      addPurchase(base.course.id, 1, "2026-05-31T12:00:00.000Z"); // current 30d (start)
      addPurchase(base.course.id, 2, "2026-05-01T12:00:00.000Z"); // start of previous 30d
      addPurchase(base.course.id, 4, "2026-04-01T12:00:00.000Z"); // current 90d (start)
      addPurchase(base.course.id, 8, "2026-01-01T12:00:00.000Z"); // start of previous 90d
      addPurchase(base.course.id, 16, "2026-01-01T11:59:59.999Z"); // just before it

      expect(getEarnings(base.instructor.id, "30d", NOW).gross).toBe(1);
      expect(getPreviousEarnings(base.instructor.id, "30d", NOW)?.gross).toBe(2);
      expect(getEarnings(base.instructor.id, "90d", NOW).gross).toBe(7);
      expect(getPreviousEarnings(base.instructor.id, "90d", NOW)?.gross).toBe(8);
    });

    it("has no previous period for all-time", () => {
      addPurchase(base.course.id, 100, daysAgo(400));

      expect(getPreviousEarnings(base.instructor.id, "all", NOW)).toBeNull();
    });

    it("excludes other instructors' sales", () => {
      const other = addInstructor("other@example.com");
      const otherCourse = addCourse(other.id, schema.CourseStatus.Published);
      addPurchase(otherCourse.id, 900, daysAgo(10));

      expect(getPreviousEarnings(base.instructor.id, "7d", NOW)).toEqual({
        gross: 0,
        net: 0,
      });
    });
  });
  describe("getEnrollmentCount", () => {
    it("counts enrollments in the instructor's courses inside the range", () => {
      const other = addInstructor("other@example.com");
      const otherCourse = addCourse(other.id, schema.CourseStatus.Published);
      addEnrollment(base.course.id, daysAgo(2));
      addEnrollment(base.course.id, daysAgo(20));
      addEnrollment(base.course.id, "2026-06-23T12:00:00.000Z"); // exactly 7d ago
      addEnrollment(base.course.id, daysAgo(40));
      addEnrollment(otherCourse.id, daysAgo(2));

      expect(getEnrollmentCount(base.instructor.id, "7d", NOW)).toBe(2);
      expect(getEnrollmentCount(base.instructor.id, "30d", NOW)).toBe(3);
      expect(getEnrollmentCount(base.instructor.id, "all", NOW)).toBe(4);
    });

    it("is zero for an instructor with no courses", () => {
      const newcomer = addInstructor("newcomer@example.com");
      addEnrollment(base.course.id, daysAgo(2));

      expect(getEnrollmentCount(newcomer.id, "all", NOW)).toBe(0);
    });
  });

  describe("getPreviousEnrollmentCount", () => {
    it("counts the period of the same length before the range", () => {
      addEnrollment(base.course.id, daysAgo(2)); // current
      addEnrollment(base.course.id, "2026-06-23T12:00:00.000Z"); // current, at the boundary
      addEnrollment(base.course.id, daysAgo(9)); // previous
      addEnrollment(base.course.id, "2026-06-16T12:00:00.000Z"); // previous, at its start
      addEnrollment(base.course.id, daysAgo(15)); // before both

      expect(getPreviousEnrollmentCount(base.instructor.id, "7d", NOW)).toBe(2);
    });

    it("has no previous period for all-time", () => {
      expect(getPreviousEnrollmentCount(base.instructor.id, "all", NOW)).toBeNull();
    });
  });
  describe("getRevenueSeries", () => {
    it("buckets 7d by day from the range start's day to today, zero-filled", () => {
      addPurchase(base.course.id, 300, "2026-06-25T09:00:00.000Z");
      addPurchase(base.course.id, 200, "2026-06-25T23:59:00.000Z");
      addPurchase(base.course.id, 1000, "2026-06-30T08:00:00.000Z");
      addPurchase(base.course.id, 9999, "2026-06-23T11:59:00.000Z"); // before the range

      expect(getRevenueSeries(base.instructor.id, "7d", NOW)).toEqual([
        { period: "2026-06-23", gross: 0, net: 0 },
        { period: "2026-06-24", gross: 0, net: 0 },
        { period: "2026-06-25", gross: 500, net: 400 },
        { period: "2026-06-26", gross: 0, net: 0 },
        { period: "2026-06-27", gross: 0, net: 0 },
        { period: "2026-06-28", gross: 0, net: 0 },
        { period: "2026-06-29", gross: 0, net: 0 },
        { period: "2026-06-30", gross: 1000, net: 800 },
      ]);
    });

    it("buckets 30d by day", () => {
      addPurchase(base.course.id, 100, "2026-05-31T13:00:00.000Z");

      const series = getRevenueSeries(base.instructor.id, "30d", NOW);
      expect(series).toHaveLength(31);
      expect(series[0]).toEqual({ period: "2026-05-31", gross: 100, net: 80 });
      expect(series[15]).toEqual({ period: "2026-06-15", gross: 0, net: 0 });
      expect(series[30]).toEqual({ period: "2026-06-30", gross: 0, net: 0 });
    });

    it("buckets 90d by week starting on Monday", () => {
      // The range starts Wed 2026-04-01, so the first week is Mon 2026-03-30.
      addPurchase(base.course.id, 100, "2026-04-01T13:00:00.000Z");
      addPurchase(base.course.id, 200, "2026-06-28T10:00:00.000Z"); // Sunday
      addPurchase(base.course.id, 400, "2026-06-29T10:00:00.000Z"); // Monday

      const series = getRevenueSeries(base.instructor.id, "90d", NOW);
      expect(series).toHaveLength(14);
      expect(series[0]).toEqual({ period: "2026-03-30", gross: 100, net: 80 });
      expect(series[1]).toEqual({ period: "2026-04-06", gross: 0, net: 0 });
      expect(series[12]).toEqual({ period: "2026-06-22", gross: 200, net: 160 });
      expect(series[13]).toEqual({ period: "2026-06-29", gross: 400, net: 320 });
    });

    it("buckets all-time by month from the first sale, zero-filled", () => {
      addPurchase(base.course.id, 100, "2026-03-15T10:00:00.000Z");
      addPurchase(base.course.id, 50, "2026-03-31T23:00:00.000Z");
      addPurchase(base.course.id, 300, "2026-06-01T10:00:00.000Z");

      expect(getRevenueSeries(base.instructor.id, "all", NOW)).toEqual([
        { period: "2026-03", gross: 150, net: 120 },
        { period: "2026-04", gross: 0, net: 0 },
        { period: "2026-05", gross: 0, net: 0 },
        { period: "2026-06", gross: 300, net: 240 },
      ]);
    });

    it("is empty for all-time with no sales and zeros for a ranged view", () => {
      expect(getRevenueSeries(base.instructor.id, "all", NOW)).toEqual([]);
      const week = getRevenueSeries(base.instructor.id, "7d", NOW);
      expect(week).toHaveLength(8);
      expect(week.every((point) => point.gross === 0)).toBe(true);
    });

    it("excludes other instructors' sales", () => {
      const other = addInstructor("other@example.com");
      const otherCourse = addCourse(other.id, schema.CourseStatus.Published);
      addPurchase(otherCourse.id, 900, "2026-06-29T10:00:00.000Z");

      expect(getRevenueSeries(base.instructor.id, "all", NOW)).toEqual([]);
    });
  });

  describe("getEnrollmentSeries", () => {
    it("counts enrollments per day for 7d, zero-filled", () => {
      addEnrollment(base.course.id, "2026-06-24T10:00:00.000Z");
      addEnrollment(base.course.id, "2026-06-24T11:00:00.000Z");
      addEnrollment(base.course.id, "2026-06-30T10:00:00.000Z");

      expect(getEnrollmentSeries(base.instructor.id, "7d", NOW)).toEqual([
        { period: "2026-06-23", enrollments: 0 },
        { period: "2026-06-24", enrollments: 2 },
        { period: "2026-06-25", enrollments: 0 },
        { period: "2026-06-26", enrollments: 0 },
        { period: "2026-06-27", enrollments: 0 },
        { period: "2026-06-28", enrollments: 0 },
        { period: "2026-06-29", enrollments: 0 },
        { period: "2026-06-30", enrollments: 1 },
      ]);
    });

    it("buckets 90d by week starting on Monday, zero-filled", () => {
      addEnrollment(base.course.id, "2026-04-05T10:00:00.000Z"); // Sunday, week of 03-30
      addEnrollment(base.course.id, "2026-06-29T10:00:00.000Z"); // Monday

      const series = getEnrollmentSeries(base.instructor.id, "90d", NOW);
      expect(series).toHaveLength(14);
      expect(series[0]).toEqual({ period: "2026-03-30", enrollments: 1 });
      expect(series[6]).toEqual({ period: "2026-05-11", enrollments: 0 });
      expect(series[13]).toEqual({ period: "2026-06-29", enrollments: 1 });
    });

    it("buckets all-time by month from the first enrollment", () => {
      addEnrollment(base.course.id, "2026-04-10T10:00:00.000Z");
      addEnrollment(base.course.id, "2026-06-10T10:00:00.000Z");

      expect(getEnrollmentSeries(base.instructor.id, "all", NOW)).toEqual([
        { period: "2026-04", enrollments: 1 },
        { period: "2026-05", enrollments: 0 },
        { period: "2026-06", enrollments: 1 },
      ]);
    });
  });
  describe("getCourseBreakdown", () => {
    function addRating(courseId: number, rating: number) {
      testDb
        .insert(schema.courseRatings)
        .values({ userId: addStudent().id, courseId, rating })
        .run();
    }

    function addLesson(courseId: number) {
      const mod = testDb
        .insert(schema.modules)
        .values({ courseId, title: "Module", position: 1 })
        .returning()
        .get();
      return testDb
        .insert(schema.lessons)
        .values({ moduleId: mod.id, title: "Lesson", position: 1 })
        .returning()
        .get();
    }

    function addComment(lessonId: number, userId: number, parentId: number | null = null) {
      return testDb
        .insert(schema.comments)
        .values({ lessonId, userId, parentId, body: "Question?" })
        .returning()
        .get();
    }

    function rowFor(courseId: number, range: AnalyticsRange = "30d") {
      return getCourseBreakdown(base.instructor.id, range, NOW).find(
        (row) => row.courseId === courseId
      );
    }

    it("splits gross and net revenue per course inside the range", () => {
      const second = addCourse(base.instructor.id, schema.CourseStatus.Archived);
      addPurchase(base.course.id, 1000, daysAgo(1));
      addPurchase(base.course.id, 500, daysAgo(2));
      addPurchase(base.course.id, 7000, daysAgo(40)); // outside 30d
      addPurchase(second.id, 333, daysAgo(3));

      expect(rowFor(base.course.id)).toMatchObject({ gross: 1500, net: 1200 });
      expect(rowFor(second.id)).toMatchObject({ gross: 333, net: 266 });
      expect(rowFor(base.course.id, "all")).toMatchObject({ gross: 8500, net: 6800 });
    });

    it("counts a team purchase once, at its full amount, with one buyer", () => {
      addTeamPurchase(base.course.id, 25000, 5, daysAgo(2));

      expect(rowFor(base.course.id)).toMatchObject({ gross: 25000, net: 20000, buyers: 1 });
    });

    it("counts distinct buyers by purchase date", () => {
      const buyer = addStudent();
      addPurchase(base.course.id, 100, daysAgo(1), buyer.id);
      addPurchase(base.course.id, 100, daysAgo(2), buyer.id);
      addPurchase(base.course.id, 100, daysAgo(3)); // base.user
      addPurchase(base.course.id, 100, daysAgo(60), addStudent().id); // outside 30d

      expect(rowFor(base.course.id)?.buyers).toBe(2);
      expect(rowFor(base.course.id, "all")?.buyers).toBe(3);
    });

    it("counts distinct students by enrollment date", () => {
      addEnrollment(base.course.id, daysAgo(1));
      addEnrollment(base.course.id, daysAgo(5));
      addEnrollment(base.course.id, daysAgo(10));
      addEnrollment(base.course.id, daysAgo(60));

      expect(rowFor(base.course.id, "7d")?.students).toBe(2);
      expect(rowFor(base.course.id)?.students).toBe(3);
      expect(rowFor(base.course.id, "all")?.students).toBe(4);
    });

    it("averages all ratings with their count", () => {
      addRating(base.course.id, 4);
      addRating(base.course.id, 5);
      addRating(base.course.id, 3);
      addRating(base.course.id, 5);

      expect(rowFor(base.course.id)).toMatchObject({ averageRating: 4.25, ratingCount: 4 });
    });

    it("counts unanswered questions, leaving out answered ones", () => {
      const lesson = addLesson(base.course.id);
      addComment(lesson.id, base.user.id);
      addComment(lesson.id, addStudent().id);
      const answered = addComment(lesson.id, addStudent().id);
      addComment(lesson.id, base.instructor.id, answered.id);

      expect(rowFor(base.course.id)?.unansweredQuestions).toBe(2);
    });

    it("gives the all-time completion rate as completed enrollments over enrollments", () => {
      markEnrollmentComplete(addEnrollment(base.course.id, daysAgo(200)).id);
      addEnrollment(base.course.id, daysAgo(100));
      addEnrollment(base.course.id, daysAgo(2));
      addEnrollment(base.course.id, daysAgo(1));

      expect(rowFor(base.course.id, "7d")?.completionRate).toBe(0.25);
    });

    it("averages progress over enrollments", () => {
      const [first, second, third, fourth] = addModuleWithLessons(base.course.id, 1, [1, 2, 3, 4]);
      const halfway = addEnrollment(base.course.id, daysAgo(10));
      completeLesson(halfway.userId, first.id);
      completeLesson(halfway.userId, second.id);
      const finished = addEnrollment(base.course.id, daysAgo(10));
      for (const lesson of [first, second, third, fourth]) completeLesson(finished.userId, lesson.id);
      addEnrollment(base.course.id, daysAgo(10)); // nothing done
      // Progress in another course doesn't count towards this one.
      const [elsewhere] = addModuleWithLessons(addCourse(base.instructor.id, schema.CourseStatus.Published).id, 1, [1]);
      completeLesson(halfway.userId, elsewhere.id);

      // (2/4 + 4/4 + 0/4) / 3 = 0.5
      expect(rowFor(base.course.id)?.averageProgress).toBe(0.5);
    });

    it("ignores lesson progress rows that aren't completed", () => {
      const [lesson] = addModuleWithLessons(base.course.id, 1, [1, 2]);
      const enrollment = addEnrollment(base.course.id, daysAgo(10));
      testDb
        .insert(schema.lessonProgress)
        .values({
          userId: enrollment.userId,
          lessonId: lesson.id,
          status: schema.LessonProgressStatus.InProgress,
        })
        .run();

      expect(rowFor(base.course.id)?.averageProgress).toBe(0);
    });

    it("counts unfinished enrollments with no activity for more than 14 days as stalled", () => {
      const [lesson] = addModuleWithLessons(base.course.id, 1, [1]);
      addEnrollment(base.course.id, daysAgo(15)); // stalled: no lessons since enrolling
      addEnrollment(base.course.id, daysAgo(13)); // enrolled recently
      // NOW minus exactly 14 days is not more than 14 days ago.
      addEnrollment(base.course.id, "2026-06-16T12:00:00.000Z");
      addEnrollment(base.course.id, "2026-06-16T11:59:59.000Z"); // stalled
      const active = addEnrollment(base.course.id, daysAgo(60));
      completeLesson(active.userId, lesson.id, daysAgo(3));
      const lapsed = addEnrollment(base.course.id, daysAgo(60)); // stalled
      completeLesson(lapsed.userId, lesson.id, daysAgo(20));
      markEnrollmentComplete(addEnrollment(base.course.id, daysAgo(60)).id); // finished

      expect(rowFor(base.course.id)?.stalled).toBe(3);
    });

    it("lists every course, with zeros and no rating when nothing happened", () => {
      const draft = addCourse(base.instructor.id, schema.CourseStatus.Draft);
      const other = addInstructor("other@example.com");
      addCourse(other.id, schema.CourseStatus.Published);

      const rows = getCourseBreakdown(base.instructor.id, "30d", NOW);
      expect(rows.map((row) => row.courseId).sort()).toEqual(
        [base.course.id, draft.id].sort()
      );
      expect(rowFor(draft.id)).toEqual({
        courseId: draft.id,
        gross: 0,
        net: 0,
        buyers: 0,
        students: 0,
        averageRating: null,
        ratingCount: 0,
        unansweredQuestions: 0,
        completionRate: null,
        averageProgress: null,
        stalled: 0,
      });
    });
  });

  describe("getPppLoss", () => {
    it("is list price minus amount paid for a PPP purchase, as a share of list value", () => {
      addPurchase(base.course.id, 3000, daysAgo(1), base.user.id, { listPrice: 10000, country: "IN" });
      addPurchase(base.course.id, 10000, daysAgo(2)); // full price

      expect(getPppLoss(base.instructor.id, "30d", NOW)).toEqual({
        loss: 7000,
        listValue: 20000,
        share: 0.35,
      });
    });

    it("counts a team purchase's coupons as its seats", () => {
      // 5 seats at $100 list, paid $300 after PPP.
      addTeamPurchase(base.course.id, 30000, 5, daysAgo(1), { listPrice: 10000 });

      expect(getPppLoss(base.instructor.id, "30d", NOW)).toEqual({
        loss: 20000,
        listValue: 50000,
        share: 0.4,
      });
    });

    it("respects the range and filters to the selected course", () => {
      const second = addCourse(base.instructor.id, schema.CourseStatus.Published);
      addPurchase(base.course.id, 600, daysAgo(1), base.user.id, { listPrice: 1000 });
      addPurchase(base.course.id, 0, daysAgo(40), base.user.id, { listPrice: 1000 });
      addPurchase(second.id, 500, daysAgo(1), base.user.id, { listPrice: 1000 });

      expect(getPppLoss(base.instructor.id, "30d", NOW).loss).toBe(900);
      expect(getPppLoss(base.instructor.id, "all", NOW).loss).toBe(1900);
      expect(getPppLoss(base.instructor.id, "30d", NOW, second.id).loss).toBe(500);
    });

    it("is zero with no share when there were no sales", () => {
      expect(getPppLoss(base.instructor.id, "30d", NOW)).toEqual({
        loss: 0,
        listValue: 0,
        share: null,
      });
    });
  });

  describe("getRevenueByCountry", () => {
    it("totals each country with its average PPP discount, sorted by gross", () => {
      addPurchase(base.course.id, 10000, daysAgo(1), base.user.id, { country: "US" });
      addPurchase(base.course.id, 3000, daysAgo(1), base.user.id, { listPrice: 10000, country: "IN" });
      addPurchase(base.course.id, 5000, daysAgo(2), base.user.id, { listPrice: 10000, country: "IN" });
      addPurchase(base.course.id, 6000, daysAgo(3), base.user.id, { listPrice: 10000, country: null });

      expect(getRevenueByCountry(base.instructor.id, "30d", NOW)).toEqual([
        { country: "US", purchases: 1, gross: 10000, net: 8000, averageDiscount: 0 },
        { country: "IN", purchases: 2, gross: 8000, net: 6400, averageDiscount: 0.6 },
        { country: null, purchases: 1, gross: 6000, net: 4800, averageDiscount: 0.4 },
      ]);
    });

    it("measures a team purchase's discount against all its seats", () => {
      addTeamPurchase(base.course.id, 25000, 5, daysAgo(1), { listPrice: 10000, country: "BR" });

      expect(getRevenueByCountry(base.instructor.id, "30d", NOW)).toEqual([
        { country: "BR", purchases: 1, gross: 25000, net: 20000, averageDiscount: 0.5 },
      ]);
    });

    it("respects the range and filters to the selected course", () => {
      const second = addCourse(base.instructor.id, schema.CourseStatus.Published);
      addPurchase(base.course.id, 100, daysAgo(1), base.user.id, { country: "US" });
      addPurchase(base.course.id, 100, daysAgo(40), base.user.id, { country: "DE" });
      addPurchase(second.id, 100, daysAgo(1), base.user.id, { country: "FR" });

      const countries = (courseId: number | null, range: AnalyticsRange) =>
        getRevenueByCountry(base.instructor.id, range, NOW, courseId).map((row) => row.country);
      expect(countries(null, "30d").sort()).toEqual(["FR", "US"]);
      expect(countries(null, "all").sort()).toEqual(["DE", "FR", "US"]);
      expect(countries(second.id, "all")).toEqual(["FR"]);
    });
  });

  describe("getUnusedTeamSeats", () => {
    it("lists each team purchase with unused seats, all-time, with the total", () => {
      const second = addCourse(base.instructor.id, schema.CourseStatus.Published);
      const old = addTeamPurchase(base.course.id, 50000, 5, daysAgo(400), { redeemed: 2 });
      addTeamPurchase(base.course.id, 20000, 2, daysAgo(10), { redeemed: 2 }); // fully used
      const recent = addTeamPurchase(second.id, 30000, 3, daysAgo(5));
      addPurchase(base.course.id, 10000, daysAgo(1)); // not a team purchase

      expect(getUnusedTeamSeats(base.instructor.id)).toEqual({
        unused: 6,
        purchases: [
          {
            purchaseId: recent.purchase.id,
            teamId: recent.team.id,
            buyerName: "Test User",
            buyerEmail: "test@example.com",
            courseId: second.id,
            courseTitle: second.title,
            purchasedAt: daysAgo(5),
            bought: 3,
            redeemed: 0,
            unused: 3,
          },
          {
            purchaseId: old.purchase.id,
            teamId: old.team.id,
            buyerName: "Test User",
            buyerEmail: "test@example.com",
            courseId: base.course.id,
            courseTitle: "Test Course",
            purchasedAt: daysAgo(400),
            bought: 5,
            redeemed: 2,
            unused: 3,
          },
        ],
      });
    });

    it("filters to the selected course and excludes other instructors", () => {
      const second = addCourse(base.instructor.id, schema.CourseStatus.Published);
      const other = addInstructor("other@example.com");
      const otherCourse = addCourse(other.id, schema.CourseStatus.Published);
      addTeamPurchase(base.course.id, 100, 4, daysAgo(1), { redeemed: 1 });
      addTeamPurchase(second.id, 100, 2, daysAgo(1));
      addTeamPurchase(otherCourse.id, 100, 10, daysAgo(1));

      expect(getUnusedTeamSeats(base.instructor.id).unused).toBe(5);
      const filtered = getUnusedTeamSeats(base.instructor.id, second.id);
      expect(filtered.unused).toBe(2);
      expect(filtered.purchases.map((row) => row.courseId)).toEqual([second.id]);
    });

    it("is empty with no team purchases", () => {
      addPurchase(base.course.id, 100, daysAgo(1));

      expect(getUnusedTeamSeats(base.instructor.id)).toEqual({ unused: 0, purchases: [] });
    });
  });

  describe("getTopBuyers", () => {
    it("ranks buyers by total paid in the range, with purchases and team seats", () => {
      const second = addCourse(base.instructor.id, schema.CourseStatus.Published);
      const team = addStudent();
      addPurchase(base.course.id, 4000, daysAgo(1)); // base.user
      addPurchase(second.id, 3000, daysAgo(2)); // base.user
      addTeamPurchase(base.course.id, 20000, 5, daysAgo(3), { userId: team.id });
      addPurchase(base.course.id, 99999, daysAgo(40), addStudent().id); // outside 30d

      expect(getTopBuyers(base.instructor.id, "30d", NOW)).toEqual([
        {
          userId: team.id,
          name: team.name,
          email: team.email,
          totalSpent: 20000,
          purchases: 1,
          teamSeats: 5,
        },
        {
          userId: base.user.id,
          name: "Test User",
          email: "test@example.com",
          totalSpent: 7000,
          purchases: 2,
          teamSeats: 0,
        },
      ]);
    });

    it("keeps the top 10 and filters to the selected course", () => {
      const second = addCourse(base.instructor.id, schema.CourseStatus.Published);
      for (let i = 1; i <= 11; i++) addPurchase(base.course.id, i * 100, daysAgo(1), addStudent().id);
      const secondBuyer = addStudent();
      addPurchase(second.id, 50, daysAgo(1), secondBuyer.id);

      const top = getTopBuyers(base.instructor.id, "30d", NOW);
      expect(top).toHaveLength(10);
      expect(top[0].totalSpent).toBe(1100);
      expect(top[9].totalSpent).toBe(200);
      expect(getTopBuyers(base.instructor.id, "30d", NOW, second.id)).toEqual([
        expect.objectContaining({ userId: secondBuyer.id, totalSpent: 50 }),
      ]);
    });

    it("includes a purchase exactly at the range start and nothing before it", () => {
      const atStart = addStudent();
      // NOW minus exactly 30 days, and one millisecond earlier.
      addPurchase(base.course.id, 100, "2026-05-31T12:00:00.000Z", atStart.id);
      addPurchase(base.course.id, 900, "2026-05-31T11:59:59.999Z", addStudent().id);

      expect(getTopBuyers(base.instructor.id, "30d", NOW).map((row) => row.userId)).toEqual([
        atStart.id,
      ]);
    });

    it("is empty for an instructor with no courses", () => {
      addPurchase(base.course.id, 100, daysAgo(1));

      expect(getTopBuyers(addInstructor("new@example.com").id, "all", NOW)).toEqual([]);
    });
  });

  describe("getBuyersAndStudents", () => {
    it("counts buyers who never enrolled and students who joined through a team seat", () => {
      const self = addStudent();
      addPurchase(base.course.id, 100, daysAgo(1), self.id);
      addEnrollment(base.course.id, daysAgo(1), self.id);
      // The team purchaser buys 3 seats and never enrolls; 2 seats are redeemed.
      const purchaser = addStudent();
      addTeamPurchase(base.course.id, 300, 3, daysAgo(2), { userId: purchaser.id });
      for (const redeemer of [addStudent(), addStudent()]) {
        redeemSeat(base.course.id, redeemer.id);
        addEnrollment(base.course.id, daysAgo(2), redeemer.id);
      }

      expect(getBuyersAndStudents(base.instructor.id, "30d", NOW)).toEqual({
        buyers: 2,
        students: 3,
        buyersNeverEnrolled: 1,
        teamSeatStudents: 2,
      });
    });

    it("treats an enrollment at any time as enrolled, but only in the course bought", () => {
      const second = addCourse(base.instructor.id, schema.CourseStatus.Published);
      const early = addStudent();
      addEnrollment(base.course.id, daysAgo(100), early.id); // enrolled long before buying
      addPurchase(base.course.id, 100, daysAgo(1), early.id);
      const elsewhere = addStudent();
      addEnrollment(second.id, daysAgo(1), elsewhere.id); // studies a different course
      addPurchase(base.course.id, 100, daysAgo(1), elsewhere.id);

      expect(getBuyersAndStudents(base.instructor.id, "30d", NOW)).toMatchObject({
        buyers: 2,
        buyersNeverEnrolled: 1,
      });
    });

    it("only counts a team seat redeemed for the course the student enrolled in", () => {
      const second = addCourse(base.instructor.id, schema.CourseStatus.Published);
      addTeamPurchase(second.id, 100, 1, daysAgo(1));
      const student = addStudent();
      redeemSeat(second.id, student.id);
      addEnrollment(base.course.id, daysAgo(1), student.id);

      expect(getBuyersAndStudents(base.instructor.id, "30d", NOW).teamSeatStudents).toBe(0);
    });

    it("respects the range and filters to the selected course", () => {
      const second = addCourse(base.instructor.id, schema.CourseStatus.Published);
      addPurchase(base.course.id, 100, daysAgo(1), addStudent().id);
      addPurchase(base.course.id, 100, daysAgo(40), addStudent().id);
      addPurchase(second.id, 100, daysAgo(1), addStudent().id);
      addEnrollment(base.course.id, daysAgo(40));
      addEnrollment(second.id, daysAgo(1));

      expect(getBuyersAndStudents(base.instructor.id, "30d", NOW)).toEqual({
        buyers: 2,
        students: 1,
        buyersNeverEnrolled: 2,
        teamSeatStudents: 0,
      });
      expect(getBuyersAndStudents(base.instructor.id, "all", NOW)).toMatchObject({
        buyers: 3,
        students: 2,
      });
      expect(getBuyersAndStudents(base.instructor.id, "all", NOW, second.id)).toMatchObject({
        buyers: 1,
        students: 1,
      });
    });

    it("is zero for an instructor with no courses", () => {
      addPurchase(base.course.id, 100, daysAgo(1));

      expect(getBuyersAndStudents(addInstructor("new@example.com").id, "all", NOW)).toEqual({
        buyers: 0,
        students: 0,
        buyersNeverEnrolled: 0,
        teamSeatStudents: 0,
      });
    });
  });

  describe("getLessonFunnel", () => {
    function funnel() {
      return getLessonFunnel(base.instructor.id, base.course.id);
    }

    it("orders lessons by module then lesson position and counts skipped lessons as passed", () => {
      // Created out of order, so the funnel has to sort by position.
      const [m2l1, m2l2] = addModuleWithLessons(base.course.id, 2, [1, 2]);
      const [m1l2, m1l1] = addModuleWithLessons(base.course.id, 1, [2, 1]);

      const skipper = addEnrollment(base.course.id, daysAgo(10));
      completeLesson(skipper.userId, m2l2.id); // skipped straight to the last lesson
      const twoDone = addEnrollment(base.course.id, daysAgo(10));
      completeLesson(twoDone.userId, m1l1.id);
      completeLesson(twoDone.userId, m1l2.id);
      const oneDone = addEnrollment(base.course.id, daysAgo(10));
      completeLesson(oneDone.userId, m1l1.id);
      addEnrollment(base.course.id, daysAgo(10)); // nothing done
      completeLesson(addStudent().id, m2l1.id); // not enrolled, so not in the funnel

      const result = funnel();
      expect(result.enrolled).toBe(4);
      expect(
        result.modules.map((mod) => ({
          title: mod.title,
          firstShare: mod.firstShare,
          lastShare: mod.lastShare,
          drop: mod.drop,
          lessons: mod.lessons.map(({ lessonId, reached, share, drop }) => ({
            lessonId,
            reached,
            share,
            drop,
          })),
        }))
      ).toEqual([
        {
          title: "Module 1",
          firstShare: 0.75,
          lastShare: 0.5,
          drop: 0.25,
          lessons: [
            { lessonId: m1l1.id, reached: 3, share: 0.75, drop: null },
            { lessonId: m1l2.id, reached: 2, share: 0.5, drop: 0.25 },
          ],
        },
        {
          title: "Module 2",
          firstShare: 0.25,
          lastShare: 0.25,
          drop: 0,
          lessons: [
            { lessonId: m2l1.id, reached: 1, share: 0.25, drop: 0.25 },
            { lessonId: m2l2.id, reached: 1, share: 0.25, drop: 0 },
          ],
        },
      ]);
    });

    it("keeps each module's lessons together when two modules share a position", () => {
      const [a1, a2] = addModuleWithLessons(base.course.id, 1, [1, 2]);
      const [b1, b2] = addModuleWithLessons(base.course.id, 1, [1, 2]);
      // Finishing the first module doesn't pass any of the second one's lessons.
      completeLesson(addEnrollment(base.course.id, daysAgo(10)).userId, a2.id);

      expect(
        funnel().modules.map((mod) =>
          mod.lessons.map(({ lessonId, reached }) => ({ lessonId, reached }))
        )
      ).toEqual([
        [
          { lessonId: a1.id, reached: 1 },
          { lessonId: a2.id, reached: 1 },
        ],
        [
          { lessonId: b1.id, reached: 0 },
          { lessonId: b2.id, reached: 0 },
        ],
      ]);
    });

    it("highlights the 3 biggest lesson-to-lesson drops and flags their modules", () => {
      const [l1, l2, l3] = addModuleWithLessons(base.course.id, 1, [1, 2, 3]);
      const [l4] = addModuleWithLessons(base.course.id, 2, [1, 2]);
      const [l6] = addModuleWithLessons(base.course.id, 3, [1, 2]);
      // Reach of 10 students, each completing only their furthest lesson.
      // Shares: l1 100%, l2 80%, l3 50%, l4 10%, l5 10%, l6 10%, l7 0%.
      // Drops:  l2 20, l3 30, l4 40, l5 0, l6 0, l7 10.
      const reach = [l1, l1, l2, l2, l2, l3, l3, l3, l3, l6];
      for (const lesson of reach) {
        completeLesson(addEnrollment(base.course.id, daysAgo(10)).userId, lesson.id);
      }

      const result = funnel();
      const highlighted = result.modules
        .flatMap((mod) => mod.lessons)
        .filter((lesson) => lesson.isBiggestDrop)
        .map((lesson) => lesson.lessonId);
      expect(highlighted).toEqual([l2.id, l3.id, l4.id]);
      expect(result.modules.map((mod) => mod.hasBiggestDrop)).toEqual([true, true, false]);
    });

    it("highlights no drops when the bars are flat", () => {
      const [, second] = addModuleWithLessons(base.course.id, 1, [1, 2]);
      completeLesson(addEnrollment(base.course.id, daysAgo(10)).userId, second.id);

      const result = funnel();
      expect(result.modules[0].lessons.map((lesson) => lesson.isBiggestDrop)).toEqual([
        false,
        false,
      ]);
    });

    it("returns the lessons with zero shares when nobody is enrolled", () => {
      const [lesson] = addModuleWithLessons(base.course.id, 1, [1]);

      const result = funnel();
      expect(result.enrolled).toBe(0);
      expect(result.modules[0]).toMatchObject({
        firstShare: 0,
        lastShare: 0,
        drop: 0,
        hasBiggestDrop: false,
        lessons: [{ lessonId: lesson.id, reached: 0, share: 0, drop: null, isBiggestDrop: false }],
      });
    });
  });

  describe("getStalledStudents", () => {
    it("lists stalled students with their furthest completed lesson, longest inactive first", () => {
      const [first, second] = addModuleWithLessons(base.course.id, 1, [1, 2]);
      const neverStarted = addEnrollment(base.course.id, daysAgo(40));
      const skipped = addEnrollment(base.course.id, daysAgo(60));
      completeLesson(skipped.userId, second.id, daysAgo(20));
      completeLesson(skipped.userId, first.id, daysAgo(25));
      const active = addEnrollment(base.course.id, daysAgo(60));
      completeLesson(active.userId, first.id, daysAgo(2));
      // Enrolled in another of the instructor's courses: not part of this list.
      addEnrollment(addCourse(base.instructor.id, schema.CourseStatus.Published).id, daysAgo(90));

      expect(getStalledStudents(base.instructor.id, base.course.id, NOW)).toEqual([
        {
          enrollmentId: neverStarted.id,
          userId: neverStarted.userId,
          name: "Student 1",
          email: "student1@example.com",
          furthestLesson: null,
          daysInactive: 40,
        },
        {
          enrollmentId: skipped.id,
          userId: skipped.userId,
          name: "Student 2",
          email: "student2@example.com",
          furthestLesson: "Lesson 1.2",
          daysInactive: 20,
        },
      ]);
    });
  });

  describe("getQuizStatsForCourse", () => {
    function quizRows() {
      return getQuizStatsForCourse(base.instructor.id, base.course.id).map(
        ({ title, lessonTitle, attempts, students, averageScore, passRate }) => ({
          title,
          lessonTitle,
          attempts,
          students,
          averageScore,
          passRate,
        })
      );
    }

    it("lists the course's quizzes in lesson order with best-attempt stats", () => {
      // Created out of order, so the listing has to sort by position.
      const [m2l1] = addModuleWithLessons(base.course.id, 2, [1]);
      const [m1l2, m1l1] = addModuleWithLessons(base.course.id, 1, [2, 1]);
      const late = addQuiz(m2l1.id, "Late quiz");
      const middle = addQuiz(m1l2.id, "Middle quiz");
      const early = addQuiz(m1l1.id, "Early quiz", 0.8);

      const retrier = addStudent();
      recordAttempt(early, retrier.id, 0.5);
      recordAttempt(early, retrier.id, 0.9); // best attempt passes
      const failer = addStudent();
      recordAttempt(early, failer.id, 0.6);
      recordAttempt(middle, failer.id, 1);

      expect(quizRows()).toEqual([
        {
          title: "Early quiz",
          lessonTitle: "Lesson 1.1",
          attempts: 3,
          students: 2,
          averageScore: 0.75,
          passRate: 0.5,
        },
        {
          title: "Middle quiz",
          lessonTitle: "Lesson 1.2",
          attempts: 1,
          students: 1,
          averageScore: 1,
          passRate: 1,
        },
        {
          title: "Late quiz",
          lessonTitle: "Lesson 2.1",
          attempts: 0,
          students: 0,
          averageScore: null,
          passRate: null,
        },
      ]);
    });

    it("leaves out quizzes from other courses and other instructors' courses", () => {
      const [lesson] = addModuleWithLessons(base.course.id, 1, [1]);
      addQuiz(lesson.id, "Own quiz");
      const sibling = addCourse(base.instructor.id, schema.CourseStatus.Published);
      addQuiz(addModuleWithLessons(sibling.id, 1, [1])[0].id, "Sibling quiz");
      const other = addCourse(addInstructor("other@example.com").id, schema.CourseStatus.Published);
      addQuiz(addModuleWithLessons(other.id, 1, [1])[0].id, "Other instructor's quiz");

      expect(quizRows().map((row) => row.title)).toEqual(["Own quiz"]);
      expect(getQuizStatsForCourse(base.instructor.id, other.id)).toEqual([]);
    });

    it("is empty for a course without quizzes", () => {
      addModuleWithLessons(base.course.id, 1, [1, 2]);
      expect(getQuizStatsForCourse(base.instructor.id, base.course.id)).toEqual([]);
    });
  });
});
