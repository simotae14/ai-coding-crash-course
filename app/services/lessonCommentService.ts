import { eq, and, ne, isNull, desc } from "drizzle-orm";
import { db } from "~/db";
import { lessonComments, lessons, modules, courses, users } from "~/db/schema";
import { COMMENT_MAX_LENGTH } from "~/lib/comments";

// ─── Lesson Comment Service ───
// Flat Q&A/discussion comments scoped to a lesson. A question is "answered"
// once an instructor reply is linked to it via answeredByCommentId — that
// link is backend-only and never renders as a nested thread.
// Uses positional parameters (project convention).

export { COMMENT_MAX_LENGTH };

export function getCommentById(id: number) {
  return db.select().from(lessonComments).where(eq(lessonComments.id, id)).get();
}

export function getCommentsForLesson(lessonId: number) {
  return db
    .select({
      id: lessonComments.id,
      lessonId: lessonComments.lessonId,
      userId: lessonComments.userId,
      content: lessonComments.content,
      answeredByCommentId: lessonComments.answeredByCommentId,
      replyToCommentId: lessonComments.replyToCommentId,
      deletedAt: lessonComments.deletedAt,
      createdAt: lessonComments.createdAt,
      updatedAt: lessonComments.updatedAt,
      authorName: users.name,
      authorAvatarUrl: users.avatarUrl,
      authorRole: users.role,
    })
    .from(lessonComments)
    .innerJoin(users, eq(lessonComments.userId, users.id))
    .where(eq(lessonComments.lessonId, lessonId))
    .orderBy(desc(lessonComments.createdAt), desc(lessonComments.id))
    .all();
}

/** Course ID a comment ultimately belongs to, via lesson → module → course. */
export function getCourseIdForComment(commentId: number) {
  const row = db
    .select({ courseId: courses.id })
    .from(lessonComments)
    .innerJoin(lessons, eq(lessonComments.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(eq(lessonComments.id, commentId))
    .get();

  return row?.courseId ?? null;
}

export function createComment(
  lessonId: number,
  userId: number,
  content: string,
  replyToCommentId?: number
) {
  return db
    .insert(lessonComments)
    .values({ lessonId, userId, content, replyToCommentId })
    .returning()
    .get();
}

export function updateComment(commentId: number, content: string) {
  return db
    .update(lessonComments)
    .set({ content, updatedAt: new Date().toISOString() })
    .where(eq(lessonComments.id, commentId))
    .returning()
    .get();
}

/**
 * Deletes a comment. A reply is simply removed — it has no thread context
 * to preserve. A top-level comment is soft-deleted instead: the row stays
 * (set deletedAt) so any of its replies keep rendering under a placeholder.
 */
export function deleteComment(commentId: number) {
  const comment = getCommentById(commentId);
  if (!comment) return undefined;

  if (comment.replyToCommentId !== null) {
    return db
      .delete(lessonComments)
      .where(eq(lessonComments.id, commentId))
      .returning()
      .get();
  }

  // If this comment was linked as an instructor's answer, deleting it
  // reverts the question to unanswered (mirrors the old FK cascade, which
  // only fired on a real row delete).
  db.update(lessonComments)
    .set({ answeredByCommentId: null })
    .where(eq(lessonComments.answeredByCommentId, commentId))
    .run();

  return db
    .update(lessonComments)
    .set({ deletedAt: new Date().toISOString() })
    .where(eq(lessonComments.id, commentId))
    .returning()
    .get();
}

/** Every unanswered top-level student question across all courses an instructor teaches. */
export function getUnansweredQuestionsForInstructor(instructorId: number) {
  return db
    .select({
      id: lessonComments.id,
      content: lessonComments.content,
      createdAt: lessonComments.createdAt,
      studentName: users.name,
      studentAvatarUrl: users.avatarUrl,
      lessonId: lessons.id,
      lessonTitle: lessons.title,
      courseId: courses.id,
      courseTitle: courses.title,
      courseSlug: courses.slug,
    })
    .from(lessonComments)
    .innerJoin(users, eq(lessonComments.userId, users.id))
    .innerJoin(lessons, eq(lessonComments.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .innerJoin(courses, eq(modules.courseId, courses.id))
    .where(
      and(
        eq(courses.instructorId, instructorId),
        ne(lessonComments.userId, instructorId),
        isNull(lessonComments.answeredByCommentId),
        isNull(lessonComments.replyToCommentId),
        isNull(lessonComments.deletedAt)
      )
    )
    .orderBy(lessonComments.createdAt)
    .all();
}

/**
 * Posts a reply to a question and marks the question answered.
 * Caller is responsible for verifying the instructor teaches the question's course.
 */
export function answerQuestion(
  questionId: number,
  instructorId: number,
  content: string
) {
  const question = getCommentById(questionId);
  if (!question) {
    throw new Error("Question not found");
  }

  const reply = createComment(question.lessonId, instructorId, content);

  db.update(lessonComments)
    .set({ answeredByCommentId: reply.id, updatedAt: new Date().toISOString() })
    .where(eq(lessonComments.id, questionId))
    .run();

  return reply;
}
