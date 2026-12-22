import { UserRole } from "~/db/schema";

// ─── Redirects ───
// Where login and DevUI user switching send people afterwards.

export const INSTRUCTOR_HOME = "/instructor/analytics";

/**
 * A same-site path from a `redirectTo` param, or null. It must start with "/";
 * "//host" and "/\host" are rejected because browsers treat them as other sites.
 */
export function safeRedirectPath(value: string | null): string | null {
  if (!value || !value.startsWith("/")) return null;
  if (value.startsWith("//") || value.startsWith("/\\")) return null;
  return value;
}

function isInstructorPath(path: string) {
  return /^\/instructor(?:[/?#]|$)/.test(path);
}

/** After login: the requested page, else analytics for instructors, else the catalogue. */
export function loginDestination(redirectTo: string | null, role: UserRole | undefined) {
  return (
    safeRedirectPath(redirectTo) ??
    (role === UserRole.Instructor ? INSTRUCTOR_HOME : "/courses")
  );
}

/**
 * After a DevUI user switch: instructors go to analytics unless they're already
 * on an instructor page. Everyone else stays where they were.
 */
export function switchUserDestination(
  redirectTo: string | null,
  role: UserRole | undefined
) {
  const path = safeRedirectPath(redirectTo);
  if (role === UserRole.Instructor && !(path && isInstructorPath(path))) {
    return INSTRUCTOR_HOME;
  }
  return path ?? "/";
}
