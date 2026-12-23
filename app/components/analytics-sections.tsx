import type { ReactNode } from "react";
import type {
  getBuyersAndStudents,
  getPppLoss,
  getRevenueByCountry,
  getTopBuyers,
  getUnusedTeamSeats,
} from "~/services/analyticsService";
import { cn, formatUsd } from "~/lib/utils";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";

// ─── Analytics Sections ───
// Who is buying and what it is worth: buyers vs students, PPP loss, revenue by
// country, top buyers and unused team seats. Data arrives from analyticsService
// already filtered to the selected course, if any.

type BuyersAndStudents = ReturnType<typeof getBuyersAndStudents>;
type PppLoss = ReturnType<typeof getPppLoss>;
type CountryRow = ReturnType<typeof getRevenueByCountry>[number];
type TopBuyer = ReturnType<typeof getTopBuyers>[number];
type UnusedTeamSeats = ReturnType<typeof getUnusedTeamSeats>;

export function formatPercent(fraction: number) {
  return `${(fraction * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString("en-US", {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function count(value: number) {
  return value.toLocaleString("en-US");
}

export function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div>
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">{value}</p>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

export function BuyersAndStudentsCard({
  data,
  rangeLabel,
}: {
  data: BuyersAndStudents;
  rangeLabel: string;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Buyers vs. students</CardTitle>
        <CardDescription>
          Buyers by purchase date, students by enrollment date · {rangeLabel}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-6">
        <Stat label="Buyers" value={count(data.buyers)} hint="Distinct purchasers" />
        <Stat label="Students" value={count(data.students)} hint="Distinct enrolled users" />
        <Stat
          label="Bought but not enrolled"
          value={count(data.buyersNeverEnrolled)}
          hint="Buyers not enrolled in what they bought, mostly team purchasers"
        />
        <Stat
          label="Joined via team seat"
          value={count(data.teamSeatStudents)}
          hint="Students who redeemed a team seat"
        />
      </CardContent>
    </Card>
  );
}

export function PppLossCard({ data, rangeLabel }: { data: PppLoss; rangeLabel: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>PPP discounts</CardTitle>
        <CardDescription>
          List price × seats − amount paid · {rangeLabel}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid grid-cols-2 gap-6">
        <Stat
          label="Revenue given up"
          value={formatUsd(data.loss)}
          hint={`Of ${formatUsd(data.listValue)} at list price`}
        />
        <Stat
          label="Share of sales"
          value={data.share === null ? "—" : formatPercent(data.share)}
          hint="Of sales at list price"
        />
      </CardContent>
    </Card>
  );
}

export function SectionTable({
  title,
  description,
  empty,
  headers,
  children,
  rowCount,
}: {
  title: string;
  description: ReactNode;
  empty: string;
  headers: { label: string; numeric?: boolean }[];
  children: ReactNode;
  rowCount: number;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        {rowCount === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{empty}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                {headers.map(({ label, numeric }) => (
                  <th
                    key={label}
                    className={cn("py-2 pr-4 font-medium last:pr-0", numeric && "text-right")}
                  >
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>{children}</tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

export const cell = "py-3 pr-4 last:pr-0";
export const numericCell = `${cell} text-right tabular-nums`;

export function RevenueByCountryTable({
  rows,
  rangeLabel,
}: {
  rows: CountryRow[];
  rangeLabel: string;
}) {
  return (
    <SectionTable
      title="Revenue by country"
      description={`Highest gross first · ${rangeLabel}`}
      empty="No sales in this period."
      rowCount={rows.length}
      headers={[
        { label: "Country" },
        { label: "Purchases", numeric: true },
        { label: "Gross", numeric: true },
        { label: "Net", numeric: true },
        { label: "Avg. PPP discount", numeric: true },
      ]}
    >
      {rows.map((row) => (
        <tr key={row.country ?? ""} className="border-b last:border-0">
          <td className={cell}>
            {row.country ?? <span className="text-muted-foreground">Unknown</span>}
          </td>
          <td className={numericCell}>{count(row.purchases)}</td>
          <td className={numericCell}>{formatUsd(row.gross)}</td>
          <td className={numericCell}>{formatUsd(row.net)}</td>
          <td className={numericCell}>
            {row.averageDiscount === null ? "—" : formatPercent(row.averageDiscount)}
          </td>
        </tr>
      ))}
    </SectionTable>
  );
}

export function TopBuyersTable({ rows, rangeLabel }: { rows: TopBuyer[]; rangeLabel: string }) {
  return (
    <SectionTable
      title="Top buyers"
      description={`Biggest spenders by total paid · ${rangeLabel}`}
      empty="No buyers in this period."
      rowCount={rows.length}
      headers={[
        { label: "Name" },
        { label: "Email" },
        { label: "Total spent", numeric: true },
        { label: "Purchases", numeric: true },
        { label: "Team seats", numeric: true },
      ]}
    >
      {rows.map((buyer) => (
        <tr key={buyer.userId} className="border-b last:border-0">
          <td className={cn(cell, "font-medium")}>{buyer.name}</td>
          <td className={cell}>
            <a href={`mailto:${buyer.email}`} className="hover:text-primary">
              {buyer.email}
            </a>
          </td>
          <td className={numericCell}>{formatUsd(buyer.totalSpent)}</td>
          <td className={numericCell}>{count(buyer.purchases)}</td>
          <td className={numericCell}>{count(buyer.teamSeats)}</td>
        </tr>
      ))}
    </SectionTable>
  );
}

export function UnusedTeamSeatsTable({
  data,
  courseTitle,
}: {
  data: UnusedTeamSeats;
  courseTitle: string | null;
}) {
  return (
    <SectionTable
      title="Unused team seats"
      description={
        <>
          <span className="font-medium text-foreground">{count(data.unused)}</span>{" "}
          {data.unused === 1 ? "seat" : "seats"} bought but not redeemed ·{" "}
          {courseTitle ? `${courseTitle} · ` : ""}All time
        </>
      }
      empty="Every team seat has been redeemed."
      rowCount={data.purchases.length}
      headers={[
        { label: "Team" },
        { label: "Course" },
        { label: "Purchased" },
        { label: "Bought", numeric: true },
        { label: "Redeemed", numeric: true },
        { label: "Unused", numeric: true },
      ]}
    >
      {data.purchases.map((row) => (
        <tr key={row.purchaseId} className="border-b last:border-0">
          <td className={cell}>
            <div className="font-medium">
              Team #{row.teamId} · {row.buyerName}
            </div>
            <a
              href={`mailto:${row.buyerEmail}`}
              className="text-xs text-muted-foreground hover:text-primary"
            >
              {row.buyerEmail}
            </a>
          </td>
          <td className={cell}>{row.courseTitle}</td>
          <td className={cell}>{formatDate(row.purchasedAt)}</td>
          <td className={numericCell}>{count(row.bought)}</td>
          <td className={numericCell}>{count(row.redeemed)}</td>
          <td className={cn(numericCell, "font-medium")}>{count(row.unused)}</td>
        </tr>
      ))}
    </SectionTable>
  );
}
