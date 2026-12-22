// ─── Analytics Range ───
// The time window for the instructor analytics page, held in `?range=`.

export const ANALYTICS_RANGES = ["7d", "30d", "90d", "all"] as const;
export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

export const DEFAULT_ANALYTICS_RANGE: AnalyticsRange = "30d";

const RANGE_DAYS: Record<Exclude<AnalyticsRange, "all">, number> = {
  "7d": 7,
  "30d": 30,
  "90d": 90,
};

export const ANALYTICS_RANGE_LABELS: Record<AnalyticsRange, string> = {
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  "90d": "Last 90 days",
  all: "All time",
};

/** How the comparison names the period before each range. All-time has none. */
export const PREVIOUS_PERIOD_LABELS: Record<Exclude<AnalyticsRange, "all">, string> = {
  "7d": "previous 7 days",
  "30d": "previous 30 days",
  "90d": "previous 90 days",
};

export const ANALYTICS_RANGE_SHORT_LABELS: Record<AnalyticsRange, string> = {
  "7d": "7d",
  "30d": "30d",
  "90d": "90d",
  all: "All time",
};

/** Missing or unknown values fall back to the default range. */
export function parseAnalyticsRange(value: string | null): AnalyticsRange {
  return ANALYTICS_RANGES.find((range) => range === value) ?? DEFAULT_ANALYTICS_RANGE;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** ISO timestamp the range starts at (inclusive), or null for all-time. */
export function rangeStart(range: AnalyticsRange, now: Date): string | null {
  if (range === "all") return null;
  return new Date(now.getTime() - RANGE_DAYS[range] * DAY_MS).toISOString();
}

/** A half-open time window, `start <= t < end`. Null bounds are unbounded. */
export type TimeWindow = { start: string | null; end: string | null };

/** The selected range: from its start up to now and beyond. */
export function rangeWindow(range: AnalyticsRange, now: Date): TimeWindow {
  return { start: rangeStart(range, now), end: null };
}

/**
 * The period of the same length just before the range, ending where the range
 * starts. All-time has none.
 */
export function previousRangeWindow(
  range: AnalyticsRange,
  now: Date
): TimeWindow | null {
  if (range === "all") return null;
  const days = RANGE_DAYS[range];
  return {
    start: new Date(now.getTime() - 2 * days * DAY_MS).toISOString(),
    end: new Date(now.getTime() - days * DAY_MS).toISOString(),
  };
}

// ─── Chart buckets ───
// Charts bucket by UTC calendar day for 7d/30d, by week (starting Monday) for
// 90d and by month for all-time. Periods are keyed by their first day,
// "YYYY-MM-DD", or by "YYYY-MM" for months.

export type BucketUnit = "day" | "week" | "month";

export function bucketUnit(range: AnalyticsRange): BucketUnit {
  if (range === "all") return "month";
  return range === "90d" ? "week" : "day";
}

function dayOf(date: Date) {
  return date.toISOString().slice(0, 10);
}

/** The period a "YYYY-MM-DD" day falls in. */
export function bucketOf(day: string, unit: BucketUnit): string {
  if (unit === "day") return day;
  if (unit === "month") return day.slice(0, 7);
  const date = new Date(`${day}T00:00:00.000Z`);
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  return dayOf(new Date(date.getTime() - daysSinceMonday * DAY_MS));
}

/** Every period from the one containing firstDay to the one containing lastDay. */
export function bucketPeriods(
  unit: BucketUnit,
  firstDay: string,
  lastDay: string
): string[] {
  const last = bucketOf(lastDay, unit);
  const periods: string[] = [];
  let current = bucketOf(firstDay, unit);
  while (current <= last) {
    periods.push(current);
    current = nextPeriod(current, unit);
  }
  return periods;
}

function nextPeriod(period: string, unit: BucketUnit): string {
  if (unit === "month") {
    const [year, month] = period.split("-").map(Number);
    return month === 12
      ? `${year + 1}-01`
      : `${year}-${String(month + 1).padStart(2, "0")}`;
  }
  const step = unit === "week" ? 7 : 1;
  return dayOf(new Date(new Date(`${period}T00:00:00.000Z`).getTime() + step * DAY_MS));
}

/** The chart's periods: from the range start (or firstDataDay for all-time) to today. */
export function rangePeriods(
  range: AnalyticsRange,
  now: Date,
  firstDataDay: string | null
): string[] {
  const start = rangeStart(range, now)?.slice(0, 10) ?? firstDataDay;
  if (!start) return [];
  return bucketPeriods(bucketUnit(range), start, dayOf(now));
}
