import { Link, useFetcher } from "react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { z } from "zod";
import type { Route } from "./+types/instructor.questions";
import { data, isRouteErrorResponse } from "react-router";
import { getCurrentUserId } from "~/lib/session";
import { getUserById } from "~/services/userService";
import { UserRole } from "~/db/schema";
import {
  answerQuestion,
  getCourseIdForComment,
  getUnansweredQuestionsForInstructor,
} from "~/services/lessonCommentService";
import { getCoursesByInstructor } from "~/services/courseService";
import { parseFormData } from "~/lib/validation";
import { renderUserMarkdown } from "~/lib/markdown.server";
import {
  COMMENT_MAX_LENGTH,
  formatRelativeTime,
  formatWaitingTime,
} from "~/lib/comments";
import { Button } from "~/components/ui/button";
import { Card, CardContent } from "~/components/ui/card";
import { Textarea } from "~/components/ui/textarea";
import { UserAvatar } from "~/components/user-avatar";
import {
  AlertTriangle,
  ExternalLink,
  HelpCircle,
  MessageCircleQuestion,
} from "lucide-react";

export function meta() {
  return [
    { title: "Questions — Cadence" },
    { name: "description", content: "Unanswered student questions" },
  ];
}

const answerSchema = z.object({
  intent: z.literal("answer-question"),
  questionId: z.coerce.number().int(),
  content: z.string().trim().min(1).max(COMMENT_MAX_LENGTH),
});

export async function loader({ request }: Route.LoaderArgs) {
  const currentUserId = await getCurrentUserId(request);

  if (!currentUserId) {
    throw data("Select a user from the DevUI panel to view questions.", {
      status: 401,
    });
  }

  const user = getUserById(currentUserId);
  if (!user || user.role !== UserRole.Instructor) {
    throw data("Only instructors can access this page.", { status: 403 });
  }

  const rawQuestions = getUnansweredQuestionsForInstructor(currentUserId);
  const questions = await Promise.all(
    rawQuestions.map(async (q) => ({
      ...q,
      contentHtml: await renderUserMarkdown(q.content),
    }))
  );

  return { questions };
}

export async function action({ request }: Route.ActionArgs) {
  const currentUserId = await getCurrentUserId(request);
  if (!currentUserId) {
    throw data("You must be logged in", { status: 401 });
  }

  const user = getUserById(currentUserId);
  if (!user || user.role !== UserRole.Instructor) {
    throw data("Only instructors can answer questions", { status: 403 });
  }

  const formData = await request.formData();
  const parsed = parseFormData(formData, answerSchema);

  if (!parsed.success) {
    return data(
      { error: Object.values(parsed.errors)[0] ?? "Invalid answer." },
      { status: 400 }
    );
  }

  const courseId = getCourseIdForComment(parsed.data.questionId);
  const instructorCourses = getCoursesByInstructor(currentUserId);
  const teachesCourse = instructorCourses.some((c) => c.id === courseId);

  if (!courseId || !teachesCourse) {
    throw data("You don't have permission to answer this question", {
      status: 403,
    });
  }

  answerQuestion(parsed.data.questionId, currentUserId, parsed.data.content);
  return { answeredQuestionId: parsed.data.questionId };
}

export default function InstructorQuestions({
  loaderData,
}: Route.ComponentProps) {
  const { questions } = loaderData;
  const [answered, setAnswered] = useState<Set<number>>(new Set());

  return (
    <div className="mx-auto max-w-4xl p-6 lg:p-8">
      <nav className="mb-6 text-sm text-muted-foreground">
        <Link to="/instructor" className="hover:text-foreground">
          My Courses
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">Questions</span>
      </nav>

      <div className="mb-8 flex items-center gap-3">
        <MessageCircleQuestion className="size-7 text-primary" />
        <div>
          <h1 className="text-3xl font-bold">Questions</h1>
          <p className="mt-1 text-muted-foreground">
            Unanswered student questions across all your courses
          </p>
        </div>
      </div>

      {questions.filter((q) => !answered.has(q.id)).length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <HelpCircle className="mb-4 size-12 text-muted-foreground/50" />
          <h2 className="text-lg font-medium">All caught up</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            No unanswered questions right now.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {questions
            .filter((q) => !answered.has(q.id))
            .map((question) => (
              <QuestionCard
                key={question.id}
                question={question}
                onAnswered={() =>
                  setAnswered((prev) => new Set(prev).add(question.id))
                }
              />
            ))}
        </div>
      )}
    </div>
  );
}

function QuestionCard({
  question,
  onAnswered,
}: {
  question: {
    id: number;
    content: string;
    contentHtml: string;
    createdAt: string;
    studentName: string;
    studentAvatarUrl: string | null;
    lessonId: number;
    lessonTitle: string;
    courseId: number;
    courseTitle: string;
    courseSlug: string;
  };
  onAnswered: () => void;
}) {
  const fetcher = useFetcher<{ answeredQuestionId?: number; error?: string }>({
    key: `answer-question-${question.id}`,
  });
  const [reply, setReply] = useState("");
  const isSubmitting = fetcher.state !== "idle";

  useEffect(() => {
    if (fetcher.state === "idle" && fetcher.data) {
      if (fetcher.data.error) {
        toast.error(fetcher.data.error);
      } else if (fetcher.data.answeredQuestionId) {
        toast.success("Answer posted");
        onAnswered();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetcher.state, fetcher.data]);

  return (
    <Card>
      <CardContent className="p-4">
        <div className="mb-3 flex items-center justify-between gap-2 text-sm">
          <div className="text-muted-foreground">
            <span className="font-semibold text-foreground">
              {question.courseTitle}
            </span>{" "}
            / {question.lessonTitle}{" "}
            <Link
              to={`/courses/${question.courseSlug}/lessons/${question.lessonId}`}
              className="inline-flex items-center gap-1 hover:text-foreground hover:underline"
            >
              <ExternalLink className="size-3.5" />
              Open lesson
            </Link>
          </div>
          <span className="shrink-0 rounded-full bg-muted px-3 py-1 text-xs text-muted-foreground">
            {formatWaitingTime(question.createdAt)}
          </span>
        </div>

        <div className="mb-3 flex items-start gap-2">
          <UserAvatar
            name={question.studentName}
            avatarUrl={question.studentAvatarUrl}
            className="size-7"
          />
          <div>
            <div className="flex items-center gap-2">
              <span className="font-semibold">{question.studentName}</span>
              <span className="text-sm text-muted-foreground">
                {formatRelativeTime(question.createdAt)}
              </span>
            </div>
            <div
              className="prose prose-neutral dark:prose-invert prose-sm max-w-none"
              dangerouslySetInnerHTML={{ __html: question.contentHtml }}
            />
          </div>
        </div>

        <fetcher.Form method="post">
          <input type="hidden" name="intent" value="answer-question" />
          <input type="hidden" name="questionId" value={question.id} />
          <Textarea
            name="content"
            placeholder="Answer this question..."
            value={reply}
            onChange={(e) => setReply(e.target.value)}
            maxLength={COMMENT_MAX_LENGTH}
            className="mb-2"
          />
          <div className="flex items-center justify-between">
            <Button
              type="submit"
              disabled={isSubmitting || !reply.trim()}
              className="bg-neutral-200 text-neutral-900 hover:bg-neutral-300"
            >
              {isSubmitting ? "Posting..." : "Post reply"}
            </Button>
            <span className="text-xs text-muted-foreground">
              {reply.length} / {COMMENT_MAX_LENGTH}
            </span>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Markdown supported. Use ``` for code blocks.
          </p>
        </fetcher.Form>
      </CardContent>
    </Card>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred while loading questions.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 401) {
      title = "Sign in required";
      message =
        typeof error.data === "string"
          ? error.data
          : "Please select a user from the DevUI panel.";
    } else if (error.status === 403) {
      title = "Access denied";
      message =
        typeof error.data === "string"
          ? error.data
          : "You don't have permission to access this page.";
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
          <Link to="/instructor">
            <Button>Back to My Courses</Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
