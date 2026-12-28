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
import { getQuizStats } from "./quizScoringService";

function createQuiz(passingScore: number) {
  const mod = testDb
    .insert(schema.modules)
    .values({ courseId: base.course.id, title: "Module", position: 1 })
    .returning()
    .get();
  const lesson = testDb
    .insert(schema.lessons)
    .values({ moduleId: mod.id, title: "Lesson", position: 1 })
    .returning()
    .get();
  return testDb
    .insert(schema.quizzes)
    .values({ lessonId: lesson.id, title: "Quiz", passingScore })
    .returning()
    .get();
}

function createStudent(email: string) {
  return testDb
    .insert(schema.users)
    .values({ name: email, email, role: schema.UserRole.Student })
    .returning()
    .get();
}

function recordAttempt(
  userId: number,
  quizId: number,
  score: number,
  passed = false
) {
  testDb
    .insert(schema.quizAttempts)
    .values({ userId, quizId, score, passed })
    .run();
}

describe("getQuizStats", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  it("returns zeros for a quiz with no attempts", () => {
    const quiz = createQuiz(0.7);

    expect(getQuizStats(quiz.id)).toEqual({
      attempts: 0,
      students: 0,
      averageScore: 0,
      passRate: 0,
    });
  });

  it("counts a student who fails then passes once, as passed, using their best score", () => {
    const quiz = createQuiz(0.7);
    recordAttempt(base.user.id, quiz.id, 0.4);
    recordAttempt(base.user.id, quiz.id, 0.9);

    expect(getQuizStats(quiz.id)).toEqual({
      attempts: 2,
      students: 1,
      averageScore: 0.9,
      passRate: 1,
    });
  });

  it("averages each student's best score across students", () => {
    const quiz = createQuiz(0.7);
    const other = createStudent("other@example.com");
    recordAttempt(base.user.id, quiz.id, 0.2);
    recordAttempt(base.user.id, quiz.id, 0.8);
    recordAttempt(other.id, quiz.id, 0.5);

    expect(getQuizStats(quiz.id)).toEqual({
      attempts: 3,
      students: 2,
      averageScore: 0.65,
      passRate: 0.5,
    });
  });

  it("passes a score exactly at the pass mark", () => {
    const quiz = createQuiz(0.7);
    recordAttempt(base.user.id, quiz.id, 0.7);

    expect(getQuizStats(quiz.id).passRate).toBe(1);
  });

  it("uses the quiz's own pass mark rather than 70%", () => {
    const quiz = createQuiz(0.5);
    const other = createStudent("other@example.com");
    recordAttempt(base.user.id, quiz.id, 0.6);
    recordAttempt(other.id, quiz.id, 0.45);

    expect(getQuizStats(quiz.id).passRate).toBe(0.5);
  });

  it("judges pass/fail from the score, not a stored passed flag that disagrees", () => {
    const quiz = createQuiz(0.8);
    const other = createStudent("other@example.com");
    recordAttempt(base.user.id, quiz.id, 0.75, true);
    recordAttempt(other.id, quiz.id, 0.85, false);

    expect(getQuizStats(quiz.id).passRate).toBe(0.5);
  });

  it("ignores attempts on other quizzes", () => {
    const quiz = createQuiz(0.7);
    const otherQuiz = createQuiz(0.7);
    const other = createStudent("other@example.com");
    recordAttempt(base.user.id, quiz.id, 0.3);
    recordAttempt(base.user.id, otherQuiz.id, 1);
    recordAttempt(other.id, otherQuiz.id, 1);

    expect(getQuizStats(quiz.id)).toEqual({
      attempts: 1,
      students: 1,
      averageScore: 0.3,
      passRate: 0,
    });
  });
});
