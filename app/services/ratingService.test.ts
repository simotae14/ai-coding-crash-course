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

// Import after mock so the module picks up our test db
import { enrollUser } from "./enrollmentService";
import {
  rateCourse,
  getRatingForUser,
  getRatingsForCourse,
  getAverageRatingForCourse,
} from "./ratingService";

describe("ratingService", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  describe("rateCourse", () => {
    it("creates a rating for an enrolled user", () => {
      enrollUser(base.user.id, base.course.id, false, false);

      const rating = rateCourse(base.user.id, base.course.id, 4);

      expect(rating).toBeDefined();
      expect(rating.userId).toBe(base.user.id);
      expect(rating.courseId).toBe(base.course.id);
      expect(rating.rating).toBe(4);
      expect(rating.createdAt).toBeDefined();
    });

    it("throws when the user is not enrolled in the course", () => {
      expect(() => rateCourse(base.user.id, base.course.id, 5)).toThrowError(
        "Only enrolled users can rate this course"
      );
    });

    it("throws when the rating is below 1", () => {
      enrollUser(base.user.id, base.course.id, false, false);

      expect(() => rateCourse(base.user.id, base.course.id, 0)).toThrowError(
        "Rating must be an integer between 1 and 5"
      );
    });

    it("throws when the rating is above 5", () => {
      enrollUser(base.user.id, base.course.id, false, false);

      expect(() => rateCourse(base.user.id, base.course.id, 6)).toThrowError(
        "Rating must be an integer between 1 and 5"
      );
    });

    it("throws when the rating is not an integer", () => {
      enrollUser(base.user.id, base.course.id, false, false);

      expect(() =>
        rateCourse(base.user.id, base.course.id, 3.5)
      ).toThrowError("Rating must be an integer between 1 and 5");
    });

    it("updates the existing rating instead of creating a duplicate", () => {
      enrollUser(base.user.id, base.course.id, false, false);

      rateCourse(base.user.id, base.course.id, 3);
      const updated = rateCourse(base.user.id, base.course.id, 5);

      expect(updated.rating).toBe(5);
      expect(getRatingsForCourse(base.course.id)).toHaveLength(1);
    });
  });

  describe("getRatingForUser", () => {
    it("returns the user's rating when it exists", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      rateCourse(base.user.id, base.course.id, 4);

      const found = getRatingForUser(base.user.id, base.course.id);
      expect(found).toBeDefined();
      expect(found!.rating).toBe(4);
    });

    it("returns undefined when no rating exists", () => {
      expect(getRatingForUser(base.user.id, base.course.id)).toBeUndefined();
    });
  });

  describe("getRatingsForCourse", () => {
    it("returns all ratings for a course", () => {
      const student2 = testDb
        .insert(schema.users)
        .values({
          name: "Student Two",
          email: "student2@example.com",
          role: schema.UserRole.Student,
        })
        .returning()
        .get();

      enrollUser(base.user.id, base.course.id, false, false);
      enrollUser(student2.id, base.course.id, false, false);
      rateCourse(base.user.id, base.course.id, 4);
      rateCourse(student2.id, base.course.id, 2);

      expect(getRatingsForCourse(base.course.id)).toHaveLength(2);
    });

    it("returns an empty array when the course has no ratings", () => {
      expect(getRatingsForCourse(base.course.id)).toHaveLength(0);
    });
  });

  describe("getAverageRatingForCourse", () => {
    it("returns null average and 0 count when there are no ratings", () => {
      const result = getAverageRatingForCourse(base.course.id);
      expect(result.average).toBeNull();
      expect(result.count).toBe(0);
    });

    it("returns the average rounded to one decimal place", () => {
      const student2 = testDb
        .insert(schema.users)
        .values({
          name: "Student Two",
          email: "student2@example.com",
          role: schema.UserRole.Student,
        })
        .returning()
        .get();

      enrollUser(base.user.id, base.course.id, false, false);
      enrollUser(student2.id, base.course.id, false, false);
      rateCourse(base.user.id, base.course.id, 5);
      rateCourse(student2.id, base.course.id, 4);

      const result = getAverageRatingForCourse(base.course.id);
      expect(result.average).toBe(4.5);
      expect(result.count).toBe(2);
    });

    it("reflects an updated rating rather than double-counting it", () => {
      enrollUser(base.user.id, base.course.id, false, false);
      rateCourse(base.user.id, base.course.id, 2);
      rateCourse(base.user.id, base.course.id, 5);

      const result = getAverageRatingForCourse(base.course.id);
      expect(result.average).toBe(5);
      expect(result.count).toBe(1);
    });
  });
});
