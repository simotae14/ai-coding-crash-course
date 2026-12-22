import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import { LineChart as LineChartIcon } from "lucide-react";
import type { BucketUnit } from "~/lib/analytics-range";
import { formatUsd } from "~/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "~/components/ui/chart";

// ─── Analytics Charts ───
// Revenue and enrollments over time. Periods arrive zero-filled from
// analyticsService, keyed "YYYY-MM-DD" (day, week start) or "YYYY-MM" (month).

const UNIT_DESCRIPTIONS: Record<BucketUnit, string> = {
  day: "Per day",
  week: "Per week, starting Monday",
  month: "Per month",
};

/** Short axis label for a period key. Keys are UTC dates. */
function formatPeriod(period: string, unit: BucketUnit) {
  const date = new Date(unit === "month" ? `${period}-01T00:00:00Z` : `${period}T00:00:00Z`);
  return date.toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    ...(unit === "month" ? { year: "numeric" } : { day: "numeric" }),
  });
}

function periodTooltipLabel(period: string, unit: BucketUnit) {
  return unit === "week" ? `Week of ${formatPeriod(period, unit)}` : formatPeriod(period, unit);
}

const revenueConfig = {
  net: { label: "Net", color: "var(--chart-1)" },
  gross: { label: "Gross", color: "var(--chart-2)" },
} satisfies ChartConfig;

const enrollmentConfig = {
  enrollments: { label: "Enrollments", color: "var(--chart-1)" },
} satisfies ChartConfig;

export function RevenueChart({
  data,
  unit,
}: {
  data: { period: string; gross: number; net: number }[];
  unit: BucketUnit;
}) {
  const hasData = data.some((point) => point.gross > 0);
  return (
    <ChartCard title="Revenue" description={UNIT_DESCRIPTIONS[unit]}>
      {hasData ? (
        <ChartContainer config={revenueConfig} className="h-64 w-full">
          <BarChart data={data} accessibilityLayer>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="period"
              tickLine={false}
              axisLine={false}
              minTickGap={16}
              tickFormatter={(period: string) => formatPeriod(period, unit)}
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={72}
              tickFormatter={(cents: number) => formatUsd(cents)}
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(_, payload) =>
                    periodTooltipLabel(String(payload[0]?.payload.period), unit)
                  }
                  formatter={(value, name) => (
                    <div className="flex w-full justify-between gap-4">
                      <span className="text-muted-foreground">
                        {revenueConfig[name as keyof typeof revenueConfig]?.label ?? name}
                      </span>
                      <span className="font-mono font-medium tabular-nums">
                        {formatUsd(Number(value))}
                      </span>
                    </div>
                  )}
                />
              }
            />
            <Bar dataKey="gross" fill="var(--color-gross)" radius={2} />
            <Bar dataKey="net" fill="var(--color-net)" radius={2} />
          </BarChart>
        </ChartContainer>
      ) : (
        <ChartPlaceholder message="No sales in this period" />
      )}
    </ChartCard>
  );
}

export function EnrollmentChart({
  data,
  unit,
}: {
  data: { period: string; enrollments: number }[];
  unit: BucketUnit;
}) {
  const hasData = data.some((point) => point.enrollments > 0);
  return (
    <ChartCard title="Enrollments" description={UNIT_DESCRIPTIONS[unit]}>
      {hasData ? (
        <ChartContainer config={enrollmentConfig} className="h-64 w-full">
          <BarChart data={data} accessibilityLayer>
            <CartesianGrid vertical={false} />
            <XAxis
              dataKey="period"
              tickLine={false}
              axisLine={false}
              minTickGap={16}
              tickFormatter={(period: string) => formatPeriod(period, unit)}
            />
            <YAxis tickLine={false} axisLine={false} width={40} allowDecimals={false} />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  labelFormatter={(_, payload) =>
                    periodTooltipLabel(String(payload[0]?.payload.period), unit)
                  }
                />
              }
            />
            <Bar dataKey="enrollments" fill="var(--color-enrollments)" radius={2} />
          </BarChart>
        </ChartContainer>
      ) : (
        <ChartPlaceholder message="No enrollments in this period" />
      )}
    </ChartCard>
  );
}

function ChartCard({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function ChartPlaceholder({ message }: { message: string }) {
  return (
    <div className="flex h-64 flex-col items-center justify-center text-sm text-muted-foreground">
      <LineChartIcon className="mb-3 size-10 text-muted-foreground/50" />
      {message}
    </div>
  );
}
