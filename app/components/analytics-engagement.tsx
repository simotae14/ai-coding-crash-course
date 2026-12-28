import { useState } from "react";
import { ChevronDown, ChevronRight, Users } from "lucide-react";
import type {
  getLessonFunnel,
  getQuizStatsForCourse,
  getStalledStudents,
} from "~/services/analyticsService";
import { BIGGEST_DROPS, STALLED_AFTER_DAYS } from "~/lib/analytics-engagement";
import { cn } from "~/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import {
  SectionTable,
  Stat,
  cell,
  count,
  formatPercent,
  numericCell,
} from "~/components/analytics-sections";

// ─── Analytics Engagement ───
// The per-course deep dive: completion metrics, the lesson drop-off funnel,
// stalled students and quiz results. All-time in v1, whatever range is selected.

type Funnel = ReturnType<typeof getLessonFunnel>;
type FunnelModule = Funnel["modules"][number];
type StalledStudent = ReturnType<typeof getStalledStudents>[number];
type QuizRow = ReturnType<typeof getQuizStatsForCourse>[number];

/** A share as a whole percentage, or a dash when there is nothing to divide by. */
export function percentOrDash(fraction: number | null) {
  return fraction === null ? "—" : formatPercent(fraction);
}

export function CompletionCard({
  completionRate,
  averageProgress,
  stalled,
}: {
  completionRate: number | null;
  averageProgress: number | null;
  stalled: number;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Completion</CardTitle>
        <CardDescription>Lessons only, every lesson weighted equally · All time</CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-3 gap-6">
        <Stat
          label="Completion rate"
          value={percentOrDash(completionRate)}
          hint="Enrollments marked complete"
        />
        <Stat
          label="Average progress"
          value={percentOrDash(averageProgress)}
          hint="Share of lessons completed, per student"
        />
        <Stat
          label="Stalled"
          value={count(stalled)}
          hint={`Unfinished, no activity for over ${STALLED_AFTER_DAYS} days`}
        />
      </CardContent>
    </Card>
  );
}

function Bar({ share, highlighted }: { share: number; highlighted: boolean }) {
  return (
    <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-muted">
      <div
        className={cn("h-full rounded-full", highlighted ? "bg-red-500" : "bg-primary")}
        style={{ width: `${share * 100}%` }}
      />
    </div>
  );
}

function dropLabel(drop: number | null) {
  return drop === null || drop === 0 ? "" : `−${formatPercent(drop)}`;
}

function FunnelModuleRow({
  mod,
  expanded,
  onToggle,
}: {
  mod: FunnelModule;
  expanded: boolean;
  onToggle: () => void;
}) {
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <li className="rounded-md border">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm hover:bg-muted/50"
      >
        <Chevron className="size-4 shrink-0 text-muted-foreground" />
        <span className="w-1/3 min-w-0 truncate font-medium">{mod.title}</span>
        <Bar share={mod.lastShare} highlighted={false} />
        <span className="w-32 shrink-0 text-right tabular-nums">
          {formatPercent(mod.firstShare)} → {formatPercent(mod.lastShare)}
        </span>
        <span
          className={cn(
            "w-16 shrink-0 text-right tabular-nums",
            mod.hasBiggestDrop ? "font-medium text-red-600" : "text-muted-foreground"
          )}
        >
          {dropLabel(mod.drop)}
        </span>
      </button>
      {expanded && (
        <ol className="space-y-1.5 border-t px-3 py-2.5 pl-10">
          {mod.lessons.map((lesson) => (
            <li key={lesson.lessonId} className="flex items-center gap-3 text-sm">
              <span
                className={cn(
                  "w-1/3 min-w-0 truncate",
                  lesson.isBiggestDrop && "font-medium text-red-600"
                )}
              >
                {lesson.title}
              </span>
              <Bar share={lesson.share} highlighted={lesson.isBiggestDrop} />
              <span className="w-32 shrink-0 text-right tabular-nums">
                {formatPercent(lesson.share)}
              </span>
              <span
                className={cn(
                  "w-16 shrink-0 text-right tabular-nums",
                  lesson.isBiggestDrop ? "font-medium text-red-600" : "text-muted-foreground"
                )}
              >
                {dropLabel(lesson.drop)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

/**
 * Share of enrolled students who reached each lesson, grouped into modules
 * that expand on click. Modules holding one of the biggest drops start
 * expanded. Remount (key by course) to reset which modules are open.
 */
export function LessonFunnel({ funnel }: { funnel: Funnel }) {
  const [expanded, setExpanded] = useState(
    () => new Set(funnel.modules.filter((mod) => mod.hasBiggestDrop).map((mod) => mod.moduleId))
  );

  function toggle(moduleId: number) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(moduleId)) next.delete(moduleId);
      else next.add(moduleId);
      return next;
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Drop-off funnel</CardTitle>
        <CardDescription>
          Share of {count(funnel.enrolled)} enrolled students who completed each lesson or
          one after it · The {BIGGEST_DROPS} biggest drops are in red · All time
        </CardDescription>
      </CardHeader>
      <CardContent>
        {funnel.enrolled === 0 ? (
          <div className="flex flex-col items-center justify-center py-10 text-center text-sm text-muted-foreground">
            <Users className="mb-3 size-10 text-muted-foreground/50" />
            No enrolled students yet
          </div>
        ) : funnel.modules.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            This course has no lessons yet.
          </p>
        ) : (
          <ul className="space-y-2">
            {funnel.modules.map((mod) => (
              <FunnelModuleRow
                key={mod.moduleId}
                mod={mod}
                expanded={expanded.has(mod.moduleId)}
                onToggle={() => toggle(mod.moduleId)}
              />
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function StalledStudentsTable({ rows }: { rows: StalledStudent[] }) {
  return (
    <SectionTable
      title="Stalled students"
      description={`Unfinished enrollments with no lesson completed for over ${STALLED_AFTER_DAYS} days, longest inactive first`}
      empty="No stalled students."
      rowCount={rows.length}
      headers={[
        { label: "Name" },
        { label: "Email" },
        { label: "Furthest lesson" },
        { label: "Days inactive", numeric: true },
      ]}
    >
      {rows.map((student) => (
        <tr key={student.enrollmentId} className="border-b last:border-0">
          <td className={cn(cell, "font-medium")}>{student.name}</td>
          <td className={cell}>
            <a href={`mailto:${student.email}`} className="hover:text-primary">
              {student.email}
            </a>
          </td>
          <td className={cell}>
            {student.furthestLesson ?? (
              <span className="text-muted-foreground">None completed</span>
            )}
          </td>
          <td className={numericCell}>{count(student.daysInactive)}</td>
        </tr>
      ))}
    </SectionTable>
  );
}

/**
 * One row per quiz in lesson order. A quiz nobody has attempted says so
 * instead of showing a 0% pass rate.
 */
export function QuizStatsTable({ rows }: { rows: QuizRow[] }) {
  return (
    <SectionTable
      title="Quizzes"
      description="All-time, judged by each student's best attempt, in lesson order"
      empty="This course has no quizzes."
      rowCount={rows.length}
      headers={[
        { label: "Quiz" },
        { label: "Lesson" },
        { label: "Attempts", numeric: true },
        { label: "Students", numeric: true },
        { label: "Avg. score", numeric: true },
        { label: "Pass rate", numeric: true },
      ]}
    >
      {rows.map((quiz) => (
        <tr key={quiz.quizId} className="border-b last:border-0">
          <td className={cn(cell, "font-medium")}>{quiz.title}</td>
          <td className={cell}>
            {quiz.lessonTitle}
            <span className="block text-xs text-muted-foreground">{quiz.moduleTitle}</span>
          </td>
          {quiz.averageScore === null || quiz.passRate === null ? (
            <td colSpan={4} className={cn(cell, "text-right text-muted-foreground")}>
              No attempts yet
            </td>
          ) : (
            <>
              <td className={numericCell}>{count(quiz.attempts)}</td>
              <td className={numericCell}>{count(quiz.students)}</td>
              <td className={numericCell}>{formatPercent(quiz.averageScore)}</td>
              <td className={numericCell}>{formatPercent(quiz.passRate)}</td>
            </>
          )}
        </tr>
      ))}
    </SectionTable>
  );
}
