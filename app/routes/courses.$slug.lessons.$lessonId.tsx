import { useState, useEffect, useCallback } from "react";
import { Link, useFetcher, useNavigate } from "react-router";
import { toast } from "sonner";
import type { Route } from "./+types/courses.$slug.lessons.$lessonId";
import {
  getCourseBySlug,
  getCourseWithDetails,
} from "~/services/courseService";
import { getLessonById } from "~/services/lessonService";
import { getModuleById } from "~/services/moduleService";
import { getCurrentUserId } from "~/lib/session";
import { isUserEnrolled } from "~/services/enrollmentService";
import {
  getLessonProgress,
  getLessonProgressForCourse,
  markLessonComplete,
  markLessonInProgress,
} from "~/services/progressService";
import {
  getLastWatchPosition,
  calculateWatchProgress,
} from "~/services/videoTrackingService";
import {
  getQuizByLessonId,
  getQuizWithQuestions,
  getBestAttempt,
} from "~/services/quizService";
import { computeResult } from "~/services/quizScoringService";
import { LessonProgressStatus, UserRole } from "~/db/schema";
import { getUserById } from "~/services/userService";
import {
  createComment,
  deleteComment,
  getCommentById,
  getCommentsForLesson,
  updateComment,
} from "~/services/lessonCommentService";
import { COMMENT_MAX_LENGTH, formatRelativeTime } from "~/lib/comments";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Textarea } from "~/components/ui/textarea";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  Github,
  GraduationCap,
  HelpCircle,
  MapPin,
  MessageSquare,
  PlayCircle,
  Pencil,
  Reply,
  ShieldAlert,
  Trash2,
  XCircle,
  Trophy,
  RotateCcw,
} from "lucide-react";
import { cn, formatDuration } from "~/lib/utils";
import { renderMarkdown, renderUserMarkdown } from "~/lib/markdown.server";
import { YouTubePlayer } from "~/components/youtube-player";
import { data, isRouteErrorResponse } from "react-router";
import { z } from "zod";
import { resolveCountry } from "~/lib/country.server";
import { checkPppAccess, COUNTRIES } from "~/lib/ppp";
import { findPurchase } from "~/services/purchaseService";
import { parseFormData, parseParams } from "~/lib/validation";
import { UserAvatar } from "~/components/user-avatar";

const lessonParamsSchema = z.object({
  slug: z.string().min(1),
  lessonId: z.coerce.number().int(),
});

const markCompleteSchema = z.object({
  intent: z.literal("mark-complete"),
});

const commentContentSchema = z.string().trim().min(1).max(COMMENT_MAX_LENGTH);

const postCommentSchema = z.object({
  intent: z.literal("post-comment"),
  content: commentContentSchema,
  replyToCommentId: z.coerce.number().int().optional(),
});

const editCommentSchema = z.object({
  intent: z.literal("edit-comment"),
  commentId: z.coerce.number().int(),
  content: commentContentSchema,
});

const deleteCommentSchema = z.object({
  intent: z.literal("delete-comment"),
  commentId: z.coerce.number().int(),
});

export function meta({ loaderData }: Route.MetaArgs) {
  const title = loaderData?.lesson?.title ?? "Lesson";
  const courseTitle = loaderData?.course?.title ?? "Course";
  return [{ title: `${title} — ${courseTitle} — Cadence` }];
}

type FlatLesson = {
  id: number;
  title: string;
  moduleId: number;
  moduleTitle: string;
};

function flattenCourseLessons(course: {
  modules: Array<{
    id: number;
    title: string;
    lessons: Array<{ id: number; title: string; moduleId: number }>;
  }>;
}): FlatLesson[] {
  const flat: FlatLesson[] = [];
  for (const mod of course.modules) {
    for (const lesson of mod.lessons) {
      flat.push({
        id: lesson.id,
        title: lesson.title,
        moduleId: mod.id,
        moduleTitle: mod.title,
      });
    }
  }
  return flat;
}

export async function loader({ params, request }: Route.LoaderArgs) {
  const slug = params.slug;
  const lessonId = Number(params.lessonId);

  if (isNaN(lessonId)) {
    throw data("Invalid lesson ID", { status: 400 });
  }

  const course = getCourseBySlug(slug);
  if (!course) {
    throw data("Course not found", { status: 404 });
  }

  const courseWithDetails = getCourseWithDetails(course.id);
  if (!courseWithDetails) {
    throw data("Course not found", { status: 404 });
  }

  const lesson = getLessonById(lessonId);
  if (!lesson) {
    throw data("Lesson not found", { status: 404 });
  }

  const mod = getModuleById(lesson.moduleId);
  if (!mod) {
    throw data("Module not found", { status: 404 });
  }

  // Verify lesson belongs to this course
  if (mod.courseId !== course.id) {
    throw data("Lesson not found in this course", { status: 404 });
  }

  const currentUserId = await getCurrentUserId(request);
  let enrolled = false;
  let lessonStatus: string | null = null;
  let lastWatchPosition = 0;
  let watchProgress = 0;
  let lessonProgressMap: Record<number, string> = {};

  if (currentUserId) {
    enrolled = isUserEnrolled(currentUserId, course.id);

    if (enrolled) {
      // Mark lesson as in-progress when viewed
      markLessonInProgress(currentUserId, lessonId);
      const progress = getLessonProgress(currentUserId, lessonId);
      lessonStatus = progress?.status ?? null;

      // Get progress for all lessons in course (for curriculum sidebar)
      const progressRecords = getLessonProgressForCourse(
        currentUserId,
        course.id
      );
      for (const record of progressRecords) {
        lessonProgressMap[record.lessonId] = record.status;
      }

      // Get video watch state for resume and progress display
      if (lesson.videoUrl) {
        lastWatchPosition = getLastWatchPosition(currentUserId, lessonId);
        const videoDurationSeconds = (lesson.durationMinutes ?? 0) * 60;
        if (videoDurationSeconds > 0) {
          watchProgress = calculateWatchProgress(
            currentUserId,
            lessonId,
            videoDurationSeconds
          );
        }
      }
    }
  }

  // PPP Access Guard
  let pppBlocked = false;
  let pppBlockedCountry: string | null = null;
  let pppPurchaseCountry: string | null = null;

  if (enrolled && currentUserId) {
    const purchase = findPurchase(currentUserId, course.id);
    const currentCountry = await resolveCountry(request);
    const pppResult = checkPppAccess(
      course.price,
      course.pppEnabled,
      purchase?.country ?? null,
      currentCountry
    );
    pppBlocked = pppResult.blocked;
    pppBlockedCountry = pppResult.blockedCountry;
    pppPurchaseCountry = pppResult.purchaseCountry;
  }

  // Comments: enrolled students + the course's instructor can post/view.
  const isInstructor = currentUserId === course.instructorId;
  const canComment = (enrolled || isInstructor) && !!currentUserId;
  const rawComments = getCommentsForLesson(lessonId);
  const comments = await Promise.all(
    rawComments.map(async (c) => ({
      id: c.id,
      userId: c.userId,
      content: c.content,
      contentHtml: await renderUserMarkdown(c.content),
      answered: c.answeredByCommentId !== null,
      isInstructorComment: c.authorRole === UserRole.Instructor,
      replyToCommentId: c.replyToCommentId,
      isDeleted: c.deletedAt !== null,
      authorName: c.authorName,
      authorAvatarUrl: c.authorAvatarUrl,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
    }))
  );

  // Render lesson content from Markdown to HTML server-side
  const contentHtml = lesson.content
    ? await renderMarkdown(lesson.content)
    : null;

  // Build prev/next navigation
  const allLessons = flattenCourseLessons(courseWithDetails);
  const currentIndex = allLessons.findIndex((l) => l.id === lessonId);
  const prevLesson = currentIndex > 0 ? allLessons[currentIndex - 1] : null;
  const nextLesson =
    currentIndex < allLessons.length - 1 ? allLessons[currentIndex + 1] : null;

  // Check for quiz attached to this lesson
  const quizRecord = getQuizByLessonId(lessonId);
  let quiz: {
    id: number;
    title: string;
    passingScore: number;
    questions: Array<{
      id: number;
      questionText: string;
      questionType: string;
      position: number;
      options: Array<{ id: number; optionText: string }>;
    }>;
  } | null = null;
  let bestAttempt: { score: number; passed: boolean } | null = null;

  if (quizRecord) {
    const quizData = getQuizWithQuestions(quizRecord.id);
    if (quizData) {
      // Strip isCorrect from options so answers aren't leaked to the client
      quiz = {
        id: quizData.id,
        title: quizData.title,
        passingScore: quizData.passingScore,
        questions: quizData.questions.map((q) => ({
          id: q.id,
          questionText: q.questionText,
          questionType: q.questionType,
          position: q.position,
          options: q.options.map((o) => ({
            id: o.id,
            optionText: o.optionText,
          })),
        })),
      };
    }

    if (currentUserId) {
      const best = getBestAttempt(currentUserId, quizRecord.id);
      if (best) {
        bestAttempt = { score: best.score, passed: best.passed };
      }
    }
  }

  return {
    course: {
      id: courseWithDetails.id,
      title: courseWithDetails.title,
      slug: courseWithDetails.slug,
      instructorName: courseWithDetails.instructorName,
    },
    curriculum: courseWithDetails.modules.map((m) => ({
      id: m.id,
      title: m.title,
      lessons: m.lessons.map((l) => ({
        id: l.id,
        title: l.title,
      })),
    })),
    module: {
      id: mod.id,
      title: mod.title,
    },
    lesson,
    contentHtml,
    lessonStatus,
    enrolled,
    currentUserId,
    prevLesson,
    nextLesson,
    quiz,
    bestAttempt,
    lastWatchPosition,
    watchProgress,
    lessonProgressMap,
    pppBlocked,
    pppBlockedCountry,
    pppPurchaseCountry,
    comments,
    canComment,
    isInstructor,
  };
}

export async function action({ params, request }: Route.ActionArgs) {
  const { slug, lessonId } = parseParams(params, lessonParamsSchema);

  const course = getCourseBySlug(slug);
  if (!course) {
    throw data("Course not found", { status: 404 });
  }

  const currentUserId = await getCurrentUserId(request);
  if (!currentUserId) {
    throw data("You must be logged in", { status: 401 });
  }

  const formData = await request.formData();
  const intent = formData.get("intent");

  if (intent === "mark-complete") {
    markLessonComplete(currentUserId, lessonId);
    return { success: true };
  }

  if (intent === "submit-quiz") {
    const quizId = Number(formData.get("quizId"));
    if (isNaN(quizId)) {
      throw data("Invalid quiz ID", { status: 400 });
    }

    // Collect answers: form fields named "question-{questionId}" with value = optionId
    const selectedAnswers: Record<number, number> = {};
    for (const [key, value] of formData.entries()) {
      if (key.startsWith("question-")) {
        const questionId = Number(key.replace("question-", ""));
        const optionId = Number(value);
        if (!isNaN(questionId) && !isNaN(optionId)) {
          selectedAnswers[questionId] = optionId;
        }
      }
    }

    const result = computeResult(currentUserId, quizId, selectedAnswers);
    if (!result) {
      throw data("Failed to score quiz", { status: 500 });
    }

    return { quizResult: result };
  }

  if (intent === "post-comment") {
    const lessonId = Number(params.lessonId);
    const isInstructor = currentUserId === course.instructorId;
    const enrolled = isUserEnrolled(currentUserId, course.id);
    if (!isInstructor && !enrolled) {
      throw data("Only enrolled students or the instructor can comment", {
        status: 403,
      });
    }

    const parsed = parseFormData(formData, postCommentSchema);
    if (!parsed.success) {
      return data(
        { error: Object.values(parsed.errors)[0] ?? "Invalid comment." },
        { status: 400 }
      );
    }

    const comment = createComment(
      lessonId,
      currentUserId,
      parsed.data.content,
      parsed.data.replyToCommentId
    );
    return { comment };
  }

  if (intent === "edit-comment") {
    const parsed = parseFormData(formData, editCommentSchema);
    if (!parsed.success) {
      return data(
        { error: Object.values(parsed.errors)[0] ?? "Invalid comment." },
        { status: 400 }
      );
    }

    const existing = getCommentById(parsed.data.commentId);
    if (!existing || existing.userId !== currentUserId) {
      throw data("You can only edit your own comments", { status: 403 });
    }

    const comment = updateComment(parsed.data.commentId, parsed.data.content);
    return { comment };
  }

  if (intent === "delete-comment") {
    const parsed = parseFormData(formData, deleteCommentSchema);
    if (!parsed.success) {
      return data(
        { error: Object.values(parsed.errors)[0] ?? "Invalid request." },
        { status: 400 }
      );
    }

    const existing = getCommentById(parsed.data.commentId);
    if (!existing) {
      throw data("Comment not found", { status: 404 });
    }

    const user = getUserById(currentUserId);
    const isAuthor = existing.userId === currentUserId;
    const isModerator =
      currentUserId === course.instructorId || user?.role === UserRole.Admin;

    if (!isAuthor && !isModerator) {
      throw data("You don't have permission to delete this comment", {
        status: 403,
      });
    }

    deleteComment(parsed.data.commentId);
    return { deletedId: parsed.data.commentId };
  }

  throw data("Invalid action", { status: 400 });
}

const AUTOPLAY_KEY = "cadence-autoplay";

function useAutoplay() {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    try {
      setEnabled(localStorage.getItem(AUTOPLAY_KEY) === "true");
    } catch {
      /* silently fail */
    }
  }, []);

  const toggle = useCallback(() => {
    setEnabled((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(AUTOPLAY_KEY, String(next));
      } catch {
        /* silently fail */
      }
      return next;
    });
  }, []);

  return [enabled, toggle] as const;
}

export default function LessonViewer({ loaderData }: Route.ComponentProps) {
  const {
    course,
    curriculum,
    module: mod,
    lesson,
    contentHtml,
    lessonStatus,
    enrolled,
    currentUserId,
    prevLesson,
    nextLesson,
    quiz,
    bestAttempt,
    lastWatchPosition,
    watchProgress,
    lessonProgressMap,
    pppBlocked,
    pppBlockedCountry,
    pppPurchaseCountry,
    comments,
    canComment,
    isInstructor,
  } = loaderData;
  const [autoplay, toggleAutoplay] = useAutoplay();
  const fetcher = useFetcher({ key: `mark-complete-${lesson.id}` });
  const quizFetcher = useFetcher({ key: `quiz-${lesson.id}` });
  const navigate = useNavigate();

  const isMarking =
    fetcher.state !== "idle" &&
    fetcher.formData?.get("intent") === "mark-complete";

  const justCompleted = fetcher.data?.success;

  const isCompleted =
    lessonStatus === LessonProgressStatus.Completed || justCompleted;

  // Navigate to next lesson after marking complete
  useEffect(() => {
    if (justCompleted && nextLesson) {
      navigate(`/courses/${course.slug}/lessons/${nextLesson.id}`);
    }
  }, [justCompleted, nextLesson, course.slug, navigate]);

  const quizResult = quizFetcher.data?.quizResult ?? null;
  const isSubmittingQuiz = quizFetcher.state !== "idle";

  if (pppBlocked) {
    const purchaseCountryName = pppPurchaseCountry
      ? (COUNTRIES.find((c) => c.code === pppPurchaseCountry)?.name ??
        pppPurchaseCountry)
      : "your original country";
    const currentCountryName = pppBlockedCountry
      ? (COUNTRIES.find((c) => c.code === pppBlockedCountry)?.name ??
        pppBlockedCountry)
      : "a different country";

    return (
      <div className="flex min-h-[60vh] items-center justify-center p-6">
        <div className="max-w-md text-center">
          <ShieldAlert className="mx-auto mb-4 size-16 text-amber-500" />
          <h1 className="mb-3 text-2xl font-bold">Access Restricted</h1>
          <p className="mb-4 text-muted-foreground">
            You purchased this course with a Purchasing Power Parity discount
            while in <strong>{purchaseCountryName}</strong>, but you're
            currently accessing from <strong>{currentCountryName}</strong>.
          </p>
          <p className="mb-6 text-sm text-muted-foreground">
            PPP-discounted courses can only be accessed from the country where
            the purchase was made. This helps keep courses affordable for
            students in lower-income regions.
          </p>
          <div className="flex items-center justify-center gap-3">
            <Link to={`/courses/${course.slug}`}>
              <Button variant="outline">
                <MapPin className="mr-2 size-4" />
                Back to Course
              </Button>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex">
      {/* Curriculum Sidebar */}
      <CurriculumSidebar
        course={course}
        curriculum={curriculum}
        currentLessonId={lesson.id}
        lessonProgressMap={lessonProgressMap}
        enrolled={enrolled}
      />

      <div className="flex-1 p-6 lg:p-8">
        {/* Breadcrumb */}
        <nav className="mb-6 text-sm text-muted-foreground">
          <Link to="/courses" className="hover:text-foreground">
            Courses
          </Link>
          <span className="mx-2">/</span>
          <Link
            to={`/courses/${course.slug}`}
            className="hover:text-foreground"
          >
            {course.title}
          </Link>
          <span className="mx-2">/</span>
          <Link
            to={`/courses/${course.slug}/${mod.id}`}
            className="hover:text-foreground"
          >
            {mod.title}
          </Link>
          <span className="mx-2">/</span>
          <span className="text-foreground">{lesson.title}</span>
        </nav>

        <div className="mx-auto max-w-4xl">
          {/* Lesson Title */}
          <h1 className="mb-2 text-3xl font-bold">{lesson.title}</h1>
          <div className="mb-6 flex items-center gap-3">
            {lesson.durationMinutes && (
              <div className="flex items-center gap-1 text-sm text-muted-foreground">
                <Clock className="size-4" />
                {formatDuration(lesson.durationMinutes, true, false, false)}
              </div>
            )}
            {lesson.githubRepoUrl && (
              <a
                href={lesson.githubRepoUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <Button variant="outline" size="sm">
                  <Github className="mr-1.5 size-4" />
                  Open Code
                </Button>
              </a>
            )}
          </div>

          {/* YouTube Video */}
          {lesson.videoUrl && (
            <YouTubePlayer
              videoUrl={lesson.videoUrl}
              lessonId={lesson.id}
              title={lesson.title}
              startPosition={lastWatchPosition}
              durationMinutes={lesson.durationMinutes}
              watchProgress={watchProgress}
              trackingEnabled={enrolled && !!currentUserId}
              autoplay={autoplay}
              onToggleAutoplay={toggleAutoplay}
            />
          )}

          {/* Lesson Content */}
          {contentHtml && (
            <div
              className="prose prose-neutral dark:prose-invert mb-8 max-w-none"
              dangerouslySetInnerHTML={{ __html: contentHtml }}
            />
          )}

          {!contentHtml && !lesson.videoUrl && (
            <Card className="mb-8">
              <CardContent className="py-12 text-center text-muted-foreground">
                No content has been added to this lesson yet.
              </CardContent>
            </Card>
          )}

          {/* Quiz Section */}
          {quiz && enrolled && currentUserId && (
            <QuizSection
              quiz={quiz}
              bestAttempt={bestAttempt}
              quizResult={quizResult}
              quizFetcher={quizFetcher}
              isSubmitting={isSubmittingQuiz}
            />
          )}

          {/* Mark Complete / Up Next */}
          {enrolled && currentUserId && (
            <div className="mb-8">
              {isCompleted ? (
                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-2 text-green-600">
                    <CheckCircle2 className="size-5" />
                    <span className="font-medium">Lesson completed</span>
                  </div>
                  {nextLesson && (
                    <Link
                      to={`/courses/${course.slug}/lessons/${nextLesson.id}`}
                    >
                      <Button variant="outline" size="sm">
                        Up next: {nextLesson.title}
                        <ChevronRight className="ml-1 size-4" />
                      </Button>
                    </Link>
                  )}
                </div>
              ) : nextLesson ? (
                <fetcher.Form method="post">
                  <input type="hidden" name="intent" value="mark-complete" />
                  <Button disabled={isMarking}>
                    {isMarking ? (
                      "Completing..."
                    ) : (
                      <>
                        Up next: {nextLesson.title}
                        <ChevronRight className="ml-1 size-4" />
                      </>
                    )}
                  </Button>
                </fetcher.Form>
              ) : (
                <fetcher.Form method="post">
                  <input type="hidden" name="intent" value="mark-complete" />
                  <Button disabled={isMarking}>
                    <CheckCircle2 className="mr-2 size-4" />
                    {isMarking ? "Marking..." : "Mark as Complete"}
                  </Button>
                </fetcher.Form>
              )}
            </div>
          )}

          {/* Comments / Q&A */}
          <LessonComments
            lessonId={lesson.id}
            comments={comments}
            canComment={canComment}
            currentUserId={currentUserId}
            isInstructor={isInstructor}
            instructorName={course.instructorName}
          />

          {/* Prev/Next Navigation */}
          <div className="flex items-center justify-between border-t pt-6">
            {prevLesson ? (
              <Link
                to={`/courses/${course.slug}/lessons/${prevLesson.id}`}
                className="flex items-center gap-2 text-sm hover:text-foreground text-muted-foreground"
              >
                <ChevronLeft className="size-4" />
                <div>
                  <div className="text-xs text-muted-foreground">Previous</div>
                  <div className="font-medium text-foreground">
                    {prevLesson.title}
                  </div>
                </div>
              </Link>
            ) : (
              <div />
            )}

            {nextLesson ? (
              <Link
                to={`/courses/${course.slug}/lessons/${nextLesson.id}`}
                className="flex items-center gap-2 text-right text-sm hover:text-foreground text-muted-foreground"
              >
                <div>
                  <div className="text-xs text-muted-foreground">Next</div>
                  <div className="font-medium text-foreground">
                    {nextLesson.title}
                  </div>
                </div>
                <ChevronRight className="size-4" />
              </Link>
            ) : (
              <Link
                to={`/courses/${course.slug}`}
                className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
              >
                <div>
                  <div className="text-xs text-muted-foreground">Back to</div>
                  <div className="font-medium text-foreground">
                    {course.title}
                  </div>
                </div>
                <ChevronRight className="size-4" />
              </Link>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function CurriculumSidebar({
  course,
  curriculum,
  currentLessonId,
  lessonProgressMap,
  enrolled,
}: {
  course: { id: number; title: string; slug: string };
  curriculum: Array<{
    id: number;
    title: string;
    lessons: Array<{ id: number; title: string }>;
  }>;
  currentLessonId: number;
  lessonProgressMap: Record<number, string>;
  enrolled: boolean;
}) {
  // Find which module the current lesson belongs to
  const currentModuleId = curriculum.find((m) =>
    m.lessons.some((l) => l.id === currentLessonId)
  )?.id;

  const [expandedModules, setExpandedModules] = useState<Set<number>>(() => {
    // Start with current module expanded
    const initial = new Set<number>();
    if (currentModuleId) initial.add(currentModuleId);
    return initial;
  });

  function toggleModule(moduleId: number) {
    setExpandedModules((prev) => {
      const next = new Set(prev);
      if (next.has(moduleId)) {
        next.delete(moduleId);
      } else {
        next.add(moduleId);
      }
      return next;
    });
  }

  return (
    <aside className="hidden w-72 shrink-0 border-r border-border lg:block">
      <div className="sticky top-0 flex h-screen flex-col overflow-y-auto">
        <div className="border-b border-border p-4">
          <Link
            to={`/courses/${course.slug}`}
            className="text-sm font-semibold hover:text-primary"
          >
            {course.title}
          </Link>
        </div>

        <nav className="flex-1 p-2">
          {curriculum.map((mod) => {
            const isExpanded = expandedModules.has(mod.id);

            return (
              <div key={mod.id} className="mb-1">
                <button
                  onClick={() => toggleModule(mod.id)}
                  className="flex w-full items-center gap-2 rounded-md px-3 py-2 text-sm font-medium text-foreground/80 hover:bg-muted"
                >
                  <ChevronDown
                    className={cn(
                      "size-4 shrink-0 transition-transform",
                      !isExpanded && "-rotate-90"
                    )}
                  />
                  <span className="flex-1 text-left">{mod.title}</span>
                </button>

                {isExpanded && (
                  <ul className="ml-4 space-y-0.5 py-1">
                    {mod.lessons.map((l) => {
                      const isCurrent = l.id === currentLessonId;
                      const status = lessonProgressMap[l.id];
                      const isCompleted =
                        status === LessonProgressStatus.Completed;
                      const isInProgress =
                        status === LessonProgressStatus.InProgress;

                      return (
                        <li key={l.id}>
                          <Link
                            to={`/courses/${course.slug}/lessons/${l.id}`}
                            className={cn(
                              "flex items-center gap-2 rounded-md px-3 py-1.5 text-sm transition-colors",
                              isCurrent
                                ? "bg-primary/10 font-medium text-primary"
                                : "text-muted-foreground hover:bg-muted hover:text-foreground"
                            )}
                          >
                            {enrolled ? (
                              isCompleted ? (
                                <CheckCircle2 className="size-3.5 shrink-0 text-green-500" />
                              ) : isInProgress ? (
                                <PlayCircle className="size-3.5 shrink-0 text-blue-500" />
                              ) : (
                                <Circle className="size-3.5 shrink-0" />
                              )
                            ) : (
                              <Circle className="size-3.5 shrink-0" />
                            )}
                            <span className="truncate">{l.title}</span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            );
          })}
        </nav>
      </div>
    </aside>
  );
}

function QuizSection({
  quiz,
  bestAttempt,
  quizResult,
  quizFetcher,
  isSubmitting,
}: {
  quiz: {
    id: number;
    title: string;
    passingScore: number;
    questions: Array<{
      id: number;
      questionText: string;
      questionType: string;
      position: number;
      options: Array<{ id: number; optionText: string }>;
    }>;
  };
  bestAttempt: { score: number; passed: boolean } | null;
  quizResult: {
    attemptId: number;
    score: number;
    passed: boolean;
    grade: string;
    totalCorrect: number;
    totalQuestions: number;
    questionResults: Array<{
      questionId: number;
      correct: boolean;
      selectedOptionId: number | null;
      correctOptionId: number | null;
    }>;
  } | null;
  quizFetcher: ReturnType<typeof useFetcher>;
  isSubmitting: boolean;
}) {
  const [selectedAnswers, setSelectedAnswers] = useState<
    Record<number, number>
  >({});
  const [showQuiz, setShowQuiz] = useState(!bestAttempt?.passed);
  const [retaking, setRetaking] = useState(false);

  useEffect(() => {
    if (quizResult && !retaking) {
      if (quizResult.passed) {
        toast.success(
          `Quiz passed! Score: ${Math.round(quizResult.score * 100)}%`
        );
      } else {
        toast.error(
          `Quiz not passed. Score: ${Math.round(quizResult.score * 100)}%`
        );
      }
    }
  }, [quizResult, retaking]);

  const allAnswered = quiz.questions.every(
    (q) => selectedAnswers[q.id] !== undefined
  );
  const showResult = quizResult && !retaking;

  if (showResult) {
    return (
      <Card className="mb-8">
        <CardContent className="p-6">
          <div className="mb-4 flex items-center gap-2">
            <HelpCircle className="size-5 text-primary" />
            <h2 className="text-xl font-semibold">{quiz.title}</h2>
          </div>

          {/* Results summary */}
          <div
            className={`mb-6 rounded-lg p-4 ${quizResult.passed ? "bg-green-50 dark:bg-green-950" : "bg-red-50 dark:bg-red-950"}`}
          >
            <div className="flex items-center gap-3">
              {quizResult.passed ? (
                <Trophy className="size-8 text-green-600" />
              ) : (
                <XCircle className="size-8 text-red-600" />
              )}
              <div>
                <p
                  className={`text-lg font-semibold ${quizResult.passed ? "text-green-700 dark:text-green-400" : "text-red-700 dark:text-red-400"}`}
                >
                  {quizResult.passed ? "You passed!" : "Not quite — try again!"}
                </p>
                <p className="text-sm text-muted-foreground">
                  Score: {quizResult.totalCorrect}/{quizResult.totalQuestions} (
                  {Math.round(quizResult.score * 100)}%) — Grade:{" "}
                  {quizResult.grade}
                </p>
              </div>
            </div>
          </div>

          {/* Per-question results */}
          <div className="space-y-4">
            {quiz.questions.map((question, qIndex) => {
              const result = quizResult.questionResults.find(
                (r) => r.questionId === question.id
              );
              return (
                <div key={question.id} className="rounded-lg border p-4">
                  <div className="mb-2 flex items-start gap-2">
                    {result?.correct ? (
                      <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-green-600" />
                    ) : (
                      <XCircle className="mt-0.5 size-5 shrink-0 text-red-600" />
                    )}
                    <p className="font-medium">
                      {qIndex + 1}. {question.questionText}
                    </p>
                  </div>
                  <div className="ml-7 space-y-1">
                    {question.options.map((option) => {
                      const isSelected = result?.selectedOptionId === option.id;
                      const isCorrect = result?.correctOptionId === option.id;
                      let className = "text-sm";
                      if (isCorrect)
                        className +=
                          " font-medium text-green-700 dark:text-green-400";
                      else if (isSelected && !result?.correct)
                        className +=
                          " text-red-600 dark:text-red-400 line-through";
                      return (
                        <p key={option.id} className={className}>
                          {isCorrect ? "✓ " : isSelected ? "✗ " : "  "}
                          {option.optionText}
                        </p>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Retake button */}
          {!quizResult.passed && (
            <div className="mt-6">
              <Button
                variant="outline"
                onClick={() => {
                  setSelectedAnswers({});
                  setRetaking(true);
                }}
              >
                <RotateCcw className="mr-2 size-4" />
                Retake Quiz
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  if (!showQuiz && bestAttempt?.passed) {
    return (
      <Card className="mb-8">
        <CardContent className="p-6">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Trophy className="size-5 text-green-600" />
              <span className="font-medium">{quiz.title}</span>
              <span className="text-sm text-muted-foreground">
                — Best score: {Math.round(bestAttempt.score * 100)}%
              </span>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setShowQuiz(true)}
            >
              <RotateCcw className="mr-2 size-4" />
              Retake
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="mb-8">
      <CardContent className="p-6">
        <div className="mb-4 flex items-center gap-2">
          <HelpCircle className="size-5 text-primary" />
          <h2 className="text-xl font-semibold">{quiz.title}</h2>
        </div>
        <p className="mb-6 text-sm text-muted-foreground">
          Answer all questions and submit. Passing score:{" "}
          {Math.round(quiz.passingScore * 100)}%.
        </p>

        <quizFetcher.Form method="post" onSubmit={() => setRetaking(false)}>
          <input type="hidden" name="intent" value="submit-quiz" />
          <input type="hidden" name="quizId" value={quiz.id} />

          <div className="space-y-6">
            {quiz.questions.map((question, qIndex) => (
              <div key={question.id} className="rounded-lg border p-4">
                <p className="mb-3 font-medium">
                  {qIndex + 1}. {question.questionText}
                </p>
                <div className="space-y-2">
                  {question.options.map((option) => (
                    <label
                      key={option.id}
                      className="flex cursor-pointer items-center gap-3 rounded-md px-3 py-2 hover:bg-muted"
                    >
                      <input
                        type="radio"
                        name={`question-${question.id}`}
                        value={option.id}
                        checked={selectedAnswers[question.id] === option.id}
                        onChange={() =>
                          setSelectedAnswers((prev) => ({
                            ...prev,
                            [question.id]: option.id,
                          }))
                        }
                        className="size-4 accent-primary"
                      />
                      <span className="text-sm">{option.optionText}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>

          <div className="mt-6">
            <Button type="submit" disabled={!allAnswered || isSubmitting}>
              {isSubmitting ? "Submitting..." : "Submit Quiz"}
            </Button>
            {!allAnswered && (
              <p className="mt-2 text-sm text-muted-foreground">
                Please answer all questions before submitting.
              </p>
            )}
          </div>
        </quizFetcher.Form>
      </CardContent>
    </Card>
  );
}

type LessonComment = {
  id: number;
  userId: number;
  content: string;
  contentHtml: string;
  answered: boolean;
  isInstructorComment: boolean;
  replyToCommentId: number | null;
  isDeleted: boolean;
  authorName: string;
  authorAvatarUrl: string | null;
  createdAt: string;
  updatedAt: string;
};

function LessonComments({
  lessonId,
  comments,
  canComment,
  currentUserId,
  isInstructor,
  instructorName,
}: {
  lessonId: number;
  comments: LessonComment[];
  canComment: boolean;
  currentUserId: number | null;
  isInstructor: boolean;
  instructorName: string;
}) {
  const postFetcher = useFetcher({ key: `post-comment-${lessonId}` });
  const [content, setContent] = useState("");
  const isPosting = postFetcher.state !== "idle";

  useEffect(() => {
    if (postFetcher.state === "idle" && postFetcher.data) {
      if ("error" in postFetcher.data) {
        toast.error(postFetcher.data.error as string);
      } else {
        setContent("");
      }
    }
  }, [postFetcher.state, postFetcher.data]);

  const topLevelComments = comments.filter((c) => c.replyToCommentId === null);
  const repliesByParentId = new Map<number, LessonComment[]>();
  for (const c of comments) {
    if (c.replyToCommentId !== null) {
      const list = repliesByParentId.get(c.replyToCommentId) ?? [];
      list.push(c);
      repliesByParentId.set(c.replyToCommentId, list);
    }
  }
  for (const list of repliesByParentId.values()) {
    list.reverse(); // comments arrive newest-first; replies read oldest-first
  }

  return (
    <div className="mb-8 rounded-xl border bg-card p-6 shadow-sm sm:p-8">
      <div className="mb-4 flex items-center gap-2">
        <MessageSquare className="size-5" />
        <h2 className="text-xl font-bold">Questions &amp; Discussion</h2>
      </div>

      {comments.length > 0 && (
        <div className="mb-6 divide-y [&>*+*]:pt-4 [&>*:not(:last-child)]:pb-4">
          {topLevelComments.map((comment) => (
            <LessonCommentItem
              key={comment.id}
              comment={comment}
              replies={repliesByParentId.get(comment.id) ?? []}
              currentUserId={currentUserId}
              isInstructor={isInstructor}
              canComment={canComment}
            />
          ))}
        </div>
      )}

      {canComment && (
        <>
          {comments.length === 0 && (
            <div className="mb-6 rounded-lg border border-dashed p-6 text-center">
              <p className="mb-1 font-semibold">Stuck on this lesson?</p>
              <p className="text-sm text-muted-foreground">
                Ask here — {instructorName} answers questions in this course.
                There's no such thing as a question that's too basic.
              </p>
            </div>
          )}

          <postFetcher.Form method="post" className="border-t pt-6">
            <input type="hidden" name="intent" value="post-comment" />
            <Textarea
              id="comment-composer"
              name="content"
              placeholder={
                isInstructor
                  ? "Post an update or answer a question..."
                  : "Ask a question or share what you found..."
              }
              value={content}
              onChange={(e) => setContent(e.target.value)}
              maxLength={COMMENT_MAX_LENGTH}
              className="mb-2"
            />
            <div className="flex items-center justify-between">
              <Button
                type="submit"
                disabled={isPosting || !content.trim()}
                className="bg-neutral-200 text-neutral-900 hover:bg-neutral-300"
              >
                {isPosting ? "Posting..." : "Post comment"}
              </Button>
              <span className="text-xs text-muted-foreground">
                {content.length} / {COMMENT_MAX_LENGTH}
              </span>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              Markdown supported. Use ``` for code blocks.
            </p>
          </postFetcher.Form>
        </>
      )}
    </div>
  );
}

function LessonCommentItem({
  comment,
  replies = [],
  currentUserId,
  isInstructor,
  canComment,
  isReply = false,
}: {
  comment: LessonComment;
  replies?: LessonComment[];
  currentUserId: number | null;
  isInstructor: boolean;
  canComment: boolean;
  isReply?: boolean;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const [editContent, setEditContent] = useState(comment.content);
  const editFetcher = useFetcher({ key: `edit-comment-${comment.id}` });
  const deleteFetcher = useFetcher({ key: `delete-comment-${comment.id}` });

  const [isReplying, setIsReplying] = useState(false);
  const [replyContent, setReplyContent] = useState("");
  const replyFetcher = useFetcher({ key: `reply-comment-${comment.id}` });

  const isSavingEdit = editFetcher.state !== "idle";
  const isPostingReply = replyFetcher.state !== "idle";

  const isAuthor = currentUserId === comment.userId;
  const canModerate = isInstructor && !isAuthor;
  const canDelete = isAuthor || canModerate;

  useEffect(() => {
    if (editFetcher.state === "idle" && editFetcher.data) {
      if ("error" in editFetcher.data) {
        toast.error(editFetcher.data.error as string);
      } else {
        setIsEditing(false);
      }
    }
  }, [editFetcher.state, editFetcher.data]);

  useEffect(() => {
    if (replyFetcher.state === "idle" && replyFetcher.data) {
      if ("error" in replyFetcher.data) {
        toast.error(replyFetcher.data.error as string);
      } else {
        setReplyContent("");
        setIsReplying(false);
      }
    }
  }, [replyFetcher.state, replyFetcher.data]);

  if (comment.isDeleted) {
    return (
      <div>
        <p className="text-sm italic text-muted-foreground">
          This comment was deleted.
        </p>
        {replies.length > 0 && (
          <div className="mt-4 space-y-4 border-l pl-4">
            {replies.map((reply) => (
              <LessonCommentItem
                key={reply.id}
                comment={reply}
                currentUserId={currentUserId}
                isInstructor={isInstructor}
                canComment={canComment}
                isReply
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center gap-2">
        <UserAvatar
          name={comment.authorName}
          avatarUrl={comment.authorAvatarUrl}
          className="size-7"
        />
        <span className="font-semibold">{comment.authorName}</span>
        {comment.isInstructorComment && (
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
            <GraduationCap className="size-3" />
            Instructor
          </span>
        )}
        <span className="text-sm text-muted-foreground">
          {formatRelativeTime(
            comment.updatedAt !== comment.createdAt
              ? comment.updatedAt
              : comment.createdAt
          )}
          {comment.updatedAt !== comment.createdAt && " (edited)"}
        </span>
        {comment.answered && (
          <span className="inline-flex items-center gap-1 rounded-full bg-green-100 px-2 py-0.5 text-[10px] font-medium text-green-800 dark:bg-green-900/30 dark:text-green-400">
            <CheckCircle2 className="size-3" />
            Answered
          </span>
        )}
      </div>

      <div className="pl-9">
        {isEditing ? (
          <editFetcher.Form method="post" className="mt-2">
            <input type="hidden" name="intent" value="edit-comment" />
            <input type="hidden" name="commentId" value={comment.id} />
            <Textarea
              name="content"
              value={editContent}
              onChange={(e) => setEditContent(e.target.value)}
              maxLength={COMMENT_MAX_LENGTH}
              className="mb-2"
            />
            <div className="flex gap-2">
              <Button
                type="submit"
                size="sm"
                disabled={isSavingEdit || !editContent.trim()}
              >
                {isSavingEdit ? "Saving..." : "Save"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setIsEditing(false);
                  setEditContent(comment.content);
                }}
              >
                Cancel
              </Button>
            </div>
          </editFetcher.Form>
        ) : (
          <>
            <div
              className="prose prose-neutral dark:prose-invert prose-sm max-w-none"
              dangerouslySetInnerHTML={{ __html: comment.contentHtml }}
            />
            <div className="mt-2 flex items-center gap-4">
              {canComment && !isReply && (
                <button
                  onClick={() => setIsReplying((prev) => !prev)}
                  className="flex items-center gap-1.5 text-sm font-semibold text-muted-foreground hover:text-foreground"
                >
                  <Reply className="size-4" />
                  Reply
                </button>
              )}
              {isAuthor && (
                <button
                  onClick={() => setIsEditing(true)}
                  className="flex items-center gap-1.5 text-sm font-semibold text-muted-foreground hover:text-foreground"
                >
                  <Pencil className="size-4" />
                  Edit
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  onClick={() => {
                    const message = isReply
                      ? "Delete this reply?"
                      : replies.length > 0
                        ? "Delete this comment? Its replies will stay, marked as deleted."
                        : "Delete this comment?";
                    if (confirm(message)) {
                      deleteFetcher.submit(
                        { intent: "delete-comment", commentId: comment.id },
                        { method: "post" }
                      );
                    }
                  }}
                  className="flex items-center gap-1.5 text-sm font-semibold text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="size-4" />
                  Delete
                </button>
              )}
            </div>

            {isReplying && (
              <replyFetcher.Form method="post" className="mt-3">
                <input type="hidden" name="intent" value="post-comment" />
                <input
                  type="hidden"
                  name="replyToCommentId"
                  value={comment.id}
                />
                <Textarea
                  autoFocus
                  name="content"
                  placeholder={`Reply to ${comment.authorName}`}
                  value={replyContent}
                  onChange={(e) => setReplyContent(e.target.value)}
                  maxLength={COMMENT_MAX_LENGTH}
                  className="mb-2"
                />
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-4">
                    <Button
                      type="submit"
                      disabled={isPostingReply || !replyContent.trim()}
                      className="bg-neutral-200 text-neutral-900 hover:bg-neutral-300"
                    >
                      {isPostingReply ? "Posting..." : "Post reply"}
                    </Button>
                    <button
                      type="button"
                      onClick={() => {
                        setIsReplying(false);
                        setReplyContent("");
                      }}
                      className="text-sm font-semibold text-foreground hover:text-muted-foreground"
                    >
                      Cancel
                    </button>
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {replyContent.length} / {COMMENT_MAX_LENGTH}
                  </span>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  Markdown supported. Use ``` for code blocks.
                </p>
              </replyFetcher.Form>
            )}

            {replies.length > 0 && (
              <div className="mt-4 space-y-4 border-l pl-4">
                {replies.map((reply) => (
                  <LessonCommentItem
                    key={reply.id}
                    comment={reply}
                    currentUserId={currentUserId}
                    isInstructor={isInstructor}
                    canComment={canComment}
                    isReply
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred while loading this lesson.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 404) {
      title = "Lesson not found";
      message =
        "The lesson you're looking for doesn't exist or may have been removed.";
    } else if (error.status === 401) {
      title = "Sign in required";
      message =
        typeof error.data === "string"
          ? error.data
          : "Please select a user from the DevUI panel.";
    } else {
      title = `Error ${error.status}`;
      message = typeof error.data === "string" ? error.data : error.statusText;
    }
  }

  return (
    <div className="flex min-h-[50vh] items-center justify-center p-6">
      <div className="text-center">
        <AlertTriangle className="mx-auto mb-4 size-12 text-muted-foreground" />
        <h1 className="mb-2 text-2xl font-bold">{title}</h1>
        <p className="mb-6 text-muted-foreground">{message}</p>
        <div className="flex items-center justify-center gap-3">
          <Link to="/courses">
            <Button variant="outline">Browse Courses</Button>
          </Link>
          <Link to="/dashboard">
            <Button>My Dashboard</Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
