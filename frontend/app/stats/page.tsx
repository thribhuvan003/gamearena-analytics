// stats/page.tsx: the Stats page at /stats, a local prototype for review (docs/stats-design.md). Three sections: how fps, latency, jitter
// and bitrate change per day, where they differ by OS · browser and device, and how many connections have stats. Without dates in the URL
// it shows the steady run (getSteadyRange). Every count opens its connections.

import Link from "next/link";
import SignOutButton from "@/components/auth/SignOutButton";
import DateFilter from "@/components/DateFilter";
import PageNav from "@/components/PageNav";
import Environment from "@/components/stats/Environment";
import Trend from "@/components/stats/Trend";
import { requireDashboardAccess } from "@/lib/auth/access";
import { localPreview } from "@/lib/auth/policy";
import { formatDay, formatNumber, percent } from "@/lib/format";
import { cohortView, href, readRange } from "@/lib/links";
import { weeksOf } from "@/lib/weeks";
import { DAY_MIN, getDataDays, getStats, getSteadyRange, METRICS, type StatsCohort } from "@backend/queries";

export const dynamic = "force-dynamic";   // Every visit reads the database; nothing is cached
export const metadata = { title: "Stats" };   // The browser tab's title

export default async function StatsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {   // Reads the dates from the URL and renders the page
  await requireDashboardAccess();   // before any database read
  const chosen = readRange(await searchParams);
  const steady = chosen.from || chosen.to ? null : await getSteadyRange();
  const range = steady ?? chosen;
  const badRange = range.from !== null && range.to !== null && range.from > range.to;
  const [days, stats] = await Promise.all([getDataDays(), badRange ? null : getStats(range)]);
  const first = range.from && days.first && range.from > days.first ? range.from : days.first;
  const last = range.to && days.last && range.to < days.last ? range.to : days.last;
  const every = first && last && first <= last ? weeksOf({ first, last }).flat().filter((day): day is string => day !== null) : [];
  const open = (cohort: Omit<StatsCohort, "kind">, n: number) => <Link href={href(range, cohortView({ kind: "stats", ...cohort }))} prefetch={false} className="num-link">{formatNumber(n)}</Link>;
  const coverage = stats?.coverage;

  return (
    <main>
      <header className="page-head">
        <div>
          <PageNav current="/stats" range={range} />
          <h1>Streaming stats</h1>
          {first && last && (
            <p className="subtitle">
              {formatDay(first)} – {formatDay(last)} (UTC), by the day each connection started
              {steady && ` · the latest run of days where every metric has ${DAY_MIN}+ connections`} · Prototype
            </p>
          )}
        </div>
        <div className="head-actions">
          <DateFilter range={chosen} first={days.first} last={days.last} path="/stats" />
          {!localPreview() && <SignOutButton />}
        </div>
      </header>
      {badRange ? <p className="empty">From date is later than To date. Choose a valid range.</p>
        : !stats || !coverage ? <p className="empty">No stats table yet: build it with database/connection_stats.sql.</p>
        : coverage.total === 0 ? <p className="empty">No connections in this period.</p> : (
        <div className="summary-page stats-page">
          <section className="card panel" aria-label="Data coverage">
            <p className="note">
              <b>Data coverage:</b> {open({ has: "stats" }, coverage.withStats)} of {open({}, coverage.total)} connections ({percent(coverage.withStats, coverage.total)}) have stats
              linked to them; {open({ has: "none" }, coverage.total - coverage.withStats)} have none.
              {" "}Have stats but not this metric: {stats.period.map((row) => `${row.metric} ${formatNumber(coverage.withStats - row.n)}`).join(" · ")}.
              {coverage.unlinkedRows > 0 && <> Another {formatNumber(coverage.unlinkedRows)} client stats rows in {formatNumber(coverage.unlinkedSessions)} sessions carry no connection id, so they are not counted for any connection.</>}
            </p>
          </section>

          <section aria-label="How is streaming performing?">
            <h2>How is streaming performing?</h2>
            <p className="note">Typical = the middle value across connections, each connection counted once by the median of its own readings. A day with fewer than {DAY_MIN} connections measuring the metric is left as a gap. Click a day to open its connections.</p>
            <div className="trend-grid">
              {METRICS.map((metric) => <Trend key={metric} range={range} metric={metric} stats={stats} every={every} />)}
            </div>
          </section>

          <Environment range={range} groups={stats.environments} />

        </div>
      )}
    </main>
  );
}
