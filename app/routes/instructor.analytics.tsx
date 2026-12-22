import { Link, data, isRouteErrorResponse, useNavigate, useSearchParams } from "react-router";
import type { Route } from "./+types/instructor.analytics";
import { requireInstructorOrAdmin, requireStaff } from "~/lib/access.server";
import {
  ANALYTICS_RANGES,
  ANALYTICS_RANGE_LABELS,
  ANALYTICS_RANGE_SHORT_LABELS,
  parseAnalyticsRange,
} from "~/lib/analytics-range";
import { INSTRUCTOR_REVENUE_SHARE } from "~/lib/revenue";
import { getEarnings } from "~/services/analyticsService";
import { getCoursesByInstructor } from "~/services/courseService";
import { getUsersByRole } from "~/services/userService";
import { UserRole } from "~/db/schema";
import { cn, formatUsd } from "~/lib/utils";
import { CourseStatusBadge } from "~/components/course-status-badge";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { AlertTriangle, BarChart3, GraduationCap, Plus, UserSearch } from "lucide-react";

// ─── Instructor Analytics ───
// All view state lives in search params: `range`, `courseId`, and `instructorId`
// (admins only — instructors always see their own data and the param is ignored).

export function meta() {
  return [
    { title: "Analytics — Cadence" },
    { name: "description", content: "Earnings and performance across your courses" },
  ];
}

export async function loader({ request, url }: Route.LoaderArgs) {
  const { userId, isAdmin } = await requireInstructorOrAdmin(request);
  const params = url.searchParams;
  const range = parseAnalyticsRange(params.get("range"));

  const instructors = isAdmin
    ? getUsersByRole(UserRole.Instructor).map(({ id, name }) => ({ id, name }))
    : [];

  let instructorId: number | null = userId;
  if (isAdmin) {
    const requested = Number(params.get("instructorId"));
    instructorId = instructors.some((i) => i.id === requested) ? requested : null;
  }

  if (instructorId === null) {
    return { isAdmin, instructors, range, instructorId, overview: null };
  }

  const courses = getCoursesByInstructor(instructorId).map(({ id, title, status }) => ({
    id,
    title,
    status,
  }));

  let selectedCourse: (typeof courses)[number] | null = null;
  const courseIdParam = params.get("courseId");
  if (courseIdParam !== null) {
    const courseId = Number(courseIdParam);
    if (!Number.isInteger(courseId) || courseId <= 0) {
      throw data("Course not found.", { status: 404 });
    }
    await requireStaff(request, courseId);
    selectedCourse = courses.find((c) => c.id === courseId) ?? null;
    if (!selectedCourse) {
      throw data("Course not found.", { status: 404 });
    }
  }

  return {
    isAdmin,
    instructors,
    range,
    instructorId,
    overview: {
      courses,
      selectedCourse,
      earnings: getEarnings(instructorId, range, new Date()),
    },
  };
}

/** Builds a `?query` from the current params with some keys set or removed. */
function withParams(
  current: URLSearchParams,
  updates: Record<string, string | null>
) {
  const next = new URLSearchParams(current);
  for (const [key, value] of Object.entries(updates)) {
    if (value === null) next.delete(key);
    else next.set(key, value);
  }
  const query = next.toString();
  return query ? `?${query}` : "?";
}

export default function InstructorAnalytics({ loaderData }: Route.ComponentProps) {
  const { isAdmin, instructors, range, instructorId, overview } = loaderData;
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      <nav className="mb-6 text-sm text-muted-foreground">
        <Link to="/" className="hover:text-foreground">
          Home
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">Analytics</span>
      </nav>

      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Analytics</h1>
          <p className="mt-1 text-muted-foreground">
            Earnings and performance across {isAdmin ? "an instructor's" : "your"} courses
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {isAdmin && (
            <Select
              value={instructorId ? String(instructorId) : undefined}
              onValueChange={(value) =>
                navigate(withParams(searchParams, { instructorId: value, courseId: null }))
              }
            >
              <SelectTrigger className="w-56" aria-label="Instructor">
                <SelectValue placeholder="Choose an instructor" />
              </SelectTrigger>
              <SelectContent>
                {instructors.map((instructor) => (
                  <SelectItem key={instructor.id} value={String(instructor.id)}>
                    {instructor.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}

          <div className="inline-flex rounded-md border p-1" role="group" aria-label="Time range">
            {ANALYTICS_RANGES.map((option) => (
              <Link
                key={option}
                to={withParams(searchParams, { range: option })}
                preventScrollReset
                aria-current={option === range ? "true" : undefined}
                className={cn(
                  "rounded px-3 py-1 text-sm font-medium transition-colors",
                  option === range
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {ANALYTICS_RANGE_SHORT_LABELS[option]}
              </Link>
            ))}
          </div>
        </div>
      </div>

      {overview === null ? (
        <EmptyCard
          icon={<UserSearch className="mb-4 size-12 text-muted-foreground/50" />}
          title="Choose an instructor"
          message="Pick an instructor above to see their analytics."
        />
      ) : overview.courses.length === 0 ? (
        <EmptyCard
          icon={<GraduationCap className="mb-4 size-12 text-muted-foreground/50" />}
          title="No courses yet"
          message={
            isAdmin
              ? "This instructor hasn't created any courses."
              : "Analytics will appear here once you've created a course."
          }
          action={
            isAdmin ? null : (
              <Link to="/instructor/new" className="mt-4">
                <Button>
                  <Plus className="mr-2 size-4" />
                  Create your first course
                </Button>
              </Link>
            )
          }
        />
      ) : (
        <div className="space-y-8">
          <div className="grid gap-6 sm:grid-cols-2">
            <MetricCard
              title="Net earnings"
              value={formatUsd(overview.earnings.net)}
              description={`Your ${Math.round(INSTRUCTOR_REVENUE_SHARE * 100)}% share · ${ANALYTICS_RANGE_LABELS[range]}`}
            />
            <MetricCard
              title="Gross revenue"
              value={formatUsd(overview.earnings.gross)}
              description={`Total paid by buyers · ${ANALYTICS_RANGE_LABELS[range]}`}
            />
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Courses</CardTitle>
              <CardDescription>Select a course to see its deep dive.</CardDescription>
            </CardHeader>
            <CardContent>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 font-medium">Course</th>
                    <th className="py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {overview.courses.map((course) => {
                    const to = withParams(searchParams, { courseId: String(course.id) });
                    const selected = overview.selectedCourse?.id === course.id;
                    return (
                      <tr
                        key={course.id}
                        onClick={() => navigate(to, { preventScrollReset: true })}
                        aria-selected={selected}
                        className={cn(
                          "cursor-pointer border-b last:border-0 hover:bg-muted/50",
                          selected && "bg-muted"
                        )}
                      >
                        <td className="py-3">
                          <Link
                            to={to}
                            preventScrollReset
                            className="font-medium hover:text-primary"
                            onClick={(event) => event.stopPropagation()}
                          >
                            {course.title}
                          </Link>
                        </td>
                        <td className="py-3">
                          <CourseStatusBadge status={course.status} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </CardContent>
          </Card>

          {overview.selectedCourse && (
            <Card>
              <CardHeader className="flex flex-row items-start justify-between gap-4">
                <div>
                  <CardTitle>{overview.selectedCourse.title}</CardTitle>
                  <CardDescription>Course deep dive</CardDescription>
                </div>
                <Link
                  to={withParams(searchParams, { courseId: null })}
                  preventScrollReset
                  className="text-sm text-muted-foreground hover:text-foreground"
                >
                  Close
                </Link>
              </CardHeader>
              <CardContent>
                <div className="flex flex-col items-center justify-center py-10 text-center text-sm text-muted-foreground">
                  <BarChart3 className="mb-3 size-10 text-muted-foreground/50" />
                  No course details yet.
                </div>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}

function MetricCard({
  title,
  value,
  description,
}: {
  title: string;
  value: string;
  description: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{title}</CardDescription>
        <CardTitle className="text-3xl">{value}</CardTitle>
      </CardHeader>
      <CardContent className="text-xs text-muted-foreground">{description}</CardContent>
    </Card>
  );
}

function EmptyCard({
  icon,
  title,
  message,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  message: string;
  action?: React.ReactNode;
}) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center py-16 text-center">
        {icon}
        <h2 className="text-lg font-medium">{title}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{message}</p>
        {action}
      </CardContent>
    </Card>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred while loading analytics.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 401) {
      title = "Sign in required";
      message = typeof error.data === "string" ? error.data : "Please select a user from the DevUI panel.";
    } else if (error.status === 403) {
      title = "Access denied";
      message = typeof error.data === "string" ? error.data : "You don't have permission to access this page.";
    } else if (error.status === 404) {
      title = "Course not found";
      message = typeof error.data === "string" ? error.data : "That course doesn't exist.";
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
          <Link to="/instructor/analytics">
            <Button variant="outline">Back to Analytics</Button>
          </Link>
          <Link to="/">
            <Button>Go Home</Button>
          </Link>
        </div>
      </div>
    </div>
  );
}
