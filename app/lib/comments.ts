// Shared constant for lesson comments — kept in a server-free module so
// client components can import it (e.g. for maxLength/char counters)
// without pulling in ~/services/lessonCommentService.ts, which imports
// ~/db (better-sqlite3) at module scope and cannot be evaluated in the browser.
export const COMMENT_MAX_LENGTH = 5000;

export function formatRelativeTime(dateStr: string): string {
  const diffSec = Math.floor((Date.now() - new Date(dateStr).getTime()) / 1000);
  if (diffSec < 60) return "just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h ago`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(dateStr).toLocaleDateString();
}

/** How long a question has been waiting for an instructor reply. */
export function formatWaitingTime(dateStr: string): string {
  const diffDays = Math.floor(
    (Date.now() - new Date(dateStr).getTime()) / (1000 * 60 * 60 * 24)
  );
  if (diffDays <= 0) return "Waiting today";
  if (diffDays === 1) return "Waiting 1 day";
  return `Waiting ${diffDays} days`;
}
