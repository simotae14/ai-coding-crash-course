import { eq, and, sql } from "drizzle-orm";
import { db } from "~/db";
import { ratings } from "~/db/schema";
import { isUserEnrolled } from "~/services/enrollmentService";

// ─── Rating Service ───
// Handles 1-5 star course ratings. Only enrolled users may rate a course,
// and each user has at most one rating per course (submitting again updates it).
// Uses positional parameters (project convention).

export function getRatingForUser(userId: number, courseId: number) {
  return db
    .select()
    .from(ratings)
    .where(and(eq(ratings.userId, userId), eq(ratings.courseId, courseId)))
    .get();
}

export function getRatingsForCourse(courseId: number) {
  return db.select().from(ratings).where(eq(ratings.courseId, courseId)).all();
}

export function getAverageRatingForCourse(courseId: number) {
  const result = db
    .select({
      average: sql<number | null>`avg(${ratings.rating})`,
      count: sql<number>`count(*)`,
    })
    .from(ratings)
    .where(eq(ratings.courseId, courseId))
    .get();

  const count = result?.count ?? 0;
  const average =
    count > 0 && result?.average != null
      ? Math.round(result.average * 10) / 10
      : null;

  return { average, count };
}

export function rateCourse(userId: number, courseId: number, rating: number) {
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new Error("Rating must be an integer between 1 and 5");
  }

  if (!isUserEnrolled(userId, courseId)) {
    throw new Error("Only enrolled users can rate this course");
  }

  const existing = getRatingForUser(userId, courseId);

  if (existing) {
    return db
      .update(ratings)
      .set({ rating, updatedAt: new Date().toISOString() })
      .where(eq(ratings.id, existing.id))
      .returning()
      .get();
  }

  return db
    .insert(ratings)
    .values({ userId, courseId, rating })
    .returning()
    .get();
}
