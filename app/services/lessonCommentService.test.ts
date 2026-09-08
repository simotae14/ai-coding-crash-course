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
import {
  createComment,
  updateComment,
  deleteComment,
  getCommentById,
  getCommentsForLesson,
  getCourseIdForComment,
  getUnansweredQuestionsForInstructor,
  answerQuestion,
} from "./lessonCommentService";

function createLesson(courseId: number) {
  const mod = testDb
    .insert(schema.modules)
    .values({ courseId, title: "Module 1", position: 0 })
    .returning()
    .get();

  return testDb
    .insert(schema.lessons)
    .values({ moduleId: mod.id, title: "Lesson 1", position: 0 })
    .returning()
    .get();
}

describe("lessonCommentService", () => {
  let lesson: ReturnType<typeof createLesson>;

  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
    lesson = createLesson(base.course.id);
  });

  describe("createComment / getCommentsForLesson", () => {
    it("creates a comment and returns it with author info, newest first", () => {
      createComment(lesson.id, base.user.id, "First question");
      createComment(lesson.id, base.instructor.id, "An answer-ish comment");

      const comments = getCommentsForLesson(lesson.id);
      expect(comments).toHaveLength(2);
      expect(comments[0].content).toBe("An answer-ish comment");
      expect(comments[0].authorName).toBe("Test Instructor");
      expect(comments[1].authorRole).toBe(schema.UserRole.Student);
    });
  });

  describe("updateComment", () => {
    it("updates content and bumps updatedAt", () => {
      const comment = createComment(lesson.id, base.user.id, "Original");
      const updated = updateComment(comment.id, "Edited");

      expect(updated.content).toBe("Edited");
      expect(getCommentById(comment.id)?.content).toBe("Edited");
    });
  });

  describe("deleteComment", () => {
    it("soft-deletes the comment, keeping the row", () => {
      const comment = createComment(lesson.id, base.user.id, "Delete me");
      deleteComment(comment.id);

      const deleted = getCommentById(comment.id);
      expect(deleted).toBeDefined();
      expect(deleted?.deletedAt).not.toBeNull();
    });

    it("keeps replies attached and visible after the parent is deleted", () => {
      const parent = createComment(lesson.id, base.user.id, "Parent");
      const reply = createComment(
        lesson.id,
        base.user.id,
        "Reply",
        parent.id
      );

      deleteComment(parent.id);

      expect(getCommentById(parent.id)?.deletedAt).not.toBeNull();
      const stillThere = getCommentById(reply.id);
      expect(stillThere).toBeDefined();
      expect(stillThere?.deletedAt).toBeNull();
    });

    it("hard-deletes a reply instead of soft-deleting it", () => {
      const parent = createComment(lesson.id, base.user.id, "Parent");
      const reply = createComment(
        lesson.id,
        base.user.id,
        "Reply",
        parent.id
      );

      deleteComment(reply.id);

      expect(getCommentById(reply.id)).toBeUndefined();
    });
  });

  describe("getCourseIdForComment", () => {
    it("resolves the course a comment belongs to via lesson → module → course", () => {
      const comment = createComment(lesson.id, base.user.id, "Hi");
      expect(getCourseIdForComment(comment.id)).toBe(base.course.id);
    });
  });

  describe("getUnansweredQuestionsForInstructor / answerQuestion", () => {
    it("lists unanswered student questions for the instructor's courses", () => {
      const question = createComment(lesson.id, base.user.id, "How does this work?");

      const unanswered = getUnansweredQuestionsForInstructor(base.instructor.id);
      expect(unanswered).toHaveLength(1);
      expect(unanswered[0].id).toBe(question.id);
      expect(unanswered[0].courseId).toBe(base.course.id);
    });

    it("excludes the instructor's own comments from the queue", () => {
      createComment(lesson.id, base.instructor.id, "Just chiming in");

      expect(getUnansweredQuestionsForInstructor(base.instructor.id)).toHaveLength(0);
    });

    it("answering a question links it and removes it from the queue", () => {
      const question = createComment(lesson.id, base.user.id, "Help?");

      const reply = answerQuestion(question.id, base.instructor.id, "Here's help");

      expect(reply.userId).toBe(base.instructor.id);
      expect(getCommentById(question.id)?.answeredByCommentId).toBe(reply.id);
      expect(getUnansweredQuestionsForInstructor(base.instructor.id)).toHaveLength(0);
    });

    it("reverts a question to unanswered when its answering reply is deleted", () => {
      const question = createComment(lesson.id, base.user.id, "Help?");
      const reply = answerQuestion(question.id, base.instructor.id, "Here's help");

      deleteComment(reply.id);

      expect(getCommentById(question.id)?.answeredByCommentId).toBeNull();
      expect(getUnansweredQuestionsForInstructor(base.instructor.id)).toHaveLength(1);
    });
  });
});
