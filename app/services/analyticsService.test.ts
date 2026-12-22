import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

import { getEarnings } from "./analyticsService";

const NOW = new Date("2026-06-30T12:00:00.000Z");

function daysAgo(days: number) {
  return new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}

function addPurchase(courseId: number, amountPaid: number, createdAt: string) {
  return testDb
    .insert(schema.purchases)
    .values({
      userId: base.user.id,
      courseId,
      amountPaid,
      listPrice: amountPaid,
      country: "US",
      createdAt,
    })
    .returning()
    .get();
}

let courseCounter = 0;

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

describe("analyticsService", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
    courseCounter = 0;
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
});
