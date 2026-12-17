// stats/page.tsx: the Stats page at /stats (docs/DESIGN.md). Three sections: coverage, four trends, and OS · browser. Without dates in
// the URL it runs from the start of the steady run (getSteadyRange) to the newest data. Every number, point and dot opens its connections.

import Link from "next/link";
import AutoRefresh from "@/components/AutoRefresh";
import SignOutButton from "@/components/auth/SignOutButton";
import DateFilter from "@/components/DateFilter";
import Freshness from "@/components/Freshness";
import PageNav from "@/components/PageNav";
import Environment from "@/components/stats/Environment";
import Trend from "@/components/stats/Trend";
import { requireDashboardAccess } from "@/lib/auth/access";
import { localPreview } from "@/lib/auth/policy";
import { formatDay, formatNumber, percent } from "@/lib/format";
import { cohortView, href, readRange } from "@/lib/links";
import { partialDays, weeksOf } from "@/lib/weeks";
import { DAY_MIN, getDataDays, getStats, getSteadyRange, METRICS, type StatsCohort } from "@backend/queries";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached
export const metadata = { title: "Stats" };   // The browser tab's title

// The Monday of a day's UTC week (the start of an ISO week, like the SQL's START_WEEK).
const mondayOf = (day: string) => new Date(Date.parse(day) - ((new Date(day).getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);

export default async function StatsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {   // Reads the dates from the URL and renders the page
  await requireDashboardAccess();   // before any database read
  const chosen = readRange(await searchParams);
  const steady = chosen.from || chosen.to ? null : await getSteadyRange();
  const range = steady ? { from: steady.from, to: null } : chosen;   // open-ended: always up to the newest data
  const badRange = range.from !== null && range.to !== null && range.from > range.to;
  const days = await getDataDays();
  const partial = partialDays(days);
  const stats = badRange ? null : await getStats(range, partial);
  const first = range.from && days.first && range.from > days.first ? range.from : days.first;
  const last = range.to && days.last && range.to < days.last ? range.to : days.last;
  const every = first && last && first <= last ? weeksOf({ first, last }).flat().filter((day): day is string => day !== null) : [];
  const weekStarts = [...new Set(every.map(mondayOf))];
  const open = (cohort: Omit<StatsCohort, "kind">, n: number) => <Link href={href(range, cohortView({ kind: "stats", ...cohort }))} prefetch={false} className="num-link">{formatNumber(n)}</Link>;
  const coverage = stats?.coverage;
  const noStats = coverage ? coverage.total - coverage.withStats : 0;

  return (
    <main>
      <AutoRefresh />
      <header className="page-head">
        <div>
          <PageNav current="/stats" range={range} />
          <h1>Streaming performance</h1>
          {first && last && (
            <p className="subtitle">
              {formatDay(first)} – {formatDay(last)} (UTC) · {every.length} days · client connections by start day{steady && " · latest steady run"}
            </p>
          )}
        </div>
        <div className="head-actions">
          <DateFilter range={chosen} first={days.first} last={days.last} path="/stats" />
          {!localPreview() && <SignOutButton />}
        </div>
      </header>
      {badRange ? <p className="empty">From date is later than To date. Choose a valid range.</p>
        : !stats || !coverage ? <p className="empty">No stats table yet: run just setup, then the pipeline.</p>
        : coverage.total === 0 ? <p className="empty">No connections in this period.</p> : (
        <div className="summary-page stats-page">
          <section className="card panel" aria-label="Telemetry coverage">
            <h2>Telemetry coverage</h2>
            <div className="stats coverage">
              <div><b>{open({}, coverage.total)}</b>Connections</div>
              <div><b>{open({ has: "stats" }, coverage.withStats)}</b>With stats · {percent(coverage.withStats, coverage.total)}</div>
              <div><b>{open({ has: "none" }, noStats)}</b>No stats · {percent(noStats, coverage.total)}</div>
            </div>
            <div className="split" role="img" aria-label={`${percent(coverage.withStats, coverage.total)} with stats`}>
              <span style={{ width: `${(100 * coverage.withStats) / coverage.total}%` }} />
            </div>
            <Freshness />
          </section>

          <section aria-label="Performance trends">
            <h2>Performance trends</h2>
            <p className="note">Typical = median of the connections&apos; own medians · days under {DAY_MIN} connections are gaps · partial days (the first and last day of the data, and today) are dashed or shaded, and left out of the grey whole-period line</p>
            <div className="trend-grid">
              {METRICS.map((metric) => <Trend key={metric} range={range} metric={metric} stats={stats} every={every} weekStarts={weekStarts} partial={partial} />)}
            </div>
          </section>

          <Environment range={range} groups={stats.environments} overall={Object.fromEntries(stats.period.map((row) => [row.metric, row.typical]))} />

        </div>
      )}
    </main>
  );
}
