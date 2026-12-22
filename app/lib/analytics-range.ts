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

/** ISO timestamp the range starts at (inclusive), or null for all-time. */
export function rangeStart(range: AnalyticsRange, now: Date): string | null {
  if (range === "all") return null;
  const days = RANGE_DAYS[range];
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000).toISOString();
}
